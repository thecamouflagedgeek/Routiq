import { Room, RoomEvent, ConnectionState } from 'livekit-client'
import { request } from '../api'
import type { RouteResponse, LatLng, Hazard, DriverState, Segment } from '../../types'
import type { GeoPosition } from '../../hooks/useGeolocation'

export interface Target {
  name: string
  lat: number
  lon: number
  route?: RouteResponse
  straight_km?: number
  drive_min?: number
}
interface Answer {
  tools: string[]
  reply: string
  places: Target[]
  proposal: Target | null
}
export interface Journey {
  route: RouteResponse | null
  position: GeoPosition | null
  destination: string
  hazards: Hazard[]
  driver: DriverState | null
  simulation: Segment | null
  selected: Segment | null
}

export function fix(position: GeoPosition | null): LatLng | null {
  return position?.timestamp && Date.now() - position.timestamp < 45000
    ? [position.lat, position.lon] : null
}

function segmentInfo(s: Segment) {
  return { id: s.id, name: s.name, score: s.safety_score, risk: s.risk_level === "SAFE" ? "lower estimate" : s.risk_level,
    estimates: s.explanation.slice(0, 3), riskLocations: s.risk_locations?.slice(0, 3),
    hazards: s.hazards.filter(h => h.source !== 'demo').slice(0, 5) }
}

export function snapshot(j: Journey) {
  const { route, position, driver } = j
  const gps = fix(position)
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
  const onRoute = distance < 250
  if (!onRoute) index = 0
  const live = route?.source === 'live'
  return { gps, heading: gps ? position?.heading : null, destination: route?.end,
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

