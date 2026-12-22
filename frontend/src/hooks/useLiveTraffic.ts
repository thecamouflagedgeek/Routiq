import { useCallback, useEffect, useRef, useState } from 'react'
import { addReadings, type TrafficReadings } from '../lib/traffic'
import { api } from '../services/api'
import type { RouteResponse, TrafficResponse } from '../types'

export interface LiveTraffic {
  readings: TrafficReadings
  status: 'idle' | 'loading' | 'failed'
  refresh: () => void
}

/** Live times by road. While `on`, a driven route without one is looked up once. */
export function useLiveTraffic(driven: RouteResponse | null, on: boolean) {
  const [readings, setReadings] = useState<TrafficReadings>(() => new Map())
  const asked = useRef(new WeakSet<object>())

  const add = useCallback((routes: Pick<RouteResponse, 'geometry'>[], answer: TrafficResponse) => {
    setReadings(known => addReadings(known, routes, answer))
  }, [])

  const missing = on && driven && !readings.has(driven.geometry) ? driven : null
  useEffect(() => {
    if (!missing || asked.current.has(missing.geometry)) return
    asked.current.add(missing.geometry)
    api.getTraffic(missing).then(answer => add([missing], answer)).catch(() => console.warn('live traffic could not be loaded'))
  }, [missing, add])

  return { readings, add }
}
