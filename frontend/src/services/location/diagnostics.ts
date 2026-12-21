/**
 * Development-only location and route diagnostics.
 *
 * Records the geolocation request, permission state, result and error code,
 * plus route request outcomes. Coordinates are never logged. Production is a
 * no-op.
 */
export interface LocationDiagDetail {
  [key: string]: string | number | boolean | null | undefined
}

export interface LocationDiagEvent {
  ts: number
  stage: string
  detail?: LocationDiagDetail
}

const enabled = (() => {
  try {
    return import.meta.env?.DEV === true
  } catch {
    return false
  }
})()

const MAX_EVENTS = 300
const events: LocationDiagEvent[] = []

export function locationDiag(stage: string, detail?: LocationDiagDetail): void {
  if (!enabled) return
  const event: LocationDiagEvent = {
    ts: typeof performance !== 'undefined' ? Math.round(performance.now()) : Date.now(),
    stage,
    detail,
  }
  events.push(event)
  if (events.length > MAX_EVENTS) events.shift()
  console.debug(`[location] ${stage}`, detail ?? {})
}

export function locationDiagReport(): LocationDiagEvent[] {
  return [...events]
}

export function clearLocationDiag(): void {
  events.length = 0
}
