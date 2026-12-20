"""RoadSafe AI — FastAPI backend.

Endpoints:
    GET  /api/health
    GET  /api/config                (weights, thresholds, provider status)
    POST /api/config                (override safety weights at runtime)
    GET  /api/route                 (route + per-segment safety scores)
    POST /api/safety-score          (score an arbitrary polyline)
    GET  /api/hazards               (near a point, demo + user data)
    POST /api/hazards               (submit a hazard)
    GET  /api/hospitals             (ranked by road ETA)
    POST /api/fatigue/session       (create a Sleep Drive session)
    POST /api/fatigue/event         (stream conversation events)
    POST /api/emergency/activate    (hospitals + emergency number + countdown)

No API keys are required to run — every provider has a demo fallback and the
response always declares whether data is LIVE or DEMO.
"""
from __future__ import annotations

<<<<<<< Updated upstream
from fastapi import FastAPI, HTTPException, Query
=======
import os
import re
import time
from typing import Optional
from contextlib import asynccontextmanager

from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
>>>>>>> Stashed changes
from fastapi.middleware.cors import CORSMiddleware

from app.config import RISK_LEVELS, SafetyWeights, settings
from app.models import (
    ConfigResponse,
    EmergencyActivateRequest,
    EmergencyResponse,
    FatigueChatRequest,
    FatigueChatResponse,
    FatigueEvent,
    FatigueSessionCreate,
    FatigueState,
    Hazard,
    HazardIn,
    Hospital,
    RouteResponse,
    SafetyScoreRequest,
)
from app.providers.hazards import HazardService
<<<<<<< Updated upstream
from app.providers.hospitals import HospitalProvider
from app.providers.routing import get_route, polyline_length_km
=======
from app.providers.hospitals import (
    HospitalProvider,
    HospitalProviderUnavailable,
    NoHospitalsFound,
)
from app.providers.overpass import HospitalSearchError
from app.providers.routing import (
    get_emergency_route,
    get_route,
    get_route_alternatives,
    get_route_options,
    haversine_km,
    polyline_length_km,
)
>>>>>>> Stashed changes
from app.providers.weather import get_weather
from app.services.ai import assistant_reply
from app.services.emergency import activate_emergency
from app.services.fatigue import FatigueEngine
from app.services.safety_engine import SafetyEngine, overall_score
from app.services.segmentation import segment_route

app = FastAPI(title="RoadSafe AI", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

hazards_svc = HazardService()
hospitals_svc = HospitalProvider()
safety = SafetyEngine()
fatigue = FatigueEngine()


<<<<<<< Updated upstream
=======
async def build_route_response(
    start: tuple[float, float], end: tuple[float, float], via: Optional[tuple[float, float]] = None
) -> Optional[RouteResponse]:
    """Single route pipeline shared by /api/route and journey recalculation.

    Returns None when no valid route can be produced; callers must surface that
    instead of fabricating a fallback route.
    """
    try:
        return await score_route(await get_route(start, end, via), start, end)
    except Exception as exc:  # noqa: BLE001 — a failed route must not crash chat
        Log.warn("routing", f"route calculation failed: {type(exc).__name__}: {exc}")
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
        hazards=hazards_svc.all_hazards(start, settings.hazard_radius_m * 3, limit=40),
        weather=weather,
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


>>>>>>> Stashed changes
# --------------------------------------------------------------------------
# Health & config
# --------------------------------------------------------------------------

@app.get("/api/health")
async def health() -> dict:
    return {"status": "ok", "service": "roadsafe-ai-backend"}


@app.get("/api/config", response_model=ConfigResponse)
async def get_config() -> ConfigResponse:
    providers = {
        "routing": "tomtom" if settings.has_routing else "osrm + demo fallback",
        "hospitals": "bundled dataset + demo fallback",
        "hazards": "demo layer + user reports",
        "traffic": "tomtom (live flow)" if settings.has_traffic else "demo (deterministic)",
        "weather": "openweather" if settings.has_weather else "demo (deterministic)",
        "ai": "gemini" if settings.has_ai else "scripted",
    }
    keys = [k for k, v in {
        "ROUTING_API_KEY": settings.routing_api_key,
        "MAP_API_KEY": settings.map_api_key,
        "AI_API_KEY": settings.ai_api_key,
        "TRAFFIC_API_KEY": settings.traffic_api_key,
        "WEATHER_API_KEY": settings.weather_api_key,
    }.items() if v]
    return ConfigResponse(
        safety_weights=settings.safety_weights.as_dict(),
        fatigue_thresholds=settings.fatigue_thresholds.as_dict(),
        risk_levels={k: v for k, v in RISK_LEVELS.items()},
        segment_target_meters=settings.segment_target_meters,
        max_segments=settings.max_segments,
        hazard_radius_m=settings.hazard_radius_m,
        emergency_countdown_seconds=settings.emergency_countdown_seconds,
        providers=providers,
        api_keys_configured=keys,
    )


@app.post("/api/config")
async def update_config(weights: dict[str, float]) -> ConfigResponse:
    current = settings.safety_weights.as_dict()
    current.update({k: v for k, v in weights.items() if k in current})
    settings.safety_weights = SafetyWeights(**current)
    settings.safety_weights.validate()
    return await get_config()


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
<<<<<<< Updated upstream
    geometry, duration_min, source, provider, route_traffic = await get_route(start, end)
    segments_geo = segment_route(geometry)
    weather = await get_weather(geometry[len(geometry) // 2])
    segments = await safety.score_route_async(
        geometry, segments_geo, weather=weather, route_traffic=route_traffic)
    score, risk, color = overall_score(segments)
    hazards = hazards_svc.all_hazards(start, settings.hazard_radius_m * 3, limit=40)
    return RouteResponse(
        source=source,
        provider=provider,
        start=start,
        end=end,
        distance_km=round(polyline_length_km(geometry), 2),
        duration_min=round(duration_min, 1),
        geometry=geometry,
        segments=segments,
        overall_score=score,
        overall_risk=risk,
        overall_color=color,
        hazards=hazards,
        weather=weather,
    )
=======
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
        if live_only and weather and weather.get("source") != "live":
            weather = None
        segments = await safety.score_route_async(geometry, segments_geo, weather=weather)
        score, risk, color = overall_score(segments)
        hazards = hazards_svc.all_hazards(start, settings.hazard_radius_m * 3, limit=40)
        if live_only:
            hazards = [h for h in hazards if h.source != "demo"]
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
        ))
    return out
>>>>>>> Stashed changes


@app.post("/api/safety-score")
async def safety_score(req: SafetyScoreRequest) -> RouteResponse:
    geometry = req.geometry
    if len(geometry) < 2:
        raise HTTPException(400, "Geometry must contain at least 2 points")
    segments_geo = segment_route(geometry)
    weather = await get_weather(geometry[len(geometry) // 2])
    segments = await safety.score_route_async(geometry, segments_geo, weather=weather)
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
        hazards=[],
    )


from app.providers.geocoding import GeocodingProvider, GeocodeResult

geocode_svc = GeocodingProvider()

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
    radius_m: float = 5000,
    limit: int = 40,
) -> list[Hazard]:
    return hazards_svc.all_hazards((lat, lon), radius_m, limit)


@app.post("/api/hazards", response_model=Hazard, status_code=201)
async def create_hazard(hazard: HazardIn) -> Hazard:
    return hazards_svc.create(hazard)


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
# Fatigue / Sleep Drive
# --------------------------------------------------------------------------

@app.post("/api/fatigue/session", response_model=FatigueState)
async def create_fatigue_session(req: FatigueSessionCreate) -> FatigueState:
    session = fatigue.create_session(req.driver_name, req.thresholds)
    return fatigue.snapshot(session)


@app.post("/api/fatigue/event", response_model=FatigueState)
async def fatigue_event(event: FatigueEvent) -> FatigueState:
    state = fatigue.handle_event(event)
    if state is None:
        raise HTTPException(404, "Unknown fatigue session")
    return state


@app.post("/api/fatigue/chat", response_model=FatigueChatResponse)
async def fatigue_chat(req: FatigueChatRequest) -> FatigueChatResponse:
    """AI-powered Sleep Drive conversation (Gemini when keyed, scripted otherwise)."""
    session = fatigue.get(req.session_id) if req.session_id else None
    if req.intent == "question":
        scripted = fatigue.next_question(session) if session else "How's the drive going?"
    elif req.intent == "reply":
        scripted = "Got it — thanks for staying with me. I'll keep checking in."
    else:
        scripted = "I'm here to help with road safety. Ask me anything about your route, fatigue, or hazards."
    reply, source = await assistant_reply(req.intent, req.messages, scripted, req.session_id)
    return FatigueChatResponse(reply=reply, source=source)


# --------------------------------------------------------------------------
# Emergency
# --------------------------------------------------------------------------

@app.post("/api/emergency/activate", response_model=EmergencyResponse)
async def emergency_activate(req: EmergencyActivateRequest) -> EmergencyResponse:
    return await activate_emergency((req.lat, req.lon))
