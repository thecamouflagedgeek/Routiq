import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cumulativeM } from '../lib/geo'
import type { LatLng, RouteResponse, Segment } from '../types'

const STEPS_PER_SECOND = 3
// The demo is a time-lapse: a longer route takes longer, within these limits.
const DEMO_MIN_S = 60
const DEMO_MAX_S = 240
const DEMO_MPS = 90

function demoSpeed(totalM: number): number {
  return totalM / Math.max(DEMO_MIN_S, Math.min(DEMO_MAX_S, totalM / DEMO_MPS))
}

export type SimPhase = 'idle' | 'running' | 'paused' | 'finished'

// Demo phases tied to % progress through the route
// Phase 1: 0–35% — normal driver
// Phase 2: 35–65% — mild concern, moderate road
// Phase 3: 65–100% — elevated fatigue + high risk segment

export interface SimState {
  phase: SimPhase
  position: LatLng | null          // current vehicle [lat, lon]
  positionIndex: number            // index into route.geometry
  speed: number                    // metres per second of the time-lapse
  progress: number                 // 0–1
  currentSegment: Segment | null
  nextSegment: Segment | null
  currentSegmentIndex: number
  demoPhase: 1 | 2 | 3            // scripted driver state phase
}

function findSegmentForIndex(
  posIndex: number,
  route: RouteResponse,
): { seg: Segment | null; idx: number } {
  const totalPts = route.geometry.length
  const normalised = posIndex / Math.max(1, totalPts - 1) // 0–1

  // Find the segment whose geometry contains this position
  let accumulated = 0
  for (let i = 0; i < route.segments.length; i++) {
    const seg = route.segments[i]
    const segFraction = seg.geometry.length / Math.max(1, totalPts)
    const start = accumulated
    const end = accumulated + segFraction
    if (normalised <= end || i === route.segments.length - 1) {
      return { seg, idx: i }
    }
    accumulated = end
  }
  return { seg: route.segments[route.segments.length - 1] ?? null, idx: route.segments.length - 1 }
}

export function useSimulation(route: RouteResponse | null) {
  const [state, setState] = useState<SimState>({
    phase: 'idle',
    position: null,
    positionIndex: 0,
    speed: 0,
    progress: 0,
    currentSegment: null,
    nextSegment: null,
    currentSegmentIndex: 0,
    demoPhase: 1,
  })

  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const phaseRef = useRef<SimPhase>('idle')
  const alongRef = useRef(0)
  const cumulative = useMemo(() => (route ? cumulativeM(route.geometry) : [0]), [route])
  const totalM = cumulative[cumulative.length - 1]

  const clearTick = useCallback(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current)
      intervalRef.current = null
    }
  }, [])

  const tick = useCallback(() => {
    if (!route || phaseRef.current !== 'running') return
    const geo = route.geometry
    const totalPts = geo.length
    const speed = demoSpeed(totalM)
    alongRef.current = Math.min(alongRef.current + speed / STEPS_PER_SECOND, totalM)
    const along = alongRef.current
    const next = Math.max(1, cumulative.findIndex(m => m >= along))
    const t = (along - cumulative[next - 1]) / Math.max(0.01, cumulative[next] - cumulative[next - 1])
    const position: LatLng = [
      geo[next - 1][0] + t * (geo[next][0] - geo[next - 1][0]),
      geo[next - 1][1] + t * (geo[next][1] - geo[next - 1][1]),
    ]
    const idx = along >= totalM ? totalPts - 1 : next - 1
    const progress = along / Math.max(1, totalM)

    const { seg, idx: segIdx } = findSegmentForIndex(idx, route)
    const nextSeg = route.segments[segIdx + 1] ?? null

    const demoPhase: 1 | 2 | 3 =
      progress < 0.35 ? 1 : progress < 0.65 ? 2 : 3

    setState(prev => ({
      ...prev,
      position,
      positionIndex: idx,
      speed,
      progress,
      currentSegment: seg,
      nextSegment: nextSeg,
      currentSegmentIndex: segIdx,
      demoPhase,
    }))

    if (along >= totalM) {
      phaseRef.current = 'finished'
      clearTick()
      setState(prev => ({ ...prev, phase: 'finished' }))
    }
  }, [route, cumulative, totalM, clearTick])

  const start = useCallback(() => {
    if (!route) return
    alongRef.current = 0
    phaseRef.current = 'running'
    const geo = route.geometry
    setState({
      phase: 'running',
      position: [geo[0][0], geo[0][1]],
      positionIndex: 0,
      speed: demoSpeed(totalM),
      progress: 0,
      currentSegment: route.segments[0] ?? null,
      nextSegment: route.segments[1] ?? null,
      currentSegmentIndex: 0,
      demoPhase: 1,
    })
    clearTick()
    intervalRef.current = setInterval(tick, 1000 / STEPS_PER_SECOND)
  }, [route, totalM, clearTick, tick])

  const pause = useCallback(() => {
    phaseRef.current = 'paused'
    clearTick()
    setState(prev => ({ ...prev, phase: 'paused' }))
  }, [clearTick])

  const resume = useCallback(() => {
    if (!route || phaseRef.current === 'running') return
    phaseRef.current = 'running'
    setState(prev => ({ ...prev, phase: 'running' }))
    clearTick()
    intervalRef.current = setInterval(tick, 1000 / STEPS_PER_SECOND)
  }, [route, clearTick, tick])

  const reset = useCallback(() => {
    clearTick()
    phaseRef.current = 'idle'
    alongRef.current = 0
    setState({
      phase: 'idle',
      position: null,
      positionIndex: 0,
      speed: 0,
      progress: 0,
      currentSegment: null,
      nextSegment: null,
      currentSegmentIndex: 0,
      demoPhase: 1,
    })
  }, [clearTick])

  // cleanup
  useEffect(() => () => clearTick(), [clearTick])

  // reset when route changes
  useEffect(() => {
    reset()
  }, [route, reset])

  return { sim: state, start, pause, resume, reset }
}
