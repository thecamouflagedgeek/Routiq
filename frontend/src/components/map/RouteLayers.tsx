import { useContext, useEffect, useMemo, useRef } from 'react'
import type { ExpressionSpecification, GeoJSONSource, Map as MapLibreMap, MapLayerMouseEvent } from 'maplibre-gl'
import { RISK_META } from '../../config'
import { distanceM, formatMinutes } from '../../lib/geo'
import { pieceAlong, type RouteLine } from '../../lib/navigation'
import type { EmergencyRoute, LatLng, RouteResponse, Segment } from '../../types'
import { MapContext } from './mapContext'
import { MapMarker } from './MapMarker'

const SOURCES = ['tracks', 'options', 'route', 'driven', 'emergency'] as const
type SourceId = (typeof SOURCES)[number]
/** A road driven before; the selected one stands out. */
export interface Track {
  id: string
  points: LatLng[]
  selected: boolean
}
interface Feature {
  type: 'Feature'
  properties: Record<string, unknown>
  geometry: { type: 'LineString'; coordinates: [number, number][] }
}

/** Line width that grows with zoom, so the route covers the road it is on. */
function width(scale: number): ExpressionSpecification {
  const strong = (size: number) => ['case', ['boolean', ['get', 'strong'], false], size * 1.35, size]
  return ['interpolate', ['linear'], ['zoom'], 10, strong(5 * scale), 14, strong(7 * scale), 17, strong(14 * scale), 19, strong(22 * scale)] as unknown as ExpressionSpecification
}

function line(points: LatLng[], properties: Record<string, unknown> = {}): Feature {
  return { type: 'Feature', properties, geometry: { type: 'LineString', coordinates: points.map(p => [p[1], p[0]]) } }
}

function setData(map: MapLibreMap, id: SourceId, features: Feature[]) {
  ;(map.getSource(id) as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features })
}

/** Adds every route layer once per style, in a fixed order, below the map's labels. */
function install(map: MapLibreMap, dark: boolean) {
  // Above every road and building. The first label layer is too low: some styles put water names under roads.
  const layers = map.getStyle().layers
  const top = layers.findLastIndex(l => l.type !== 'symbol' && 'source-layer' in l)
  const under = layers[top + 1]?.id
  for (const id of SOURCES) {
    if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
  }
  const layout = { 'line-cap': 'round', 'line-join': 'round' } as const
  const casing = dark ? '#0a1426' : '#26364d'
  const add = (id: string, source: SourceId, paint: Record<string, unknown>) => {
    if (!map.getLayer(id)) map.addLayer({ id, type: 'line', source, layout, paint }, under)
  }
  add('tracks-halo', 'tracks', { 'line-color': dark ? '#0a1426' : '#ffffff', 'line-opacity': ['case', ['get', 'on'], 1, 0], 'line-width': width(1.3) })
  add('tracks-line', 'tracks', {
    'line-color': ['case', ['get', 'on'], dark ? '#e9eef7' : '#111827', dark ? '#8fa6cf' : '#6b83ad'],
    'line-opacity': ['case', ['get', 'on'], 1, 0.6],
    'line-width': width(0.7),
    'line-dasharray': [1, 1.8],
  })
  add('options-casing', 'options', { 'line-color': dark ? '#0f2b55' : '#5f7396', 'line-width': width(1.5) })
  add('options-line', 'options', { 'line-color': dark ? '#4b82c4' : '#a9bbd8', 'line-width': width(0.95) })
  add('options-hit', 'options', { 'line-color': '#000', 'line-opacity': 0, 'line-width': 28 })
  add('route-casing', 'route', { 'line-color': casing, 'line-width': width(1.5) })
  add('route-line', 'route', { 'line-color': ['get', 'color'], 'line-width': width(1) })
  add('driven-line', 'driven', { 'line-color': dark ? '#64748b' : '#94a3b8', 'line-width': width(1.05) })
  add('route-hit', 'route', { 'line-color': '#000', 'line-opacity': 0, 'line-width': 28 })
  add('emergency-casing', 'emergency', { 'line-color': '#fff', 'line-width': width(1.5) })
  add('emergency-line', 'emergency', { 'line-color': '#dc2626', 'line-width': width(1) })
}

/** A spot where this route is clearly apart from the chosen one, for its label. */
function labelPoint(route: RouteResponse, chosen: RouteResponse): LatLng {
  const every = (points: LatLng[], n: number) => points.filter((_, i) => i % Math.max(1, Math.floor(points.length / n)) === 0)
  const others = every(chosen.geometry, 80)
  let best = route.geometry[Math.floor(route.geometry.length / 2)]
  let far = -1
  for (const point of every(route.geometry, 40)) {
    const gap = Math.min(...others.map(o => distanceM(point, o)))
    if (gap > far) {
      far = gap
      best = point
    }
  }
  return best
}

export function RouteLayers({
  styleVersion,
  dark,
  route,
  options,
  selectedId,
  currentId,
  path,
  drivenM,
  emergencyRoute,
  tracks,
  onSelectSegment,
  onSelectOption,
}: {
  styleVersion: number
  dark: boolean
  route: RouteResponse | null
  options: RouteResponse[]
  selectedId: number | null
  currentId: number | null
  path: RouteLine | null
  drivenM: number
  emergencyRoute: EmergencyRoute | null
  tracks: Track[]
  onSelectSegment?: (segment: Segment) => void
  onSelectOption?: (route: RouteResponse) => void
}) {
  const map = useContext(MapContext)
  const others = useMemo(() => options.filter(o => o !== route), [options, route])
  const latest = useRef({ route, others, onSelectSegment, onSelectOption })
  useEffect(() => { latest.current = { route, others, onSelectSegment, onSelectOption } })

  // Runs before the data effects below, which need the sources to exist.
  useEffect(() => {
    if (map && styleVersion) install(map, dark)
  }, [map, styleVersion, dark])

  useEffect(() => {
    if (!map || !styleVersion) return
    setData(map, 'route', (route?.segments ?? []).map(s => line(s.geometry, {
      id: s.id,
      color: RISK_META[s.risk_level].color,
      strong: s.id === selectedId || s.id === currentId,
    })))
  }, [map, styleVersion, route, selectedId, currentId])

  useEffect(() => {
    if (!map || !styleVersion) return
    setData(map, 'options', others.map((o, i) => line(o.geometry, { i })))
  }, [map, styleVersion, others])

  useEffect(() => {
    if (!map || !styleVersion) return
    setData(map, 'driven', path && drivenM > 5 ? [line(pieceAlong(path, drivenM), { strong: true })] : [])
  }, [map, styleVersion, path, drivenM])

  useEffect(() => {
    if (!map || !styleVersion) return
    setData(map, 'emergency', emergencyRoute ? [line(emergencyRoute.geometry)] : [])
  }, [map, styleVersion, emergencyRoute])

  useEffect(() => {
    if (!map || !styleVersion) return
    setData(map, 'tracks', tracks.map(t => line(t.points, { on: t.selected })))
  }, [map, styleVersion, tracks])

  useEffect(() => {
    if (!map) return
    const pickSegment = (event: MapLayerMouseEvent) => {
      const { route: current, onSelectSegment: select } = latest.current
      const segment = current?.segments.find(s => s.id === event.features?.[0]?.properties.id)
      if (segment) select?.(segment)
    }
    const pickOption = (event: MapLayerMouseEvent) => {
      if (map.queryRenderedFeatures(event.point, { layers: ['route-hit'] }).length) return
      const option = latest.current.others[event.features?.[0]?.properties.i as number]
      if (option) latest.current.onSelectOption?.(option)
    }
    const point = () => { map.getCanvas().style.cursor = 'pointer' }
    const unpoint = () => { map.getCanvas().style.cursor = '' }
    map.on('click', 'route-hit', pickSegment)
    map.on('click', 'options-hit', pickOption)
    for (const id of ['route-hit', 'options-hit']) {
      map.on('mouseenter', id, point)
      map.on('mouseleave', id, unpoint)
    }
    return () => {
      map.off('click', 'route-hit', pickSegment)
      map.off('click', 'options-hit', pickOption)
      for (const id of ['route-hit', 'options-hit']) {
        map.off('mouseenter', id, point)
        map.off('mouseleave', id, unpoint)
      }
    }
  }, [map])

  const labels = useMemo(
    () => (route ? others.map(option => ({ option, at: labelPoint(option, route) })) : []),
    [others, route],
  )
  return labels.map(({ option, at }, i) => (
    <MapMarker key={i} lat={at[0]} lon={at[1]} z={2}>
      <button
        type="button"
        onClick={event => {
          event.stopPropagation()
          onSelectOption?.(option)
        }}
        className="min-h-[36px] cursor-pointer rounded-xl border px-3 text-sm font-semibold tabular-nums"
        style={{ background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-2)', boxShadow: 'var(--shadow-md)' }}
      >
        <span className="sr-only">Switch to the route that takes </span>{formatMinutes(option.duration_min)}
      </button>
    </MapMarker>
  ))
}
