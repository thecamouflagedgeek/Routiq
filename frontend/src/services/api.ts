import type {
  DriverState,
  EmergencyResponse,
  EmergencyRoute,
  FatigueChatRequest,
  FatigueChatResponse,
  FatigueEventType,
  FatigueState,
  FatigueThresholds,
  GeocodeResult,
  Hazard,
  Hospital,
  JourneyState,
  JourneyUpdateResponse,
  LogEntry,
  LatLng,
  RouteResponse,
  TrafficResponse,
  TrafficRoutesResponse,
  TranscribeResponse,
  TTSResponse,
} from '../types'
import { buildRouteQuery } from '../lib/routeQuery.ts'
import { SttHttpError, classifySttStatus } from './audio/sttErrors.ts'

const API_BASE_URL = import.meta.env?.VITE_API_URL || 'http://localhost:8000'

/**
 * Abort a fetch after `timeoutMs` so a hung backend can never wedge a
 * conversational turn or leave a promise dangling forever. Long-running
 * calls (TTS synthesis) get a larger budget than chat.
 */
export async function request<T>(path: string, init?: RequestInit, timeoutMs = 20000): Promise<T> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), timeoutMs)
  const signal = init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal
  const url = `${API_BASE_URL}${path.startsWith('/api') ? path : `/api${path}`}`
  try {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json' },
      ...init,
      signal,
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`API ${res.status}: ${body.slice(0, 200)}`)
    }
    return res.json() as Promise<T>
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('Request timed out. Please try again.')
    }
    throw error
  } finally {
    window.clearTimeout(timer)
  }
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

export const roadPhotoUrl = (id: string) => API_BASE_URL + '/api/hazards/photos/' + encodeURIComponent(id)

let participant: Promise<string> | undefined

async function enroll(): Promise<string> {
  const key = 'routiq.civic.credential'
  const saved = localStorage.getItem(key)
  if (saved) return saved
  const { token } = await request<{token: string}>('/hazards/participant', {method: 'POST'})
  localStorage.setItem(key, token)
  return token
}

async function civicWrite(path: string, body: object, signal?: AbortSignal): Promise<Hazard> {
  let retriedCredential = false
  while (true) {
    try {
      const token = await (participant ??= enroll())
      if (body instanceof FormData) return await request<Hazard>(path, {
        method: 'POST', signal, body, headers: { Authorization: 'Bearer ' + token },
      }, 60000)
      return await request<Hazard>(path, { method: 'POST', signal, body: JSON.stringify(body),
        headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token} })
    } catch (error) {
      const unauthorized = error instanceof Error && error.message.startsWith('API 401:')
      if (unauthorized) localStorage.removeItem('routiq.civic.credential')
      participant = undefined
      if (unauthorized && !retriedCredential) {
        retriedCredential = true
        continue
      }
      throw error
    }
  }
}

export const api = {
  geocode(query: string, signal?: AbortSignal, near?: [number, number]): Promise<GeocodeResult[]> {
    const bias = near ? `&lat=${near[0]}&lon=${near[1]}` : ''
    return request<GeocodeResult[]>(`/geocode?q=${encodeURIComponent(query)}${bias}`, signal ? { signal } : undefined)
  },

  reverseGeocode(lat: number, lon: number): Promise<GeocodeResult> {
    return request<GeocodeResult>(`/reverse-geocode?lat=${lat}&lon=${lon}`)
  },

  async getRoute(start: [number, number], end: [number, number], via?: [number, number]): Promise<RouteResponse> {
    return request<RouteResponse>(`/route?${buildRouteQuery(start, end, via)}`)
  },

  /** The same route as getRoute first, then any different ones. */
  async getRouteOptions(start: [number, number], end: [number, number]): Promise<RouteResponse[]> {
    return request<RouteResponse[]>(`/route/options?${buildRouteQuery(start, end)}`, undefined, 25000)
  },

  getTraffic({ geometry, start, end }: RouteResponse): Promise<TrafficResponse> {
    return request<TrafficResponse>('/route/traffic', { method: 'POST', body: JSON.stringify({ routes: [geometry], start, end }) }, 30000)
  },

  /** The quickest routes now. `shown` are the safety routes, which it will not simply repeat. */
  getTrafficRoutes(start: LatLng, end: LatLng, shown: RouteResponse[]): Promise<TrafficRoutesResponse> {
    return request<TrafficRoutesResponse>('/route/traffic/routes', {
      method: 'POST',
      body: JSON.stringify({ start, end, shown: shown.slice(0, 3).map(r => r.geometry) }),
    }, 45000)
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
    road_segment_id?: string | null
    accuracy_m?: number
    location_timestamp?: number
  }, photos: File[] = []): Promise<Hazard> {
    if (photos.length) {
      const form = new FormData()
      for (const [key, value] of Object.entries(h))
        if (value != null) form.append(key, String(value))
      for (const photo of photos) form.append('photos', photo)
      return civicWrite('/hazards/photos', form)
    }
    return civicWrite('/hazards', h)
  },

  addHazardEvidence(id: string, description: string, photos: File[],
                    fix: { lat: number; lon: number; accuracy_m: number; location_timestamp: number }): Promise<Hazard> {
    const form = new FormData()
    form.append('description', description)
    form.append('lat', String(fix.lat))
    form.append('lon', String(fix.lon))
    form.append('accuracy_m', String(fix.accuracy_m))
    form.append('location_timestamp', String(fix.location_timestamp))
    for (const photo of photos) form.append('photos', photo)
    return civicWrite('/hazards/' + encodeURIComponent(id) + '/evidence', form)
  },

  civicSubmit(draft: import('./audio/assistSession').CivicDraft, signal?: AbortSignal) {
    if ('id' in draft) {
      const {id, ...vote} = draft
      return civicWrite('/hazards/' + encodeURIComponent(id) + '/vote', vote, signal)
    }
    return civicWrite('/hazards', draft, signal)
  },

  getHospitals(lat: number, lon: number): Promise<Hospital[]> {
    return request<Hospital[]>(`/hospitals?lat=${lat}&lon=${lon}`)
  },

  activateEmergency(lat: number, lon: number, radiusKm?: number): Promise<EmergencyResponse> {
    // Places and Matrix each honour the backend's 5s Geoapify timeout.
    return request<EmergencyResponse>(
      '/emergency/activate',
      {
        method: 'POST',
        body: JSON.stringify({ lat, lon, radius_km: radiusKm }),
      },
      15000,
    )
  },

  async getEmergencyRoute(
    start: [number, number],
    end: [number, number],
    hospitalId?: string,
  ): Promise<EmergencyRoute> {
    const h = hospitalId ? `&hospital_id=${encodeURIComponent(hospitalId)}` : ''
    return request<EmergencyRoute>(`/emergency/route?${buildRouteQuery(start, end)}${h}`)
  },

  /**
   * FIX: this previously took a single `thresholds` parameter but referenced
   * a nonexistent `opts` variable in its body — a ReferenceError thrown
   * synchronously (before any Promise was returned) every time this was
   * called as `createFatigueSession({ mode, thresholds, language })` from
   * ConversationManager.start(). Because the throw happened synchronously,
   * it was NOT caught by the `.catch()` chained onto the call site — it blew
   * straight up through start() as an uncaught exception, aborting session
   * creation entirely. `sessionId` was then never set, so every later
   * `/fatigue/event` call went out with an empty/invalid session_id, which
   * is what the backend's 422 was actually rejecting.
   */
  createFatigueSession(opts?: {
    mode?: 'live' | 'demo'
    thresholds?: Record<string, number> | Partial<FatigueThresholds>
    language?: string
  }): Promise<FatigueState> {
    return request<FatigueState>('/fatigue/session', {
      method: 'POST',
      body: JSON.stringify({
        driver_name: 'Demo Driver',
        mode: opts?.mode ?? 'live',
        thresholds: opts?.thresholds,
        language: opts?.language ?? 'en-IN',
      }),
    })
  },

  fatigueEvent(event: {
    session_id: string
    event_type: FatigueEventType
    latency_ms?: number | null
    response_duration_ms?: number | null
    speech_confidence?: number | null
    speech_rate_wpm?: number | null
    transcript?: string | null
    prompt_id?: string | null
    error_code?: string | null
    simulated?: boolean
  }): Promise<DriverState> {
    return request<DriverState>('/fatigue/event', {
      method: 'POST',
      body: JSON.stringify(event),
    })
  },

  getFatigueState(sessionId: string): Promise<DriverState> {
    return request<DriverState>(`/fatigue/state/${sessionId}`)
  },

  getFatigueEvents(sessionId: string): Promise<{ session_id: string; events: LogEntry[] }> {
    return request(`/fatigue/session/${sessionId}/events`)
  },

  fatigueChat(opts: FatigueChatRequest): Promise<FatigueChatResponse> {
    // Chat turns must resolve fast — 12s covers retries + backoff, never hangs.
    return request<FatigueChatResponse>(
      '/fatigue/chat',
      {
        method: 'POST',
        body: JSON.stringify(opts),
      },
      12000,
    )
  },

  /** Sarvam Saaras v3 STT — returns transcript + detected language, or
   *  source="error" so the caller falls back to browser speech. */
  async fatigueTranscribe(blob: Blob, languageHint = 'auto', signal?: AbortSignal): Promise<TranscribeResponse> {
    const form = new FormData()
    form.append('file', blob, 'speech.wav')
    form.append('language_hint', languageHint)
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 20000)
    try {
      const res = await fetch(`${API_BASE_URL}/api/fatigue/audio/transcribe`, {
        method: 'POST',
        body: form,
        signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
      })
      if (!res.ok) {
        const category = classifySttStatus(res.status)
        throw new SttHttpError(res.status, category, `API ${res.status}: ${category}`)
      }
      const data = (await res.json()) as TranscribeResponse
      return {
        ...data,
        provider: data.provider ?? 'sarvam',
        fallback: Boolean(data.fallback),
        http_status: typeof data.http_status === 'number' ? data.http_status : res.status,
      }
    } finally {
      window.clearTimeout(timer)
    }
  },

  /** Sarvam Bulbul v3 TTS — base64 audio, or source="browser" fallback. */
  fatigueTTS(text: string, language: string): Promise<TTSResponse> {
    // Synthesis is the slowest call in the loop (Sarvam render + retries).
    return request<TTSResponse>(
      '/fatigue/tts',
      {
        method: 'POST',
        body: JSON.stringify({ text, language }),
      },
      25000,
    ).then((data) => ({
      ...data,
      provider: data.provider ?? 'sarvam',
      fallback: Boolean(data.fallback),
    }))
  },

  getElevenLabsToken(): Promise<{ signed_url: string }> {
    return request('/elevenlabs/token')
  },

  getLiveKitToken(payload?: { identity?: string; room_name?: string }): Promise<{
    token: string
    room_name: string
    identity: string
    url: string
    provider: string
  }> {
    return request('/livekit/token', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    })
  },

  getConfig(): Promise<{
    safety_weights: Record<string, number>
    providers: Record<string, string>
    api_keys_configured: string[]
  }> {
    return request('/config')
  },

  journeyArrival(payload: {
    session_id: string
    lat: number
    lon: number
    gps_status?: string
  }): Promise<JourneyUpdateResponse> {
    return request<JourneyUpdateResponse>('/journey/arrival', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  journeyGet(sessionId: string): Promise<JourneyState> {
    return request<JourneyState>(`/journey/${encodeURIComponent(sessionId)}`)
  },

  journeyResume(
    sessionId: string,
    lat: number,
    lon: number,
  ): Promise<JourneyUpdateResponse> {
    return request<JourneyUpdateResponse>('/journey/resume', {
      method: 'POST',
      body: JSON.stringify({ session_id: sessionId, lat, lon }),
    })
  },
}
