"""RoadSafe AI — FastAPI backend.

Endpoints:
    GET  /api/health
    GET  /api/config
    POST /api/config
    GET  /api/route
    POST /api/safety-score
    GET  /api/hazards
    POST /api/hazards
    GET  /api/hospitals
    POST /api/fatigue/session
    POST /api/fatigue/event
    POST /api/emergency/activate
    GET  /api/emergency/route

No API keys are required to run — every provider has a demo fallback and the
response always declares whether data is LIVE or DEMO.
"""

from __future__ import annotations

import os
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.config import RISK_LEVELS, SUPPORTED_LANGUAGES, SafetyWeights, settings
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
    Hospital,
    PlaceSearchRequest,
    RouteAlternative,
    RouteResponse,
    SafetyScoreRequest,
    TranscribeResponse,
    TTSRequest,
    TTSResponse,
)
from app.providers.hazards import HazardService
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
from app.services.assistant_search import place_query_text, run_assistant_search
from app.services.intent import (
    classify_intent,
    fatigue_severity,
    is_place_search,
    merge_intent,
    target_language_for,
)
from app.services.livekit import livekit_service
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


def _limiter_for(path: str) -> RateLimiter | None:
    if path == "/api/elevenlabs/token":
        return _token_limiter
    if path == "/api/assistant/search":
        return _search_limiter
    if path == "/api/emergency/activate":
        return _emergency_limiter
    if path == "/api/fatigue/chat":
        return _ai_limiter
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
fatigue = FatigueEngine()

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
        "routing": "tomtom" if settings.has_routing else "osrm + demo fallback",
        "hospitals": "openstreetmap (overpass)",
        "hazards": "demo layer + user reports",
        "traffic": "tomtom (live flow)" if settings.has_traffic else "demo (deterministic)",
        "weather": "openweather" if settings.has_weather else "demo (deterministic)",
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
) -> RouteResponse:
    start, end = (start_lat, start_lon), (end_lat, end_lon)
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
    raw = await get_route_alternatives(start, end)
    out: list[RouteAlternative] = []
    for i, alt in enumerate(raw):
        geometry = alt["geometry"]
        if len(geometry) < 2:
            continue
        segments_geo = segment_route(geometry)
        weather = await get_weather(geometry[len(geometry) // 2])
        segments = await safety.score_route_async(geometry, segments_geo, weather=weather)
        score, risk, color = overall_score(segments)
        hazards = hazards_svc.all_hazards(start, settings.hazard_radius_m * 3, limit=40)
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
async def geocode_location(q: str = Query(..., min_length=1)) -> list[GeocodeResult]:
    return await geocode_svc.geocode(q)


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
    """Real hazards only: user-submitted reports + real dataset blackspots.
    The fabricated demo hazard layer is excluded from this production feed."""
    user = hazards_svc.all_hazards((lat, lon), radius_m, limit, include_demo=False)
    dataset = risk_data.hazards_near((lat, lon), radius_m, limit)
    merged = user + dataset
    merged.sort(key=lambda h: h.distance_m if h.distance_m is not None else 1e9)
    return merged[:limit]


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

    # -------------------------------------------------- language switching
    # Natural switching mid-session — never restarts the session.
    new_language = None
    if intent == "LANGUAGE_SWITCH" and driver_text:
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
    history = req.messages[-12:] or []
    action: dict | None = None

    # Scripted fallbacks per intent (human, concise — never a robot).
    scripted = _scripted_for(intent, session, driver_text)
    severity = fatigue_severity(driver_text) if driver_text else None

    if req.intent == "question":
        reply = await groq_service.generate_response(
            history, driver_state, req.road_context, language, "PROACTIVE_CHECKIN"
        )
        source: str = "groq" if reply else "scripted"
        reply = reply or scripted
    elif driver_text:
        if intent == "FATIGUE_DISCLOSURE":
            # Safety-critical wording is deterministic so the instruction to
            # take a break / pull over and stop is never softened by an LLM.
            reply = _fatigue_reply(severity or "tired")
            source = "scripted"
        elif intent == "DESTINATION_QUERY":
            reply = _destination_reply(req)
            source = "scripted"
        else:
            reply = await groq_service.generate_response(
                history, driver_state, req.road_context, language, intent
            )
            source = "groq" if reply else "scripted"
            reply = reply or scripted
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
    place_request = (
        bool(driver_text)
        and intent not in ("EMERGENCY", "DESTINATION_QUERY")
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
                )
            )
            if search.recommendation:
                if intent == "FATIGUE_DISCLOSURE":
                    reply = f"{reply} {search.recommendation}"
                    action = {
                        "type": "place_search",
                        "search": search.model_dump(),
                        "fatigue_severity": severity or "tired",
                    }
                else:
                    reply = search.recommendation
                    source = "groq" if source == "groq" else "scripted"
                    action = {"type": "place_search", "search": search.model_dump()}
        except Exception as exc:  # noqa: BLE001 — search failure must not break chat
            Log.warn("chat", f"place search failed ({type(exc).__name__})")
            if intent == "FATIGUE_DISCLOSURE" and not explicit_place:
                reply = f"{reply} I couldn't check live rest stops right now, so please look for a safe place to stop."

    if session and driver_text:
        fatigue.handle_event(
            FatigueEvent(
                session_id=session.session_id,
                event_type="ai_response_generated",
                transcript=reply,
                language=language,
            )
        )

    return FatigueChatResponse(
        reply=reply, source=source, intent=intent, language=language, action=action
    )


def _fatigue_reply(severity: str) -> str:
    if severity == "severe":
        return (
            "You sound very sleepy or unable to concentrate. Please pull over "
            "at the nearest safe place as soon as you can and stop driving. "
            "Do not keep driving — take a break and rest."
        )
    return (
        "Thanks for telling me. Please plan a break soon and pull over "
        "somewhere safe to rest."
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
        return "Okay, I'm getting you help. Emergency services will be contacted — stay on the line with me if you can."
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
    return "I'm here. Ask me about the road ahead, a safer route, or take a break whenever you need."


def _action_for(intent: str, driver_text: str = "") -> dict | None:
    """Map a classified intent onto a permitted action proposal. The app
    (frontend policy layer) decides whether/how to execute it."""
    if intent == "EMERGENCY":
        return {"type": "emergency"}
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


@app.post("/api/fatigue/audio/transcribe", response_model=TranscribeResponse)
async def fatigue_transcribe(
    file: UploadFile = File(...),
    language_hint: str = Form("auto"),
) -> TranscribeResponse:
    """Sarvam Saaras v3 STT. Any failure returns source="error" so the
    frontend falls back to browser STT — and NEVER raises fatigue risk."""
    audio = await file.read()
    if not audio:
        return TranscribeResponse(error="empty audio")
    result = await sarvam_service.transcribe(audio, language_hint=language_hint)
    if not result:
        return TranscribeResponse(
            transcript=None,
            language_code=language_hint if language_hint and language_hint != "auto" else "auto",
            source="browser",
            provider="browser",
            fallback=True,
            fallback_reason="SARVAM_API_ERROR",
            error="Sarvam STT unavailable — falling back to browser speech recognition",
        )
    return TranscribeResponse(
        transcript=result.get("transcript"),
        language_code=result.get("language_code") or (language_hint if language_hint and language_hint != "auto" else "auto"),
        source="sarvam",
        provider="sarvam",
        fallback=False,
    )


@app.post("/api/fatigue/tts", response_model=TTSResponse)
async def fatigue_tts(req: TTSRequest) -> TTSResponse:
    """Configured TTS provider -> base64 audio, with explicit server-side
    failover to the other available provider. If every provider fails, returns
    source="browser" (no audio) so the frontend can use browser speech."""
    if not req.text or not req.text.strip():
        return TTSResponse(message="empty text")

    preferred = "elevenlabs" if settings.tts_provider == "elevenlabs" else "sarvam"
    order = (
        ["elevenlabs", "sarvam"] if preferred == "elevenlabs" else ["sarvam", "elevenlabs"]
    )
    language = req.language or "en-IN"
    result = None
    used_provider = preferred
    for provider in order:
        if provider == "elevenlabs":
            if not elevenlabs_service.available:
                continue
            result = await elevenlabs_service.synthesize(req.text, language)
        else:
            if not sarvam_service.available:
                continue
            result = await sarvam_service.synthesize(req.text, language)
        if result:
            used_provider = provider
            break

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
        source=result.get("source", used_provider),
        provider=result.get("provider", used_provider),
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


@app.post("/api/livekit/token")
async def get_livekit_token(payload: dict | None = None):
    """Issue a short-lived LiveKit room token for Sleep Drive's voice session."""
    if not settings.has_livekit:
        raise HTTPException(status_code=400, detail="LiveKit credentials are not configured")

    body = payload or {}
    identity = str(body.get("identity") or f"{settings.livekit_identity_prefix}-{int(time.time() * 1000)}")
    room_name = str(body.get("room_name") or settings.livekit_room_name)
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
