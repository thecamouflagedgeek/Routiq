import { useEffect, useState } from 'react'
import { savedStops, saveStops } from '../lib/safeStops'
import { api } from '../services/api'
import type { LatLng, RouteStop } from '../types'

/** Stops along the route being driven, looked up once at the start and kept for when the signal goes. */
export function useSafeStops(line: LatLng[] | undefined, driving: boolean): RouteStop[] | null {
  const [found, setFound] = useState<{ line: LatLng[]; stops: RouteStop[] } | null>(null)
  useEffect(() => {
    if (!driving || !line || line.length < 2) return
    const kept = savedStops(line)
    if (kept) { setFound({ line, stops: kept }); return }
    let on = true, timer = 0
    const look = () => {
      api.getRouteStops(line).then(stops => {
        if (!on) return
        saveStops(line, stops)
        setFound({ line, stops })
        // No signal at the start: try again, without hurry.
      }).catch(() => { if (on) timer = window.setTimeout(look, 60_000) })
    }
    look()
    return () => { on = false; window.clearTimeout(timer) }
  }, [line, driving])
  return found && found.line === line ? found.stops : null
}
