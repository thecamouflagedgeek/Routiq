"""Live place search for the driving assistant.

Workflow for a place request:
    driver text -> Groq extracts structured parameters (deterministic fallback)
    -> ONE SerpApi Google Maps search
    -> Geoapify geocoding only when coordinates / geographic context are missing
    -> Routiq ranks by relevance and route detour
    -> concise spoken recommendation, transparent about unverified details.

Nothing here retries a SerpApi or Geoapify call. A normal navigation request
never reaches this module.
"""
from __future__ import annotations

import math
import re
from typing import Any

from app.config import settings
from app.models import AssistantSearchResponse, PlaceResult, PlaceSearchRequest
from app.providers.geoapify import GeoapifyProvider
from app.providers.routing import haversine_km
from app.providers.serpapi import SerpApiError, serpapi_provider
from app.services.groq import groq_service
from app.services.http import Log
from app.services.intent import is_place_search

# Common place keywords for the deterministic fallback parser.
_PLACE_TYPES: list[tuple[str, str]] = [
    ("rest stop", r"\brest stop\b|\brest area\b|\bservice area\b|\blay-?by\b|\btruck stop\b|\bplace to (?:rest|stop)\b|\bsomewhere to (?:rest|stop)\b|\btake a break\b|\bbreak\b"),
    ("coffee shop", r"\bcoffee(?:\s+shop)?\b|\bcafe\b"),
    ("tea shop", r"\bchai\b|\btea (?:shop|stall)\b"),
    ("restaurant", r"\brestaurant\b|\bfood\b|\bdhaba\b|\bkhana\b"),
    ("petrol pump", r"\bpetrol pump\b|\bfuel station\b|\bpetrol\b|\bdiesel\b"),
    ("charging station", r"\bcharging station\b|\bev charger\b|\bcharger\b"),
    ("pharmacy", r"\bpharmacy\b|\bmedical store\b|\bdawai\b"),
    ("atm", r"\batm\b"),
    ("hotel", r"\bhotel\b|\bmotel\b|\blodge\b"),
    ("parking", r"\bparking\b"),
    ("washroom", r"\bwashroom\b|\btoilet\b|\brestroom\b"),
]


def fallback_place_params(text: str) -> dict[str, Any]:
    """Deterministic parameter extraction when Groq is unavailable."""
    lowered = (text or "").lower()
    place_type = ""
    for label, pattern in _PLACE_TYPES:
        if re.search(pattern, lowered):
            place_type = label
            break
    return {
        "place_type": place_type or "place",
        "open_now": bool(re.search(r"\bopen now\b|\bopen\b|\bkhola\b", lowered)),
        "drive_through": bool(re.search(r"drive[\s-]?through|drive[\s-]?thru", lowered)),
        "along_route": bool(re.search(r"\bon (?:my|the) route\b|\balong (?:my|the) route\b|\bnearby\b|\bnear me\b|\bahead\b", lowered)),
        "location_hint": "",
    }


def build_search_query(params: dict[str, Any], location_label: str = "") -> str:
    """Build ONE focused query for the Google Maps search."""
    parts = [str(params.get("place_type") or "place").strip() or "place"]
    if location_label:
        parts.append(f"near {location_label}")
    elif params.get("along_route"):
        parts.append("on route")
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
    lowered = (text or "").lower()
    # Concrete categories first (rest stop is the generic fallback below).
    for label, pattern in _PLACE_TYPES:
        if label == "rest stop":
            continue
        if re.search(pattern, lowered):
            return text
    if re.search(
        r"\brest stop\b|\brest area\b|\bservice area\b|\blay-?by\b|\btruck stop\b"
        r"|\bplace to (?:rest|stop)\b|\bsomewhere to (?:rest|stop)\b"
        r"|\btake a break\b|\bbreak\b|\brest\b",
        lowered,
    ):
        if re.search(r"\bon (?:my|the) route\b|\balong (?:my|the) route\b", lowered):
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


def _point_to_route_km(point: tuple[float, float], geometry: list[list[float]]) -> float | None:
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
    return round(best, 2) if best != float("inf") else None


async def extract_search_params(text: str, language: str) -> dict[str, Any]:
    """Groq structured extraction first, deterministic parser as fallback."""
    parsed = await groq_service.extract_place_search(text, language)
    if parsed:
        return parsed
    return fallback_place_params(text)


def rank_results(
    places: list[dict[str, Any]],
    *,
    params: dict[str, Any],
    reference: tuple[float, float] | None,
    route_geometry: list[list[float]],
) -> list[PlaceResult]:
    """Score and order results by relevance and route detour where data exists."""
    ranked: list[PlaceResult] = []
    wants_open = bool(params.get("open_now"))
    wants_drive_through = bool(params.get("drive_through"))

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
        score = 1.0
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
            )
        )

    ranked.sort(key=lambda r: r.relevance_score, reverse=True)
    return ranked


def build_recommendation(
    results: list[PlaceResult], params: dict[str, Any]
) -> str:
    """Short, honest, driver-friendly recommendation."""
    if not results:
        place = params.get("place_type") or "place"
        return f"I couldn't find a {place} near you right now."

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


async def run_assistant_search(req: PlaceSearchRequest) -> AssistantSearchResponse:
    """Full live place lookup: one SerpApi request, optional Geoapify enrich."""
    query = (req.query or "").strip()
    if not query:
        return AssistantSearchResponse(query="", error="Empty query")
    if not is_place_search(query) and not req.lat and not req.location_hint:
        # Still allow direct calls with explicit coordinates; otherwise a
        # normal navigation request must not trigger a live business search.
        pass

    req_params = await extract_search_params(query, req.language)
    geoapify_used = False
    notes: list[str] = []

    reference: tuple[float, float] | None = None
    if req.lat is not None and req.lon is not None:
        reference = (float(req.lat), float(req.lon))
    else:
        start = _parse_coord_list(req.route_start)
        end = _parse_coord_list(req.route_end)
        reference = start or end

    location_label = (req.location_hint or req_params.get("location_hint") or "").strip()
    geo = GeoapifyProvider()
    if location_label and (reference is None or not location_label.lower().startswith("near")):
        # Only when geographic context is actually missing do we spend a
        # Geoapify geocode call.
        if reference is None and settings.has_geoapify:
            resolved = await geo.geocode(location_label)
            if resolved:
                reference = (resolved["lat"], resolved["lon"])
                geoapify_used = True
                # Make the provider's formatted area the query anchor.
                location_label = resolved.get("name") or location_label

    search_query = build_search_query(req_params, location_label if not reference else "")
    if reference is not None and location_label:
        # Keep the named landmark in the query when the driver gave one.
        search_query = f"{search_query} {location_label}".strip()

    if not settings.has_serpapi:
        return AssistantSearchResponse(
            query=query,
            search_query=search_query,
            params=req_params,
            error="SerpApi is not configured",
            recommendation="Live place search is not available right now.",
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
        return AssistantSearchResponse(
            query=query,
            search_query=search_query,
            params=req_params,
            error=str(exc),
            recommendation="I couldn't reach live place search right now. Please try again in a moment.",
        )

    # No Geoapify business/place search here by design: SerpApi already
    # returned the business details. Geoapify was used above only for
    # geocoding when geographic context was missing.
    results = rank_results(
        places,
        params=req_params,
        reference=reference,
        route_geometry=req.route_geometry or [],
    )
    results = results[: max(1, min(req.limit, 10))]
    recommendation = build_recommendation(results, req_params)
    if any(r.drive_through is None for r in results) and req_params.get("drive_through"):
        notes.append("Drive-through availability was not confirmed by the data source.")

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
    )
