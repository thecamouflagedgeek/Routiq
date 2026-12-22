import type { LatLng, RouteResponse, TrafficLevel, TrafficResponse } from '../types.ts'

/** What the route colours show. */
export type MapMode = 'safety' | 'traffic'

/** The colours drivers already know from other maps, used for traffic only. */
export const TRAFFIC_META: Record<TrafficLevel, { color: string; ink: string; label: string; versusUsual: string }> = {
  light: { color: '#22c55e', ink: 'var(--ink-safe)', label: 'Light', versusUsual: 'Lighter than usual' },
  moderate: { color: '#facc15', ink: 'var(--ink-moderate)', label: 'Moderate', versusUsual: 'About usual' },
  heavy: { color: '#ef4444', ink: 'var(--ink-critical)', label: 'Heavy', versusUsual: 'Heavier than usual' },
}
/** A road without a live reading. */
export const NO_TRAFFIC_COLOR = '#6b9bea'

export interface TrafficReading {
  duration_min: number
  usual_min: [number, number] | null
  pieces: { level: TrafficLevel; distance_km: number; geometry: LatLng[] }[]
  source: TrafficResponse['source']
  checkedAt: number
}
/** By geometry, which stays the same when a route object is copied. Null: asked, but no reading for that road. */
export type TrafficReadings = ReadonlyMap<LatLng[], TrafficReading | null>

export function readingFor(readings: TrafficReadings, route: RouteResponse | null | undefined): TrafficReading | null {
  return (route && readings.get(route.geometry)) || null
}

/** Live time when it is known, otherwise the estimate that came with the route. */
export function routeMinutes(route: RouteResponse, readings: TrafficReadings): number {
  return readingFor(readings, route)?.duration_min ?? route.duration_min
}

export function addReadings(known: TrafficReadings, routes: Pick<RouteResponse, 'geometry'>[], answer: TrafficResponse): TrafficReadings {
  const next = new Map(known)
  routes.forEach((route, i) => {
    const found = answer.routes[i]
    next.set(route.geometry, found
      ? { ...found, usual_min: found.usual_min ?? null, source: answer.source, checkedAt: Date.parse(answer.checked_at) }
      : known.get(route.geometry) ?? null)
  })
  return next
}

/** The slowest level that covers a real share of the route. */
export function overallLevel(reading: TrafficReading): TrafficLevel | null {
  const total = reading.pieces.reduce((sum, p) => sum + p.distance_km, 0)
  if (!total) return null
  const share = (level: TrafficLevel) => reading.pieces.filter(p => p.level === level).reduce((sum, p) => sum + p.distance_km, 0) / total
  if (share('heavy') >= 0.2) return 'heavy'
  return share('heavy') + share('moderate') >= 0.2 ? 'moderate' : 'light'
}

export function clockTime(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}
