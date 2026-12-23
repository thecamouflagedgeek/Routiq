"""Live place search for the driving assistant.

Workflow for a place request:
    driver text -> Groq extracts structured parameters (deterministic fallback)
    -> ONE SerpApi Google Maps search scoped to an explicit area, fresh GPS,
       or active route
    -> Geoapify geocoding for named areas or when geographic context is missing
    -> Routiq ranks by relevance, distance or route detour
    -> concise spoken recommendation, transparent about unverified details.

Nothing here retries a SerpApi or Geoapify call. A normal navigation request
never reaches this module.
"""
from __future__ import annotations

import math
import re
import time
from typing import Any

from app.config import settings
from app.models import AssistantSearchResponse, PlaceResult, PlaceSearchRequest
from app.providers.geoapify import GeoapifyProvider
from app.providers.routing import haversine_km
from app.providers.serpapi import SerpApiError, serpapi_provider
from app.services.groq import groq_service
from app.services.http import Log
from app.services.intent import is_place_search

# Common place keywords for the deterministic fallback parser. Plural and
# natural-language variants are matched explicitly ("cafes", "restaurants",
# "petrol pumps", "somewhere to eat", ...).
_PLACE_TYPES: list[tuple[str, str]] = [
    (
        "rest stop",
        r"\brest\s+stops?\b|\brest\s+areas?\b|\bservice\s+areas?\b|\blay-?bys?\b"
        r"|\btruck\s+stops?\b|\bplaces?\s+to\s+(?:rest|stop)\b|\bsomewhere\s+to\s+(?:rest|stop)\b"
        r"|\btake\s+a\s+break\b|\bbreak\b|\brest\b",
    ),
    (
        "coffee shop",
        r"\bcaf(?:e|é)s?\b|\bcoffee(?:\s+shops?)?\b|\bcoffee\s+places?\b",
    ),
    ("tea shop", r"\bchai\b|\btea\s+(?:shops?|stalls?)\b"),
    (
        "restaurant",
        r"\brestaurants?\b|\bdhabas?\b|\beater(?:y|ies)\b|\bfood(?:\s+(?:joints?|places?))?\b"
        r"|\beat(?:ing)?\b|\bmeals?\b|\bsnacks?\b|\bbreakfast\b|\blunch\b|\bdinner\b"
        r"|\bkhana\b|\bhungry\b|\bstarving\b|\bsomething\s+to\s+eat\b|\banything\s+to\s+eat\b"
        r"|\bsomewhere\s+to\s+eat\b|\bplaces?\s+to\s+eat\b",
    ),
    (
        "petrol pump",
        r"\bpetrol(?:\s+(?:pumps?|bunks?))?\b|\bfuel(?:\s+stations?)?\b"
        r"|\bgas\s+stations?\b|\bdiesel\b",
    ),
    (
        "charging station",
        r"\bcharging\s+stations?\b|\bev\s+chargers?\b|\bchargers?\b",
    ),
    (
        "pharmacy",
        r"\bpharmac(?:y|ies)\b|\bmedical\s+stores?\b|\bchemists?\b|\bdawai\b|\bmedical\b",
    ),
    ("hospital", r"\bhospitals?\b|\bclinics?\b"),
    ("atm", r"\batms?\b"),
    ("hotel", r"\bhotels?\b|\bmotels?\b|\blodges?\b"),
    ("parking", r"\bparking\b"),
    ("washroom", r"\bwashrooms?\b|\btoilets?\b|\brestrooms?\b"),
    ("bakery", r"\bbaker(?:y|ies)\b"),
    (
        "tourist attraction",
        r"\battractions?\b|\bplaces?\s+to\s+visit\b|\bthings?\s+to\s+do\b"
        r"|\bsightseeing\b|\binteresting\s+places\b",
    ),
    ("shop", r"\bshops?\b|\bstores?\b|\bsupermarkets?\b|\bgrocer(?:y|ies)\b"),
]

_GENERIC_LOCATIONS = {
    "",
    "me",
    "us",
    "here",
    "there",
    "nearby",
    "near me",
    "near us",
    "around here",
    "around me",
    "close by",
    "my destination",
    "the destination",
    "destination",
    "my route",
    "the route",
    "route",
    "my way",
    "the way",
    "way",
    "the area",
    "this area",
}
_GPS_FAILURE_STATUSES = {
    "denied", "permission_denied", "blocked", "unavailable", "timeout",
    "unsupported", "error", "stale",
}


def _normalize(text: str) -> str:
    return (
        (text or "")
        .strip()
        .lower()
        .replace("\u2019", "'")
        .replace("\u2018", "'")
        .replace("\u2013", "-")
        .replace("\u2014", "-")
    )


def _match_place_type(lowered: str) -> str:
    for label, pattern in _PLACE_TYPES:
        if re.search(pattern, lowered):
            return label
    return ""


def _clean_location_label(label: str) -> str:
    value = re.sub(r"^\s*near\s+", "", str(label or "").strip(), flags=re.I)
    value = re.sub(r"\s+", " ", value).strip(" .,!?;")
    return value[:120]


def _extract_location_hint(text: str) -> str:
    """Pull an explicitly named area from "near Bandra West" / "in Pune".

    Generic locatives ("near me", "nearby", "near destination", "on my route")
    are deliberately NOT treated as place names — those are handled by the
    GPS/route reference coordinates instead.
    """
    if not text:
        return ""
    # Remove route/destination phrases first so "near my destination" is never
    # mistaken for a named landmark.
    cleaned = re.sub(
        r"\b(?:near|close\s+to|around|at|by)\s+(?:my\s+|the\s+|our\s+)?(?:destination|route|way)\b",
        " ",
        text,
        flags=re.I,
    )
    for match in re.finditer(
        r"\b(?:near|around|in|at|by|next\s+to|close\s+to)\s+([^,.;!?]+)",
        cleaned,
        flags=re.I,
    ):
        candidate = match.group(1).strip()
        # Cut off trailing request modifiers ("that is open now", "nearby", ...).
        candidate = re.split(
            r"\b(?:that|which|where|with|open(?:\s+now)?|opening|please|right\s+now"
            r"|on\s+(?:my\s+|the\s+)?(?:route|way)|along\s+(?:my\s+|the\s+)?(?:route|way)"
            r"|near\s+me|nearby|ahead)\b",
            candidate,
            flags=re.I,
        )[0]
        candidate = re.sub(r"^(?:the|a|an)\s+", "", candidate.strip(), flags=re.I)
        candidate = re.sub(r"\s+", " ", candidate).strip(" .,!?;")
        if not candidate:
            continue
        if candidate.lower() in _GENERIC_LOCATIONS:
            continue
        if len(candidate) > 60:
            candidate = candidate[:60].rsplit(" ", 1)[0].strip()
        if candidate and candidate.lower() not in _GENERIC_LOCATIONS:
            return candidate
    return ""


def fallback_place_params(text: str) -> dict[str, Any]:
    """Deterministic parameter extraction when Groq is unavailable."""
    lowered = _normalize(text)
    place_type = _match_place_type(lowered)

    near_destination = bool(
        re.search(
            r"\b(?:near|close\s+to|close\s+by|around|at|by)\s+(?:my\s+|the\s+|our\s+)?destination\b"
            r"|\bdestination\s+(?:area|side)\b",
            lowered,
        )
    )
    along_route = bool(
        re.search(
            r"\b(?:on|along|ahead\s+on)\s+(?:my\s+|the\s+|our\s+)?(?:route|way)\b"
            r"|\b(?:on|along)\s+the\s+way\b|\ben\s+route\b",
            lowered,
        )
    )
    if near_destination:
        # "near destination" is destination-scoped, not an along-route search.
        along_route = False
    nearby = bool(
        re.search(
            r"\bnearby\b|\bnear\s+(?:me|us|here)\b|\baround\s+(?:here|me)\b"
            r"|\bclose\s+by\b|\bclose\s+to\s+(?:me|here)\b",
            lowered,
        )
    )
    location_hint = _extract_location_hint(text)

    return {
        "place_type": place_type or "place",
        "open_now": bool(re.search(r"\bopen\s+now\b|\bcurrently\s+open\b|\bopen\b|\bkhola\b", lowered)),
        "drive_through": bool(re.search(r"drive[\s-]?through|drive[\s-]?thru", lowered)),
        "along_route": along_route,
        "near_destination": near_destination,
        "nearby": nearby,
        "location_hint": location_hint,
    }


def build_search_query(params: dict[str, Any], location_label: str = "") -> str:
    """Build ONE focused query for the Google Maps search.

    Proximity is expressed through the provider's `ll` coordinates and ranked
    locally; we deliberately avoid appending "on route" to the query because
    Google Maps then matches businesses whose NAME contains "route".
    """
    parts = [str(params.get("place_type") or "place").strip() or "place"]
    label = _clean_location_label(location_label)
    if label:
        parts.append(f"near {label}")
    if params.get("open_now"):
        parts.append("open now")
    if params.get("drive_through"):
        parts.append("drive through")
    return " ".join(parts).strip()


def place_query_text(text: str) -> str:
    """Normalize a fatigue/break statement into an explicit place query when
    the driver did not name a specific business category (e.g. "I need a
    break" -> "rest stop"). If a concrete category (coffee shop, pharmacy,
    petrol pump, ...) was named, keep the original utterance so modifiers
    like "open now", "drive-through" and "near me" survive extraction."""
    lowered = _normalize(text)
    # Concrete categories first (rest stop is the generic fallback below).
    for label, pattern in _PLACE_TYPES:
        if label == "rest stop":
            continue
        if re.search(pattern, lowered):
            return text
    if re.search(
        r"\brest\s+stops?\b|\brest\s+areas?\b|\bservice\s+areas?\b|\blay-?bys?\b|\btruck\s+stops?\b"
        r"|\bplaces?\s+to\s+(?:rest|stop)\b|\bsomewhere\s+to\s+(?:rest|stop)\b"
        r"|\btake\s+a\s+break\b|\bbreak\b|\brest\b",
        lowered,
    ):
        if re.search(r"\bnear\s+(?:my\s+|the\s+|our\s+)?destination\b", lowered):
            return "rest stop near destination"
        if re.search(
            r"\b(?:on|along|ahead\s+on)\s+(?:my\s+|the\s+|our\s+)?(?:route|way)\b",
            lowered,
        ):
            return "rest stop on my route"
        return "rest stop"
    if re.search(r"\b(tired|sleepy|drowsy|fatigued|exhausted|thak\w*)\b", lowered):
        return "rest stop on my route"
    return text


def _parse_coord_list(value: Any) -> tuple[float, float] | None:
    if isinstance(value, (list, tuple)) and len(value) >= 2:
        try:
            return float(value[0]), float(value[1])
        except (TypeError, ValueError):
            return None
    return None


def _point_to_route_km(point: tuple[float, float], geometry: list[list[float]], precision: int = 2) -> float | None:
    """Shortest distance from a point to a route polyline (None if no route)."""
    pts = [p for p in (_parse_coord_list(g) for g in geometry) if p is not None]
    if len(pts) < 2:
        return None
    best = float("inf")
    for a, b in zip(pts, pts[1:]):
        # Simple equirectangular projection around the point — accurate enough
        # for short urban detours without pulling in a geometry dependency.
        lat0 = math.radians(point[0])
        kx = 111.32 * math.cos(lat0)
        ky = 110.57
        ax, ay = (a[1] - point[1]) * kx, (a[0] - point[0]) * ky
        bx, by = (b[1] - point[1]) * kx, (b[0] - point[0]) * ky
        dx, dy = bx - ax, by - ay
        seg_len_sq = dx * dx + dy * dy
        t = 0.0 if seg_len_sq == 0 else max(0.0, min(1.0, (-(ax * dx + ay * dy)) / seg_len_sq))
        cx, cy = ax + t * dx, ay + t * dy
        best = min(best, math.hypot(cx, cy))
    return round(best, precision) if best != float("inf") else None


def _route_ahead(
    geometry: list[list[float]], reference: tuple[float, float] | None
) -> list[list[float]]:
    """Keep only the route segment from the driver's current position onward."""
    pts = [p for p in (_parse_coord_list(g) for g in geometry) if p is not None]
    if len(pts) < 2:
        return []
    if reference is None:
        return [[p[0], p[1]] for p in pts]
    nearest = min(range(len(pts)), key=lambda i: haversine_km(reference, pts[i]))
    ahead = pts[nearest:]
    if len(ahead) < 2:
        return []
    return [[p[0], p[1]] for p in ahead]


def _normalize_route_flags(text: str, parsed: dict[str, Any]) -> dict[str, Any]:
    """Merge Groq output with deterministic flags so route/nearby semantics
    stay reliable even when the LLM mislabels "nearby" as "along_route"."""
    det = fallback_place_params(text)
    out = dict(parsed)

    parsed_type = str(out.get("place_type") or "").strip()
    if not parsed_type or parsed_type.lower() in {"place", "places", "anywhere", "somewhere"}:
        if det["place_type"] != "place":
            parsed_type = det["place_type"]
    out["place_type"] = parsed_type or "place"

    near_destination = bool(det.get("near_destination")) or bool(out.get("near_destination"))
    along_route = bool(det.get("along_route")) or bool(out.get("along_route"))
    if near_destination:
        along_route = False
    if det.get("nearby") and not det.get("along_route") and not det.get("near_destination"):
        along_route = False
    out["near_destination"] = near_destination
    out["along_route"] = along_route
    out["nearby"] = bool(det.get("nearby") or out.get("nearby"))
    out["open_now"] = bool(det.get("open_now") or out.get("open_now"))
    out["drive_through"] = bool(det.get("drive_through") or out.get("drive_through"))
    hint = _clean_location_label(out.get("location_hint") or "") or det.get("location_hint") or ""
    out["location_hint"] = hint[:120]
    return out


async def extract_search_params(text: str, language: str) -> dict[str, Any]:
    """Groq structured extraction first, deterministic parser as fallback."""
    parsed = await groq_service.extract_place_search(text, language)
    if parsed:
        return _normalize_route_flags(text, parsed)
    return fallback_place_params(text)


_CATEGORY_TYPES: dict[str, set[str]] = {
    "coffee shop": {"coffee shop", "cafe", "café"},
    "tea shop": {"tea house", "cafe", "coffee shop"},
    "restaurant": {"restaurant", "fast food restaurant", "meal takeaway", "dhaba"},
    "rest stop": {"rest stop", "rest area", "truck stop"},
    "petrol pump": {"gas station", "petrol station", "fuel station"},
    "charging station": {"electric vehicle charging station", "charging station"},
    "pharmacy": {"pharmacy", "drug store", "medical store"},
    "hospital": {
        "hospital",
        "emergency room",
        "emergency department",
        "trauma center",
        "medical center",
        "medical clinic",
    },
    "atm": {"atm"},
    "hotel": {"hotel", "motel", "lodging", "resort hotel"},
    "parking": {"parking lot", "parking garage"},
    "washroom": {"public bathroom", "restroom", "public toilet"},
    "bakery": {"bakery", "cake shop"},
    "tourist attraction": {"tourist attraction", "tourist destination", "landmark", "museum"},
}


def _category_match_boost(place: dict[str, Any], place_type: str) -> float:
    """Strong boost when the provider's own type confirms the requested
    category. Prevents an unrelated, highly-rated result (e.g. a FASTag
    reseller labelled 'Toll road rest stop') outranking an exact match."""
    expected = _CATEGORY_TYPES.get(place_type)
    if not expected:
        return 0.0
    types = [str(t).strip().lower() for t in (place.get("types") or []) if t]
    if any(t in expected for t in types):
        return 8.0
    title = str(place.get("title") or "").lower()
    if place_type in title:
        return 0.5
    return 0.0


def rank_results(
    places: list[dict[str, Any]],
    *,
    params: dict[str, Any],
    reference: tuple[float, float] | None,
    route_geometry: list[list[float]],
) -> list[PlaceResult]:
    """Score and order results by relevance and distance/detour where data exists."""
    ranked: list[PlaceResult] = []
    wants_open = bool(params.get("open_now"))
    wants_drive_through = bool(params.get("drive_through"))
    place_type = str(params.get("place_type") or "").strip().lower()

    for place in places:
        lat, lon = place.get("lat"), place.get("lon")
        distance_km: float | None = None
        detour_km: float | None = None
        notes: list[str] = []

        if lat is not None and lon is not None:
            point = (float(lat), float(lon))
            if route_geometry:
                route_distance = _point_to_route_km(point, route_geometry)
                if route_distance is not None:
                    distance_km = route_distance
                    # Approximate out-and-back detour to stop and rejoin route.
                    detour_km = round(route_distance * 2.0, 2)
            if distance_km is None and reference is not None:
                distance_km = round(haversine_km(reference, point), 2)

        open_now = place.get("open_now")
        drive_through = place.get("drive_through")
        if wants_open and open_now is None:
            notes.append("Opening status not confirmed")
        if wants_drive_through and drive_through is None:
            notes.append("Drive-through not verified")

        rating = place.get("rating")
        score = 1.0 + _category_match_boost(place, place_type)
        if isinstance(rating, (int, float)):
            score += max(0.0, min(5.0, float(rating))) * 1.2
        if wants_open:
            if open_now is True:
                score += 2.0
            elif open_now is False:
                score -= 4.0
        if wants_drive_through:
            if drive_through is True:
                score += 2.5
            elif drive_through is False:
                score -= 3.0
            else:
                score -= 0.3
        if detour_km is not None:
            # Every extra km of detour costs relevance; closer places win ties.
            score -= detour_km * 0.8
        elif distance_km is not None:
            score -= distance_km * 0.05

        ranked.append(
            PlaceResult(
                title=place.get("title") or "Place",
                address=place.get("address") or "",
                lat=float(lat) if lat is not None else None,
                lon=float(lon) if lon is not None else None,
                rating=float(rating) if isinstance(rating, (int, float)) else None,
                review_count=place.get("review_count"),
                types=list(place.get("types") or []),
                open_now=open_now,
                drive_through=drive_through,
                distance_km=distance_km,
                route_detour_km=detour_km,
                relevance_score=round(score, 3),
                notes=notes,
                emergency_confirmed=place.get("emergency_confirmed"),
            )
        )

    ranked.sort(key=lambda r: r.relevance_score, reverse=True)
    return ranked


def _spoken_open_status(open_now: bool | None, wants_open: bool) -> str:
    if open_now is True:
        return "open now"
    if open_now is False:
        return "looks closed right now"
    if wants_open:
        return "opening status could not be confirmed"
    return ""


def _distance_phrase(result: PlaceResult) -> str:
    if result.route_detour_km is not None:
        return f"about a {result.route_detour_km:g} km detour from your route"
    if result.distance_km is not None:
        return f"about {result.distance_km:g} km away"
    return ""


def _describe_result(
    result: PlaceResult,
    params: dict[str, Any],
    *,
    include_address: bool,
) -> str:
    wants_open = bool(params.get("open_now"))
    parts: list[str] = []
    if result.rating is not None:
        parts.append(f"rated {result.rating:g} stars")
    if include_address and result.address:
        parts.append(f"at {result.address}")
    status = _spoken_open_status(result.open_now, wants_open)
    if status:
        parts.append(status)
    distance = _distance_phrase(result)
    if distance:
        parts.append(distance)
    if not parts:
        return result.title
    return f"{result.title}, " + ", ".join(parts)


def build_recommendation(
    results: list[PlaceResult], params: dict[str, Any]
) -> str:
    """Short, honest, driver-friendly recommendation/list.

    Includes real result names, distance, rating when available, and opening
    status ONLY when verified (None is never spoken as open or closed).
    Multiple results are read as a concise numbered list so the driver can
    select one by name or position.
    """
    if not results:
        place = params.get("place_type") or "place"
        if params.get("near_destination"):
            return f"I couldn't find a {place} near your destination right now. Would you like a broader search?"
        if params.get("along_route"):
            return f"I couldn't find a {place} along your route right now. Would you like a broader search?"
        return f"I couldn't find a {place} near you right now. Would you like a broader search?"

    if len(results) == 1:
        top = results[0]
        parts = [f"I found {top.title}"]
        if top.rating is not None:
            parts.append(f"rated {top.rating:g} stars")
        if top.address:
            parts.append(f"at {top.address}")
        if top.open_now is True:
            parts.append("it is open now")
        elif top.open_now is False:
            parts.append("it looks closed right now")
        elif params.get("open_now"):
            parts.append("I could not confirm whether it is open now")
        if top.route_detour_km is not None:
            parts.append(f"about a {top.route_detour_km:g} km detour from your route")
        elif top.distance_km is not None:
            parts.append(f"about {top.distance_km:g} km away")

        sentence = ", ".join(parts) + "."
        if params.get("drive_through"):
            if top.drive_through is True:
                sentence += " Drive-through is available."
            elif top.drive_through is False:
                sentence += " It does not list a drive-through."
            else:
                sentence += " I could not verify drive-through availability, so please check before you stop."
        if params.get("open_now") and top.open_now is None and not (params.get("drive_through") and top.drive_through is None):
            sentence += " Please check the opening hours before you stop."
        return sentence

    shown = results[:3]
    ordinals = ("First", "Second", "Third")
    items = [
        f"{ordinals[i]}: {_describe_result(result, params, include_address=False)}."
        for i, result in enumerate(shown)
    ]
    intro = f"I found {len(results)} options. "
    if params.get("drive_through"):
        items.append("I could not always verify drive-through availability, so please check before you stop.")
    elif params.get("open_now") and any(r.open_now is None for r in shown):
        items.append("Please check opening hours where I could not confirm them.")
    return " ".join([intro, *items, "Say the name or the number to choose one."])


def _location_failure_response(
    *,
    query: str,
    search_query: str,
    params: dict[str, Any],
    gps_status: str,
) -> AssistantSearchResponse:
    status = (gps_status or "").strip().lower()
    if status in {"denied", "permission_denied", "blocked"}:
        code = "location_permission_denied"
        message = (
            "I don't have location permission, so I can't find places near you. "
            "Please allow location access and try again."
        )
    elif status == "stale":
        code = "location_stale"
        message = (
            "My last GPS fix is stale, so I can't describe it as your current location. "
            "Please wait for a fresh fix or tell me an area."
        )
    elif status in {"unavailable", "timeout", "unsupported", "not_available"}:
        code = "location_unavailable"
        message = (
            "I couldn't get your current location, so I can't search nearby. "
            "Please check GPS or tell me an area."
        )
    else:
        code = "location_unavailable"
        message = (
            "I need your current location or an area to search nearby. "
            "Please enable GPS or tell me where to look."
        )
    return AssistantSearchResponse(
        query=query,
        search_query=search_query,
        params=params,
        error=code,
        error_code=code,
        recommendation=message,
    )


async def run_assistant_search(req: PlaceSearchRequest) -> AssistantSearchResponse:
    """Full live place lookup: one SerpApi request, optional Geoapify enrich."""
    query = (req.query or "").strip()
    if not query:
        return AssistantSearchResponse(
            query="", error="Empty query", error_code="empty_query"
        )

    if req.exact_place:
        req_params = {
            "place_type": "place",
            "open_now": False,
            "drive_through": False,
            "along_route": False,
            "near_destination": False,
            "nearby": False,
            "location_hint": _extract_location_hint(query),
        }
    else:
        req_params = await extract_search_params(query, req.language)
    geoapify_used = False
    notes: list[str] = []

    # An unrecognized category must not be sent to Google Maps as the literal
    # word "place" — that produces unrelated name matches.
    place_type = str(req_params.get("place_type") or "").strip().lower()
    if not req.exact_place and (
        not place_type or place_type in {"place", "places", "anywhere", "somewhere"}
    ):
        return AssistantSearchResponse(
            query=query,
            search_query="",
            params=req_params,
            error="Unsupported or missing place category",
            error_code="unsupported_category",
            recommendation=(
                "I'm not sure what kind of place you're looking for. Please ask for "
                "something like cafes, restaurants, rest stops, or petrol pumps."
            ),
        )

    destination = (getattr(req, "destination", None) or "").strip()
    gps_status = (getattr(req, "gps_status", None) or "").strip().lower()
    near_destination = bool(req_params.get("near_destination"))
    along_route = bool(req_params.get("along_route"))
    raw_location = (req.location_hint or req_params.get("location_hint") or "").strip()
    location_label = _clean_location_label(raw_location)

    current = _parse_coord_list([req.lat, req.lon]) if req.lat is not None and req.lon is not None else None
    if gps_status in _GPS_FAILURE_STATUSES:
        current = None
    if current is not None and req.location_timestamp is not None:
        # An older fix still says which area to search; one from the future says nothing.
        if req.location_timestamp > time.time() * 1000 + 60_000:
            current = None
            if not location_label:
                gps_status = "stale"
    start = _parse_coord_list(req.route_start)
    end = _parse_coord_list(req.route_end)

    if location_label:
        reference = None
    elif near_destination:
        reference = end
        if destination:
            location_label = _clean_location_label(destination)
    elif along_route:
        route_points = [p for p in (_parse_coord_list(g) for g in req.route_geometry) if p is not None]
        if len(route_points) < 2:
            return AssistantSearchResponse(
                query=query,
                params=req_params,
                error="No active route geometry",
                error_code="route_context_unavailable",
                recommendation="I don't have an active route to search along. Ask for places nearby or tell me an area.",
            )
        reference = current or start or route_points[0]
    elif current is not None:
        reference = current
    else:
        reference = None

    if not settings.has_serpapi:
        search_query = query if req.exact_place else build_search_query(req_params, location_label)
        return AssistantSearchResponse(
            query=query,
            search_query=search_query,
            params=req_params,
            error="SerpApi is not configured",
            error_code="provider_not_configured",
            recommendation="Live place search is not available right now.",
        )

    geo = GeoapifyProvider()
    if location_label and reference is None and settings.has_geoapify:
        # Only when geographic context is actually missing do we spend a
        # Geoapify geocode call. Accurate GPS/route coordinates are used as-is.
        resolved = await geo.geocode(location_label)
        if resolved:
            reference = (resolved["lat"], resolved["lon"])
            geoapify_used = True
            location_label = resolved.get("name") or location_label

    search_query = query if req.exact_place else build_search_query(req_params, location_label)
    if reference is None and not location_label and not req.exact_place:
        return _location_failure_response(
            query=query,
            search_query=search_query,
            params=req_params,
            gps_status=gps_status,
        )

    try:
        places = await serpapi_provider.search(
            search_query,
            lat=reference[0] if reference else None,
            lon=reference[1] if reference else None,
            language=req.language,
            limit=max(req.limit * 2, 8),
        )
    except SerpApiError as exc:
        code = getattr(exc, "code", None) or "provider_error"
        if code == "invalid_response":
            recommendation = (
                "Live place search returned an incomplete response. "
                "Please try again in a moment."
            )
        else:
            recommendation = (
                "I couldn't reach live place search right now. "
                "Please try again in a moment."
            )
        return AssistantSearchResponse(
            query=query,
            search_query=search_query,
            params=req_params,
            error=str(exc),
            error_code=code,
            recommendation=recommendation,
        )

    # No Geoapify business/place search here by design: SerpApi already
    # returned the business details. Geoapify was used above only for
    # geocoding when geographic context was missing.
    route_geometry: list[list[float]] = []
    if along_route and not near_destination:
        route_geometry = _route_ahead(req.route_geometry or [], reference)
    results = rank_results(
        places,
        params=req_params,
        reference=reference,
        route_geometry=route_geometry,
    )
    results = results[: max(1, min(req.limit, 10))]
    recommendation = (
        f"I couldn't find {query} in live place results. Would you like me to broaden the search?"
        if req.exact_place and not results
        else build_recommendation(results, req_params)
    )
    if (
        current is not None and reference == current and req.location_accuracy_m is not None
        and gps_status != "last_known"  # said of where the driver is, not where they were
    ):
        accuracy = round(req.location_accuracy_m)
        recommendation = f"Your GPS reports about {accuracy} m accuracy. {recommendation}"
        notes.append(f"Current location accuracy is about {accuracy} m.")
    if any(r.drive_through is None for r in results) and req_params.get("drive_through"):
        notes.append("Drive-through availability was not confirmed by the data source.")
    if any(r.open_now is None for r in results) and req_params.get("open_now"):
        notes.append("Opening status was not confirmed by the data source.")

    error_code: str | None = None
    if not results:
        error_code = "no_results"
        notes.append("SerpApi returned no matching places.")

    Log.info(
        "assistant_search",
        f"serpapi results={len(results)} geoapify_used={geoapify_used}",
    )
    return AssistantSearchResponse(
        query=query,
        search_query=search_query,
        params=req_params,
        results=results,
        recommendation=recommendation,
        source="serpapi",
        geoapify_used=geoapify_used,
        notes=notes,
        error_code=error_code,
    )
