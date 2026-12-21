import type { RouteResponse, RouteTrafficSource } from '../types.ts'
import { validCoordinates } from './geolocation.ts'

interface LatLon {
  lat: number
  lon: number
}

export function trafficSource(route: Pick<RouteResponse, 'traffic_source'> | null | undefined): RouteTrafficSource {
  const source = route?.traffic_source
  return source === 'live' || source === 'approximated' ? source : 'none'
}

/** A route comparison needs two real, different endpoints. */
export function canCompareRoutes(from: LatLon | null | undefined, to: LatLon | null | undefined): boolean {
  if (!from || !to) return false
  if (!validCoordinates(from.lat, from.lon) || !validCoordinates(to.lat, to.lon)) return false
  return Math.abs(from.lat - to.lat) > 1e-5 || Math.abs(from.lon - to.lon) > 1e-5
}

/** Only live routes with valid endpoints have alternatives worth comparing. */
export function shouldRequestOptions(
  shown: RouteResponse | null | undefined,
  from: LatLon | null | undefined,
  to: LatLon | null | undefined,
): boolean {
  return Boolean(shown && shown.source === 'live' && canCompareRoutes(from, to))
}

function validOption(route: RouteResponse): boolean {
  return Boolean(
    route
    && route.source === 'live'
    && Array.isArray(route.geometry)
    && route.geometry.length > 1
    && Number.isFinite(route.duration_min)
    && route.duration_min >= 0,
  )
}

/** Keep the shown route first and add only genuinely different valid live routes. */
export function mergeRouteOptions(shown: RouteResponse, found: RouteResponse[]): RouteResponse[] {
  const others = (Array.isArray(found) ? found : []).filter(validOption)
  if (!others.length) return [shown]
  const withTraffic = shown.traffic_source
    ? shown
    : { ...shown, traffic_source: others[0].traffic_source }
  return [withTraffic, ...others.slice(1)]
}

export interface RouteOptionsResult {
  ok: boolean
  options: RouteResponse[]
}

/**
 * Request route alternatives only when valid route context exists. Provider
 * failures resolve to no alternatives and are never shown as route errors for
 * unrelated GPS or voice actions.
 */
export async function fetchRouteOptions({
  shown,
  from,
  to,
  load,
}: {
  shown: RouteResponse | null | undefined
  from: LatLon | null | undefined
  to: LatLon | null | undefined
  load: (start: [number, number], end: [number, number]) => Promise<RouteResponse[]>
}): Promise<RouteOptionsResult> {
  if (!shown || !shouldRequestOptions(shown, from, to) || !from || !to) {
    return { ok: false, options: [] }
  }
  try {
    const found = await load([from.lat, from.lon], [to.lat, to.lon])
    return { ok: true, options: mergeRouteOptions(shown, found) }
  } catch {
    return { ok: false, options: [] }
  }
}

export interface RouteOptionsSummary {
  comparable: boolean
  /** Times come from verified live traffic data for every option. */
  trafficAware: boolean
  note: string | null
}

export function summarizeRouteOptions(options: RouteResponse[]): RouteOptionsSummary {
  if (options.length < 2) return { comparable: false, trafficAware: false, note: null }
  const sources = new Set(options.map(trafficSource))
  const comparable = sources.size === 1
  const only = [...sources][0] ?? 'none'
  if (!comparable) {
    return {
      comparable: false,
      trafficAware: false,
      note: 'Traffic data differs between routes, so times are not directly comparable.',
    }
  }
  if (only === 'live') {
    return { comparable: true, trafficAware: true, note: 'Times use live traffic data.' }
  }
  if (only === 'approximated') {
    return {
      comparable: true,
      trafficAware: false,
      note: 'Times include estimated traffic conditions, not live traffic data.',
    }
  }
  return { comparable: true, trafficAware: false, note: 'No live traffic data. Times are estimates.' }
}

/** Short tag for a route card. Never claims "Fastest" without comparable traffic. */
export function routeOptionTag(option: RouteResponse, options: RouteResponse[]): string {
  const summary = summarizeRouteOptions(options)
  const shortest = Math.min(...options.map((o) => o.duration_min))
  const safest = Math.max(...options.map((o) => Math.round(o.overall_score)))
  const distinct = options.some((o) => Math.round(o.overall_score) !== safest)
  const score = Math.round(option.overall_score)
  if (option.duration_min === shortest && summary.comparable) {
    return summary.trafficAware ? 'Fastest' : 'Shortest time'
  }
  if (distinct && score === safest) return 'Safest'
  return `${option.distance_km.toFixed(1)} km`
}
