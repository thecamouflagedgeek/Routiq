import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  advance,
  buildRouteLine,
  hasArrived,
  snapLimit,
  type NavFix,
  type NavProgress,
  type RouteLine,
  type TrackState,
} from '../lib/navigation'
import type { RouteResponse } from '../types'

export type NavMode = 'live' | 'demo'

/** Readings in a row away from the route before the driver counts as off it. */
const OFF_ROUTE_FIXES = 3

/**
 * Follows location readings along a route. It knows nothing about the map or
 * its camera: exploring the map never affects the vehicle.
 */
export function useNavigation({
  route,
  cumulative,
  mode,
  fix,
}: {
  route: RouteResponse | null
  cumulative: number[]
  mode: NavMode | null
  fix: NavFix | null
}) {
  const path = useMemo<RouteLine | null>(
    () => (route && cumulative.length > 1 ? buildRouteLine(route, cumulative) : null),
    [route, cumulative],
  )
  // Kept together: a distance along one route means nothing on another.
  const [here, setHere] = useState<{ path: RouteLine; progress: NavProgress } | null>(null)
  const [offRoute, setOffRoute] = useState(false)
  const [arrived, setArrived] = useState(false)
  const track = useRef<{ path: RouteLine; state: TrackState } | null>(null)
  const strays = useRef(0)

  useEffect(() => {
    if (mode) return
    track.current = null
    strays.current = 0
    setHere(null)
    setOffRoute(false)
    setArrived(false)
  }, [mode])

  useEffect(() => {
    if (!mode || !route || !path || !fix) return
    // A new route starts a new track; the old distances mean nothing on it.
    const last = track.current?.path === path ? track.current.state : null
    if (!last) strays.current = 0
    const result = advance(route, path, fix, last)
    track.current = { path, state: result.track }
    strays.current = result.off_m > snapLimit(fix) + 10 ? strays.current + 1 : 0
    setHere({ path, progress: result.progress })
    setOffRoute(mode === 'live' && strays.current >= OFF_ROUTE_FIXES)
    if (hasArrived(result.progress)) setArrived(true)
  }, [mode, route, path, fix])

  const clearOffRoute = useCallback(() => {
    strays.current = 0
    setOffRoute(false)
  }, [])

  return { path: here?.path ?? null, progress: here?.progress ?? null, offRoute, arrived, clearOffRoute }
}
