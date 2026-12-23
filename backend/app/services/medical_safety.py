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

# The exact first safety instruction for a dizziness disclosure. The driver
# must confirm they are safely stopped before any route can be activated.
DIZZINESS_PULL_OVER_INSTRUCTION = (
    "Please slow down carefully, pull over somewhere safe and legal, and stop driving. "
    "I'll help you find medical assistance."
)
SAFE_STOP_CONFIRMATION_PROMPT = (
    "When you are safely stopped, tell me, for example: 'I've pulled over.'"
)

_HINDI_PULL_OVER_INSTRUCTION = (
    "कृपया रफ्तार धीरे करें, सड़क के किनारे सुरक्षित और कानूनी जगह पर गाड़ी रोकें "
    "और गाड़ी चलाना बंद करें। मैं आपको चिकित्सा सहायता ढूँढने में मदद करूँगा।"
)
_HINDI_SAFE_STOP_PROMPT = (
    "सुरक्षित रुकने के बाद मुझे बताएं, जैसे: 'मैंने गाड़ी रोक दी है।'"
)

# Explicit state machine events and states (kept in sync with models.py).
MEDICAL_SAFETY_TRANSITIONS: dict[tuple[str, str], str] = {
    ("none", "dizziness"): "dizziness_detected",
    ("dizziness_detected", "instructions_issued"): "safety_instructions_issued",
    ("safety_instructions_issued", "await_confirmation"): "awaiting_safe_stop_confirmation",
    ("dizziness_detected", "await_confirmation"): "awaiting_safe_stop_confirmation",
    ("awaiting_safe_stop_confirmation", "safe_stop_confirmed"): "safely_stopped",
    ("safely_stopped", "hospital_results"): "hospital_results_available",
    ("safely_stopped", "route_ready"): "hospital_route_ready",
    ("hospital_results_available", "route_ready"): "hospital_route_ready",
}


def next_medical_safety_state(current: str, event: str) -> str:
    """Advance the explicit medical-safety state machine.

    Unknown or out-of-order events leave the current state unchanged. Emergency
    always wins. Navigation is only unlocked by hospital_route_ready together
    with safe_stop_confirmed.
    """
    if event == "emergency":
        return "emergency_required"
    return MEDICAL_SAFETY_TRANSITIONS.get((current, event), current)


def medical_safety_navigation_unlocked(state: Any) -> bool:
    """True only after explicit safe-stop confirmation and a ready preview."""
    return bool(
        state is not None
        and getattr(state, "safe_stop_confirmed", False)
        and getattr(state, "medical_safety_state", "none") == "hospital_route_ready"
    )


def _is_hi(language: str | None) -> bool:
    return (language or "").lower().startswith("hi")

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
    if _is_hi(language):
        return _HINDI_PULL_OVER_INSTRUCTION
    return DIZZINESS_PULL_OVER_INSTRUCTION


def safe_stop_confirmation_prompt(language: str | None = None) -> str:
    if _is_hi(language):
        return _HINDI_SAFE_STOP_PROMPT
    return SAFE_STOP_CONFIRMATION_PROMPT


def dizziness_safety_reply(language: str | None = None) -> str:
    """The immediate dizziness response: pull-over instruction + confirm ask."""
    return f"{medical_safety_base_reply(language)} {safe_stop_confirmation_prompt(language)}"


def awaiting_safe_stop_reminder(language: str | None = None) -> str:
    """Spoken while the gate is closed; unrelated turns cannot bypass it."""
    if _is_hi(language):
        return (
            "कृपया पहले पुष्टि करें कि आपने गाड़ी सुरक्षित रोक दी है। "
            "जब आप सुरक्षित हों तो कहें: 'मैंने गाड़ी रोक दी है।'"
        )
    return (
        "Please confirm you are safely stopped before I start navigation or search for other places. "
        "Say 'I've pulled over' when you are safe."
    )


def safe_stop_acknowledgement(language: str | None = None) -> str:
    if _is_hi(language):
        return (
            "धन्यवाद कि आपने पुष्टि की कि आप सुरक्षित रूप से रुक गए हैं। "
            "अगर आपकी गाड़ी ट्रैफिक रोक रही है, तो हैजर्ड लाइट चालू करें।"
        )
    return (
        "Thank you for confirming you are safely stopped. "
        "If your vehicle is blocking traffic, switch on your hazard warning lights."
    )


def passenger_assistance_offer(language: str | None = None) -> str:
    """Never force a symptomatic driver to drive themselves."""
    if _is_hi(language):
        return (
            "अगर आप खुद गाड़ी चलाने के लिए ठीक महसूस नहीं करते, तो किसी यात्री या "
            "आसपास किसी से मदद माँगें। असुरक्षित महसूस हो तो खुद गाड़ी न चलाएँ।"
        )
    return (
        "If you feel too unwell to drive yourself, ask a passenger or someone nearby to drive you "
        "or call for help. Do not drive yourself if you feel unsafe."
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
    awaiting_safe_stop_confirmation: bool = False,
) -> str:
    """Honest summary of verified hospitals.

    While the driver is still dizzy / driving (`awaiting_safe_stop_confirmation`)
    this only presents verified hospital information: it never presents an
    active route and never tells the driver to drive there. Once safely stopped
    and a preview route exists, the route is offered for the driver to choose.
    """
    hi = _is_hi(language)
    if not results:
        return search_failure_reply(language)
    lines = [describe_hospital(result, index if index < 3 else None) for index, result in enumerate(results[:3])]
    nearest = results[0]
    lead = "मुझे ये पुष्ट अस्पताल विकल्प मिले: " if hi else "These are the verified hospitals I found: "
    passenger = passenger_assistance_offer(language)

    if awaiting_safe_stop_confirmation:
        if hi:
            return " ".join(
                [
                    lead + " ".join(lines),
                    "मैंने नेविगेशन शुरू नहीं किया है और जब तक आप चक्कर महसूस कर रहे हैं तब तक "
                    "रास्ता शुरू नहीं करूँगा। पहले पुष्टि करें कि आपने गाड़ी सुरक्षित रोक दी है।",
                    passenger,
                    "आपका मूल गंतव्य सुरक्षित रहेगा। ज़रूरत हो तो 112 पर कॉल करें।",
                ]
            )
        return " ".join(
            [
                lead + " ".join(lines),
                "I have not started navigation and will not start it while you are still driving and "
                "feeling dizzy. Confirm you are safely stopped first.",
                passenger,
                "Your original destination stays saved. Call 112 if you need urgent help.",
            ]
        )

    if route_distance_km is not None and route_duration_min is not None:
        if hi:
            return " ".join(
                [
                    lead + " ".join(lines),
                    f"आपकी मौजूदा लोकेशन से {nearest.title} तक रास्ता तैयार है: लगभग "
                    f"{route_distance_km:g} किलोमीटर, {route_duration_min:g} मिनट। "
                    "रास्ता शुरू करने के लिए अस्पताल का नाम या नंबर चुनें, या रुककर किसी से मदद माँगें।",
                    passenger,
                    "दूसरा अस्पताल चुनने के लिए नाम या नंबर बोलें। आपका मूल गंतव्य सुरक्षित रहेगा।",
                ]
            )
        return " ".join(
            [
                lead + " ".join(lines),
                f"A route from your current location to {nearest.title} is ready: about "
                f"{route_distance_km:g} km, roughly {route_duration_min:g} minutes. "
                "Choose the hospital by name or number to start navigation, or stay stopped and ask someone nearby for help.",
                passenger,
                "Say the name or number to choose another hospital. Your original destination stays saved. Call 112 if you need urgent help.",
            ]
        )

    if route_failed:
        if hi:
            return " ".join(
                [
                    lead + " ".join(lines),
                    f"अभी {nearest.title} तक का रास्ता नहीं बन सका, लेकिन आपका मूल गंतव्य सुरक्षित है।",
                    passenger,
                    "दूसरा अस्पताल चुन सकते हैं। जरूरत हो तो 112 पर कॉल करें।",
                ]
            )
        return " ".join(
            [
                lead + " ".join(lines),
                f"I couldn't calculate the route to {nearest.title} right now, but your original journey is unchanged.",
                passenger,
                "You can choose another hospital. Call 112 if you need urgent help.",
            ]
        )

    # Safely stopped with verified hospitals, but no valid current GPS for a route.
    if hi:
        return " ".join(
            [
                lead + " ".join(lines),
                "रास्ता तैयार करने के लिए मेरे पास ताज़ा और भरोसेमंद GPS लोकेशन नहीं है।",
                passenger,
                "आपका मूल गंतव्य सुरक्षित रहेगा। ज़रूरत हो तो 112 पर कॉल करें।",
            ]
        )
    return " ".join(
        [
            lead + " ".join(lines),
            "I need a valid current GPS location to prepare a route.",
            passenger,
            "Your original destination stays saved. Call 112 if you need urgent help.",
        ]
    )
