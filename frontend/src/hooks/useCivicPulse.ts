import { useCallback, useEffect, useRef, useState } from 'react'
import { request } from '../services/api'
import type { GeoPosition } from '../lib/geolocation'
import type { DriverState, Hazard, RouteResponse } from '../types'

const active = (h: Hazard) => h.status !== 'resolved' && (!h.expires_at || Date.parse(h.expires_at) > Date.now())

/** Refresh evidence without replacing navigation geometry or restarting a drive. */
export function useCivicPulse(base: RouteResponse | null, options: RouteResponse[], gps: GeoPosition | null,
                              driver: DriverState['state'] | undefined) {
  const [visible, setVisible] = useState(true)
  const [reports, setReports] = useState<Hazard[]>([])
  const [scores, setScores] = useState(new Map<RouteResponse, RouteResponse>())
  const [revision, bump] = useState(0)
  const [stale, setStale] = useState(false)
  const position = useRef(gps)
  useEffect(() => { position.current = gps }, [gps])
  const submitted = useCallback((h: Hazard) => {
    setVisible(true)
    setReports(prev => [h, ...prev.filter(row => row.id !== h.id)].filter(active))
    bump(i => i + 1)
  }, [])

  const region = gps ? [gps.lat.toFixed(2), gps.lon.toFixed(2)].join(',') : ''
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    let timer = 0
    let previous = ''
    let scored = new Map<RouteResponse, RouteResponse>()
    async function refresh() {
      try {
        const routes = [...new Set(base ? [base, ...options] : options)]
        const here = position.current
        const nearby = here ? request<Hazard[]>('/hazards?community_only=true&radius_m=2500&limit=100&lat=' +
          here.lat + '&lon=' + here.lon, {signal}) : Promise.resolve([])
        const [around, along] = await Promise.all([nearby, Promise.all(routes.map(r =>
          request<Hazard[]>('/hazards/corridor', {method: 'POST', signal, body: JSON.stringify({geometry:r.geometry})})))])
        if (signal.aborted) return
        const all = new Map([...along.flat(), ...around].filter(active).map(h => [h.id, h]))
        const signature = JSON.stringify(along)
        if (signature !== previous) {
          const next = new Map<RouteResponse, RouteResponse>()
          await Promise.all(routes.map(async (r, i) => {
            if (!along[i].length && !r.segments.some(s => s.hazards.some(h => h.source === 'user'))) return
            const result = await request<RouteResponse>('/safety-score', {
              method: 'POST', signal, body: JSON.stringify({geometry: r.geometry, traffic: r.scoring_traffic, driver_state: driver}),
            })
            next.set(r, {...r, segments: result.segments, overall_score: result.overall_score,
              overall_risk: result.overall_risk, overall_color: result.overall_color,
              hazards: [...r.hazards.filter(h => h.source !== 'user'), ...result.hazards]})
          }))
          if (signal.aborted) return
          previous = signature
          scored = next
          setScores(next)
        }
        // Preserve contributions across polls even if the evidence hasn't changed.
        if (base) for (const segment of scored.get(base)?.segments ?? [])
          for (const h of segment.hazards) if (h.source === 'user' && all.has(h.id)) all.set(h.id, h)
        setReports([...all.values()])
        setStale(false)
      } catch {
        if (!signal.aborted) {
          previous = ''
          setStale(true)
          if ([...scored.values()].some(r => r.hazards.some(h => h.source === 'user' && !active(h))))
            setScores(new Map())
          setReports(prev => prev.filter(active))
        }
      } finally {
        if (!signal.aborted) timer = window.setTimeout(refresh, 30000)
      }
    }
    void refresh()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [base, options, driver, region, revision])

  return { visible, setVisible, stale, reports, submitted, route: base && (scores.get(base) ?? base),
    scores }
}
