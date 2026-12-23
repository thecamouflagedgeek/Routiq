"""Pydantic models for the RoadSafe AI API.

Coordinate convention: geometry is a list of [lat, lon] pairs.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Annotated, Literal, Optional

from pydantic import BaseModel, Field


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat()


# --------------------------------------------------------------------------
# Hazards
# --------------------------------------------------------------------------

HazardType = Literal[
    "signal_failure",
    "pothole",
    "poor_lighting",
    "accident",
    "road_blockage",
    "construction",
    "flooding",
    "dangerous_intersection",
    "congestion",
    "sharp_turn",
    "poor_road",
    "low_visibility",
    "other",
]

HazardSeverity = Literal["low", "medium", "high", "critical"]

HAZARD_LABELS: dict[str, str] = {
    "signal_failure": "Traffic signal failure",
    "pothole": "Pothole",
    "poor_lighting": "Poor lighting",
    "accident": "Accident",
    "road_blockage": "Road blockage",
    "construction": "Construction",
    "flooding": "Flooding",
    "dangerous_intersection": "Dangerous intersection",
    "congestion": "Heavy traffic",
    "sharp_turn": "Sharp turn",
    "poor_road": "Poor road surface",
    "low_visibility": "Low visibility",
    "other": "Other hazard",
}

SEVERITY_WEIGHT = {"low": 0.4, "medium": 0.7, "high": 1.0, "critical": 1.3}


class HazardIn(BaseModel):
    type: HazardType
    severity: HazardSeverity = "medium"
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    description: str = ""
    road_segment_id: str | None = Field(None, max_length=160)
    accuracy_m: float | None = Field(None, ge=0, allow_inf_nan=False)
    location_timestamp: float | None = Field(None, allow_inf_nan=False)


class HazardVote(BaseModel):
    action: Literal["confirm", "dispute"]
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    accuracy_m: float = Field(ge=0, allow_inf_nan=False)
    location_timestamp: float = Field(allow_inf_nan=False)


class RoadObservation(BaseModel):
    description: str
    photos: list[str]
    created_at: str


class Hazard(HazardIn):
    observations: list[RoadObservation] = Field(default_factory=list)
    id: str
    source: Literal["demo", "user", "dataset"] = "user"
    reported_at: str = Field(default_factory=utcnow)
    updated_at: str | None = None
    last_confirmed_at: str | None = None
    expires_at: str | None = None
    confirmations: int = 0
    disputes: int = 0
    confidence: float | None = None
    status: Literal["unverified", "corroborated", "disputed", "expired", "resolved"] | None = None
    risk_points: float | None = None
    distance_m: Optional[float] = None  # set when attached to a segment
    detail: Optional[str] = None  # evidence behind a dataset record


# --------------------------------------------------------------------------
# Route & safety scores
# --------------------------------------------------------------------------


class FactorExplanation(BaseModel):
    factor: str
    score: float
    impact: float  # positive = drags score down
    detail: str


class Segment(BaseModel):
    id: int
    name: str
    geometry: list[list[float]]  # [lat, lon] pairs
    start: list[float]
    end: list[float]
    distance_km: float
    safety_score: float
    risk_level: str
    risk_color: str
    factors: dict[str, float]
    explanation: list[FactorExplanation]
    recommendation: str
    hazards: list[Hazard] = Field(default_factory=list)
    risk_locations: list["RiskLocationMatch"] = Field(default_factory=list)


class RiskLocationMatch(BaseModel):
    """A real dataset record matched to a route segment.

    All fields come from the three Mumbai CSV datasets; nothing is invented.
    """

    id: str
    source: Literal["HIGH_RISK_CORRIDOR", "BLACKSPOT_JUNCTION", "PREDICTED_BLACKSPOT"]
    type: str  # corridor / junction / blackspot
    name: str
    latitude: float
    longitude: float
    distance_m: float
    risk_score: float  # 0-100, normalized within the source dataset (100 = worst)
    risk_level: str
    accident_count: Optional[int] = None
    period: Optional[str] = None
    detail: str  # real evidence: counts + reporting period


class RouteStep(BaseModel):
    """One manoeuvre from the routing provider, placed on the geometry."""

    maneuver: str
    instruction: str
    name: str = ""
    index: int  # position in RouteResponse.geometry where it happens
    distance_m: int
    duration_s: float


class RouteResponse(BaseModel):
    source: Literal["live", "demo"]
    provider: str
    start: list[float]
    end: list[float]
    distance_km: float
    duration_min: float
    geometry: list[list[float]]
    segments: list[Segment]
    overall_score: float
    overall_risk: str
    overall_color: str
    hazards: list[Hazard] = Field(default_factory=list)
    steps: list[RouteStep] = Field(default_factory=list)  # empty: provider gave no turns
    weather: Optional[dict] = None  # current conditions at route midpoint
    # live = provider traffic delay; approximated = congestion-aware model;
    # none = ordinary routing without traffic data.
    scoring_traffic: float | None = None
    traffic_source: Literal["live", "approximated", "none"] = "none"
    computed_at: str = Field(default_factory=utcnow)


Latitude = Annotated[float, Field(ge=-90, le=90)]
Longitude = Annotated[float, Field(ge=-180, le=180)]


class TrafficRequest(BaseModel):
    """Geometries ([lat, lon] pairs) of the routes on screen; all share both ends."""

    routes: list[Annotated[list[tuple[Latitude, Longitude]], Field(min_length=2, max_length=20000)]] = Field(min_length=1, max_length=3)
    start: Optional[tuple[Latitude, Longitude]] = None  # where the trip was asked from
    end: Optional[tuple[Latitude, Longitude]] = None


class TrafficRoutesRequest(BaseModel):
    start: tuple[Latitude, Longitude]
    end: tuple[Latitude, Longitude]
    # The routes of the safety view, so traffic does not simply repeat them.
    shown: list[Annotated[list[tuple[Latitude, Longitude]], Field(min_length=2, max_length=20000)]] = Field(default_factory=list, max_length=3)


class TrafficPiece(BaseModel):
    level: Literal["light", "moderate", "heavy"]
    distance_km: float
    geometry: list[list[float]]


class RouteTraffic(BaseModel):
    duration_min: float  # right now
    usual_min: Optional[list[int]] = None  # usual range, when the provider gives one
    pieces: list[TrafficPiece] = Field(default_factory=list)


class TrafficResponse(BaseModel):
    source: Literal["tomtom", "google"]  # google: one level for the whole route
    checked_at: str
    routes: list[Optional[RouteTraffic]]  # None: no reading for that road


class TrafficRoutesResponse(BaseModel):
    source: Literal["tomtom", "google"]
    checked_at: str
    routes: list[RouteResponse]  # quickest right now first
    traffic: list[RouteTraffic]  # one per route
    shown: list[Optional[RouteTraffic]]  # one per route in the request


class SafetyScoreRequest(BaseModel):
    geometry: list[tuple[Annotated[float, Field(ge=-90, le=90)], Annotated[float, Field(ge=-180, le=180)]]] = Field(min_length=2, max_length=30000)
    vehicle: Literal["car", "motorcycle", "bicycle", "truck"] | None = None
    driver_state: Literal["NORMAL", "ATTENTION", "ELEVATED", "HIGH_CONCERN"] | None = None
    traffic: float | None = Field(None, ge=0, le=100)
    name: Optional[str] = None


class RouteAlternative(BaseModel):
    """One selectable route option shown in the ride bottom sheet.
    Carries its own geometry + scored segments so the map can render it
    independently (green/yellow/orange/red per segment)."""

    id: str
    name: str
    start: list[float]
    end: list[float]
    distance_km: float
    duration_min: float
    overall_score: float
    overall_risk: str
    overall_color: str
    source: Literal["live", "demo"] = "live"
    provider: str = "osrm"
    geometry: list[list[float]]  # [lat, lon] pairs
    segments: list[Segment]
    hazards: list[Hazard] = Field(default_factory=list)
    traffic_source: Literal["live", "approximated", "none"] = "none"
    computed_at: str = Field(default_factory=utcnow)


# --------------------------------------------------------------------------
# Hospitals & emergency
# --------------------------------------------------------------------------


class Hospital(BaseModel):
    id: str
    name: str
    address: str = ""
    lat: float
    lon: float
    distance_km: float
    # None when no valid driving route exists — never a fabricated value.
    eta_min: Optional[float] = None
    phone: str = ""
    source: Literal["live", "demo"] = "live"
    eta_source: Literal["live", "estimated", "unavailable"] = "unavailable"


class EmergencyRouteStep(BaseModel):
    instruction: str
    distance_m: int
    name: str = ""


class EmergencyRouteResponse(BaseModel):
    source: Literal["live", "demo"]
    provider: str
    start: list[float]
    end: list[float]
    distance_km: float
    duration_min: float
    geometry: list[list[float]]  # [lat, lon] pairs
    steps: list[EmergencyRouteStep] = Field(default_factory=list)
    hospital_id: str = ""
    computed_at: str = Field(default_factory=utcnow)


class EmergencyActivateRequest(BaseModel):
    lat: float
    lon: float
    radius_km: Optional[float] = None


class EmergencyResponse(BaseModel):
    emergency_number: str
    region: str
    message: str
    map_link: str
    countdown_seconds: int
    hospitals: list[Hospital]
    search_radius_km: float
    hospitals_source: str = "overpass"  # OpenStreetMap / Overpass
    activated_at: str = Field(default_factory=utcnow)


# --------------------------------------------------------------------------
# Fatigue / Sleep Drive
# --------------------------------------------------------------------------

# Conversational state (what the orchestrator is doing right now). The
# Conversation Manager owns turn-taking / barge-in / permissions / language,
# so the vocabulary is richer than the engine's check-in loop. The fatigue
# engine only ever emits the classic set; the manager drives the rest.
ConversationStateName = Literal[
    "IDLE",
    "CHECK_IN",
    "WAITING_FOR_RESPONSE",
    "ANALYZING",
    "INTERVENTION",
    "QUIET_MONITORING",
    "LISTENING",
    "PROCESSING",
    "AI_SPEAKING",
    "WAITING_FOR_USER",
    "MUSIC_PERMISSION",
    "SAFETY_CHECK",
    "ESCALATION",
    "ERROR",
]

# Driver risk state (the temporal estimate of reduced engagement)
DriverRiskState = Literal["NORMAL", "ATTENTION", "ELEVATED", "HIGH_CONCERN"]

# The backend consumes a stream of conversation/audio events and derives the
# driver-state estimate. Keeping this as an explicit event taxonomy makes the
# system auditable and lets other Routiq services subscribe without
# understanding the internal fatigue algorithm.
FatigueEventType = Literal[
    "session_started",
    "prompt_issued",
    "speech_started",
    "speech_ended",
    "response_received",
    "driver_initiated",
    "intent_detected",
    "language_detected",
    "language_changed",
    "ai_response_generated",
    "tts_started",
    "tts_finished",
    "tts_interrupted",
    "tts_failed",
    "silence_timeout",
    "music_permission_requested",
    "music_permission_granted",
    "music_permission_denied",
    "music_started",
    "music_stopped",
    "microphone_error",
    "audio_failure",
    "asr_error",
    "intervention_triggered",
    "state_changed",
    "reset",
]


class RouteStop(BaseModel):
    name: str
    kind: Literal["fuel", "parking"]
    lat: float
    lon: float
    along_m: float


class RouteStopsRequest(BaseModel):
    geometry: list[tuple[Latitude, Longitude]] = Field(min_length=2, max_length=20000)


class FatigueSessionCreate(BaseModel):
    driver_name: str = ""
    mode: Literal["live", "demo"] = "live"
    thresholds: Optional[dict] = None
    language: str = "en-IN"


class FatigueAssessment(BaseModel):
    """What the phone made of the driver's answers."""

    state: DriverRiskState
    fatigue_risk: float = Field(ge=0, le=1)
    engagement: float = Field(ge=0, le=1)
    confidence: float = Field(ge=0, le=1)


class FatigueEvent(BaseModel):
    session_id: str
    event_type: FatigueEventType
    # Timing metadata (milliseconds) — the raw material of the state engine.
    latency_ms: Optional[float] = None          # speech_start - prompt timestamp
    speech_started_at_ms: Optional[float] = None
    speech_ended_at_ms: Optional[float] = None
    response_duration_ms: Optional[float] = None  # seconds of speech / text proxy
    # Speech signals (supporting evidence ONLY — never sufficient alone)
    speech_confidence: Optional[float] = None   # 0..1 ASR confidence
    speech_rate_wpm: Optional[float] = None
    disfluency: Optional[float] = None          # 0..1 heuristic
    transcript: Optional[str] = None
    prompt_id: Optional[str] = None
    error_code: Optional[str] = None            # for microphone/asr failures
    # Conversational metadata (bidirectional + multilingual)
    language: Optional[str] = None              # BCP-47, e.g. "hi-IN"
    intent: Optional[str] = None                # e.g. "SAFETY_QUERY"
    simulated: bool = False
    # The phone decides, so scoring is the same with and without internet.
    # When present it replaces the server's own estimate.
    assessed: Optional[FatigueAssessment] = None


class InteractionRecord(BaseModel):
    """One completed conversational turn, with timing metadata.

    Raw timestamps are stored for auditability but the UI consumes the
    derived signals (latency_ms, response_present, band) instead.
    """

    prompt_id: str
    latency_ms: Optional[float] = None
    response_present: bool = True
    response_length: Optional[int] = None
    band: str = "NORMAL"
    timestamp: str = Field(default_factory=utcnow)


class LogEntry(BaseModel):
    timestamp: str = Field(default_factory=utcnow)
    event_type: str
    summary: str


class FatigueSession(BaseModel):
    session_id: str
    driver_name: str = ""
    mode: Literal["live", "demo"] = "live"
    thresholds: dict = Field(default_factory=dict)

    # --- conversational state (orchestrator) -----------------------------
    conversation_state: ConversationStateName = "IDLE"
    last_question: str = ""
    questions_asked: int = 0
    last_prompt_at: Optional[str] = None
    next_prompt_allowed_at: Optional[str] = None
    # bidirectional + multilingual
    language: str = "en-IN"                     # active conversation language
    driver_initiated_count: int = 0             # times the driver spoke first
    last_intent: str = ""                       # most recent detected intent

    # --- driver risk state (temporal engine) -----------------------------
    state: DriverRiskState = "NORMAL"
    fatigue_risk: float = 0.0       # 0..1 temporal estimate
    engagement: float = 1.0         # 0..1 (inverse of risk, for the UI)
    confidence: float = 0.0         # 0..1 how much the estimate is trusted
    state_reason: str = ""          # why the state last changed (observability)
    evidence: list[str] = Field(default_factory=list)

    # --- raw counters (kept for the UI / debugging) -----------------------
    slow_responses: int = 0
    missed_responses: int = 0
    interventions_triggered: int = 0
    recent_delayed_responses: int = 0
    silence_detected: bool = False
    response_latency_ms: Optional[float] = None

    # --- personal baseline ------------------------------------------------
    baseline_latency_ms: Optional[float] = None
    baseline_samples: int = 0

    # --- audio health -----------------------------------------------------
    audio_healthy: bool = True
    last_mic_error: Optional[str] = None

    # --- audit trail ------------------------------------------------------
    interactions: list[InteractionRecord] = Field(default_factory=list)
    events: list[LogEntry] = Field(default_factory=list)

    started_at: str = Field(default_factory=utcnow)
    message: str = "Session ready. Sleep Drive is monitoring."


class DriverState(BaseModel):
    """Clean current-state representation for Dashboard / Risk Fusion.

    Consumers (dashboard, road-safety fusion service) read ONLY this — they
    never need to understand the internal fatigue algorithm. Risk and
    confidence are deliberately kept separate: HIGH risk with LOW confidence
    is a real state (few samples, poor mic), not a contradiction.
    """

    session_id: str
    mode: Literal["live", "demo"] = "live"
    state: DriverRiskState
    fatigue_risk: float
    engagement: float
    confidence: float
    response_latency_ms: Optional[float] = None
    silence_detected: bool
    recent_delayed_responses: int
    slow_responses: int = 0
    missed_responses: int = 0
    baseline_latency_ms: Optional[float] = None
    baseline_samples: int = 0
    last_interaction_at: Optional[str] = None
    evidence: list[str]
    conversation_state: ConversationStateName
    last_question: str
    language: str = "en-IN"
    last_intent: str = ""
    driver_initiated_count: int = 0
    message: str
    audio_healthy: bool
    cooldown_remaining_s: float = 0.0
    interventions_triggered: int = 0
    questions_asked: int = 0
    recent_log: list[LogEntry] = Field(default_factory=list)
    simulated: bool = False


# Compatibility alias — the client used to call this FatigueState
FatigueState = DriverState


# --------------------------------------------------------------------------
# Config
# --------------------------------------------------------------------------


# --------------------------------------------------------------------------
# Temporary stops & journey resumption
# --------------------------------------------------------------------------

# Compact, serializable snapshot of a calculated route. Full scored route
# responses are returned separately for the map; the journey state keeps this
# so the original route is retained for reference and the active route can be
# swapped without ever mutating the original destination.
class RouteSnapshot(BaseModel):
    start: list[float]
    end: list[float]
    geometry: list[list[float]]  # [lat, lon] pairs
    distance_km: float
    duration_min: float
    overall_score: float
    overall_risk: str
    overall_color: str
    source: str = "unknown"
    provider: str = "unknown"
    computed_at: str = Field(default_factory=utcnow)

    @classmethod
    def from_response(cls, route: "RouteResponse") -> "RouteSnapshot":
        return cls(
            start=list(route.start),
            end=list(route.end),
            geometry=[list(p) for p in route.geometry],
            distance_km=route.distance_km,
            duration_min=route.duration_min,
            overall_score=route.overall_score,
            overall_risk=route.overall_risk,
            overall_color=route.overall_color,
            source=route.source,
            provider=route.provider,
            computed_at=route.computed_at,
        )


MedicalSafetyState = Literal[
    "none",
    "dizziness_detected",
    "safety_instructions_issued",
    "awaiting_safe_stop_confirmation",
    "safely_stopped",
    "hospital_results_available",
    "hospital_route_ready",
    "emergency_required",
]

MedicalSafetyResultsStatus = Literal["not_searched", "available", "unavailable"]

ExpectedResponseState = Literal[
    "language_selection",
    "place_search",
    "place_selection",
    "destination_confirmation",
    "journey_resume_confirmation",
    "safe_stop_confirmation",
    "ordinary_conversation",
    "idle",
]


class JourneyState(BaseModel):
    """Explicit journey model.

    The original destination/route are NEVER overwritten by a temporary stop.
    `temporary_*` is the only block a cafe/restaurant selection mutates
    (replacement of a previous temporary stop is allowed). Resuming always
    recalculates the original route from the driver's latest GPS position and
    never restores stale geometry blindly.
    """

    session_id: str
    original_destination: Optional[str] = None
    original_destination_coordinates: Optional[list[float]] = None
    original_route: Optional[RouteSnapshot] = None
    temporary_destination: Optional[PlaceResult] = None
    temporary_route: Optional[RouteSnapshot] = None
    active_route: Optional[RouteSnapshot] = None
    journey_status: Literal["original", "visiting_stop", "resuming"] = "original"
    stop_status: Literal["not_active", "en_route", "arrived", "ended"] = "not_active"
    # Medical-safety gate for dizziness. Hospital discovery and route preview
    # never unlock navigation until safe_stop_confirmed is set by an explicit
    # driver confirmation. The original journey fields above are untouched.
    medical_safety_state: MedicalSafetyState = "none"
    medical_safety_results_status: MedicalSafetyResultsStatus = "not_searched"
    safe_stop_confirmed: bool = False
    medical_safety_hospitals: list[PlaceResult] = Field(default_factory=list)
    search_context: list[PlaceResult] = Field(default_factory=list)
    search_context_query: str = ""
    search_context_at: str = ""
    pending_permanent_change: Optional[str] = None
    pending_stop_candidate: Optional[PlaceResult] = None
    expected_response: ExpectedResponseState = "idle"
    updated_at: str = Field(default_factory=utcnow)


class JourneyUpdateResponse(BaseModel):
    reply: str
    state: JourneyState
    action: str = "none"  # select_place | resume_journey | cancel_temp |
    # change_destination | arrival | none
    route: Optional[RouteSnapshot] = None  # active route to render (if any)
    route_response: Optional[RouteResponse] = None  # full scored route (map)
    arrived: bool = False
    error_code: Optional[str] = None
    original_destination_preserved: bool = True


class ArrivalRequest(BaseModel):
    session_id: str
    lat: float
    lon: float
    gps_status: Optional[str] = None


class JourneyResumeRequest(BaseModel):
    session_id: str
    lat: float
    lon: float


class FatigueChatRequest(BaseModel):
    """Bidirectional conversational turn.

    The driver may speak first (driver_text), or the orchestrator may be
    issuing a proactive prompt (intent="question") or reacting to a reply
    (intent="reply"). The backend attaches driver-state + road context so
    the LLM answers contextually but can never touch the fatigue engine.
    """

    session_id: str = ""
    # question | reply | freeform | driver_initiated
    intent: str = "freeform"
    companion: bool = False  # Sleep Drive: keep the driver talking
    messages: list[dict] = Field(default_factory=list)  # [{"role", "content"}]
    driver_text: str = ""  # what the driver just said (may be empty)
    language: str = "en-IN"
    road_context: Optional[dict] = None  # overall_risk / score / reasons
    # Optional latest journey snapshot (original + temporary) so a
    # reconnected/reloaded client can restore the journey without the
    # backend losing it.
    journey: Optional[JourneyState] = None
    # Optional live location / route context for SerpApi place searches.
    lat: Optional[float] = None
    lon: Optional[float] = None
    location_hint: Optional[str] = None
    route_start: Optional[list[float]] = None  # [lat, lon]
    route_end: Optional[list[float]] = None  # [lat, lon]
    route_geometry: list[list[float]] = Field(default_factory=list)  # [lat, lon] pairs
    destination: Optional[str] = None
    gps_status: Optional[str] = None  # available | denied | unavailable | timeout | unsupported | stale
    location_accuracy_m: Optional[float] = Field(default=None, ge=0)
    location_timestamp: Optional[float] = None  # browser timestamp in milliseconds


class PlaceSearchRequest(BaseModel):
    query: str
    language: str = "en-IN"
    lat: Optional[float] = None
    lon: Optional[float] = None
    location_hint: Optional[str] = None
    route_start: Optional[list[float]] = None
    route_end: Optional[list[float]] = None
    route_geometry: list[list[float]] = Field(default_factory=list)
    destination: Optional[str] = None
    gps_status: Optional[str] = None
    location_accuracy_m: Optional[float] = Field(default=None, ge=0)
    location_timestamp: Optional[float] = None
    exact_place: bool = False
    limit: int = 5


class PlaceResult(BaseModel):
    title: str
    address: str = ""
    lat: Optional[float] = None
    lon: Optional[float] = None
    rating: Optional[float] = None
    review_count: Optional[int] = None
    types: list[str] = Field(default_factory=list)
    open_now: Optional[bool] = None  # None = not confirmed by the provider
    drive_through: Optional[bool] = None  # None = could not be verified
    distance_km: Optional[float] = None  # distance from driver/route
    route_detour_km: Optional[float] = None  # approx. extra drive to stop
    relevance_score: float = 0.0
    notes: list[str] = Field(default_factory=list)
    # Medical-safety fields. True only when the provider confirms emergency
    # services; None means the provider did not say either way.
    emergency_confirmed: Optional[bool] = None
    eta_min: Optional[float] = None  # road ETA when a live matrix answered


class AssistantSearchResponse(BaseModel):
    query: str
    search_query: str = ""
    params: dict = Field(default_factory=dict)
    results: list[PlaceResult] = Field(default_factory=list)
    recommendation: str = ""
    source: str = "serpapi"
    geoapify_used: bool = False
    notes: list[str] = Field(default_factory=list)
    error: Optional[str] = None
    error_code: Optional[str] = None


class FatigueChatResponse(BaseModel):
    reply: str
    source: Literal["groq", "ai", "scripted"]
    intent: str = "GENERAL_CONVERSATION"  # classified intent
    language: str = "en-IN"
    # Optional deterministic action proposal. The LLM proposes; the app
    # decides. Never executed directly by the backend.
    action: Optional[dict] = None  # {"type": "music_request" | ...}
    # Temporary-stop / journey-resumption state and the handled action.
    # The backend is the source of truth; the UI uses this to update the map
    # and to poll for arrival at a temporary stop.
    journey: Optional[JourneyState] = None
    journey_action: Optional[str] = None
    journey_route: Optional[RouteResponse] = None


class TTSRequest(BaseModel):
    text: str
    language: str = "en-IN"


class TTSResponse(BaseModel):
    audio_base64: Optional[str] = None
    format: str = "wav"
    source: Literal["sarvam", "elevenlabs", "browser", "none"] = "none"
    provider: str = "sarvam"
    cached: bool = False
    fallback: bool = False
    fallback_reason: Optional[str] = None
    message: str = ""


class TranscribeRequest(BaseModel):
    language_hint: str = "auto"  # "auto" lets Saaras v3 detect
    mode: str = "transcribe"


class TranscribeResponse(BaseModel):
    transcript: Optional[str] = None
    language_code: Optional[str] = None
    source: Literal["sarvam", "browser", "error"] = "error"
    provider: str = "browser"
    fallback: bool = True
    fallback_reason: Optional[str] = None
    error: str = ""
    error_code: Optional[str] = None
    http_status: Optional[int] = None


class ConfigResponse(BaseModel):
    safety_weights: dict[str, float]
    fatigue_thresholds: dict
    risk_levels: dict[str, dict]
    segment_target_meters: float
    max_segments: int
    hazard_radius_m: float
    risk_match_radius_m: float
    emergency_countdown_seconds: int
    providers: dict[str, str]  # e.g. {"routing": "osrm", "hospitals": "demo"}
    api_keys_configured: list[str]
