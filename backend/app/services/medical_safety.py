"""Medical-safety hospital discovery for dizziness disclosures.

Reuses the existing SerpApi place-search provider and the existing OSRM batch
ETA helper. No new provider is introduced. Only verified provider results are
returned; a failed or GPS-less search never invents a hospital.
"""
from __future__ import annotations

import re
from typing import Any

from app.config import settings
from app.models import PlaceResult
from app.providers.routing import get_osrm_durations_batch, haversine_km
from app.providers.serpapi import SerpApiError, serpapi_provider
from app.services.http import Log

HOSPITAL_QUERY = "hospital emergency department"

_MEDICAL_RE = re.compile(
    r"\b(?:hospital|hospitals|medical\s+(?:college|cent(?:er|re)|institute)|"
    r"trauma\s+cent(?:er|re)|emergency\s+(?:room|department|hospital|care|services?)|"
    r"health\s+cent(?:er|re)|nursing\s+home|multispeciality|multi[-\s]?speciality|"
    r"aiims|casualty)\b|अस्पताल|हॉस्पिटल|रुग्णालय",
    re.I,
)
_EMERGENCY_RE = re.compile(
    r"\b(?:emergency\s+(?:room|department|hospital|care|services?)|"
    r"trauma\s+cent(?:er|re)|casualty|24\s*[x/×]\s*7\s+emergency)\b",
    re.I,
)
_NON_MEDICAL_RE = re.compile(
    r"\b(?:caf(?:e|é)|coffee|restaurant|dhaba|petrol|fuel|gas\s+station|hotel|motel|"
    r"pharmac(?:y|ies)|chemist|medical\s+store|lab(?:oratory|s)?|patholog\w*|"
    r"diagnostic|imaging|blood\s+bank|veterinary|pet\s+clinic|eye\s+hospital|"
    r"dental|dentist\w*|skin|cosmetic|ayurved\w*|homeopath\w*|physiotherapy)\b",
    re.I,
)


def verified_medical_place(place: dict[str, Any]) -> bool:
    """True when the provider identifies a general hospital or emergency facility."""
    title = str(place.get("title") or place.get("name") or "")
    types = " ".join(str(t) for t in (place.get("types") or []) if t)
    text = f"{title} {types}"
    if _NON_MEDICAL_RE.search(title) or _NON_MEDICAL_RE.search(types):
        return False
    return bool(_MEDICAL_RE.search(text))


def emergency_confirmed(place: dict[str, Any]) -> bool | None:
    """True only when the provider's own fields confirm emergency services.

    None means the provider did not say either way — never claim it is absent.
    """
    explicit = place.get("emergency_confirmed")
    if isinstance(explicit, bool):
        return explicit
    title = str(place.get("title") or place.get("name") or "")
    types = " ".join(str(t) for t in (place.get("types") or []) if t)
    if _EMERGENCY_RE.search(f"{title} {types}"):
        return True
    return None


def _distance_km(point: tuple[float, float], place: dict[str, Any]) -> float | None:
    try:
        return round(
            haversine_km(point, (float(place["lat"]), float(place["lon"]))), 2
        )
    except (KeyError, TypeError, ValueError):
        return None


async def search_nearby_hospitals(
    point: tuple[float, float],
    *,
    language: str = "en-IN",
    limit: int = 3,
) -> tuple[list[PlaceResult], str | None]:
    """Find nearby verified hospitals from live GPS coordinates.

    Returns (results, error_code). Uses ONE SerpApi Google Maps search, then
    the existing OSRM batch matrix for road ETAs when available. Never invents
    a name, rating, distance, emergency capability or ETA.
    """
    if point is None:
        return [], "location_unavailable"
    if not settings.has_serpapi:
        return [], "provider_not_configured"
    try:
        raw_places = await serpapi_provider.search(
            HOSPITAL_QUERY,
            lat=point[0],
            lon=point[1],
            language=language,
            limit=12,
        )
    except SerpApiError as exc:
        Log.warn("medical_safety", f"hospital search failed ({getattr(exc, 'code', 'provider_error')})")
        return [], getattr(exc, "code", None) or "provider_error"

    candidates: list[dict[str, Any]] = []
    seen: set[str] = set()
    for raw in raw_places or []:
        if not isinstance(raw, dict):
            continue
        if not verified_medical_place(raw):
            continue
        lat, lon = raw.get("lat"), raw.get("lon")
        if lat is None or lon is None:
            continue
        name = str(raw.get("title") or raw.get("name") or "").strip()
        if not name:
            continue
        key = f"{name.lower()}@{round(float(lat), 4)},{round(float(lon), 4)}"
        if key in seen:
            continue
        seen.add(key)
        candidate = dict(raw)
        candidate["_distance"] = _distance_km(point, raw)
        candidate["_emergency"] = emergency_confirmed(raw)
        candidates.append(candidate)

    # Nearest verified hospital first, then emergency relevance and rating as
    # tie-breakers. Cafes and other non-medical places were already filtered.
    candidates.sort(
        key=lambda p: (
            p["_distance"] if p["_distance"] is not None else float("inf"),
            0 if p["_emergency"] is True else 1,
            0 if re.search(r"hospital|अस्पताल|हॉस्पिटल|रुग्णालय", str(p.get("title") or ""), re.I) else 1,
            -(float(p.get("rating")) if isinstance(p.get("rating"), (int, float)) else 0.0),
        )
    )
    selected = candidates[: max(1, limit)]

    results: list[PlaceResult] = []
    for candidate in selected:
        results.append(
            PlaceResult(
                title=str(candidate.get("title") or candidate.get("name") or "Hospital"),
                address=str(candidate.get("address") or ""),
                lat=float(candidate["lat"]),
                lon=float(candidate["lon"]),
                rating=float(candidate["rating"])
                if isinstance(candidate.get("rating"), (int, float))
                else None,
                review_count=candidate.get("review_count")
                if isinstance(candidate.get("review_count"), int)
                else None,
                types=list(candidate.get("types") or []),
                distance_km=candidate.get("_distance"),
                emergency_confirmed=candidate.get("_emergency"),
                notes=[],
            )
        )

    if results:
        try:
            etas = await get_osrm_durations_batch(
                point, [(float(r.lat), float(r.lon)) for r in results if r.lat is not None and r.lon is not None]
            )
        except Exception:  # noqa: BLE001 — ETA is optional, never invent it
            etas = []
        for result, eta in zip(results, etas):
            if isinstance(eta, (int, float)) and eta > 0:
                result.eta_min = round(float(eta), 1)

    return results, None if results else "no_results"


def describe_hospital(result: PlaceResult, index: int | None = None) -> str:
    """"Honest, compact description of one verified hospital."""
    parts: list[str] = [result.title]
    if result.address:
        parts.append(result.address)
    if result.distance_km is not None:
        parts.append(f"{result.distance_km:g} km away")
    if result.rating is not None:
        parts.append(f"rated {result.rating:g}")
    if result.eta_min is not None:
        parts.append(f"about {result.eta_min:g} minutes by road")
    if result.emergency_confirmed is True:
        parts.append("provider lists emergency services")
    text = ", ".join(parts)
    if index is not None:
        labels = ("First", "Second", "Third")
        return f"{labels[index]}: {text}."
    return f"{text}."


def medical_safety_base_reply(language: str | None = None) -> str:
    if (language or "").lower().startswith("hi"):
        return (
            "मुझे खेद है कि आपको चक्कर आ रहा है। कृपया रफ्तार धीरे करें, "
            "सबसे नजदीकी सुरक्षित और कानूनी जगह पर गाड़ी रोकें और गाड़ी चलाना बंद करें। "
            "सुरक्षित रुकने के बाद हैजर्ड लाइट चालू करें। मैं नजदीकी अस्पताल ढूँढने में मदद करूँगा। "
            "अगर लक्षण बिगड़ें या आप बहुत अस्वस्थ महसूस करें, तो 112 पर कॉल करें या मुझसे आपातकालीन मदद माँगें।"
        )
    return (
        "I'm sorry you're feeling dizzy. Please slow down safely, pull over at the nearest safe and legal place, "
        "and stop driving. Turn on your hazard warning lights once you are safely stopped. "
        "I'll help you find the nearest hospital. If symptoms get worse or you feel very unwell, "
        "call 112 or ask me for emergency help."
    )


def no_location_reply(language: str | None = None) -> str:
    if (language or "").lower().startswith("hi"):
        return (
            "मेरे पास आपकी ताज़ा और भरोसेमंद लोकेशन नहीं है, इसलिए मैं नजदीकी अस्पताल नहीं ढूँढ सकता। "
            "कृपया अपना इलाका बताएं, या जरूरत हो तो 112 पर कॉल करें।"
        )
    return (
        "I don't have a valid current GPS location, so I can't find nearby hospitals. "
        "Please tell me your area, or call 112 if you need urgent help."
    )


def search_failure_reply(language: str | None = None) -> str:
    if (language or "").lower().startswith("hi"):
        return (
            "मैं अभी लाइव अस्पताल के नतीजे नहीं देख सका। कृपया 112 पर कॉल करें या आसपास किसी से मदद माँगें। "
            "अंदाज़े पर भरोसा न करें।"
        )
    return (
        "I couldn't check live verified hospital results right now. Please call 112 or ask someone nearby for help. "
        "Do not rely on a guess."
    )


def hospital_summary_reply(
    results: list[PlaceResult],
    *,
    language: str | None = None,
    route_distance_km: float | None = None,
    route_duration_min: float | None = None,
    route_failed: bool = False,
) -> str:
    hi = (language or "").lower().startswith("hi")
    if not results:
        return search_failure_reply(language)
    lines = [describe_hospital(result, index if index < 3 else None) for index, result in enumerate(results[:3])]
    nearest = results[0]
    if hi:
        parts = ["मुझे ये पुष्ट अस्पताल विकल्प मिले: " + " ".join(lines)]
        if route_distance_km is not None and route_duration_min is not None:
            parts.append(
                f"आपकी मौजूदा लोकेशन से {nearest.title} तक रास्ता तैयार है: लगभग "
                f"{route_distance_km:g} किलोमीटर, {route_duration_min:g} मिनट। "
                "अगर आप खुद सुरक्षित महसूस करें तभी गाड़ी चलाएँ, वरना 112 पर कॉल करें।"
            )
        elif route_failed:
            parts.append(
                f"अभी {nearest.title} तक का रास्ता नहीं बन सका, लेकिन आपका मूल गंतव्य सुरक्षित है। "
                "जरूरत हो तो 112 पर कॉल करें।"
            )
        parts.append("दूसरा अस्पताल चुनने के लिए नाम या नंबर बोलें। आपका मूल गंतव्य सुरक्षित रहेगा।")
        return " ".join(parts)
    parts = ["These are the verified hospitals I found: " + " ".join(lines)]
    if route_distance_km is not None and route_duration_min is not None:
        parts.append(
            f"I've prepared a route from your current location to {nearest.title}: about "
            f"{route_distance_km:g} km, roughly {route_duration_min:g} minutes. "
            "Only drive yourself if you feel safe; otherwise call 112."
        )
    elif route_failed:
        parts.append(
            f"I couldn't calculate the route to {nearest.title} right now, but your original journey is unchanged. "
            "Please call 112 if you need urgent help."
        )
    parts.append("Say the name or number to choose another hospital. Your original destination stays saved.")
    return " ".join(parts)
