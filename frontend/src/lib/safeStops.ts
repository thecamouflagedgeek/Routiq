import { cumulativeM } from './geo'
import { projectOnRoute } from './navigation'
import { SLEEP_DRIVE } from '../config/sleepDrive'
import type { NearStop, StopAhead } from '../services/fatigue/attention'
import type { LatLng, RouteStop } from '../types'

const KEY = 'routiq.safeStops'

interface Ends { start: LatLng; end: LatLng }
const near = (a: LatLng, b: LatLng) => Math.abs(a[0] - b[0]) < 0.0005 && Math.abs(a[1] - b[1]) < 0.0005
/** The same road again, not merely the same two ends. */
export const routeKey = (line: LatLng[]) => [0, 0.25, 0.5, 0.75, 1]
  .map(share => line[Math.round(share * (line.length - 1))]).map(p => `${p[0].toFixed(4)},${p[1].toFixed(4)}`).join('|')

/** Kept for when there is no internet. Only the latest route. */
export function saveStops(line: LatLng[], stops: RouteStop[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ key: routeKey(line), start: line[0], end: line.at(-1), stops }))
  } catch { /* not kept; still used on this drive */ }
}
function saved(): (Ends & { key: string; stops: RouteStop[] }) | null {
  try {
    const found = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    return found && Array.isArray(found.stops) ? found : null
  } catch { return null }
}
export function savedStops(line: LatLng[]): RouteStop[] | null {
  const found = saved()
  return found?.key === routeKey(line) ? found.stops : null
}

/** The next stop the driver can still reach comfortably. null when none is left. */
export function nextStop(stops: RouteStop[] | null | undefined, alongM: number): StopAhead {
  if (!stops) return undefined
  const stop = stops.find(s => s.along_m - alongM >= SLEEP_DRIVE.stopMinAheadM)
  return stop ? { name: stop.name, kind: stop.kind, ahead_m: stop.along_m - alongM } satisfies NearStop : null
}

/** For the Sleep Drive screen, which follows the saved route without navigating it. */
export function nextStopFrom(position: LatLng, route: { route_start?: LatLng; route_end?: LatLng; route_geometry?: LatLng[] }): StopAhead {
  const found = saved(), line = route.route_geometry
  if (!found || !line || line.length < 2 || !route.route_start || !route.route_end) return undefined
  if (!near(found.start, line[0]) || !near(found.end, line.at(-1)!)) return undefined
  const cumulative = cumulativeM(line)
  const here = projectOnRoute({ line, cumulative, total_m: cumulative.at(-1)!, steps: [], secondsAfter: [] }, position[0], position[1])
  return here.off_m > 500 ? undefined : nextStop(found.stops, here.along_m)
}
