export type LatLng = [number, number]

export type RiskLevel = 'SAFE' | 'MODERATE' | 'HIGH' | 'CRITICAL'

export type HazardType =
  | 'signal_failure'
  | 'pothole'
  | 'poor_lighting'
  | 'accident'
  | 'road_blockage'
  | 'construction'
  | 'flooding'
  | 'dangerous_intersection'
  | 'congestion'
  | 'sharp_turn'
  | 'poor_road'
  | 'low_visibility'
  | 'other'

export type HazardSeverity = 'low' | 'medium' | 'high' | 'critical'

export interface Hazard {
  id: string
  type: HazardType
  severity: HazardSeverity
  lat: number
  lon: number
  description: string
  road_segment_id?: string | null
  source: 'demo' | 'user' | 'dataset'
  reported_at: string
  updated_at?: string | null
  accuracy_m?: number | null
  last_confirmed_at?: string | null
  expires_at?: string | null
  confirmations?: number
  disputes?: number
  status?: 'unverified' | 'corroborated' | 'disputed' | 'expired' | 'resolved' | null
  confidence?: number | null
  risk_points?: number | null
  observations?: { description: string; photos: string[]; created_at: string }[]
  distance_m?: number | null
  /** The evidence behind an accident record. */
  detail?: string | null
}

export interface FactorExplanation {
  factor: string
  score: number
  impact: number
  detail: string
}

export interface Segment {
  id: number
  name: string
  geometry: LatLng[]
  start: LatLng
  end: LatLng
  distance_km: number
  safety_score: number
  risk_level: RiskLevel
  risk_color: string
  factors: Record<string, number>
  explanation: FactorExplanation[]
  recommendation: string
  hazards: Hazard[]
  risk_locations: RiskLocationMatch[]
}

export type RiskLocationSource =
  | 'HIGH_RISK_CORRIDOR'
  | 'BLACKSPOT_JUNCTION'
  | 'PREDICTED_BLACKSPOT'

export const RISK_LOCATION_SOURCE_LABELS: Record<RiskLocationSource, string> = {
  HIGH_RISK_CORRIDOR: 'High-risk corridor',
  BLACKSPOT_JUNCTION: 'Blackspot junction',
  PREDICTED_BLACKSPOT: 'Pedestrian blackspot',
}

export interface RiskLocationMatch {
  id: string
  source: RiskLocationSource
  type: string
  name: string
  latitude: number
  longitude: number
  distance_m: number
  risk_score: number
  risk_level: RiskLevel
  accident_count?: number | null
  period?: string | null
  detail: string
}

/** One manoeuvre from the routing provider, placed on the route geometry. */
export interface RouteStepDetail {
  maneuver: string
  instruction: string
  name: string
  index: number
  distance_m: number
  duration_s: number
}

/** live = provider traffic delay; approximated = congestion-aware model;
 *  none = ordinary routing with no traffic data. */
export type RouteTrafficSource = 'live' | 'approximated' | 'none'

export type TrafficLevel = 'light' | 'moderate' | 'heavy'
/** Current traffic for each route asked about; null when there is no reading for that road. */
export interface TrafficResponse {
  source: 'tomtom' | 'google'
  checked_at: string
  routes: (RouteTraffic | null)[]
}
export interface RouteTraffic {
  duration_min: number
  usual_min?: [number, number] | null
  pieces: { level: TrafficLevel; distance_km: number; geometry: LatLng[] }[]
}
/** Routes chosen by live traffic, quickest first, each with its traffic. */
export interface TrafficRoutesResponse {
  source: 'tomtom' | 'google'
  checked_at: string
  routes: RouteResponse[]
  traffic: RouteTraffic[]
  /** Traffic on the routes that were sent along. */
  shown: (RouteTraffic | null)[]
}

export interface RouteResponse {
  source: 'live' | 'demo'
  provider: string
  start: LatLng
  end: LatLng
  distance_km: number
  duration_min: number
  geometry: LatLng[]
  segments: Segment[]
  overall_score: number
  overall_risk: RiskLevel
  overall_color: string
  hazards: Hazard[]
  scoring_traffic?: number | null
  traffic_source?: RouteTrafficSource
  /** Missing on routes stored before turn data existed; empty when the provider has none. */
  steps?: RouteStepDetail[]
  weather?: {
    main: string
    description: string
    temp_c: number
    is_night: boolean
    source: 'live' | 'demo'
  } | null
  computed_at: string
}

/** One selectable ride option shown in the bottom sheet + drawn on the map.
 * Structurally compatible with RouteResponse so the map can render it as-is. */
export interface RouteAlternative {
  id: string
  name: string
  start: LatLng
  end: LatLng
  distance_km: number
  duration_min: number
  overall_score: number
  overall_risk: RiskLevel
  overall_color: string
  source: 'live' | 'demo'
  provider: string
  geometry: LatLng[]
  segments: Segment[]
  hazards: Hazard[]
  traffic_source?: RouteTrafficSource
  computed_at: string
}

export interface Hospital {
  id: string
  name: string
  address: string
  lat: number
  lon: number
  distance_km: number
  // null when OSRM produced no valid driving route — never a fabricated value
  eta_min: number | null
  phone: string
  source: 'live' | 'demo'
  eta_source: 'live' | 'estimated' | 'unavailable'
}

export interface RouteStep {
  instruction: string
  distance_m: number
  name: string
}

export interface EmergencyRoute {
  source: 'live' | 'demo'
  provider: string
  start: LatLng
  end: LatLng
  distance_km: number
  duration_min: number
  geometry: LatLng[]
  steps: RouteStep[]
  hospital_id: string
  computed_at: string
}

export interface EmergencyResponse {
  emergency_number: string
  region: string
  message: string
  map_link: string
  countdown_seconds: number
  hospitals: Hospital[]
  search_radius_km: number
  hospitals_source: string
  activated_at: string
}

// --------------------------------------------------------------------------
// Sleep Drive — conversational driver-engagement model
// --------------------------------------------------------------------------

// What the conversational orchestrator is doing right now. The Conversation
// Manager owns turn-taking / barge-in / permissions / language, so the
// vocabulary is richer than the engine's check-in loop.
export type ConversationStateName =
  | 'IDLE'
  | 'CHECK_IN'
  | 'WAITING_FOR_RESPONSE'
  | 'ANALYZING'
  | 'INTERVENTION'
  | 'QUIET_MONITORING'
  | 'LISTENING'
  | 'PROCESSING'
  | 'AI_SPEAKING'
  | 'WAITING_FOR_USER'
  | 'MUSIC_PERMISSION'
  | 'SAFETY_CHECK'
  | 'ESCALATION'
  | 'ERROR'

// Temporal driver-state estimate. Deliberately NOT a binary awake/asleep:
// NORMAL -> ATTENTION -> ELEVATED -> HIGH_CONCERN.
export type DriverRiskState = 'NORMAL' | 'ATTENTION' | 'ELEVATED' | 'HIGH_CONCERN'

export type FatigueEventType =
  | 'session_started'
  | 'prompt_issued'
  | 'speech_started'
  | 'speech_ended'
  | 'response_received'
  | 'driver_initiated'
  | 'intent_detected'
  | 'language_detected'
  | 'language_changed'
  | 'ai_response_generated'
  | 'tts_started'
  | 'tts_finished'
  | 'tts_interrupted'
  | 'tts_failed'
  | 'silence_timeout'
  | 'music_permission_requested'
  | 'music_permission_granted'
  | 'music_permission_denied'
  | 'music_started'
  | 'music_stopped'
  | 'microphone_error'
  | 'audio_failure'
  | 'asr_error'
  | 'intervention_triggered'
  | 'state_changed'
  | 'reset'

export interface LogEntry {
  timestamp: string
  event_type: string
  summary: string
}

/**
 * Clean current-state representation for the Dashboard / Risk Fusion.
 * Risk and confidence are deliberately separate: HIGH risk with LOW
 * confidence (few samples, poor mic) is a real state, not a contradiction.
 */
export interface DriverState {
  session_id: string
  mode: 'live' | 'demo'
  state: DriverRiskState
  fatigue_risk: number
  engagement: number
  confidence: number
  response_latency_ms: number | null
  silence_detected: boolean
  recent_delayed_responses: number
  slow_responses: number
  missed_responses: number
  baseline_latency_ms: number | null
  baseline_samples: number
  last_interaction_at: string | null
  evidence: string[]
  conversation_state: ConversationStateName
  last_question: string
  language: string
  last_intent: string
  driver_initiated_count: number
  message: string
  audio_healthy: boolean
  cooldown_remaining_s: number
  interventions_triggered: number
  questions_asked: number
  recent_log: LogEntry[]
  simulated: boolean
}

// Backwards-compatible alias — the UI previously called this FatigueState.
export type FatigueState = DriverState

export interface FatigueThresholds {
  // absolute latency floors (seconds)
  normal_max: number
  mild_max: number
  elevated_max: number
  max_wait_seconds: number
  min_response_duration: number
  // personal baseline
  baseline_window: number
  min_baseline_samples: number
  min_baseline_seconds: number
  baseline_max_score: number
  // relative deviation vs. baseline
  slow_ratio: number
  severe_ratio: number
  // temporal aggregation / hysteresis
  risk_decay_seconds: number
  risk_attention: number
  risk_elevated: number
  risk_high: number
  // conversational pacing — how long until the NEXT proactive prompt.
  // Healthy drivers get long, slightly randomized quiet periods; the interval
  // shortens as risk rises (risk-adaptive prompting).
  healthy_min_prompt_interval: number
  healthy_max_prompt_interval: number
  attention_prompt_interval: number
  elevated_prompt_interval: number
  critical_prompt_interval: number
}

// --------------------------------------------------------------------------
// Bidirectional conversation — chat / TTS / STT contracts
// --------------------------------------------------------------------------

/** Driver-initiated intents (backend merges Groq semantic + deterministic
 *  safety rules; safety-critical always win). */
export type DriverIntent =
  | 'EMERGENCY'
  | 'MEDICAL_SAFETY'
  | 'FATIGUE_DISCLOSURE'
  | 'COMPANIONSHIP'
  | 'SAFETY_QUERY'
  | 'ROUTE_REQUEST'
  | 'MUSIC_REQUEST'
  | 'LANGUAGE_SWITCH'
  | 'GENERAL_CONVERSATION'
  | 'PROACTIVE_CHECKIN'
  | 'RESPONSE'
  | 'UNKNOWN'

/** Road context attached to chat turns so the LLM can answer contextually
 *  without touching the safety engine. */
export interface RoadContext {
  overall_risk?: string
  overall_score?: number
  reasons?: string[]
  distance_km?: number
  duration_min?: number
  // Optional live location / route context for the assistant's place search
  // and journey-progress answers.
  lat?: number
  lon?: number
  location_hint?: string
  /** normalized browser GPS outcome: available | denied | unavailable |
   *  timeout | unsupported | stale | unknown */
  gps_status?: string
  location_accuracy_m?: number
  location_timestamp?: number
  route_start?: [number, number]
  route_end?: [number, number]
  route_geometry?: [number, number][]
  /** destination label (if known) */
  destination?: string
  /** journey progress 0..1 along the active route */
  progress?: number
  /** remaining distance/time to the destination */
  remaining_km?: number
  remaining_min?: number
}

export interface PlaceResult {
  title: string
  address?: string
  lat?: number | null
  lon?: number | null
  rating?: number | null
  review_count?: number | null
  types?: string[]
  open_now?: boolean | null
  drive_through?: boolean | null
  distance_km?: number | null
  route_detour_km?: number | null
  relevance_score?: number
  notes?: string[]
  /** True only when the provider confirms emergency services. */
  emergency_confirmed?: boolean | null
  /** Road ETA when a live matrix answered; never invented. */
  eta_min?: number | null
}

export interface RouteSnapshot {
  start: [number, number]
  end: [number, number]
  geometry: [number, number][]
  distance_km: number
  duration_min: number
  overall_score: number
  overall_risk: string
  overall_color: string
  source?: string
  provider?: string
  computed_at?: string
}

export type MedicalSafetyState =
  | 'none'
  | 'dizziness_detected'
  | 'safety_instructions_issued'
  | 'awaiting_safe_stop_confirmation'
  | 'safely_stopped'
  | 'hospital_results_available'
  | 'hospital_route_ready'
  | 'emergency_required'

export type ExpectedResponseState =
  | 'language_selection'
  | 'place_search'
  | 'place_selection'
  | 'destination_confirmation'
  | 'journey_resume_confirmation'
  | 'safe_stop_confirmation'
  | 'ordinary_conversation'
  | 'idle'

/** Original vs temporary journey state. The original destination/route are
 * never overwritten by a temporary stop; resuming recalculates the original
 * route from the latest GPS position. */
export interface JourneyState {
  session_id: string
  original_destination?: string | null
  original_destination_coordinates?: [number, number] | null
  original_route?: RouteSnapshot | null
  temporary_destination?: PlaceResult | null
  temporary_route?: RouteSnapshot | null
  active_route?: RouteSnapshot | null
  journey_status: 'original' | 'visiting_stop' | 'resuming'
  stop_status: 'not_active' | 'en_route' | 'arrived' | 'ended'
  /** Dizziness safety gate. Navigation stays locked until safe_stop_confirmed. */
  medical_safety_state?: MedicalSafetyState
  medical_safety_results_status?: 'not_searched' | 'available' | 'unavailable'
  safe_stop_confirmed?: boolean
  medical_safety_hospitals?: PlaceResult[]
  search_context: PlaceResult[]
  search_context_query?: string
  search_context_at?: string
  pending_permanent_change?: string | null
  pending_stop_candidate?: PlaceResult | null
  expected_response?: ExpectedResponseState
  updated_at?: string
}

export interface JourneyUpdateResponse {
  reply: string
  state: JourneyState
  action: string
  route?: RouteSnapshot | null
  route_response?: RouteResponse | null
  arrived?: boolean
  error_code?: string | null
  original_destination_preserved?: boolean
}

export interface FatigueChatRequest {
  intent: 'question' | 'reply' | 'freeform' | 'driver_initiated'
  session_id?: string
  messages: { role: string; content: string }[]
  driver_text?: string
  language?: string
  road_context?: RoadContext | null
  /** Latest journey snapshot, so a reloaded/reconnected client restores the
   * original + temporary destinations instead of losing them. */
  journey?: JourneyState | null
  lat?: number | null
  lon?: number | null
  location_hint?: string
  route_start?: [number, number]
  route_end?: [number, number]
  route_geometry?: [number, number][]
  destination?: string
  gps_status?: string
  location_accuracy_m?: number
  location_timestamp?: number
}

export interface FatigueChatResponse {
  reply: string
  source: 'groq' | 'ai' | 'scripted'
  intent: string
  language: string
  action?: {
    type: string
    search?: Record<string, unknown>
    severity?: 'tired' | 'significant' | 'severe'
    fatigue_severity?: 'tired' | 'significant' | 'severe'
    emergency_number?: string
    simulated_call?: boolean
    hospitals?: PlaceResult[]
    state?: string
    medical_safety_state?: MedicalSafetyState
    safe_stop_confirmed?: boolean
    navigation_unlocked?: boolean
    requires_safe_stop_confirmation?: boolean
    route_preview?: boolean
    navigation_started?: boolean
    selected_hospital?: PlaceResult
  } | null
  /** Temporary-stop / journey-resumption state from the backend. */
  journey?: JourneyState | null
  journey_action?: string | null
  journey_route?: RouteResponse | null
}

export interface TTSResponse {
  audio_base64: string | null
  format: string
  source: 'sarvam' | 'elevenlabs' | 'browser' | 'none'
  provider: string
  cached: boolean
  fallback: boolean
  fallback_reason?: string | null
  message: string
}

export interface TranscribeResponse {
  transcript: string | null
  language_code: string | null
  source: 'sarvam' | 'browser' | 'error'
  provider: string
  fallback: boolean
  fallback_reason?: string | null
  error: string
  error_code?: string | null
  http_status?: number | null
}

export interface GeocodeResult {
  name: string
  latitude: number
  longitude: number
  formattedAddress: string
  category?: string
}

export interface Place {
  label: string
  sublabel: string
  lat: number
  lon: number
  city: string
  name?: string
  formattedAddress?: string
  category?: string
}

