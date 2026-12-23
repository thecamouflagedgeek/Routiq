import { Room, RoomEvent, ConnectionState } from 'livekit-client'
import { request } from '../api'
import type { RouteResponse, LatLng, Hazard, DriverState, Segment, JourneyState } from '../../types'
import { assessFix, LAST_KNOWN_LIMITS, type GeoPosition, type GeoStatus } from '../../lib/geolocation.ts'

export interface Target {
  name: string
  lat: number
  lon: number
  route?: RouteResponse
  straight_km?: number
  drive_min?: number
  address?: string
  rating?: number | null
  review_count?: number | null
  types?: string[]
  open_now?: boolean | null
  distance_km?: number | null
  route_detour_km?: number | null
}
export type CivicDraft = { lat: number; lon: number; accuracy_m: number; location_timestamp: number } & (
  | { type: Hazard['type']; description: string; severity: Hazard['severity'] }
  | { id: string; action: 'confirm' | 'dispute' }
)
interface Answer {
  civic?: CivicDraft | null
  tools: string[]
  reply: string
  places: Target[]
  proposal: Target | null
  journey?: JourneyState | null
  journey_action?: string | null
  journey_route?: RouteResponse | null
  action?: { type: string; say?: string; search?: Record<string, unknown> } | null
}
export interface Journey {
  route: RouteResponse | null
  position: GeoPosition | null
  geoStatus: GeoStatus
  journeyState: JourneyState | null
  refreshLocation: () => Promise<GeoPosition | null>
  destination: string
  hazards: Hazard[]
  driver: DriverState | null
  simulation: Segment | null
  selected: Segment | null
}

export function fix(position: GeoPosition | null): LatLng | null {
  if (!position) return null
  // Coordinates are validated the same way as the rest of the app. Old or rough
  // ones are used too, and told apart by gps_status.
  if (!assessFix(position, Date.now(), LAST_KNOWN_LIMITS).usable) return null
  return [position.lat, position.lon]
}

/** Whether the position can be called where the driver is now. */
export const isLive = (position: GeoPosition | null) => assessFix(position).usable

function segmentInfo(s: Segment) {
  return { id: s.id, name: s.name, score: s.safety_score, risk: s.risk_level === "SAFE" ? "lower estimate" : s.risk_level,
    estimates: s.explanation.slice(0, 3), riskLocations: s.risk_locations?.slice(0, 3),
    hazards: s.hazards.filter(h => h.source !== 'demo').slice(0, 5) }
}

export function snapshot(j: Journey) {
  const { route, position, driver } = j
  const gps = fix(position)
  const now = gps && isLive(position)
  const gpsStatus = now ? 'available' : gps ? 'last_known' : position?.timestamp != null ? 'stale' : j.geoStatus
  let distance = Infinity
  let index = 0
  if (route && gps) {
    const cos = Math.cos(gps[0] * Math.PI / 180)
    route.segments.forEach((segment, i) => {
      for (const [lat, lon] of segment.geometry) {
        const meters = Math.hypot(lat - gps[0], (lon - gps[1]) * cos) * 111320
        if (meters < distance) { distance = meters; index = i }
      }
    })
  }
  const onRoute = Boolean(now) && distance < 250
  if (!onRoute) index = 0
  const live = route?.source === 'live'
  const step = route ? Math.max(1, Math.ceil(route.geometry.length / 120)) : 1
  const routeGeometry = route?.geometry.filter(
    (_, i) => i % step === 0 || i === route.geometry.length - 1,
  ) ?? []
  const progress = onRoute && route && route.distance_km > 0
    ? Math.max(0, Math.min(1,
        route.segments.slice(0, index).reduce((sum, segment) => sum + segment.distance_km, 0) /
        route.distance_km))
    : undefined
  const roadContext = {
    ...(route ? {
      overall_risk: route.overall_risk,
      overall_score: route.overall_score,
      distance_km: route.distance_km,
      duration_min: route.duration_min,
      route_start: route.start,
      route_end: route.end,
      route_geometry: routeGeometry,
      destination: j.destination || undefined,
      source: route.source,
      provider: route.provider,
      computed_at: route.computed_at,
      progress,
    } : {}),
    gps_status: gpsStatus,
    ...(gps ? {
      lat: gps[0],
      lon: gps[1],
      location_accuracy_m: position?.accuracy_m,
      location_timestamp: position?.timestamp,
    } : {}),
  }
  return { gps, heading: gps ? position?.heading : null, destination: route?.end,
    session_id: j.journeyState?.session_id,
    gps_status: gpsStatus,
    location_accuracy_m: gps ? position?.accuracy_m : undefined,
    location_timestamp: position?.timestamp,
    route_start: route?.start,
    route_end: route?.end,
    route_geometry: routeGeometry,
    destination_name: j.destination || undefined,
    journey_state: j.journeyState,
    road_context: roadContext,
    journey: {
      destinationName: j.destination, source: route?.source, onRoute,
      computedAt: route?.computed_at, stale: !route || !(Date.now() - Date.parse(route.computed_at) < 900000),
      score: live ? route.overall_score : null,
      plannedSegments: live ? route.segments.slice(index, index + 4).map(segmentInfo) : [],
      selected: live && j.selected ? segmentInfo(j.selected) : null,
      simulationOnly: live && j.simulation ? segmentInfo(j.simulation) : null,
      hazards: j.hazards.filter(h => h.source !== 'demo').slice(0, 8),
      fatigue: driver?.mode === 'live' ? { state: driver.state, risk: driver.fatigue_risk,
        missed: driver.missed_responses, confidence: driver.confidence } : null,
      localTime: new Date().toString(),
    } }
}

// The browser owns VAD and Sarvam I/O. Only turns and structured results cross the room.
export class AssistSession {
  private room = new Room()
  private lifetime = new AbortController()
  private pending?: { id: string; resolve: (a: Answer) => void; reject: () => void }

  async connect() {
    const signal = this.lifetime.signal
    try {
      const credentials = await request<{url: string; token: string} | null>('/assist/room',
        { method: 'POST', signal }, 11000)
      if (!credentials || signal.aborted) return
      this.room.registerTextStreamHandler('assist.reply', async (reader, sender) => {
        if (sender.identity !== 'routiq') return
        try {
          const message = JSON.parse(await reader.readAll())
          if (this.pending?.id === message.id) {
            if (message.error) this.pending?.reject()
            else this.pending?.resolve(message)
          }
        } catch { this.pending?.reject() }
      })
      this.room.on(RoomEvent.Disconnected, () => this.pending?.reject())
      await this.room.connect(credentials.url, credentials.token, { autoSubscribe: false })
      if (signal.aborted) await this.room.disconnect()
    } catch { await this.room.disconnect() }
  }

  async ask(turn: object, signal: AbortSignal): Promise<Answer> {
    if (this.room.state !== ConnectionState.Connected || !this.room.remoteParticipants.has("routiq"))
      return request('/assist/turn', {method: 'POST', body: JSON.stringify(turn), signal}, 30000)
    const id = crypto.randomUUID()
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(32000)])
    try {
      return await new Promise<Answer>((resolve, reject) => {
        this.pending = { id, resolve, reject }
        timeout.addEventListener('abort', () => reject(), {once: true})
        void this.room.localParticipant.sendText(JSON.stringify({ id, turn }),
          { topic: 'assist.turn', destinationIdentities: ['routiq'] }).catch(reject)
      })
    } finally {
      if (this.pending?.id === id) this.pending = undefined
    }
  }

  close() {
    this.lifetime.abort()
    this.pending?.reject()
    void this.room.disconnect()
  }
}
