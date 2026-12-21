import type { LatLng } from '../types.ts'
import { validCoordinates } from './geolocation.ts'

function toNumber(value: unknown): number {
  if (typeof value === 'number') return value
  if (typeof value === 'string' && value.trim() !== '') return Number(value)
  return Number.NaN
}

/** Normalize a numeric or numeric-string [lat, lon] pair, or null when invalid. */
export function normalizeLatLng(point: unknown): LatLng | null {
  if (!Array.isArray(point) || point.length < 2) return null
  const lat = toNumber(point[0])
  const lon = toNumber(point[1])
  return validCoordinates(lat, lon) ? [lat, lon] : null
}

/**
 * Build the backend query string with start_lat/start_lon as the origin and
 * end_lat/end_lon as the destination. Invalid endpoints throw before a route
 * request can be sent.
 */
export function buildRouteQuery(start: unknown, end: unknown, via?: unknown): string {
  const origin = normalizeLatLng(start)
  if (!origin) throw new Error('Invalid route origin coordinates.')
  const destination = normalizeLatLng(end)
  if (!destination) throw new Error('Invalid route destination coordinates.')
  const parts = [
    `start_lat=${origin[0]}`,
    `start_lon=${origin[1]}`,
    `end_lat=${destination[0]}`,
    `end_lon=${destination[1]}`,
  ]
  if (via != null) {
    const stop = normalizeLatLng(via)
    if (!stop) throw new Error('Invalid route stop coordinates.')
    parts.push(`via_lat=${stop[0]}`, `via_lon=${stop[1]}`)
  }
  return parts.join('&')
}
