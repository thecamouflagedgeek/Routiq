import { API_BASE } from '../config'
import type {
  EmergencyResponse,
  FatigueState,
  GeocodeResult,
  Hazard,
  Hospital,
  RouteResponse,
} from '../types'

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`API ${res.status}: ${body.slice(0, 200)}`)
  }
  return res.json() as Promise<T>
}

/** Turn a thrown request error into something a driver can act on. */
export function friendlyError(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback
  if (/failed to fetch|networkerror|load failed/i.test(error.message)) {
    return 'Can’t reach the Routiq server. Check your connection and try again.'
  }
  if (/timed out/i.test(error.message)) return 'This is taking too long. Please try again.'
  return fallback
}

export const api = {
  geocode(query: string, signal?: AbortSignal, near?: [number, number]): Promise<GeocodeResult[]> {
    const bias = near ? `&lat=${near[0]}&lon=${near[1]}` : ''
    return request<GeocodeResult[]>(`/geocode?q=${encodeURIComponent(query)}${bias}`, signal ? { signal } : undefined)
  },

  reverseGeocode(lat: number, lon: number): Promise<GeocodeResult> {
    return request<GeocodeResult>(`/reverse-geocode?lat=${lat}&lon=${lon}`)
  },

  getRoute(start: [number, number], end: [number, number], via?: [number, number]): Promise<RouteResponse> {
    const q = `start_lat=${start[0]}&start_lon=${start[1]}&end_lat=${end[0]}&end_lon=${end[1]}`
    return request<RouteResponse>(`/route?${q}${via ? `&via_lat=${via[0]}&via_lon=${via[1]}` : ''}`)
  },

  /** The same route as getRoute first, then any different ones. */
  getRouteOptions(start: [number, number], end: [number, number]): Promise<RouteResponse[]> {
    const q = `start_lat=${start[0]}&start_lon=${start[1]}&end_lat=${end[0]}&end_lon=${end[1]}`
    return request<RouteResponse[]>(`/route/options?${q}`, undefined, 25000)
  },

  getHazards(lat: number, lon: number, radiusM = 5000, limit = 60): Promise<Hazard[]> {
    return request<Hazard[]>(`/hazards?lat=${lat}&lon=${lon}&radius_m=${radiusM}&limit=${limit}`)
  },

  submitHazard(h: {
    type: string
    severity: string
    lat: number
    lon: number
    description: string
  }): Promise<Hazard> {
    return request<Hazard>('/hazards', { method: 'POST', body: JSON.stringify(h) })
  },

  getHospitals(lat: number, lon: number): Promise<Hospital[]> {
    return request<Hospital[]>(`/hospitals?lat=${lat}&lon=${lon}`)
  },

  activateEmergency(lat: number, lon: number): Promise<EmergencyResponse> {
    return request<EmergencyResponse>('/emergency/activate', {
      method: 'POST',
      body: JSON.stringify({ lat, lon }),
    })
  },

  createFatigueSession(thresholds?: Record<string, number>): Promise<FatigueState> {
    return request<FatigueState>('/fatigue/session', {
      method: 'POST',
      body: JSON.stringify({ driver_name: 'Demo Driver', thresholds }),
    })
  },

  fatigueEvent(event: {
    session_id: string
    event_type: string
    latency_seconds?: number
    response_duration?: number
    transcript?: string
    simulated?: boolean
  }): Promise<FatigueState> {
    return request<FatigueState>('/fatigue/event', {
      method: 'POST',
      body: JSON.stringify(event),
    })
  },

  fatigueChat(opts: {
    intent: 'question' | 'reply' | 'freeform'
    session_id?: string
    messages: { role: string; content: string }[]
  }): Promise<{ reply: string; source: 'ai' | 'scripted' }> {
    return request('/fatigue/chat', { method: 'POST', body: JSON.stringify(opts) })
  },

  getConfig(): Promise<{
    safety_weights: Record<string, number>
    providers: Record<string, string>
    api_keys_configured: string[]
  }> {
    return request('/config')
  },
}
