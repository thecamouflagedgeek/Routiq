import { distanceM } from './geo.ts'
import type { Hazard, HazardSeverity, HazardType, LatLng, Segment } from '../types.ts'

/** What a warning is about. Accident records are a place's history, not one event. */
export type WarningKind = HazardType | 'accident_prone'

export function warningKind(hazard: Hazard): WarningKind {
  return hazard.source === 'dataset' ? 'accident_prone' : hazard.type
}

const TEXT: Record<WarningKind, { label: string; advice: string }> = {
  accident_prone: { label: 'Accident-prone area', advice: 'Slow down and watch for people crossing.' },
  accident: { label: 'Accident reported', advice: 'Slow down and expect stopped vehicles.' },
  pothole: { label: 'Pothole', advice: 'Slow down early rather than swerving.' },
  poor_road: { label: 'Poor road surface', advice: 'Keep your speed low and both hands on the wheel.' },
  construction: { label: 'Road works', advice: 'Expect narrow lanes and workers near the road.' },
  congestion: { label: 'Heavy traffic', advice: 'Leave more space to the vehicle in front.' },
  road_blockage: { label: 'Road blocked', advice: 'Be ready to stop or take another road.' },
  sharp_turn: { label: 'Sharp turn', advice: 'Brake before the bend, not in it.' },
  signal_failure: { label: 'Traffic signal failure', advice: 'Approach the junction cautiously.' },
  dangerous_intersection: { label: 'Dangerous junction', advice: 'Cover the brake and check every side.' },
  low_visibility: { label: 'Low visibility', advice: 'Use low beams and keep a longer distance.' },
  poor_lighting: { label: 'Poor lighting', advice: 'Slow down and watch for people without lights.' },
  flooding: { label: 'Flooding', advice: 'Do not drive into water you cannot judge the depth of.' },
  other: { label: 'Hazard', advice: 'Slow down and stay alert.' },
}

export const warningLabel = (hazard: Hazard) => TEXT[warningKind(hazard)]?.label ?? 'Hazard'
export const warningAdvice = (hazard: Hazard) => TEXT[warningKind(hazard)]?.advice ?? TEXT.other.advice

/** What the driver or the records said, when it is more than the name of the type. */
export function warningDetail(hazard: Hazard): string | null {
  if (hazard.source === 'dataset') return hazard.detail ? `Recorded here: ${hazard.detail}.` : null
  const said = hazard.description.trim()
  const bare = said.toLowerCase().replace(/ \(demo data\)$/, '')
  return !said || bare === hazard.type.replace(/_/g, ' ') || bare === warningLabel(hazard).toLowerCase() ? null : /[.!?।]$/.test(said) ? said : `${said}.`
}

export function warningSource(hazard: Hazard): string {
  if (hazard.source === 'dataset') return 'From Mumbai road accident records'
  if (hazard.source === 'demo') return 'Sample data, not a real report'
  const time = Date.parse(hazard.reported_at)
  if (hazard.status && hazard.confidence != null) {
    const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000))
    const age = minutes < 60 ? minutes + ' min' : Math.floor(minutes / 60) + ' h'
    return 'Civic Pulse · ' + hazard.status + ' · ' + Math.round(100 * hazard.confidence) +
      '% estimated confidence · ' + (hazard.confirmations ?? 0) + (hazard.confirmations === 1 ? ' independent confirmation · ' : ' independent confirmations · ') + age + ' ago'
  }
  if (Number.isNaN(time)) return 'Reported by a driver'
  return `Reported by a driver on ${new Date(time).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}`
}

const ORDER: HazardSeverity[] = ['low', 'medium', 'high', 'critical']
const worse = (a: Hazard, b: Hazard) => ORDER.indexOf(b.severity) - ORDER.indexOf(a.severity)

/** Warnings at one spot share a sign, the most serious first. */
export function groupWarnings(hazards: Hazard[], within = 30): Hazard[][] {
  const groups: Hazard[][] = []
  for (const hazard of hazards) {
    const near = groups.find(g => distanceM([g[0].lat, g[0].lon], [hazard.lat, hazard.lon]) <= within)
    if (near) near.push(hazard)
    else groups.push([hazard])
  }
  return groups.map(g => [...g].sort(worse))
}

/** The road of the route a point lies on, when it is known. */
export function roadAt(segments: Segment[], lat: number, lon: number): string | null {
  const name = segmentAt(segments, lat, lon)?.name
  // A stretch without a road name is called after its kilometres.
  return name && !/^Km \d/.test(name) ? name : null
}

function segmentAt(segments: Segment[], lat: number, lon: number, within = 150): Segment | null {
  let best: Segment | null = null
  let bestM = within
  for (const segment of segments) {
    for (const p of segment.geometry as LatLng[]) {
      const d = distanceM([p[0], p[1]], [lat, lon])
      if (d < bestM) {
        best = segment
        bestM = d
      }
    }
  }
  return best
}
