import { useCallback, useEffect, useRef } from 'react'
import { distanceM, type RouteHazard } from '../lib/geo'
import { thinTrack, type Journey, type JourneyPoint } from '../lib/memories'
import type { NavProgress } from '../lib/navigation'
import type { LatLng, Place, RouteResponse } from '../types'

const STEP_M = 12

const pointOf = (place: Place | null, at: LatLng): JourneyPoint => ({
  // "Current location" means nothing a week later; the label keeps the real name.
  name: (place?.name === 'Current location' ? place.label : place?.name ?? place?.label) || 'Unnamed place',
  lat: at[0],
  lon: at[1],
})

/** Records the drive as it happens, so a saved journey holds what was really driven. */
export function useJourneyRecorder(progress: NavProgress | null, hazards: RouteHazard[]) {
  const log = useRef<{ id: string; demo: boolean; startedAt: number; start: JourneyPoint; track: LatLng[]; distance: number; passed: Set<string> } | null>(null)

  const begin = useCallback((demo: boolean, start: Place | null, route: RouteResponse) => {
    log.current = { id: crypto.randomUUID(), demo, startedAt: Date.now(), start: pointOf(start, route.start), track: [], distance: 0, passed: new Set() }
  }, [])

  useEffect(() => {
    const now = log.current
    if (!now || !progress) return
    const at: LatLng = [progress.position[0], progress.position[1]]
    const last = now.track.at(-1)
    const moved = last ? distanceM(last, at) : Infinity
    if (moved >= STEP_M) {
      now.track.push(at)
      if (last) now.distance += moved
    }
    for (const h of hazards) if (h.along_m <= progress.along_m) now.passed.add(h.id)
  }, [progress, hazards])

  const finish = useCallback((end: Place | null, route: RouteResponse): Journey | null => {
    const done = log.current
    log.current = null
    if (!done) return null
    const to = pointOf(end, route.end)
    const title = `${done.start.name} to ${to.name}`
    return {
      id: done.id, title: title.length > 60 ? to.name : title, start: done.start, end: to, startedAt: done.startedAt, endedAt: Date.now(),
      track: thinTrack(done.track), distance_m: Math.round(done.distance), score: route.overall_score, risk: route.overall_risk,
      warnings: done.passed.size, demo: done.demo, saved: false, note: '', moment: '', tags: [], photoIds: [],
    }
  }, [])

  return { begin, finish }
}
