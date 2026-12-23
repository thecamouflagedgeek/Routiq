import type { LatLng, RouteResponse, RouteStepDetail, Segment } from '../types'
import { distanceM, headingDeg } from './geo.ts'

/** One location reading, from the phone's GPS or from the demo drive. */
export interface NavFix {
  lat: number
  lon: number
  heading?: number | null
  /** Metres per second. */
  speed?: number | null
  accuracy?: number | null
  timestamp: number
}

export interface PlacedStep extends RouteStepDetail {
  /** Metres from the start of the route to the manoeuvre. */
  along_m: number
}

export interface RouteLine {
  line: LatLng[]
  cumulative: number[]
  total_m: number
  steps: PlacedStep[]
  /** Seconds from each step's manoeuvre to the destination. */
  secondsAfter: number[]
}

export interface Located {
  along_m: number
  /** Distance between the reading and the route. */
  off_m: number
  point: LatLng
}

export interface NavProgress {
  /** Where to draw the vehicle: on the route when close to it, else the raw reading. */
  position: LatLng
  heading: number
  along_m: number
  snapped: boolean
  moving: boolean
  remaining_m: number
  remaining_s: number
  next: PlacedStep | null
  next_m: number
  then: PlacedStep | null
  segment: Segment | null
  speed: number | null
}

/** Closer than this to the route counts as driving on it. */
const SNAP_M = 35
const ARRIVE_M = 25

export function buildRouteLine(route: RouteResponse, cumulative: number[]): RouteLine {
  const last = cumulative.length - 1
  const steps = (route.steps ?? []).map(step => ({
    ...step,
    along_m: cumulative[Math.max(0, Math.min(step.index, last))],
  }))
  const secondsAfter = new Array<number>(steps.length).fill(0)
  for (let i = steps.length - 1; i >= 0; i--) {
    secondsAfter[i] = steps[i].duration_s + (secondsAfter[i + 1] ?? 0)
  }
  return { line: route.geometry, cumulative, total_m: cumulative[last], steps, secondsAfter }
}

/** Index of the line piece that contains this distance along the route. */
function pieceAt(cumulative: number[], along: number): number {
  let low = 1
  let high = cumulative.length - 1
  while (low < high) {
    const mid = (low + high) >> 1
    if (cumulative[mid] < along) low = mid + 1
    else high = mid
  }
  return low
}

export function pointAlong({ line, cumulative, total_m }: RouteLine, along: number): LatLng {
  const at = Math.max(0, Math.min(along, total_m))
  const i = pieceAt(cumulative, at)
  const length = cumulative[i] - cumulative[i - 1]
  const t = length ? (at - cumulative[i - 1]) / length : 0
  return [
    line[i - 1][0] + t * (line[i][0] - line[i - 1][0]),
    line[i - 1][1] + t * (line[i][1] - line[i - 1][1]),
  ]
}

/** Direction of the road here, averaged over a few metres so it does not twitch. */
export function headingAlong(route: RouteLine, along: number): number {
  const from = Math.max(0, Math.min(along - 4, route.total_m - 12))
  return (headingDeg(pointAlong(route, from), pointAlong(route, from + 12)) + 360) % 360
}

/** The closest place on the route, optionally only between two distances. */
export function projectOnRoute(
  { line, cumulative, total_m }: RouteLine,
  lat: number,
  lon: number,
  from = 0,
  to = total_m,
): Located {
  const k = Math.cos((lat * Math.PI) / 180) * 111320
  let best: Located = { along_m: 0, off_m: Infinity, point: line[0] }
  for (let i = 1; i < line.length; i++) {
    if (cumulative[i] < from || cumulative[i - 1] > to) continue
    const ax = (line[i - 1][1] - lon) * k
    const ay = (line[i - 1][0] - lat) * 111320
    const dx = (line[i][1] - lon) * k - ax
    const dy = (line[i][0] - lat) * 111320 - ay
    const length2 = dx * dx + dy * dy
    const t = length2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length2)) : 0
    const off = Math.hypot(ax + t * dx, ay + t * dy)
    if (off < best.off_m) {
      best = {
        along_m: cumulative[i - 1] + t * (cumulative[i] - cumulative[i - 1]),
        off_m: off,
        point: [
          line[i - 1][0] + t * (line[i][0] - line[i - 1][0]),
          line[i - 1][1] + t * (line[i][1] - line[i - 1][1]),
        ],
      }
    }
  }
  return best
}

/**
 * Where the vehicle is along the route. Looks near the last known place first,
 * so a road the route uses twice, or the other carriageway, cannot cause a jump.
 */
export function locate(route: RouteLine, fix: NavFix, lastAlong: number | null): Located {
  if (lastAlong != null) {
    const near = projectOnRoute(route, fix.lat, fix.lon, lastAlong - 120, lastAlong + 900)
    if (near.off_m <= snapLimit(fix)) {
      // Readings wobble; do not roll back for a few metres.
      const back = lastAlong - near.along_m
      return back > 0 && back < 25
        ? { ...near, along_m: lastAlong, point: pointAlong(route, lastAlong) }
        : near
    }
  }
  return projectOnRoute(route, fix.lat, fix.lon)
}

export function snapLimit(fix: NavFix): number {
  return Math.max(SNAP_M, Math.min(80, (fix.accuracy ?? 0) * 1.2))
}

export function remainingSeconds(route: RouteLine, durationMin: number, along: number): number {
  const { steps, secondsAfter, total_m } = route
  const proportional = (durationMin * 60 * (total_m - along)) / Math.max(1, total_m)
  if (!steps.length) return Math.max(0, proportional)
  let current = -1
  for (let i = 0; i < steps.length && steps[i].along_m <= along; i++) current = i
  if (current < 0) return secondsAfter[0]
  const end = steps[current + 1]?.along_m ?? total_m
  const length = end - steps[current].along_m
  const left = length > 0 ? Math.max(0, (end - along) / length) : 0
  return steps[current].duration_s * left + (secondsAfter[current + 1] ?? 0)
}

export function segmentAt(segments: Segment[], share: number): Segment | null {
  const total = segments.reduce((sum, s) => sum + s.distance_km, 0)
  let covered = 0
  for (const segment of segments) {
    covered += segment.distance_km
    if (covered >= share * total) return segment
  }
  return segments.at(-1) ?? null
}

export interface TrackState {
  along_m: number
  heading: number
  /** Last place the vehicle clearly moved from, used for its bearing. */
  anchor: LatLng
}

/** Turn a reading into everything the navigation screen shows. */
export function advance(
  route: RouteResponse,
  path: RouteLine,
  fix: NavFix,
  last: TrackState | null,
): { progress: NavProgress; track: TrackState; off_m: number } {
  const here: LatLng = [fix.lat, fix.lon]
  const found = locate(path, fix, last?.along_m ?? null)
  const snapped = found.off_m <= snapLimit(fix)
  const moved = last ? distanceM(last.anchor, here) : Infinity
  // A still phone reports random small moves: they must not turn the vehicle.
  const moving = fix.speed != null ? fix.speed > 0.8 : moved > 8

  let heading = last?.heading ?? headingAlong(path, found.along_m)
  if (snapped) {
    if (moving || !last) heading = headingAlong(path, found.along_m)
  } else if (moving) {
    if (fix.heading != null && Number.isFinite(fix.heading)) heading = fix.heading
    else if (last && moved > 8) heading = (headingDeg(last.anchor, here) + 360) % 360
  }

  const along = found.along_m
  const nextIndex = path.steps.findIndex(s => s.maneuver !== 'depart' && s.along_m > along + 1)
  const next = nextIndex < 0 ? null : path.steps[nextIndex]
  const then = nextIndex < 0
    ? null
    : path.steps.slice(nextIndex + 1).find(s => s.maneuver !== 'depart') ?? null

  return {
    off_m: found.off_m,
    track: { along_m: along, heading, anchor: moved > 8 ? here : last!.anchor },
    progress: {
      position: snapped ? found.point : here,
      heading,
      along_m: along,
      snapped,
      moving,
      remaining_m: Math.max(0, path.total_m - along),
      remaining_s: remainingSeconds(path, route.duration_min, along),
      next,
      next_m: next ? next.along_m - along : 0,
      then,
      segment: segmentAt(route.segments, along / Math.max(1, path.total_m)),
      speed: fix.speed ?? null,
    },
  }
}

export function hasArrived(progress: NavProgress): boolean {
  return progress.snapped && progress.remaining_m <= ARRIVE_M
}

/** Distances the way a driver reads them: coarser when far away. */
export function formatTurnDistance(m: number): string {
  if (m < 10) return 'Now'
  if (m < 300) return `${Math.round(m / 10) * 10} m`
  if (m < 1000) return `${Math.round(m / 50) * 50} m`
  return `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`
}

export function spokenDistance(m: number): string {
  if (m < 1000) return `${Math.max(50, Math.round(m / 50) * 50)} metres`
  const km = (m / 1000).toFixed(1).replace(/\.0$/, '')
  return `${km} ${km === '1' ? 'kilometre' : 'kilometres'}`
}

export interface Prompt {
  key: string
  text: string
  urgent: boolean
}

/** The voice prompt due right now, if any. `said` holds the keys already spoken. */
export function duePrompt(progress: NavProgress, said: ReadonlySet<string>, fallbackSpeed: number): Prompt | null {
  const { next, next_m } = progress
  if (!next || !progress.snapped) return null
  const speed = Math.max(progress.speed ?? fallbackSpeed, 4)
  const near = Math.max(45, speed * 6)
  const far = Math.max(350, speed * 25)
  const id = `${next.index}-${next.maneuver}`
  const text = next.instruction.replace(/\.$/, '')
  if (next_m <= near) {
    return said.has(`${id}-near`) ? null : { key: `${id}-near`, text: `${text}.`, urgent: true }
  }
  // With the turn already this close, only the final prompt is worth hearing.
  if (next_m > far || next_m < near * 1.8 || said.has(`${id}-far`)) return null
  return {
    key: `${id}-far`,
    text: `In ${spokenDistance(next_m)}, ${text.charAt(0).toLowerCase()}${text.slice(1)}.`,
    urgent: false,
  }
}

/** The part of the route already driven. */
export function pieceAlong(route: RouteLine, along: number): LatLng[] {
  const i = pieceAt(route.cumulative, Math.max(0, Math.min(along, route.total_m)))
  return [...route.line.slice(0, i), pointAlong(route, along)]
}
