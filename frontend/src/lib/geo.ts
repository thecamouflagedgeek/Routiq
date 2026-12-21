import type { Hazard, LatLng } from '../types.ts'

/** A hazard placed on the route: how far along it, and how far off it. */
export interface RouteHazard extends Hazard {
  along_m: number
}

/** Hazards further than this from the road being driven are not shown. */
const ON_ROUTE_M = 350

export function distanceM(a: [number, number], b: [number, number]): number {
  const rad = Math.PI / 180
  const dLat = (b[0] - a[0]) * rad
  const dLon = (b[1] - a[1]) * rad
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2
  return 2 * 6371000 * Math.asin(Math.sqrt(h))
}

/** Direction of travel from a to b, in degrees clockwise from north. */
export function headingDeg(a: LatLng, b: LatLng): number {
  const dLon = (b[1] - a[1]) * Math.cos((a[0] * Math.PI) / 180)
  return (Math.atan2(dLon, b[0] - a[0]) * 180) / Math.PI
}

/** Metres from the start of the line to each of its points. */
export function cumulativeM(line: LatLng[]): number[] {
  const out = [0]
  for (let i = 1; i < line.length; i++) {
    out.push(out[i - 1] + distanceM([line[i - 1][0], line[i - 1][1]], [line[i][0], line[i][1]]))
  }
  return out
}

/** Keep the hazards that lie on the route, ordered from start to destination. */
export function hazardsAlongRoute(
  hazards: Hazard[],
  line: LatLng[],
  cumulative: number[],
): RouteHazard[] {
  const placed: RouteHazard[] = []
  for (const hazard of hazards) {
    const k = Math.cos((hazard.lat * Math.PI) / 180)
    const xy = (p: LatLng) => [(p[1] - hazard.lon) * 111320 * k, (p[0] - hazard.lat) * 111320]
    let best = Infinity
    let along = 0
    for (let i = 1; i < line.length; i++) {
      const [ax, ay] = xy(line[i - 1])
      const [bx, by] = xy(line[i])
      const dx = bx - ax
      const dy = by - ay
      const len2 = dx * dx + dy * dy
      const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0
      const d = Math.hypot(ax + t * dx, ay + t * dy)
      if (d < best) {
        best = d
        along = cumulative[i - 1] + t * (cumulative[i] - cumulative[i - 1])
      }
    }
    if (best <= ON_ROUTE_M) placed.push({ ...hazard, along_m: along })
  }
  return placed.sort((a, b) => a.along_m - b.along_m)
}

export function formatDistance(m: number): string {
  return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`
}

export function formatMinutes(min: number): string {
  const total = Math.max(0, Math.round(min))
  if (total < 60) return `${total} min`
  return `${Math.floor(total / 60)} h ${total % 60} min`
}
