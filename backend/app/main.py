"""RoadSafe AI — FastAPI backend.

Endpoints:
    GET  /api/health
    GET  /api/config
    GET  /api/route
    POST /api/safety-score
    GET  /api/hazards
    POST /api/hazards
    GET  /api/hospitals
    POST /api/fatigue/session
    POST /api/fatigue/event
    POST /api/emergency/activate
    GET  /api/emergency/route

No API keys are required to run — what a missing provider would have supplied
is left out or treated as neutral, never made up.
"""

from __future__ import annotations

import asyncio
import os
from collections import OrderedDict
from typing import Optional
import re
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from app.providers.civic import road_photo, valid_fix

from app.config import RISK_LEVELS, SUPPORTED_LANGUAGES, settings
from app.models import (
    ConfigResponse,
    EmergencyActivateRequest,
    EmergencyResponse,
    EmergencyRouteResponse,
    FatigueChatRequest,
    FatigueChatResponse,
    FatigueEvent,
    FatigueSessionCreate,
    FatigueState,
    AssistantSearchResponse,
    Hazard,
    HazardIn,
    HazardVote,
    Hospital,
    JourneyState,
    JourneyUpdateResponse,
    JourneyResumeRequest,
    ArrivalRequest,
    PlaceResult,
    PlaceSearchRequest,
    RouteAlternative,
    RouteResponse,
    RouteSnapshot,
    RouteStop,
    RouteStopsRequest,
    SafetyScoreRequest,
    TrafficRequest,
    TrafficResponse,
    TrafficRoutesRequest,
    TrafficRoutesResponse,
    TranscribeResponse,
    TTSRequest,
    TTSResponse,
)
from app.services.safe_stops import stops_along
from app.providers.hazards import HazardService
from app.providers.hospitals import (
    HospitalProvider,
    HospitalProviderUnavailable,
    NoHospitalsFound,
)
from app.providers.overpass import HospitalSearchError
from app.providers.routing import (
    get_emergency_route,
    get_route, get_route_options,
    get_route_alternatives,
    haversine_km,
    polyline_length_km,
)
from app.providers.weather import get_weather
from app.services.ai import assistant_reply
from app.services.emergency import activate_emergency
from app.services.fatigue import FatigueEngine
from app.services.elevenlabs import elevenlabs_service
from app.services.http import Log
from app.services.groq import groq_service
from app.services.journey import JourneyService
from app.services.journey_command import JOURNEY_COMMANDS, command_action, journey_reply
from app.services.place_selection import (
    extract_named_destination,
    is_affirmative,
    is_negative,
    is_place_name_selection,
    is_pure_selection_reference,
    is_stop_detour_request,
    resolve_place_selection,
    short_place_name,
)
from app.services.assistant_search import place_query_text, run_assistant_search
from app.services.companion import (
    companionship_fallback,
    supportive_opening,
    supportive_reply,
    recent_unresolved_fatigue,
)
from app.services.medical_safety import (
    awaiting_safe_stop_reminder,
    dizziness_safety_reply,
    hospital_summary_reply,
    medical_safety_base_reply,
    medical_safety_navigation_unlocked,
    next_medical_safety_state,
    no_location_reply,
    passenger_assistance_offer,
    safe_stop_acknowledgement,
    search_nearby_hospitals,
)
from app.services.intent import (
    classify_intent,
    fatigue_severity,
    is_companionship_request,
    is_hospital_navigation_request,
    is_location_identification_request,
    is_medical_safety,
    is_place_search,
    is_safe_stop_confirmation,
    is_cancel_stop,
    is_resume_journey,
    merge_intent,
    target_language_for,
)
from app.services.assist import Turn, recommend
from app.services.livekit_agent import recommendation_room
from app.services.livekit import livekit_service
from app.services.live_traffic import live_traffic, traffic_routes
from app.services.rate_limit import RateLimiter
from app.services.safety_engine import SafetyEngine, overall_score
from app.services.sarvam import sarvam_service
from app.services.segmentation import segment_route
from app.services.risk_data import RiskDataService

risk_data = RiskDataService()


@asynccontextmanager
async def lifespan(_: FastAPI):
    await risk_data.warm_up()
    yield


app = FastAPI(
    title="RoadSafe AI",
    version="0.1.0",
    lifespan=lifespan,
)

_ai_limiter = RateLimiter(30, 60, "ai")
_tts_limiter = RateLimiter(40, 60, "tts")
_stt_limiter = RateLimiter(30, 60, "stt")
_event_limiter = RateLimiter(120, 60, "events")
_emergency_limiter = RateLimiter(5, 60, "emergency")
_token_limiter = RateLimiter(10, 60, "elevenlabs")
_search_limiter = RateLimiter(20, 60, "assistant_search")
_civic_join = RateLimiter(3, 3600, "civic_enroll")
_civic_write = RateLimiter(12, 60, "civic_write")
_civic_read = RateLimiter(90, 60, "civic_read")
_traffic_limiter = RateLimiter(10, 60, "traffic")


def _limiter_for(path: str) -> RateLimiter | None:
    if path == "/api/assist/room":
        return _token_limiter
    if path == "/api/assist/turn":
        return _ai_limiter
    if path == "/api/assist/tts":
        return _tts_limiter
    if path == "/api/elevenlabs/token":
        return _token_limiter
    if path in ("/api/route/traffic", "/api/route/traffic/routes", "/api/route/stops"):
        return _traffic_limiter
    if path == "/api/assistant/search":
        return _search_limiter
    if path == "/api/emergency/activate":
        return _emergency_limiter
    if path == "/api/fatigue/chat":
        return _ai_limiter
    if path == "/api/journey/arrival":
        return _event_limiter
    if path == "/api/fatigue/audio/transcribe":
        return _stt_limiter
    if path == "/api/fatigue/tts":
        return _tts_limiter
    if path.startswith("/api/fatigue/"):
        return _event_limiter
    return None


@app.middleware("http")
async def rate_limit_ai(request: Request, call_next):
    limiter = _limiter_for(request.url.path)

    if limiter is not None:
        try:
            limiter.check(request)
        except HTTPException as exc:
            return JSONResponse(
                status_code=exc.status_code,
                content={"detail": exc.detail},
            )

    return await call_next(request)


allowed_origins = [
    origin.strip()
    for origin in (
        os.environ.get("FRONTEND_URL", "")
        + ",https://routiq-gilt.vercel.app"
        + ",http://localhost:5173"
        + ",http://127.0.0.1:5173"
    ).split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

hazards_svc = HazardService()
hospitals_svc = HospitalProvider()
safety = SafetyEngine(risk_data=risk_data)
safety.hazards = hazards_svc
fatigue = FatigueEngine()


async def build_route_response(
    start: tuple[float, float], end: tuple[float, float], via: Optional[tuple[float, float]] = None
) -> Optional[RouteResponse]:
    """Single route pipeline shared by /api/route and journey recalculation.

    Returns None when no valid route can be produced; callers must surface that
    instead of fabricating a fallback route.
    """
    try:
        found = await get_route(start, end, via)
        if found["source"] != "live":
            # The invented fallback line is not a road anyone can drive.
            Log.warn("routing", "no live routing provider answered")
            return None
        return await score_route(found, start, end)
    except Exception as exc:  # noqa: BLE001 — a failed route must not crash chat
        Log.warn("routing", f"route calculation failed: {type(exc).__name__}")
        return None


async def score_route(found: dict, start, end) -> Optional[RouteResponse]:
    geometry = found["geometry"]
    if len(geometry) < 2:
        return None
    segments_geo = segment_route(geometry)
    weather = await get_weather(geometry[len(geometry) // 2])
    segments = await safety.score_route_async(
        geometry, segments_geo, weather=weather, route_traffic=found["traffic"]
    )
    score, risk, color = overall_score(segments)
    return RouteResponse(
        source=found["source"],
        provider=found["provider"],
        start=start,
        end=end,
        distance_km=round(polyline_length_km(geometry), 2),
        duration_min=round(found["duration_min"], 1),
        geometry=geometry,
        steps=found["steps"],
        segments=segments,
        overall_score=score,
        overall_risk=risk,
        overall_color=color,
        hazards=hazards_svc.all_hazards(start, settings.hazard_radius_m * 3, limit=40, include_demo=False),
        weather=weather,
        scoring_traffic=found["traffic"],
        traffic_source=found.get("traffic_source", "none"),
    )

# Startup banner — provider availability only, never keys.
Log.info(
    "main",
    "providers: groq=%s sarvam=%s elevenlabs=%s serpapi=%s tts=%s default_language=%s"
    % (
        settings.groq_chat_model if settings.has_groq else "scripted fallback",
        "configured" if settings.has_sarvam else "browser fallback",
        "configured" if settings.has_elevenlabs else "off",
        "configured" if settings.has_serpapi else "off",
        settings.tts_provider,
        settings.default_language,
    ),
)

_APP_STARTED = time.time()


# --------------------------------------------------------------------------
# Health & config
# --------------------------------------------------------------------------

@app.get("/api/health")
async def health() -> dict:
    return {
        "status": "ok",
        "service": "roadsafe-ai-backend",
        "uptime_s": round(time.time() - _APP_STARTED, 1),
        "providers": {
            "groq": "configured" if settings.has_groq else "scripted fallback",
            "sarvam": "configured" if settings.has_sarvam else "browser fallback",
            "elevenlabs": "configured" if settings.has_elevenlabs else "off",
            "livekit": "configured" if settings.has_livekit else "off",
            "serpapi": "configured" if settings.has_serpapi else "off",
            "geoapify": "configured" if settings.has_geoapify else "off",
            "tts": settings.tts_provider,
        },
        "active_sessions": fatigue.session_count,
    }


@app.get("/api/config", response_model=ConfigResponse)
async def get_config() -> ConfigResponse:
    providers = {
        "routing": "tomtom" if settings.has_routing else "geoapify" if settings.has_geoapify else "osrm",
        "hospitals": "openstreetmap (overpass)",
        "hazards": "accident records + user reports",
        "traffic": "tomtom (live flow)" if settings.has_traffic else "unavailable",
        "weather": "openweather" if settings.has_weather else "unavailable",
        "ai": "gemini" if settings.has_ai else "scripted",
        "groq": settings.groq_chat_model if settings.has_groq else "unavailable",
        "sarvam_stt": settings.sarvam_stt_model if settings.has_sarvam else "unavailable",
        "sarvam_tts": settings.sarvam_tts_model if settings.has_sarvam else "unavailable",
        "elevenlabs_tts": settings.elevenlabs_voice_id if settings.has_elevenlabs else "unavailable",
        "livekit_room": settings.livekit_room_name if settings.has_livekit else "unavailable",
        "serpapi": "google_maps (live places)" if settings.has_serpapi else "unavailable",
        "geoapify": "live geocoding" if settings.has_geoapify else "unavailable",
        "languages": str(len(SUPPORTED_LANGUAGES)),
        "risk_data": f"mumbai csv datasets ({risk_data.geocoded_count}/{len(risk_data.locations)} geocoded)",
    }
    keys = [k for k, v in {
        "ROUTING_API_KEY": settings.routing_api_key,
        "MAP_API_KEY": settings.map_api_key,
        "AI_API_KEY": settings.ai_api_key,
        "TRAFFIC_API_KEY": settings.traffic_api_key,
        "WEATHER_API_KEY": settings.weather_api_key,
        "GEOAPIFY_API_KEY": settings.geoapify_api_key,
        "GROQ_API_KEY": settings.groq_api_key,
        "SARVAM_API_KEY": settings.sarvam_api_key,
        "ELEVENLABS_API_KEY": settings.elevenlabs_api_key,
        "LIVEKIT_API_KEY": settings.livekit_api_key,
        "SERPAPI_API_KEY": settings.serpapi_api_key,
        "ELEVENLABS_VOICE_ID": settings.elevenlabs_voice_id if settings.has_elevenlabs else "",
    }.items() if v]
    return ConfigResponse(
        safety_weights=settings.safety_weights.as_dict(),
        fatigue_thresholds=settings.fatigue_thresholds.as_dict(),
        risk_levels={k: v for k, v in RISK_LEVELS.items()},
        segment_target_meters=settings.segment_target_meters,
        max_segments=settings.max_segments,
        hazard_radius_m=settings.hazard_radius_m,
        risk_match_radius_m=settings.risk_match_radius_m,
        emergency_countdown_seconds=settings.emergency_countdown_seconds,
        providers=providers,
        api_keys_configured=keys,
    )


# --------------------------------------------------------------------------
# Routes & safety scores
# --------------------------------------------------------------------------

@app.get("/api/route", response_model=RouteResponse)
async def route(
    start_lat: float = Query(ge=-90, le=90),
    start_lon: float = Query(ge=-180, le=180),
    end_lat: float = Query(ge=-90, le=90),
    end_lon: float = Query(ge=-180, le=180),
    via_lat: Optional[float] = Query(default=None, ge=-90, le=90),
    via_lon: Optional[float] = Query(default=None, ge=-180, le=180),
) -> RouteResponse:
    start, end = (start_lat, start_lon), (end_lat, end_lon)
    via = (via_lat, via_lon) if via_lat is not None and via_lon is not None else None
    response = await build_route_response(start, end, via)
    if response is None:
        raise HTTPException(status_code=502, detail="Could not calculate a route")
    return response


@app.get("/api/route/options", response_model=list[RouteResponse])
async def route_options(
    start_lat: float = Query(ge=-90, le=90),
    start_lon: float = Query(ge=-180, le=180),
    end_lat: float = Query(ge=-90, le=90),
    end_lon: float = Query(ge=-180, le=180),
) -> list[RouteResponse]:
    """The route from /api/route plus any genuinely different live ones."""
    start, end = (start_lat, start_lon), (end_lat, end_lon)
    scored = [await score_route(option, start, end) for option in await get_route_options(start, end)]
    return [route for route in scored if route]


@app.post("/api/route/traffic", response_model=TrafficResponse)
async def route_traffic(req: TrafficRequest) -> TrafficResponse:
    """Current travel time and traffic level for routes already on screen."""
    answer = await live_traffic([[list(p) for p in line] for line in req.routes], req.start, req.end)
    if answer is None:
        raise HTTPException(status_code=503, detail="Live traffic is unavailable")
    return answer


@app.post("/api/route/traffic/routes", response_model=TrafficRoutesResponse)
async def route_traffic_routes(req: TrafficRoutesRequest) -> TrafficRoutesResponse:
    """The quickest routes right now, chosen by live traffic instead of safety."""
    answer = await traffic_routes(req.start, req.end, [[list(p) for p in line] for line in req.shown])
    if answer is None:
        raise HTTPException(status_code=503, detail="Live traffic is unavailable")
    source, checked_at, options, shown = answer
    scored = [(await score_route(found, req.start, req.end), reading) for found, reading in options]
    kept = [(route, reading) for route, reading in scored if route]
    return TrafficRoutesResponse(source=source, checked_at=checked_at, routes=[r for r, _ in kept],
                                 traffic=[t for _, t in kept], shown=shown)


@app.post("/api/route/stops", response_model=list[RouteStop])
async def route_stops(req: RouteStopsRequest) -> list[RouteStop]:
    """Petrol pumps and car parks beside this route, in driving order."""
    stops = await stops_along(req.geometry)
    if stops is None:
        raise HTTPException(status_code=503, detail="Stops could not be looked up")
    return stops


@app.get("/api/route/alternatives", response_model=list[RouteAlternative])
async def route_alternatives(
    start_lat: float = Query(ge=-90, le=90),
    start_lon: float = Query(ge=-180, le=180),
    end_lat: float = Query(ge=-90, le=90),
    end_lon: float = Query(ge=-180, le=180),
) -> list[RouteAlternative]:
    """Up to 3 selectable route options (fastest first), each with its own
    scored, color-coded geometry for the ride bottom sheet + map."""
    start, end = (start_lat, start_lon), (end_lat, end_lon)
    return await scored_alternatives(start, end)


async def scored_alternatives(start, end, *, live_only=False) -> list[RouteAlternative]:
    raw = await get_route_alternatives(start, end, live_only=live_only)
    out: list[RouteAlternative] = []
    for i, alt in enumerate(raw):
        geometry = alt["geometry"]
        if len(geometry) < 2:
            continue
        segments_geo = segment_route(geometry)
        weather = await get_weather(geometry[len(geometry) // 2])
        segments = await safety.score_route_async(geometry, segments_geo, weather=weather)
        score, risk, color = overall_score(segments)
        hazards = hazards_svc.all_hazards(start, settings.hazard_radius_m * 3, limit=40, include_demo=False)
        out.append(RouteAlternative(
            id=f"alt-{i}",
            name="Fastest Route" if i == 0 else f"Alt Route {i}",
            start=start,
            end=end,
            distance_km=alt["distance_km"],
            duration_min=alt["duration_min"],
            overall_score=score,
            overall_risk=risk,
            overall_color=color,
            source=alt["source"],
            provider=alt["provider"],
            geometry=geometry,
            segments=segments,
            hazards=hazards,
            traffic_source=alt.get("traffic_source", "none"),
        ))
    return out


@app.post("/api/safety-score")
async def safety_score(req: SafetyScoreRequest) -> RouteResponse:
    geometry = [list(p) for p in req.geometry]
    if len(geometry) < 2:
        raise HTTPException(400, "Geometry must contain at least 2 points")
    segments_geo = segment_route(geometry)
    weather = await get_weather(geometry[len(geometry) // 2])
    _civic_reports = hazards_svc.user_hazards()
    segments = await safety.score_route_async(geometry, segments_geo, weather=weather,
        route_traffic=req.traffic, driver_state=req.driver_state, vehicle=req.vehicle,
        reports=_civic_reports)
    score, risk, color = overall_score(segments)
    return RouteResponse(
        source="demo",
        provider="inline",
        start=geometry[0],
        end=geometry[-1],
        distance_km=round(polyline_length_km(geometry), 2),
        duration_min=round(polyline_length_km(geometry) / 45.0 * 60.0, 1),
        geometry=geometry,
        segments=segments,
        overall_score=score,
        overall_risk=risk,
        overall_color=color,
        hazards=hazards_svc.corridor(geometry, _civic_reports),
    )


from app.providers.geocoding import GeocodingProvider, GeocodeResult

geocode_svc = GeocodingProvider()


async def geocode_coordinates(query: str) -> Optional[tuple[float, float]]:
    """Geocode a named permanent destination. Returns None when the provider
    cannot resolve it; the journey layer then leaves the original untouched."""
    try:
        results = await geocode_svc.geocode(query)
    except Exception as exc:  # noqa: BLE001 — geocoding is optional here
        Log.warn("journey", f"geocode failed: {type(exc).__name__}")
        return None
    if not results:
        return None
    first = results[0]
    return (float(first.latitude), float(first.longitude))


# Single journey-state store for the process. The frontend also sends the last
# known snapshot so a restarted/reloaded backend can restore original + temp.
journeys = JourneyService(
    route_calculator=build_route_response,
    geocoder=geocode_coordinates,
    arrival_threshold_m=150.0,
)

_GPS_FAILURE_STATUSES = {
    "denied",
    "permission_denied",
    "blocked",
    "unavailable",
    "timeout",
    "unsupported",
    "error",
    "stale",
}


def _coord_pair(value) -> Optional[tuple[float, float]]:
    try:
        if value is None:
            return None
        if isinstance(value, dict):
            lat = value.get("lat", value.get("latitude"))
            lon = value.get("lon", value.get("longitude"))
        else:
            seq = list(value)
            if len(seq) < 2:
                return None
            lat, lon = seq[0], seq[1]
        lat_f, lon_f = float(lat), float(lon)
        if not (-90 <= lat_f <= 90 and -180 <= lon_f <= 180):
            return None
        return lat_f, lon_f
    except (TypeError, ValueError, IndexError):
        return None


def _current_position(req: FatigueChatRequest) -> Optional[tuple[float, float]]:
    """Latest known GPS fix, or None when permission/fix is unavailable."""
    ctx = req.road_context or {}
    gps = (req.gps_status or ctx.get("gps_status") or "").strip().lower()
    if gps in _GPS_FAILURE_STATUSES:
        return None
    # An older fix is used too: a parked phone or a laptop reports rarely, and
    # the client says when it is only the last known place.
    lat = req.lat if req.lat is not None else ctx.get("lat")
    lon = req.lon if req.lon is not None else ctx.get("lon")
    return _coord_pair((lat, lon))


def _is_live_position(req: FatigueChatRequest) -> bool:
    """Whether the position says where the driver is now, not where they last were."""
    gps = (req.gps_status or (req.road_context or {}).get("gps_status") or "").strip().lower()
    return gps not in {"last_known", "approximate"} and (
        req.location_timestamp is None or time.time() * 1000 - req.location_timestamp <= 45000
    )


def _has_original_state(state: JourneyState) -> bool:
    return bool(
        state.original_destination
        or state.original_destination_coordinates
        or state.original_route
    )


def _capture_original_from_context(
    req: FatigueChatRequest,
) -> Optional[tuple[Optional[str], Optional[RouteSnapshot], Optional[tuple[float, float]]]]:
    """Bootstrap the original journey from the dashboard/Sleep Drive context.

    Only used when the backend has no stored journey yet. Never used for a
    temporary destination: the journey snapshot takes precedence.
    """
    ctx = req.road_context or {}
    destination = (
        req.destination
        or ctx.get("destination")
        or ctx.get("destination_name")
        or ctx.get("route_end_label")
    )
    start = _coord_pair(req.route_start or ctx.get("route_start"))
    end = _coord_pair(req.route_end or ctx.get("route_end"))
    if end is None:
        return None
    geometry = req.route_geometry or ctx.get("route_geometry") or []
    route: Optional[RouteSnapshot] = None
    try:
        if len(geometry) >= 2 and ctx.get("distance_km") is not None and ctx.get("duration_min") is not None:
            points = [[float(p[0]), float(p[1])] for p in geometry if len(p) >= 2]
            if len(points) >= 2:
                route = RouteSnapshot(
                    start=list(start) if start else points[0],
                    end=list(end),
                    geometry=points,
                    distance_km=float(ctx["distance_km"]),
                    duration_min=float(ctx["duration_min"]),
                    overall_score=float(ctx.get("overall_score") or 0),
                    overall_risk=str(ctx.get("overall_risk") or "UNKNOWN"),
                    overall_color=str(ctx.get("overall_color") or "#888888"),
                    source=str(ctx.get("source") or "unknown"),
                    provider=str(ctx.get("provider") or "unknown"),
                )
    except (TypeError, ValueError, IndexError):
        route = None
    label = str(destination).strip() if destination else None
    if label is None and route is None:
        return None
    if not label:
        label = "your original destination"
    return label, route, end


def _journey_for_request(req: FatigueChatRequest) -> Optional[JourneyState]:
    if not req.session_id:
        return None
    state = journeys.get(req.session_id)
    if state is not None:
        # If the process restarted and the client supplied a snapshot that
        # carries the original journey but the server state has none, restore it.
        if req.journey is not None and not _has_original_state(state) and not state.temporary_destination:
            if _has_original_state(req.journey):
                return journeys.restore(req.session_id, req.journey)
        return state
    if req.journey is not None:
        restored = journeys.restore(req.session_id, req.journey)
        if not _has_original_state(restored) and not restored.temporary_destination:
            captured = _capture_original_from_context(req)
            if captured is not None:
                restored = journeys.capture_original(restored, *captured)
        return restored
    captured = _capture_original_from_context(req)
    if captured is not None:
        state = journeys.create(req.session_id)
        journeys.capture_original(state, *captured)
        return journeys.get(req.session_id)
    return journeys.create(req.session_id)


def _emergency_chat_response(
    req: FatigueChatRequest,
    intent: str,
    language: str,
    journey_state: Optional[JourneyState] = None,
) -> FatigueChatResponse:
    """Immediate emergency hand-off. The frontend owns the demo call state;
    the backend never contacts emergency services itself and never recommends
    self-driving to a hospital. Emergency help does not depend on any hospital
    search result."""
    if (language or "").lower().startswith("hi"):
        reply = "कृपया सुरक्षित जगह पर गाड़ी रोकें। मैं समझ रहा हूँ। आपातकालीन सहायता शुरू कर रहा हूँ।"
    else:
        reply = "Please stop safely if you can. I understand. Activating emergency assistance."
    return FatigueChatResponse(
        reply=reply,
        source="scripted",
        intent=intent,
        language=language,
        action={
            "type": "emergency",
            "simulated_call": True,
            "emergency_number": "112",
            "medical_safety_state": "emergency_required",
            "self_drive_recommended": False,
        },
        journey=journey_state,
        journey_action="none",
    )


def _medical_safety_action(
    state: Optional[JourneyState],
    *,
    navigation_unlocked: bool = False,
    **extra: object,
) -> dict:
    """Structured contract for the safety gate and the UI policy layer."""
    action: dict = {
        "type": "medical_safety",
        "severity": "dizzy",
        "navigation_unlocked": bool(navigation_unlocked),
        "requires_safe_stop_confirmation": not bool(
            state is not None and state.safe_stop_confirmed
        ),
        "route_preview": False,
    }
    if state is not None:
        action["state"] = state.medical_safety_state
        action["medical_safety_state"] = state.medical_safety_state
        action["safe_stop_confirmed"] = bool(state.safe_stop_confirmed)
        action["hospitals"] = [h.model_dump() for h in state.medical_safety_hospitals]
    action.update(extra)
    return action


async def _search_verified_hospitals_for_medical(
    current: Optional[tuple[float, float]], language: str
) -> tuple[list[PlaceResult], Optional[str]]:
    if current is None:
        return [], "location_unavailable"
    try:
        return await search_nearby_hospitals(current, language=language, limit=3)
    except Exception as exc:  # noqa: BLE001 — safety flow must never crash
        Log.warn("medical_safety", f"hospital search error ({type(exc).__name__})")
        return [], "provider_error"


def _hospital_search_payload(
    results: list[PlaceResult], error_code: Optional[str]
) -> dict:
    return {
        "query": "hospitals",
        "results": [r.model_dump() for r in results],
        "nearest_hospital": results[0].model_dump() if results else None,
        "error_code": None if results else (error_code or "no_results"),
    }


async def _medical_safety_chat(
    req: FatigueChatRequest,
    intent: str,
    language: str,
    driver_text: str,
    journey_state: Optional[JourneyState],
    current: Optional[tuple[float, float]],
) -> FatigueChatResponse:
    """New dizziness / non-severe medical disclosure.

    Immediately gives the exact pull-over instruction, enters the explicit
    AWAITING_SAFE_STOP_CONFIRMATION state, and may discover verified hospitals
    from live GPS. It NEVER activates or previews a route: navigation stays
    unavailable until the driver explicitly confirms they are safely stopped.
    """
    immediate = dizziness_safety_reply(language)
    if journey_state is not None:
        state = journey_state
        # Preserve the original journey. Re-enter the safety gate on any new
        # dizziness disclosure even if a previous gate had been unlocked.
        state.medical_safety_state = next_medical_safety_state("none", "dizziness")
        state.safe_stop_confirmed = False
        state.medical_safety_hospitals = []
        state.medical_safety_results_status = "not_searched"
        state.expected_response = "safe_stop_confirmation"
        state.medical_safety_state = next_medical_safety_state(
            state.medical_safety_state, "instructions_issued"
        )
        state.medical_safety_state = next_medical_safety_state(
            state.medical_safety_state, "await_confirmation"
        )

    results, error_code = await _search_verified_hospitals_for_medical(current, language)
    if journey_state is not None:
        if results:
            journey_state.medical_safety_hospitals = list(results)
            journey_state.medical_safety_results_status = "available"
        else:
            journey_state.medical_safety_results_status = "unavailable"
        journeys.save(journey_state)

    if results:
        detail = hospital_summary_reply(
            results, language=language, awaiting_safe_stop_confirmation=True
        )
    elif current is None:
        detail = f"{no_location_reply(language)} {passenger_assistance_offer(language)}"
    else:
        detail = (
            f"{hospital_summary_reply([], language=language)} "
            f"{passenger_assistance_offer(language)}"
        )
    reply = f"{immediate} {detail}".strip()
    action = _medical_safety_action(
        journey_state,
        navigation_unlocked=False,
        requires_safe_stop_confirmation=True,
        hospitals=[r.model_dump() for r in results],
        search=_hospital_search_payload(results, error_code),
    )
    return FatigueChatResponse(
        reply=reply,
        source="scripted",
        intent=intent,
        language=language,
        action=action,
        journey=journey_state,
        journey_action="none",
        journey_route=None,
    )


def _medical_safety_repeat_instruction(
    language: str, journey_state: JourneyState
) -> FatigueChatResponse:
    """A repeated dizziness statement while the gate is closed. No new search,
    no navigation, no place lookup."""
    results = list(journey_state.medical_safety_hospitals)
    parts = [dizziness_safety_reply(language)]
    if results:
        parts.append(
            hospital_summary_reply(
                results, language=language, awaiting_safe_stop_confirmation=True
            )
        )
    else:
        parts.append(awaiting_safe_stop_reminder(language))
    action = _medical_safety_action(
        journey_state,
        navigation_unlocked=False,
        requires_safe_stop_confirmation=True,
        hospitals=[r.model_dump() for r in results],
        search=_hospital_search_payload(
            results,
            None if results else ("no_results" if journey_state.medical_safety_results_status == "available" else "location_unavailable"),
        ),
    )
    return FatigueChatResponse(
        reply=" ".join(part for part in parts if part).strip(),
        source="scripted",
        intent="MEDICAL_SAFETY",
        language=language,
        action=action,
        journey=journey_state,
        journey_action="none",
        journey_route=None,
    )


def _medical_safety_gate_response(
    language: str, journey_state: JourneyState, driver_text: str = "", history: list | None = None
) -> FatigueChatResponse:
    """Block unrelated conversational turns and place searches while the driver
    has not confirmed they are safely stopped."""
    reply = awaiting_safe_stop_reminder(language)
    if is_companionship_request(driver_text):
        # Company is welcome while they stop; it opens nothing and confirms nothing.
        reply = f"{supportive_opening(driver_text, history, language)} {reply}"
    action = _medical_safety_action(
        journey_state,
        navigation_unlocked=False,
        requires_safe_stop_confirmation=True,
        blocked_by_safety_gate=True,
        hospitals=[h.model_dump() for h in journey_state.medical_safety_hospitals],
    )
    return FatigueChatResponse(
        reply=reply,
        source="scripted",
        intent="MEDICAL_SAFETY",
        language=language,
        action=action,
        journey=journey_state,
        journey_action="none",
        journey_route=None,
    )


async def _medical_safety_confirm_safe_stop(
    req: FatigueChatRequest,
    intent: str,
    language: str,
    journey_state: JourneyState,
    current: Optional[tuple[float, float]],
) -> FatigueChatResponse:
    """Explicit safe-stop confirmation unlocks hospital route presentation.

    The original destination/route stay intact. After this response the route
    is a preview ready for the driver to select or decline; no hospital is
    forced as a destination, and a passenger/112 option is always offered.
    """
    state = journey_state
    state.safe_stop_confirmed = True
    state.medical_safety_state = next_medical_safety_state(
        state.medical_safety_state, "safe_stop_confirmed"
    )
    if state.medical_safety_state != "safely_stopped":
        # Tolerate a restored snapshot where the gate was already open.
        state.medical_safety_state = "safely_stopped"
    state.expected_response = "ordinary_conversation"

    results = list(state.medical_safety_hospitals)
    error_code: Optional[str] = None
    if not results:
        results, error_code = await _search_verified_hospitals_for_medical(current, language)
        if results:
            state.medical_safety_hospitals = list(results)
            state.medical_safety_results_status = "available"
        else:
            state.medical_safety_results_status = "unavailable"
    if results:
        state.medical_safety_state = next_medical_safety_state(
            state.medical_safety_state, "hospital_results"
        )

    route_response: Optional[RouteResponse] = None
    route_failed = False
    if results and current is not None:
        nearest = results[0]
        route_response = await journeys.preview_route_to(nearest, current)
        if route_response is not None:
            state.medical_safety_state = next_medical_safety_state(
                state.medical_safety_state, "route_ready"
            )
        else:
            route_failed = True
    journeys.save(state)

    if results:
        detail = hospital_summary_reply(
            results,
            language=language,
            route_distance_km=route_response.distance_km if route_response else None,
            route_duration_min=route_response.duration_min if route_response else None,
            route_failed=route_failed,
        )
    elif current is None:
        detail = f"{no_location_reply(language)} {passenger_assistance_offer(language)}"
    else:
        detail = (
            f"{hospital_summary_reply([], language=language)} "
            f"{passenger_assistance_offer(language)}"
        )
    reply = f"{safe_stop_acknowledgement(language)} {detail}".strip()
    unlocked = medical_safety_navigation_unlocked(state)
    action = _medical_safety_action(
        state,
        navigation_unlocked=unlocked,
        requires_safe_stop_confirmation=False,
        route_preview=route_response is not None,
        hospitals=[r.model_dump() for r in results],
        search=_hospital_search_payload(results, error_code),
    )
    return FatigueChatResponse(
        reply=reply,
        source="scripted",
        intent="MEDICAL_SAFETY",
        language=language,
        action=action,
        journey=state,
        journey_action="none",
        journey_route=route_response,
    )


def _resolve_hospital_choice(
    driver_text: str, state: JourneyState
) -> Optional[PlaceResult]:
    """Resolve an explicit selection against verified stored hospitals only."""
    hospitals = state.medical_safety_hospitals
    if not hospitals:
        return None
    context = {"results": [p.model_dump() for p in hospitals]}
    selection_cue = (
        is_hospital_navigation_request(driver_text)
        or is_pure_selection_reference(driver_text)
        or is_place_name_selection(driver_text, context)
    )
    if not selection_cue:
        return None
    t = driver_text.strip().lower()
    ordinal_words = {
        "first": 0, "1st": 0, "one": 0, "1": 0,
        "second": 1, "2nd": 1, "two": 1, "2": 1,
        "third": 2, "3rd": 2, "three": 2, "3": 2,
    }
    if re.search(r"\b(?:hospital|option|number|choice|place)\b", t):
        match = re.search(
            r"\b(?:1st|2nd|3rd|first|second|third|option\s*[123]|number\s*[123]|[123])\b",
            t,
        )
        if match:
            token = match.group(0)
            digit = re.search(r"[123]", token)
            index = int(digit.group(0)) - 1 if digit else ordinal_words.get(token, 0)
            if 0 <= index < len(hospitals):
                return hospitals[index]
    outcome = resolve_place_selection(driver_text, context)
    if outcome.status == "selected" and outcome.place is not None:
        return PlaceResult(**outcome.place)
    if is_hospital_navigation_request(driver_text):
        return hospitals[0]
    return None


def _journey_chat_response(
    result: JourneyUpdateResponse,
    req: FatigueChatRequest,
    intent: str,
    language: str,
) -> FatigueChatResponse:
    action = None
    if result.action and result.action != "none":
        action = {
            "type": "journey",
            "action": result.action,
            "error_code": result.error_code,
        }
    return FatigueChatResponse(
        reply=result.reply,
        source="scripted",
        intent=intent,
        language=language,
        action=action,
        journey=result.state,
        journey_action=result.action,
        journey_route=result.route_response,
    )

@app.get("/api/geocode", response_model=list[GeocodeResult])
async def geocode_location(
    q: str = Query(..., min_length=1),
    lat: float | None = Query(None, ge=-90, le=90),
    lon: float | None = Query(None, ge=-180, le=180),
) -> list[GeocodeResult]:
    near = (lat, lon) if lat is not None and lon is not None else None
    return await geocode_svc.geocode(q, near)


@app.get("/api/reverse-geocode", response_model=GeocodeResult)
async def reverse_geocode_location(
    lat: float = Query(ge=-90, le=90),
    lon: float = Query(ge=-180, le=180),
) -> GeocodeResult:
    return await geocode_svc.reverse_geocode(lat, lon)

# --------------------------------------------------------------------------
# Hazards
# --------------------------------------------------------------------------

@app.get("/api/hazards", response_model=list[Hazard])
async def list_hazards(
    lat: float = Query(ge=-90, le=90, description="Center latitude"),
    lon: float = Query(ge=-180, le=180, description="Center longitude"),
    radius_m: float = Query(5000, gt=0, le=100000),
    limit: int = Query(40, ge=1, le=500),
    community_only: bool = False,
) -> list[Hazard]:
    """Real hazards only: user-submitted reports + real dataset blackspots.
    The fabricated demo hazard layer is excluded from this production feed."""
    user = hazards_svc.all_hazards((lat, lon), radius_m, limit, include_demo=False)
    if community_only:
        return user
    dataset = risk_data.hazards_near((lat, lon), radius_m, limit)
    merged = user + dataset
    merged.sort(key=lambda h: h.distance_m if h.distance_m is not None else 1e9)
    return merged[:limit]


@app.post("/api/hazards", response_model=Hazard, status_code=201)
def create_hazard(hazard: HazardIn, request: Request) -> Hazard:
    return hazards_svc.create(hazard, civic_actor(request))


@app.post("/api/hazards/photos", response_model=Hazard, status_code=201)
def report_with_photos(request: Request, type: str = Form(), severity: str = Form(),
                       lat: float = Form(), lon: float = Form(), description: str = Form(""),
                       road_segment_id: str | None = Form(None),
                       photos: list[UploadFile] = File()):
    actor = civic_actor(request)
    if not 1 <= len(photos) <= 3:
        raise HTTPException(422, "Attach one to three photos")
    try:
        report = HazardIn(type=type, severity=severity, lat=lat, lon=lon,
                          description=description, road_segment_id=road_segment_id)
    except ValueError as exc:
        raise HTTPException(422, "Invalid hazard details") from exc
    return hazards_svc.civic.submit(report, actor, [road_photo(photo) for photo in photos])


@app.post("/api/hazards/{report_id}/evidence", response_model=Hazard)
def add_hazard_evidence(report_id: str, request: Request,
                        description: str = Form(""), lat: float = Form(),
                        lon: float = Form(), accuracy_m: float = Form(),
                        location_timestamp: float = Form(),
                        photos: list[UploadFile] = File(default=[])):
    actor = civic_actor(request)
    if len(photos) > 3:
        raise HTTPException(422, "Attach up to three photos")
    if not valid_fix(location_timestamp, accuracy_m):
        raise HTTPException(422, "Fresh, accurate GPS required")
    try:
        point = HazardIn(type="other", lat=lat, lon=lon)
    except ValueError as exc:
        raise HTTPException(422, "Invalid GPS coordinates") from exc
    return hazards_svc.civic.evidence(
        report_id, actor, description, [road_photo(photo) for photo in photos],
        (point.lat, point.lon), location_timestamp, accuracy_m)


@app.get("/api/hazards/photos/{photo_id}")
def view_road_photo(photo_id: str):
    return Response(hazards_svc.civic.photo(photo_id), media_type="image/jpeg",
                    headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})


def civic_actor(request: Request) -> str:
    _civic_write.check(request)
    return hazards_svc.civic.identity(request.headers.get("authorization", ""))


@app.post("/api/hazards/participant")
def enroll_reporter(request: Request):
    _civic_join.check(request)
    return JSONResponse({"token": hazards_svc.civic.enroll()}, headers={"Cache-Control": "no-store"})


@app.post("/api/hazards/{report_id}/vote", response_model=Hazard)
def vote_hazard(report_id: str, vote: HazardVote, request: Request):
    return hazards_svc.civic.vote(report_id, vote, civic_actor(request))


@app.post("/api/hazards/corridor", response_model=list[Hazard])
def corridor_hazards(req: SafetyScoreRequest, request: Request):
    _civic_read.check(request)
    return hazards_svc.corridor([list(point) for point in req.geometry])


@app.get("/api/civic/summary")
def civic_summary(request: Request):
    _civic_read.check(request)
    groups = {}
    for h in hazards_svc.user_hazards():
        if h.type not in {"pothole", "poor_road", "poor_lighting", "signal_failure", "flooding", "road_blockage"}:
            continue
        cell = (round(h.lat, 2), round(h.lon, 2), h.type)
        group = groups.setdefault(cell, {"lat": cell[0], "lon": cell[1], "category": h.type,
                                         "active": 0, "corroborated": 0})
        group["active"] += 1
        group["corroborated"] += int(h.status == "corroborated")
    return {"source": "community", "grid_degrees": 0.01, "cells": list(groups.values())}


# --------------------------------------------------------------------------
# Hospitals
# --------------------------------------------------------------------------

@app.get("/api/hospitals", response_model=list[Hospital])
async def hospitals(
    lat: float = Query(ge=-90, le=90),
    lon: float = Query(ge=-180, le=180),
    limit: int | None = None,
) -> list[Hospital]:
    return await hospitals_svc.hospitals_near((lat, lon), limit)


# --------------------------------------------------------------------------
# Assistant live place search (SerpApi + optional Geoapify context)
# --------------------------------------------------------------------------

@app.post("/api/assistant/search", response_model=AssistantSearchResponse)
async def assistant_search(req: PlaceSearchRequest) -> AssistantSearchResponse:
    """One live place search for a driver request. Not used by navigation."""
    return await run_assistant_search(req)


# --------------------------------------------------------------------------
# Fatigue / Sleep Drive
# --------------------------------------------------------------------------

@app.post("/api/fatigue/session", response_model=FatigueState)
async def create_fatigue_session(req: FatigueSessionCreate) -> FatigueState:
    session = fatigue.create_session(
        req.driver_name, req.mode, req.thresholds, language=req.language or None
    )
    return fatigue.snapshot(session)


@app.post("/api/fatigue/event", response_model=FatigueState)
async def fatigue_event(event: FatigueEvent) -> FatigueState:
    state = fatigue.handle_event(event)
    if state is None:
        raise HTTPException(404, "Unknown fatigue session")
    return state


@app.get("/api/fatigue/state/{session_id}", response_model=FatigueState)
async def fatigue_state(session_id: str) -> FatigueState:
    session = fatigue.get(session_id)
    if session is None:
        raise HTTPException(404, "Unknown fatigue session")
    return fatigue.snapshot(session)


@app.get("/api/fatigue/session/{session_id}/events")
async def fatigue_events(session_id: str) -> dict:
    session = fatigue.get(session_id)
    if session is None:
        raise HTTPException(404, "Unknown fatigue session")
    return {
        "session_id": session_id,
        "events": [e.model_dump() for e in session.events],
    }


@app.post("/api/fatigue/chat", response_model=FatigueChatResponse)
async def fatigue_chat(req: FatigueChatRequest) -> FatigueChatResponse:
    """Bidirectional conversational turn.

    The driver may speak first (driver_text + driver_initiated intent) or the
    orchestrator may be issuing a proactive prompt (question) or reacting to
    a reply. The LLM (Groq) decides WHAT to say; the fatigue engine decides
    driver STATE; deterministic rules here decide whether any ACTION is
    permitted (never the LLM alone).
    """
    session = fatigue.get(req.session_id) if req.session_id else None
    # The driver's explicit selection (from the UI / manager) wins over the
    # session's stored value — this is how a mid-session language switch
    # from the client is honoured without restarting the session. "auto" is
    # NOT a real language: it means "use the session's current language"
    # (which the engine updates on genuine detected switches), so it must
    # never reach the LLM as a literal "auto" — that made Groq answer in a
    # language the driver never chose.
    language = (
        req.language
        if req.language and req.language != "auto"
        else (session.language if session else None) or "en-IN"
    )
    driver_text = (req.driver_text or "").strip()

    # ----------------------------------------------------------- intent
    # Deterministic safety rules first; Groq refines; safety-critical intents
    # (EMERGENCY / FATIGUE_DISCLOSURE) always win. A check-in reply is still
    # classified for explicit fatigue / emergency / place / destination
    # statements — otherwise "I'm starting to feel tired" after a prompt was
    # treated as a generic RESPONSE and never got break advice.
    if req.intent == "question":
        intent = "PROACTIVE_CHECKIN"
    elif req.intent == "reply":
        if not driver_text:
            intent = "RESPONSE"
        else:
            deterministic = classify_intent(driver_text)
            if deterministic != "GENERAL_CONVERSATION":
                intent = deterministic
            else:
                model_intent = await groq_service.classify_intent(driver_text, language)
                merged = merge_intent(model_intent, driver_text)
                intent = "RESPONSE" if merged == "GENERAL_CONVERSATION" else merged
    elif driver_text:
        deterministic = classify_intent(driver_text)
        if deterministic != "GENERAL_CONVERSATION":
            intent = deterministic
        else:
            model_intent = await groq_service.classify_intent(driver_text, language)
            intent = merge_intent(model_intent, driver_text)
    else:
        intent = "GENERAL_CONVERSATION"

    # "Start navigation to the second one" picks from the list just read out.
    if intent == "START_NAVIGATION" and req.journey and req.journey.search_context:
        picked = resolve_place_selection(driver_text, {"results": [p.model_dump() for p in req.journey.search_context]})
        if picked.status == "selected":
            intent = "PLACE_SELECTION"

    # -------------------------------------------------- language switching
    # Natural switching mid-session — never restarts the session.
    new_language = None
    # The app decides this itself and says so in req.language; that choice stands.
    if intent == "LANGUAGE_SWITCH" and driver_text and req.language in (None, "", "auto"):
        new_language = target_language_for(driver_text)
    if new_language and session:
        if new_language != session.language:
            old = session.language
            session.language = new_language
            fatigue.handle_event(
                FatigueEvent(
                    session_id=session.session_id,
                    event_type="language_changed",
                    language=new_language,
                    transcript=driver_text,
                )
            )
            language = new_language
            print(f"[chat] language switched {old} -> {new_language}", flush=True)
    elif session and language != session.language:
        session.language = language
        fatigue.handle_event(
            FatigueEvent(
                session_id=session.session_id,
                event_type="language_changed",
                language=language,
            )
        )

    # --------------------------------------------------------- event log
    if session and driver_text:
        fatigue.handle_event(
            FatigueEvent(
                session_id=session.session_id,
                event_type="intent_detected",
                intent=intent,
                transcript=driver_text,
                language=language,
            )
        )
        if req.intent in ("driver_initiated", "freeform") or (req.intent == "reply" and not session.last_question):
            fatigue.handle_event(
                FatigueEvent(
                    session_id=session.session_id,
                    event_type="driver_initiated",
                    transcript=driver_text,
                    language=language,
                )
            )

    # ------------------------------------------------------- driver state
    driver_state = None
    if session:
        snap = fatigue.snapshot(session)
        driver_state = {
            "state": snap.state,
            "fatigue_risk": snap.fatigue_risk,
            "engagement": snap.engagement,
            "confidence": snap.confidence,
            "recent_delayed_responses": snap.recent_delayed_responses,
            "silence_detected": snap.silence_detected,
            "baseline_latency_ms": snap.baseline_latency_ms,
        }

    # ------------------------------------------------------------- reply
    # ------------------------------------------- temporary stops / resumption
    # Handled before the LLM/place-search path so a selection never triggers a
    # new search and a resume never mutates the temporary block.
    journey_state: Optional[JourneyState] = None
    journey_action: Optional[str] = None
    journey_route: Optional[RouteResponse] = None
    arrival_notice = ""
    current = _current_position(req)

    if req.session_id:
        journey_state = _journey_for_request(req)
        if journey_state is not None and not _has_original_state(journey_state):
            captured = _capture_original_from_context(req)
            if captured is not None:
                journey_state = journeys.capture_original(journey_state, *captured)
        if journey_state is not None and current is not None and _is_live_position(req):
            newly_arrived, notice = journeys.check_arrival(journey_state, current)
            if newly_arrived:
                journeys.save(journey_state)
                arrival_notice = notice
                journey_action = "arrival"

        # Safety hand-offs interrupt ordinary journey/place processing.
        if driver_text and intent == "EMERGENCY":
            if journey_state is not None:
                journey_state.medical_safety_state = next_medical_safety_state(
                    journey_state.medical_safety_state, "emergency"
                )
                journeys.save(journey_state)
            return _emergency_chat_response(req, intent, language, journey_state)
        if (
            driver_text
            and journey_state is not None
            and journey_state.medical_safety_state == "awaiting_safe_stop_confirmation"
            and not journey_state.safe_stop_confirmed
        ):
            if is_safe_stop_confirmation(driver_text):
                return await _medical_safety_confirm_safe_stop(
                    req, intent, language, journey_state, current
                )
            if intent == "MEDICAL_SAFETY" or is_medical_safety(driver_text):
                return _medical_safety_repeat_instruction(language, journey_state)
            # Unrelated conversation, place search or navigation cannot bypass the gate.
            return _medical_safety_gate_response(language, journey_state, driver_text, req.messages)
        if driver_text and intent == "MEDICAL_SAFETY":
            return await _medical_safety_chat(
                req, intent, language, driver_text, journey_state, current
            )
        # Only after explicit safe-stop confirmation may the driver choose one of
        # the verified hospitals as an actual temporary destination.
        if (
            driver_text
            and journey_state is not None
            and journey_state.safe_stop_confirmed
            and journey_state.medical_safety_hospitals
        ):
            chosen = _resolve_hospital_choice(driver_text, journey_state)
            if chosen is not None:
                result = await journeys.select_place(journey_state, chosen, current)
                journeys.save(result.state)
                if result.action == "select_place":
                    reply = f"{result.reply} {passenger_assistance_offer(language)}".strip()
                    return FatigueChatResponse(
                        reply=reply,
                        source="scripted",
                        intent="MEDICAL_SAFETY",
                        language=language,
                        action=_medical_safety_action(
                            result.state,
                            navigation_unlocked=True,
                            requires_safe_stop_confirmation=False,
                            navigation_started=True,
                            selected_hospital=chosen.model_dump(),
                            hospitals=[
                                h.model_dump()
                                for h in journey_state.medical_safety_hospitals
                            ],
                        ),
                        journey=result.state,
                        journey_action=result.action,
                        journey_route=result.route_response,
                    )
                return _journey_chat_response(result, req, "MEDICAL_SAFETY", language)

        if driver_text and journey_state is not None:
            pending_stop = journey_state.pending_stop_candidate
            if pending_stop is not None:
                lowered_reply = driver_text.lower()
                if is_negative(driver_text):
                    result = journeys.cancel_pending_change(journey_state)
                    journeys.save(result.state)
                    return _journey_chat_response(result, req, intent, language)
                if any(w in lowered_reply for w in ("replace", "permanent", "original", "change destination")):
                    journey_state.pending_stop_candidate = None
                    journey_state.pending_permanent_change = short_place_name(pending_stop.title or "")
                    result = await journeys.confirm_permanent_change(journey_state, current)
                    journeys.save(result.state)
                    return _journey_chat_response(result, req, intent, language)
                if any(w in lowered_reply for w in ("stop", "temporary", "temp", "detour", "on the way")) or is_affirmative(driver_text):
                    journey_state.pending_stop_candidate = None
                    if not journey_state.search_context:
                        journey_state = journeys.apply_search(journey_state, [pending_stop], pending_stop.title or "")
                    result = await journeys.select(journey_state, pending_stop.title or driver_text, current)
                    journeys.save(result.state)
                    return _journey_chat_response(result, req, intent, language)
            pending = journey_state.pending_permanent_change
            if pending and is_affirmative(driver_text):
                result = await journeys.confirm_permanent_change(journey_state, current)
                journeys.save(result.state)
                return _journey_chat_response(result, req, intent, language)
            if pending and is_negative(driver_text):
                result = journeys.cancel_pending_change(journey_state)
                journeys.save(result.state)
                return _journey_chat_response(result, req, intent, language)
            if intent == "CANCEL_STOP" or is_cancel_stop(driver_text):
                result = await journeys.cancel_temp(journey_state, current)
                journeys.save(result.state)
                return _journey_chat_response(result, req, intent, language)
            is_resume = intent == "RESUME_JOURNEY" or is_resume_journey(driver_text)
            is_change = intent == "DESTINATION_CHANGE"
            named_dest = extract_named_destination(driver_text)
            place_context = {
                "results": [place.model_dump() for place in journey_state.search_context]
            }
            direct_name_selection = bool(journey_state.search_context) and is_place_name_selection(
                driver_text, place_context
            )
            is_selection = intent == "PLACE_SELECTION" or bool(named_dest) or direct_name_selection
            if is_resume:
                result = await journeys.resume(journey_state, current)
                journeys.save(result.state)
                return _journey_chat_response(result, req, intent, language)
            if is_change:
                if is_affirmative(driver_text) and journey_state.pending_permanent_change:
                    result = await journeys.confirm_permanent_change(journey_state, current)
                else:
                    result = journeys.prepare_permanent_change(journey_state, driver_text)
                journeys.save(result.state)
                return _journey_chat_response(result, req, intent, language)
            if is_selection:
                matched_in_context = False
                if journey_state.search_context:
                    ctx_outcome = resolve_place_selection(
                        driver_text,
                        {"results": [p.model_dump() for p in journey_state.search_context]},
                    )
                    matched_in_context = ctx_outcome.status in (
                        "selected",
                        "ambiguous",
                        "incomplete_coordinates",
                    )
                should_verify_named = (
                    bool(named_dest)
                    and not matched_in_context
                    and not is_pure_selection_reference(driver_text)
                    and (
                        is_stop_detour_request(driver_text)
                        or not journey_state.search_context
                        or len(named_dest.split()) >= 2
                    )
                )
                if should_verify_named:
                    ctx = req.road_context or {}
                    try:
                        verified = await run_assistant_search(
                            PlaceSearchRequest(
                                query=named_dest,
                                language=language,
                                lat=req.lat if req.lat is not None else ctx.get("lat"),
                                lon=req.lon if req.lon is not None else ctx.get("lon"),
                                location_hint=req.location_hint or ctx.get("location_hint"),
                                route_start=req.route_start or ctx.get("route_start"),
                                route_end=req.route_end or ctx.get("route_end"),
                                route_geometry=req.route_geometry or ctx.get("route_geometry") or [],
                                destination=req.destination
                                or ctx.get("destination")
                                or ctx.get("destination_name")
                                or ctx.get("route_end_label"),
                                gps_status=req.gps_status or ctx.get("gps_status"),
                                location_accuracy_m=req.location_accuracy_m,
                                location_timestamp=req.location_timestamp,
                                exact_place=True,
                            )
                        )
                    except Exception:
                        verified = None
                    if verified is None or not verified.results:
                        journeys.save(journey_state)
                        return FatigueChatResponse(
                            reply=f"I couldn't find {named_dest}. Please check the name or try another place.",
                            source="scripted",
                            intent=intent,
                            language=language,
                            journey=journey_state,
                            journey_action="none",
                        )
                    journey_state = journeys.apply_search(journey_state, verified.results, named_dest)
                    v_outcome = resolve_place_selection(
                        named_dest,
                        {"results": [p.model_dump() for p in verified.results]},
                    )
                    if v_outcome.status == "ambiguous" or (v_outcome.status != "selected" and len(verified.results) > 1):
                        journeys.save(journey_state)
                        names = ", ".join(short_place_name(r.title) for r in verified.results[:3] if r.title)
                        return FatigueChatResponse(
                            reply=v_outcome.reply or f"I found a few matches: {names}. Which one would you like?",
                            source="scripted",
                            intent=intent,
                            language=language,
                            journey=journey_state,
                            journey_action="none",
                        )
                    if v_outcome.status == "selected" and v_outcome.place is not None:
                        if is_stop_detour_request(driver_text) or not _has_original_state(journey_state):
                            result = await journeys.select(journey_state, named_dest, current)
                            journeys.save(result.state)
                            return _journey_chat_response(result, req, intent, language)
                        # Ambiguous "Take me to <place>" while an original destination is active:
                        # ask whether it's a temporary stop or permanent destination change.
                        candidate = PlaceResult(**v_outcome.place)
                        journey_state.pending_stop_candidate = candidate
                        journey_state.expected_response = "destination_confirmation"
                        journeys.save(journey_state)
                        return FatigueChatResponse(
                            reply=(
                                f"I found {short_place_name(candidate.title or named_dest)}. "
                                "Add it as a temporary stop, or replace your destination?"
                            ),
                            source="scripted",
                            intent=intent,
                            language=language,
                            journey=journey_state,
                            journey_action="none",
                        )
                result = await journeys.select(journey_state, driver_text, current)
                journeys.save(result.state)
                return _journey_chat_response(result, req, intent, language)

    # Safety hand-offs also work without a journey session.
    if driver_text and intent == "EMERGENCY":
        return _emergency_chat_response(req, intent, language, journey_state)
    if driver_text and intent == "MEDICAL_SAFETY":
        return await _medical_safety_chat(
            req, intent, language, driver_text, journey_state, current
        )

    # Starting, previewing or simulating a journey happens on the phone.
    if driver_text and intent in JOURNEY_COMMANDS:
        return FatigueChatResponse(
            reply=journey_reply(intent, language), source="scripted", intent=intent, language=language,
            action=command_action(intent, driver_text), journey=journey_state,
        )

    history = req.messages[-12:] or []
    action: dict | None = None

    # Scripted fallbacks per intent (human, concise — never a robot).
    scripted = _scripted_for(intent, session, driver_text)
    severity = fatigue_severity(driver_text) if driver_text else None

    if req.intent == "question":
        reply = await groq_service.generate_response(
            history, driver_state, req.road_context, language, "PROACTIVE_CHECKIN", req.companion
        )
        source: str = "groq" if reply else "scripted"
        reply = reply or scripted
    elif driver_text:
        if intent == "FATIGUE_DISCLOSURE":
            # Safety-critical wording is deterministic so the instruction to
            # take a break / pull over and stop is never softened by an LLM.
            reply = _fatigue_reply(severity or "tired")
            if re.search(r"\b(talk|chat|keep me company|stay with me|with me)\b", driver_text.lower()):
                reply = f"I'm here with you. {reply}"
            source = "scripted"
        elif intent == "DESTINATION_QUERY":
            reply = _destination_reply(req)
            source = "scripted"
        elif intent == "PLACE_SEARCH":
            # Live place results ARE the reply — no LLM round-trip needed,
            # and a search failure still gets a place-specific message.
            reply = ""
            source = "scripted"
        elif intent == "COMPANIONSHIP" or (
            intent == "GENERAL_CONVERSATION" and is_companionship_request(driver_text)
        ):
            # Engaging companionship: LLM first, deterministic facts/stories
            # when unavailable. Recent unresolved drowsiness always wins.
            if recent_unresolved_fatigue(history):
                reply = supportive_reply(driver_text, history, language)
                source = "scripted"
            else:
                reply = await groq_service.generate_response(
                    history, driver_state, req.road_context, language, "COMPANIONSHIP", req.companion
                )
                source = "groq" if reply else "scripted"
                reply = reply or companionship_fallback(driver_text, history, language)
        else:
            reply = await groq_service.generate_response(
                history, driver_state, req.road_context, language, intent, req.companion
            )
            source = "groq" if reply else "scripted"
            reply = reply or scripted
        # Never let ordinary chat override an earlier unresolved drowsiness.
        if intent == "GENERAL_CONVERSATION" and recent_unresolved_fatigue(history):
            reply = supportive_reply(driver_text, history, language)
            source = "scripted"
    else:
        reply, source = None, "scripted"
        reply = "I'm here when you need me."

    # The LLM PROPOSES an action; the app decides. Never executed here.
    action = _action_for(intent, driver_text) if driver_text else None

    # ------------------------------------------------ live place search
    # Only when the driver actually asked to find a place (or disclosed
    # tiredness / asked for a break — then we look for rest stops). Navigation,
    # safety and casual turns never call SerpApi. Safety intent (EMERGENCY /
    # FATIGUE_DISCLOSURE) is preserved — the search enriches the reply, it
    # never replaces the safety decision. Severe fatigue skips the network
    # lookup so the pull-over warning is spoken immediately.
    explicit_place = bool(driver_text) and (
        intent == "PLACE_SEARCH" or is_place_search(driver_text)
    )
    fatigue_rest_lookup = (
        intent == "FATIGUE_DISCLOSURE" and severity != "severe"
    )
    severe_fatigue = intent == "FATIGUE_DISCLOSURE" and severity == "severe"
    place_request = (
        bool(driver_text)
        and intent not in ("EMERGENCY", "MEDICAL_SAFETY", "DESTINATION_QUERY", "COMPANIONSHIP")
        and not severe_fatigue
        and (explicit_place or fatigue_rest_lookup)
    )
    if place_request:
        try:
            ctx = req.road_context or {}
            search_query = (
                place_query_text(driver_text)
                if fatigue_rest_lookup
                else driver_text
            )
            search = await run_assistant_search(
                PlaceSearchRequest(
                    query=search_query,
                    language=language,
                    lat=req.lat if req.lat is not None else ctx.get("lat"),
                    lon=req.lon if req.lon is not None else ctx.get("lon"),
                    location_hint=req.location_hint or ctx.get("location_hint"),
                    route_start=req.route_start or ctx.get("route_start"),
                    route_end=req.route_end or ctx.get("route_end"),
                    route_geometry=req.route_geometry or ctx.get("route_geometry") or [],
                    destination=req.destination
                    or ctx.get("destination")
                    or ctx.get("destination_name")
                    or ctx.get("route_end_label"),
                    gps_status=req.gps_status or ctx.get("gps_status"),
                    location_accuracy_m=req.location_accuracy_m,
                    location_timestamp=req.location_timestamp,
                )
            )
            if journey_state is not None and search.results:
                # Keep the latest real results as selection context. A failed
                # search leaves the previous context untouched.
                journey_state = journeys.apply_search(
                    journey_state, search.results, search.query
                )
                journeys.save(journey_state)
            if search.recommendation:
                if intent == "FATIGUE_DISCLOSURE":
                    reply = f"{reply} {search.recommendation}".strip()
                    action = {
                        "type": "place_search",
                        "search": search.model_dump(),
                        "fatigue_severity": severity or "tired",
                    }
                else:
                    reply = search.recommendation
                    source = "groq" if source == "groq" else "scripted"
                    action = {"type": "place_search", "search": search.model_dump()}
            elif not reply:
                reply = scripted
        except Exception as exc:  # noqa: BLE001 — search failure must not break chat
            Log.warn("chat", f"place search failed ({type(exc).__name__})")
            if intent == "FATIGUE_DISCLOSURE" and not explicit_place:
                reply = f"{reply} I couldn't check live rest stops right now, so please look for a safe place to stop."
            elif explicit_place:
                reply = (
                    "I couldn't complete the live place search right now. "
                    "Please try again in a moment."
                )
                source = "scripted"
                action = {
                    "type": "place_search",
                    "search": {"error_code": "place_search_failed"},
                }

    if driver_text and is_location_identification_request(driver_text) and intent not in (
        "EMERGENCY",
        "FATIGUE_DISCLOSURE",
    ):
        if current is None:
            reply = (
                "ताज़ा GPS लोकेशन नहीं मिली। कृपया जगह का नाम या क्षेत्र बताएं।"
                if language.startswith("hi")
                else "I don't have your location to identify this place. Tell me its name or area."
            )
        else:
            try:
                location = await geocode_svc.reverse_geocode(*current)
            except Exception as exc:
                Log.warn("assist", f"reverse geocode failed ({type(exc).__name__})")
                location = None
            address = location.formattedAddress if location else ""
            name = location.name if location else ""
            if address and not re.fullmatch(r"-?\d+(?:\.\d+)?,\s*-?\d+(?:\.\d+)?", name):
                reply = (
                    f"आप {address} के पास हैं। GPS से सटीक जगह की पुष्टि नहीं हो सकी।"
                    if language.startswith("hi")
                    else f"You're near {address}. GPS alone can't confirm the exact place or business."
                )
            else:
                reply = (
                    "GPS से इस जगह की पहचान की पुष्टि नहीं हो सकी।"
                    if language.startswith("hi")
                    else "I couldn't identify the exact place from GPS alone."
                )
            if not _is_live_position(req):
                reply = (
                    f"आपकी पिछली लोकेशन के हिसाब से: {reply}"
                    if language.startswith("hi")
                    else f"Going by your last known location: {reply}"
                )
            if req.location_accuracy_m is not None:
                accuracy = round(req.location_accuracy_m)
                reply += (
                    f" GPS सटीकता लगभग {accuracy} मीटर है।"
                    if language.startswith("hi")
                    else f" GPS reports about {accuracy} m accuracy."
                )
        source = "scripted"
        action = {"type": "location_identification"}

    if session and driver_text:
        fatigue.handle_event(
            FatigueEvent(
                session_id=session.session_id,
                event_type="ai_response_generated",
                transcript=reply,
                language=language,
            )
        )

    if journey_state is not None and arrival_notice and journey_action == "arrival":
        reply = f"{arrival_notice} {reply}".strip()

    return FatigueChatResponse(
        reply=reply, source=source, intent=intent, language=language, action=action,
        journey=journey_state, journey_action=journey_action, journey_route=journey_route,
    )


@app.post("/api/journey/arrival", response_model=JourneyUpdateResponse)
async def journey_arrival(req: ArrivalRequest) -> JourneyUpdateResponse:
    """Poll/notify arrival at the temporary stop using live coordinates."""
    state = journeys.get(req.session_id)
    if state is None:
        state = journeys.create(req.session_id)
    current = (req.lat, req.lon)
    newly_arrived, reply = journeys.check_arrival(state, current)
    if newly_arrived:
        state = journeys.save(state)
    elif state.temporary_destination is not None and state.stop_status == "arrived":
        reply = (
            f"You're already at {short_place_name(state.temporary_destination.title)}. "
            f"Ready to continue to your original destination?"
        )
    else:
        reply = ""
    return JourneyUpdateResponse(
        reply=reply,
        state=state,
        action="arrival" if newly_arrived else "none",
        route=state.active_route,
        arrived=newly_arrived,
        original_destination_preserved=_has_original_state(state),
    )


@app.post("/api/journey/resume", response_model=JourneyUpdateResponse)
async def journey_resume(req: JourneyResumeRequest) -> JourneyUpdateResponse:
    """Explicit resume used by the Dashboard banner (the voice path lives in
    /api/fatigue/chat). Always recalculates from the supplied GPS position."""
    state = journeys.get(req.session_id)
    if state is None:
        state = journeys.create(req.session_id)
    if (
        state.medical_safety_state == "awaiting_safe_stop_confirmation"
        and not state.safe_stop_confirmed
    ):
        return JourneyUpdateResponse(
            reply=awaiting_safe_stop_reminder("en-IN"),
            state=state,
            action="none",
            route=state.active_route,
            error_code="safe_stop_confirmation_required",
            original_destination_preserved=_has_original_state(state),
        )
    result = await journeys.resume(state, (req.lat, req.lon))
    journeys.save(result.state)
    return result


@app.get("/api/journey/{session_id}", response_model=JourneyState)
async def get_journey(session_id: str) -> JourneyState:
    state = journeys.get(session_id)
    if state is None:
        raise HTTPException(status_code=404, detail="Journey not found")
    return state


def _fatigue_reply(severity: str) -> str:
    if severity == "severe":
        return (
            "You sound very sleepy or unable to concentrate. Please pull over "
            "at the nearest safe place as soon as you can and stop driving. "
            "Do not keep driving — take a break and rest. Do not rely on coffee, "
            "water, music or conversation to stay awake. If you still feel unwell "
            "or it gets worse, call 112."
        )
    if severity == "significant":
        return (
            "You sound quite drowsy. Continuing to drive can be dangerous, "
            "so please find a safe place to pull over and rest. Do not rely on "
            "coffee, water, music or conversation to keep driving."
        )
    return (
        "Thanks for telling me. Please plan a break soon and pull over "
        "somewhere safe. Take a proper break and rest before you drive on. "
        "Once you are parked, have some water and check whether you have eaten "
        "or had enough to drink. If your vehicle is obstructing traffic when "
        "stopped, switch on your hazard warning lights. If you still feel "
        "unwell or need help, ask for assistance."
    )


def _destination_reply(req: FatigueChatRequest) -> str:
    """Answer remaining distance/ETA strictly from attached route context."""
    ctx = req.road_context or {}
    destination = (
        ctx.get("destination")
        or ctx.get("destination_name")
        or ctx.get("route_end_label")
        or ""
    )
    try:
        remaining_km = (
            float(ctx["remaining_km"]) if ctx.get("remaining_km") is not None else None
        )
    except (TypeError, ValueError):
        remaining_km = None
    try:
        remaining_min = (
            float(ctx["remaining_min"]) if ctx.get("remaining_min") is not None else None
        )
    except (TypeError, ValueError):
        remaining_min = None

    # Derive remaining distance from route geometry + live position when the
    # client only supplied the base route and current coordinates.
    if remaining_km is None:
        geometry = ctx.get("route_geometry") or []
        lat = req.lat if req.lat is not None else ctx.get("lat")
        lon = req.lon if req.lon is not None else ctx.get("lon")
        if geometry and lat is not None and lon is not None:
            try:
                pts = [(float(p[0]), float(p[1])) for p in geometry if len(p) >= 2]
                if len(pts) >= 2:
                    cur = (float(lat), float(lon))
                    nearest = min(range(len(pts)), key=lambda i: haversine_km(cur, pts[i]))
                    remaining_km = sum(
                        haversine_km(a, b) for a, b in zip(pts[nearest:], pts[nearest + 1 :])
                    )
                    route_end = ctx.get("route_end")
                    if route_end and len(route_end) >= 2:
                        remaining_km += haversine_km(
                            pts[-1], (float(route_end[0]), float(route_end[1]))
                        )
                    total = float(ctx.get("distance_km") or 0)
                    total_min = float(ctx.get("duration_min") or 0)
                    if remaining_min is None and total > 0 and total_min > 0:
                        remaining_min = total_min * (remaining_km / total)
            except (TypeError, ValueError, IndexError):
                remaining_km = None

    if remaining_km is None:
        if ctx.get("distance_km") is not None and ctx.get("progress") is not None:
            try:
                total = float(ctx["distance_km"])
                progress = max(0.0, min(1.0, float(ctx["progress"])))
                remaining_km = max(0.0, total * (1.0 - progress))
                if remaining_min is None and ctx.get("duration_min") is not None:
                    remaining_min = max(0.0, float(ctx["duration_min"]) * (1.0 - progress))
            except (TypeError, ValueError):
                remaining_km = None

    if remaining_km is None:
        return (
            "I don't have an active route with a destination yet, so I can't "
            "tell how far you are from your destination."
        )
    remaining_km = max(0.0, remaining_km)
    if remaining_km <= 0.05:
        return f"You're at your destination{(' — ' + str(destination)) if destination else ''}."
    dest_part = f" from {destination}" if destination else " from your destination"
    if remaining_km < 1:
        dist_part = f"about {int(round(remaining_km * 1000 / 50) * 50)} metres"
    else:
        dist_part = f"about {remaining_km:.1f} km"
    reply = f"You're {dist_part}{dest_part}"
    if remaining_min is not None and remaining_min > 0:
        mins = max(1, int(round(remaining_min)))
        reply += f", roughly {mins} minute{'s' if mins != 1 else ''} away by road"
    return reply + "."


def _scripted_for(intent: str, session, driver_text: str) -> str:
    if not session:
        return "How's the drive going?"
    if intent == "PROACTIVE_CHECKIN":
        return fatigue.next_prompt(session)
    if intent == "EMERGENCY":
        return "Please stop safely if you can. I understand. Activating emergency assistance."
    if intent == "MEDICAL_SAFETY":
        return medical_safety_base_reply("en-IN")
    if intent == "COMPANIONSHIP":
        return companionship_fallback(driver_text, [], "en-IN")
    if intent == "FATIGUE_DISCLOSURE":
        return _fatigue_reply(fatigue_severity(driver_text) or "tired")
    if intent == "DESTINATION_QUERY":
        return "I don't have an active route with a destination yet, so I can't tell how far you are from your destination."
    if intent == "ROUTE_REQUEST":
        return "Sure — I'm checking safer alternatives now."
    if intent == "SAFETY_QUERY":
        return "I can check the road ahead and compare the risk along your route."
    if intent == "MUSIC_REQUEST":
        return "Happy to play something. Want me to put on some music?"
    if intent == "LANGUAGE_SWITCH":
        return "Sure — I'll switch."
    if intent == "PLACE_SEARCH":
        return "I couldn't check live places right now. Please try again in a moment."
    if intent == "RESPONSE":
        return "Good to hear. I'll keep an eye on things."
    if re.search(r"\b(talk|chat|keep me company|stay with me|conversation)\b", driver_text.lower()):
        return "I'm here with you. What would you like to talk about?"
    return "I'm here with you. If you'd like, we can talk, check the road ahead, or find a place to stop."


def _action_for(intent: str, driver_text: str = "") -> dict | None:
    """Map a classified intent onto a permitted action proposal. The app
    (frontend policy layer) decides whether/how to execute it."""
    if intent == "EMERGENCY":
        return {"type": "emergency"}
    if intent == "MEDICAL_SAFETY":
        return {"type": "medical_safety", "severity": "dizzy"}
    if intent == "FATIGUE_DISCLOSURE":
        return {
            "type": "fatigue_check",
            "severity": fatigue_severity(driver_text) or "tired",
        }
    if intent == "ROUTE_REQUEST":
        return {"type": "route_request"}
    if intent == "SAFETY_QUERY":
        return {"type": "safety_info"}
    if intent == "DESTINATION_QUERY":
        return {"type": "destination_info"}
    if intent == "MUSIC_REQUEST":
        return {"type": "music_request"}  # frontend runs the consent flow
    return None


_TRANSLATE_WAIT_S = 2.5


async def _understood(audio: bytes, heard: dict) -> str | None:
    """The driver may speak any language. The app's safety words are in English
    and Hindi, so anything else is passed on in English."""
    if (heard.get("language_code") or "en")[:2].lower() in ("en", "hi") or not heard.get("transcript"):
        return heard.get("transcript")
    try:
        english = await asyncio.wait_for(sarvam_service.transcribe(audio, mode="translate"), _TRANSLATE_WAIT_S)
    except asyncio.TimeoutError:
        english = None
    return (english or {}).get("transcript") or heard["transcript"]


@app.post("/api/fatigue/audio/transcribe", response_model=TranscribeResponse)
async def fatigue_transcribe(
    file: UploadFile = File(...),
    language_hint: str = Form("auto"),
) -> TranscribeResponse:
    """Sarvam Saaras v3 STT. Any failure returns source="browser" with a
    sanitized error_code/http_status so the frontend can diagnose or fall back
    to browser STT — and NEVER raises fatigue risk."""
    audio = await file.read()
    if not audio:
        return TranscribeResponse(
            error="Empty audio payload",
            error_code="invalid_audio",
            fallback_reason="INVALID_AUDIO",
        )
    result = await sarvam_service.transcribe(audio, language_hint=language_hint)
    if not result:
        err = getattr(sarvam_service, "last_stt_error", None) or {}
        code = err.get("error_code") or "provider_error"
        http_status = err.get("http_status")
        message = err.get("message") or "Sarvam STT unavailable — falling back to browser speech recognition"
        return TranscribeResponse(
            transcript=None,
            language_code=language_hint if language_hint and language_hint != "auto" else "auto",
            source="browser",
            provider="browser",
            fallback=True,
            fallback_reason=f"SARVAM_{code.upper()}",
            error=message,
            error_code=code,
            http_status=http_status,
        )
    return TranscribeResponse(
        transcript=await _understood(audio, result),
        language_code=result.get("language_code") or (language_hint if language_hint and language_hint != "auto" else "auto"),
        source="sarvam",
        provider="sarvam",
        fallback=False,
    )


# Checked by listening back: ElevenLabs is clear in these and garbles Tamil and Telugu.
_ELEVENLABS_LANGUAGES = ("en", "hi", "mr")
# The app gives up after 12 s, so both voices have to get their turn before that.
_VOICE_WAIT_S = 5.5
# Directions repeat; saying them again should not cost credits.
_spoken: OrderedDict[tuple[str, str], dict] = OrderedDict()


_ENGLISH_WORDS = re.compile(
    r"\b(?:the|to|on|onto|at|in|is|are|and|of|for|you|your|i|i'm|i’m|it|turn|stop|left|right|have|arrived|metres?|okay|yes|no)\b", re.I)


async def _in_language(text: str, language: str) -> str | None:
    """Most of the app's lines are written in English only. Put those in the
    language the driver chose; None when that was needed but failed."""
    if language.lower().startswith("en"):
        return text
    if any(ord(c) >= 0x900 and c.isalpha() for c in text) and not _ENGLISH_WORDS.search(text):
        return text
    try:
        return await asyncio.wait_for(sarvam_service.translate(text, language), _TRANSLATE_WAIT_S)
    except asyncio.TimeoutError:
        return None


async def _speech(text: str, language: str) -> tuple[str, dict | None]:
    """The first choice of voice for a language, and speech from it or from the other one."""
    services = {"elevenlabs": elevenlabs_service, "sarvam": sarvam_service}
    first = ("elevenlabs" if settings.tts_provider == "elevenlabs"
             and language.lower().startswith(_ELEVENLABS_LANGUAGES) else "sarvam")
    key = (text.strip(), language)
    if key in _spoken:
        _spoken.move_to_end(key)
        return first, {**_spoken[key], "cached": True}
    words = await _in_language(text, language)
    if words is None:
        # Better said in English than not at all, and tried again next time.
        return await _speech(text, "en-IN")
    for name in (first, *(n for n in services if n != first)):
        if not services[name].available:
            continue
        try:
            result = await asyncio.wait_for(services[name].synthesize(words, language), _VOICE_WAIT_S)
        except asyncio.TimeoutError:
            Log.warn("tts", f"{name} took longer than {_VOICE_WAIT_S}s, trying the next voice")
            continue
        if result:
            if name == first and len(text) <= 200:
                _spoken[key] = result
                if len(_spoken) > 64:
                    _spoken.popitem(last=False)
            return first, result
    return first, None


@app.post("/api/fatigue/tts", response_model=TTSResponse)
async def fatigue_tts(req: TTSRequest) -> TTSResponse:
    """Configured TTS provider -> base64 audio, with explicit server-side
    failover to the other available provider. If every provider fails, returns
    source="browser" (no audio) so the frontend can use browser speech."""
    if not req.text or not req.text.strip():
        return TTSResponse(message="empty text")

    preferred, result = await _speech(req.text, req.language or "en-IN")
    if not result:
        return TTSResponse(
            source="browser",
            provider="browser",
            fallback=True,
            fallback_reason=f"{preferred.upper()}_API_ERROR",
            message="Speech synthesis unavailable — using browser speech",
        )
    return TTSResponse(
        audio_base64=result.get("audio_base64"),
        format=result.get("format", "mp3" if result.get("format") == "mp3" else "wav"),
        source=result.get("source", preferred),
        provider=result.get("provider", preferred),
        cached=bool(result.get("cached")),
        fallback=False,
    )


@app.get("/api/elevenlabs/token")
async def get_elevenlabs_token():
    """Fetch a signed URL for the ElevenLabs Conversational AI Web SDK."""
    if not settings.elevenlabs_api_key or not settings.elevenlabs_agent_id:
        raise HTTPException(status_code=400, detail="ElevenLabs credentials or Agent ID not configured")

    import httpx
    async with httpx.AsyncClient() as client:
        try:
            response = await client.get(
                f"https://api.elevenlabs.io/v1/convai/conversation/get_signed_url?agent_id={settings.elevenlabs_agent_id}",
                headers={"xi-api-key": settings.elevenlabs_api_key},
                timeout=settings.elevenlabs_timeout,
            )
            response.raise_for_status()
            return response.json()
        except Exception as exc:  # never echo the upstream message — it can carry secrets
            Log.warn("elevenlabs", f"token endpoint failed ({type(exc).__name__})")
            raise HTTPException(
                status_code=502,
                detail="ElevenLabs token service unavailable — try again shortly.",
            ) from exc


_assist_room_retry_at = 0.0


@app.post("/api/assist/room")
async def assist_room():
    global _assist_room_retry_at
    if settings.has_livekit and time.monotonic() >= _assist_room_retry_at:
        try:
            return await recommendation_room()
        except Exception as exc:
            _assist_room_retry_at = time.monotonic() + 60
            Log.warn("assist", f"LiveKit unavailable ({type(exc).__name__}); using HTTP for 60s")
    return None


@app.post("/api/assist/turn")
async def assist_turn(turn: Turn):
    try:
        return await recommend(turn)
    except Exception as exc:
        raise HTTPException(503, "Recommendation unavailable") from exc


@app.post("/api/assist/tts")
async def assist_tts(req: TTSRequest):
    _, audio = await _speech(req.text, req.language or "en-IN")
    if not audio:
        raise HTTPException(503, "Voice unavailable")
    return audio


@app.post("/api/livekit/token")
async def get_livekit_token(payload: dict | None = None):
    """Issue a short-lived LiveKit room token for Sleep Drive's voice session."""
    if not settings.has_livekit:
        raise HTTPException(status_code=400, detail="LiveKit credentials are not configured")

    body = payload or {}
    identity = str(body.get("identity") or f"{settings.livekit_identity_prefix}-{int(time.time() * 1000)}")
    room_name = str(body.get("room_name") or settings.livekit_room_name)
    if room_name.startswith("assist-"):
        raise HTTPException(403, "Private recommendation room")
    try:
        token = livekit_service.create_token(identity=identity, room_name=room_name)
        return {
            "token": token,
            "room_name": room_name,
            "identity": identity,
            "url": settings.livekit_url,
            "provider": "livekit",
        }
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # pragma: no cover - unexpected LiveKit token generation failure
        Log.warn("livekit", f"token generation failed ({type(exc).__name__})")
        raise HTTPException(status_code=502, detail="LiveKit token service unavailable") from exc

# --------------------------------------------------------------------------
# Emergency
# --------------------------------------------------------------------------

@app.post("/api/emergency/activate", response_model=EmergencyResponse)
async def emergency_activate(req: EmergencyActivateRequest) -> EmergencyResponse:
    try:
        return await activate_emergency((req.lat, req.lon), radius_km=req.radius_km)
    except HospitalProviderUnavailable:
        raise HTTPException(status_code=503, detail="HOSPITAL_PROVIDER_UNAVAILABLE") from None
    except NoHospitalsFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    except HospitalSearchError:
        raise HTTPException(
            status_code=503,
            detail="Unable to retrieve nearby hospitals right now.",
        ) from None


@app.get("/api/emergency/route", response_model=EmergencyRouteResponse)
async def emergency_route(
    start_lat: float = Query(ge=-90, le=90),
    start_lon: float = Query(ge=-180, le=180),
    end_lat: float = Query(ge=-90, le=90),
    end_lon: float = Query(ge=-180, le=180),
    hospital_id: str = "",
) -> EmergencyRouteResponse:
    start, end = (start_lat, start_lon), (end_lat, end_lon)
    result = await get_emergency_route(start, end)
    if result is None:
        raise HTTPException(
            status_code=502,
            detail="Unable to calculate driving route to the selected hospital.",
        )
    return EmergencyRouteResponse(
        source=result["source"],
        provider=result["provider"],
        start=start,
        end=end,
        distance_km=result["distance_km"],
        duration_min=result["duration_min"],
        geometry=result["geometry"],
        steps=result["steps"],
        hospital_id=hospital_id,
    )
