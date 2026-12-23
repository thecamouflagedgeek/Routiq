import type { DriverRiskState, HazardSeverity, HazardType, Place, RiskLevel } from './types'

export const API_BASE = import.meta.env?.VITE_API_URL || 'http://localhost:8000'
export const CIVIC_ALERT_METERS = Math.min(2000, Math.max(100, Number(import.meta.env?.VITE_CIVIC_ALERT_METERS) || 500))

// ---------------------------------------------------------------------------
// Risk palette (matches backend risk_level_for thresholds)
// ---------------------------------------------------------------------------
export function safetyLabel(level: RiskLevel): string {
  return RISK_META[level]?.label ?? level
}

/** Safety has its own scale: on a map, green, yellow and red are read as traffic. */
export const RISK_META: Record<RiskLevel, { color: string; ink: string; label: string }> = {
  SAFE: { color: '#5ad0f7', ink: 'var(--safety-safe)', label: 'Safe' },
  MODERATE: { color: '#8f7cf5', ink: 'var(--safety-moderate)', label: 'Moderate' },
  HIGH: { color: '#c23fe0', ink: 'var(--safety-high)', label: 'High' },
  CRITICAL: { color: '#ff1f96', ink: 'var(--safety-critical)', label: 'Critical' },
}

// ---------------------------------------------------------------------------
// Fatigue thresholds — configurable here (and mirrored to the backend on
// session creation).
// normal ≤3s · mild ≤6s · elevated ≤10s · severe >10s · max wait 12s
// ---------------------------------------------------------------------------
export const DEFAULT_THRESHOLDS = {
  normal_max: 3,
  mild_max: 6,
  elevated_max: 10,
  max_wait_seconds: 12,
  min_response_duration: 0.8,
}

export function latencyBand(
  latency: number,
  t: typeof DEFAULT_THRESHOLDS,
): { band: 'NORMAL' | 'MILD' | 'ELEVATED' | 'SEVERE'; color: string; label: string } {
  if (latency <= t.normal_max) return { band: 'NORMAL', color: '#22c55e', label: 'Normal response' }
  if (latency <= t.mild_max) return { band: 'MILD', color: '#eab308', label: 'Mild concern' }
  if (latency <= t.elevated_max) return { band: 'ELEVATED', color: '#f97316', label: 'Elevated concern' }
  return { band: 'SEVERE', color: '#ef4444', label: 'Severe concern' }
}

// ---------------------------------------------------------------------------
// Demo places for the start/destination picker (defaults match the reference
// design: Beverly Hills -> Santa Monica)
// ---------------------------------------------------------------------------
export const PLACES: Place[] = [
  {
    label: 'Bandra West, Mumbai, Maharashtra, India',
    sublabel: 'Bandra West, Mumbai',
    lat: 19.0596,
    lon: 72.8295,
    city: 'Mumbai',
    name: 'Bandra West',
    formattedAddress: 'Bandra West, Mumbai, Maharashtra, India',
  },
  {
    label: 'Malad West, Mumbai, Maharashtra, India',
    sublabel: 'Malad West, Mumbai',
    lat: 19.1860,
    lon: 72.8485,
    city: 'Mumbai',
    name: 'Malad West',
    formattedAddress: 'Malad West, Mumbai, Maharashtra, India',
  },
  {
    label: 'Andheri East, Mumbai, Maharashtra, India',
    sublabel: 'Andheri East, Mumbai',
    lat: 19.1136,
    lon: 72.8697,
    city: 'Mumbai',
    name: 'Andheri East',
    formattedAddress: 'Andheri East, Mumbai, Maharashtra, India',
  },
  {
    label: 'Borivali West, Mumbai, Maharashtra, India',
    sublabel: 'Borivali West, Mumbai',
    lat: 19.2307,
    lon: 72.8567,
    city: 'Mumbai',
    name: 'Borivali West',
    formattedAddress: 'Borivali West, Mumbai, Maharashtra, India',
  },
  {
    label: 'Dadar West, Mumbai, Maharashtra, India',
    sublabel: 'Dadar West, Mumbai',
    lat: 19.0178,
    lon: 72.8478,
    city: 'Mumbai',
    name: 'Dadar West',
    formattedAddress: 'Dadar West, Mumbai, Maharashtra, India',
  },
  {
    label: 'Goregaon East, Mumbai, Maharashtra, India',
    sublabel: 'Goregaon East, Mumbai',
    lat: 19.1663,
    lon: 72.8526,
    city: 'Mumbai',
    name: 'Goregaon East',
    formattedAddress: 'Goregaon East, Mumbai, Maharashtra, India',
  },
  {
    label: 'Kandivali West, Mumbai, Maharashtra, India',
    sublabel: 'Kandivali West, Mumbai',
    lat: 19.2074,
    lon: 72.8349,
    city: 'Mumbai',
    name: 'Kandivali West',
    formattedAddress: 'Kandivali West, Mumbai, Maharashtra, India',
  },
  {
    label: 'Powai, Mumbai, Maharashtra, India',
    sublabel: 'Powai, Mumbai',
    lat: 19.1176,
    lon: 72.9060,
    city: 'Mumbai',
    name: 'Powai',
    formattedAddress: 'Powai, Mumbai, Maharashtra, India',
  },
]

export const DEFAULT_START = PLACES[0]
export const DEFAULT_END = PLACES[1]

export const DEFAULT_HOME_PLACE: Place = {
  label: 'Home',
  sublabel: 'Malad West, Mumbai',
  lat: 19.186,
  lon: 72.8485,
  city: 'Mumbai',
  name: 'Malad West',
}

export const DEFAULT_WORK_PLACE: Place = {
  label: 'Work',
  sublabel: 'BKC, Bandra East, Mumbai',
  lat: 19.0657,
  lon: 72.8687,
  city: 'Mumbai',
  name: 'BKC Bandra East',
}

export const DEFAULT_MAP_CENTER: [number, number] = [19.1000, 72.8500]
export const DEFAULT_ZOOM = 12

// ---------------------------------------------------------------------------
// Hazard metadata
// ---------------------------------------------------------------------------
export const HAZARD_TYPES: { value: HazardType; label: string }[] = [
  { value: 'pothole', label: 'Pothole' },
  { value: 'poor_road', label: 'Poor road surface' },
  { value: 'accident', label: 'Accident' },
  { value: 'construction', label: 'Road works' },
  { value: 'congestion', label: 'Heavy traffic' },
  { value: 'road_blockage', label: 'Road blocked' },
  { value: 'sharp_turn', label: 'Sharp turn' },
  { value: 'signal_failure', label: 'Traffic signal failure' },
  { value: 'dangerous_intersection', label: 'Dangerous junction' },
  { value: 'low_visibility', label: 'Low visibility' },
  { value: 'poor_lighting', label: 'Poor lighting' },
  { value: 'flooding', label: 'Flooding' },
  { value: 'other', label: 'Something else' },
]

/** color fills the sign, glyph is drawn on it, ink is for readable text. */
export const SEVERITY_META: Record<HazardSeverity, { color: string; glyph: string; ink: string; label: string }> = {
  low: { color: '#eab308', glyph: '#0f172a', ink: 'var(--ink-moderate)', label: 'Low' },
  medium: { color: '#f97316', glyph: '#0f172a', ink: 'var(--ink-high)', label: 'Moderate' },
  high: { color: '#ef4444', glyph: '#0f172a', ink: 'var(--ink-critical)', label: 'High' },
  critical: { color: '#8a1538', glyph: '#ffffff', ink: 'var(--ink-severe)', label: 'Critical' },
}

// ---------------------------------------------------------------------------
// Misc UI strings
// ---------------------------------------------------------------------------
export const DISCLAIMER =
  'Scores are estimates based on past accident data and live conditions. They are not a guarantee.'

export const LANGUAGES: { code: string; label: string; native: string }[] = [
  { code: 'auto', label: 'Auto-detect', native: 'Auto' },
  { code: 'en-IN', label: 'English', native: 'English' },
  { code: 'hi-IN', label: 'हिंदी', native: 'Hindi' },
  { code: 'ta-IN', label: 'தமிழ்', native: 'Tamil' },
  { code: 'te-IN', label: 'తెలుగు', native: 'Telugu' },
  { code: 'kn-IN', label: 'ಕನ್ನಡ', native: 'Kannada' },
  { code: 'ml-IN', label: 'മലയാളം', native: 'Malayalam' },
  { code: 'mr-IN', label: 'मराठी', native: 'Marathi' },
  { code: 'bn-IN', label: 'বাংলা', native: 'Bengali' },
  { code: 'gu-IN', label: 'ગુજરાતી', native: 'Gujarati' },
  { code: 'pa-IN', label: 'ਪੰਜਾਬੀ', native: 'Punjabi' },
  { code: 'od-IN', label: 'ଓଡ଼ିଆ', native: 'Odia' },
]

export const RISK_STATE_META: Record<
  DriverRiskState,
  { color: string; riskLabel: RiskLevel; description: string }
> = {
  NORMAL: { color: '#22c55e', riskLabel: 'SAFE', description: 'Responses close to personal baseline' },
  ATTENTION: { color: '#eab308', riskLabel: 'MODERATE', description: 'One or more responses noticeably slower' },
  ELEVATED: { color: '#f97316', riskLabel: 'HIGH', description: 'Repeated delays / reduced engagement' },
  HIGH_CONCERN: { color: '#ef4444', riskLabel: 'CRITICAL', description: 'Repeated severe delays or prolonged non-response' },
}

export const EMERGENCY_SEARCH_RADIUS_KM = 15

const _devLocRaw = import.meta.env?.VITE_DEV_LOCATION as string | undefined
const _devLocParts = (_devLocRaw ?? '').split(',').map((p) => Number(p.trim()))
export const DEV_LOCATION: { lat: number; lon: number } | null =
  _devLocParts.length === 2 &&
  Number.isFinite(_devLocParts[0]) &&
  Number.isFinite(_devLocParts[1]) &&
  Math.abs(_devLocParts[0]) <= 90 &&
  Math.abs(_devLocParts[1]) <= 180
    ? { lat: _devLocParts[0], lon: _devLocParts[1] }
    : null
