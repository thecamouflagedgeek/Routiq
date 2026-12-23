import type { RouteResponse } from '../types.ts'
import {
  assessFix,
  LAST_KNOWN_LIMITS,
  geoFailureMessage,
  validCoordinates,
  type GeoAcquireResult,
  type GeoPermission,
  type GeoPosition,
  type GeoStatus,
} from './geolocation.ts'
import { buildRouteLine, projectOnRoute } from './navigation.ts'

/** Further than this from the route, the driver is asked before navigation starts. */
export const START_NEAR_M = 150

export type DriveStartDecision =
  | { action: 'start'; fix: GeoPosition; approximate: false }
  | { action: 'confirm-approximate'; fix: GeoPosition; accuracyM: number | null; ageMs: number }
  | { action: 'far'; fix: GeoPosition; distanceM: number; accuracyM: number | null; approximate: boolean }
  | {
      action: 'no-fix'
      status: GeoStatus
      message: string
      pending: boolean
      stale: boolean
      permission: GeoPermission
    }

/**
 * Decide how to start a live drive from one acquired location result.
 * Only a validated fix is accepted. A recent or low-accuracy fix is offered
 * as approximate instead of silently treated as a fresh current position.
 */
export function evaluateDriveStart({
  acquired,
  route,
  cumulative,
  now = Date.now(),
}: {
  acquired: GeoAcquireResult
  route: RouteResponse
  cumulative: number[]
  now?: number
}): DriveStartDecision {
  const fix = acquired.position
  const check = fix ? assessFix(fix, now, acquired.lastKnown ? LAST_KNOWN_LIMITS : {}) : null
  if (!fix || !check || !check.usable) {
    const stale = check?.reason === 'stale'
    const invalid = check?.reason === 'invalid-coordinates'
      || check?.reason === 'invalid-timestamp'
      || check?.reason === 'future-timestamp'
    const lowAccuracy = check?.reason === 'low-accuracy'
    const status: GeoStatus = invalid || lowAccuracy
      ? 'unavailable'
      : acquired.status === 'available'
        ? 'timeout'
        : acquired.status
    const fallback = invalid
      ? 'This device sent an invalid location. Try again.'
      : lowAccuracy
        ? 'GPS accuracy is too low. Move to an open area and try again.'
        : geoFailureMessage(status, { pending: acquired.pending, stale })
    return {
      action: 'no-fix',
      status,
      message: acquired.error ?? fallback,
      pending: acquired.pending,
      stale,
      permission: acquired.permission,
    }
  }
  let offM = 0
  if (route.geometry.length > 1 && cumulative.length > 1) {
    offM = projectOnRoute(buildRouteLine(route, cumulative), fix.lat, fix.lon).off_m
  }
  const tolerance = Math.max(START_NEAR_M, check.accuracyM ?? 0)
  if (offM > tolerance) {
    return {
      action: 'far',
      fix,
      distanceM: offM,
      accuracyM: check.accuracyM,
      approximate: check.approximate,
    }
  }
  if (check.approximate) {
    return {
      action: 'confirm-approximate',
      fix,
      accuracyM: check.accuracyM,
      ageMs: check.ageMs ?? 0,
    }
  }
  return { action: 'start', fix, approximate: false }
}

export interface SavedJourneyStart {
  lat: number
  lon: number
  label: string
}

interface JourneyStartInput {
  routeStart?: number[] | null
  state?: {
    active_route?: { start?: number[] | null } | null
    temporary_route?: { start?: number[] | null } | null
    original_route?: { start?: number[] | null } | null
  } | null
}

/**
 * A stored journey start is offered only as explicit fallback context. It is
 * never used as the driver's current position.
 */
export function savedJourneyStart(
  journey: JourneyStartInput | null | undefined,
  end: { lat: number; lon: number } | null,
): SavedJourneyStart | null {
  if (!journey) return null
  const candidates: { point?: number[] | null; label: string }[] = [
    { point: journey.routeStart, label: 'Saved journey start' },
    { point: journey.state?.active_route?.start, label: 'Saved journey start' },
    { point: journey.state?.temporary_route?.start, label: 'Saved stop route start' },
    { point: journey.state?.original_route?.start, label: 'Original journey start' },
  ]
  for (const candidate of candidates) {
    const point = candidate.point
    if (!Array.isArray(point) || point.length < 2) continue
    const lat = Number(point[0])
    const lon = Number(point[1])
    if (!validCoordinates(lat, lon)) continue
    if (end && validCoordinates(end.lat, end.lon)
      && Math.abs(lat - end.lat) < 1e-5 && Math.abs(lon - end.lon) < 1e-5) continue
    return { lat, lon, label: candidate.label }
  }
  return null
}
