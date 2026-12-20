<<<<<<< Updated upstream
import L from 'leaflet'
import { useEffect, useMemo, useState } from 'react'
import { MapContainer, Marker, Polyline, TileLayer, useMap, useMapEvents } from 'react-leaflet'
import { Crosshair, Maximize2, Minimize2 } from 'lucide-react'
import { DEFAULT_MAP_CENTER, DEFAULT_ZOOM } from '../../config'
import type { Hazard, Hospital, LatLng, RouteResponse, Segment } from '../../types'
import {
  endIcon,
  HazardMarker,
  HospitalMarker,
  startIcon,
  userLocationIcon,
  vehicleIcon,
} from './Markers'

interface MapViewProps {
  route?: RouteResponse | null
=======
import { useEffect, useMemo, useRef, useState } from 'react'
import { AttributionControl, LngLatBounds, Map as MapLibreMap, setWorkerUrl } from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import 'maplibre-gl/dist/maplibre-gl.css'
import { Crosshair, Maximize2, Minimize2 } from 'lucide-react'
import { DEFAULT_MAP_CENTER, DEFAULT_ZOOM } from '../../config'
import type { EmergencyRoute, Hazard, Hospital, LatLng, RouteResponse, Segment } from '../../types'
import { fitPadding } from './fit'
import { MapContext } from './mapContext'
import { HospitalMarker, PlacePin, UserDot } from './Markers'
import { nightStyle, styleUrl } from './mapStyle'
import type { Insets, MapNavigation } from './mapTypes'
import { NavVehicle } from './NavVehicle'
import { MemoryMarkers, type MemoryLayer } from './MemoryMarkers'
import { RouteLayers, type Track } from './RouteLayers'
import { WarningMarker } from './WarningMarker'
import { groupWarnings } from '../../lib/warnings'
import type { MapItem } from '../memories/mapItem'

// The bundler moves files, so the map has to be told where its worker is.
setWorkerUrl(workerUrl)

const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 }
const NO_OPTIONS: RouteResponse[] = []
const NO_TRACKS: Track[] = []
const HOLD_MS = 550

interface MapViewProps {
  route?: RouteResponse | null
  /** Every route the driver can choose from, the chosen one included. */
  options?: RouteResponse[]
  onSelectOption?: (route: RouteResponse) => void
>>>>>>> Stashed changes
  hazards?: Hazard[] | null
  hospitals?: Hospital[] | null
  showHospitals?: boolean
  userLocation?: { lat: number; lon: number } | null
<<<<<<< Updated upstream
  vehiclePosition?: LatLng | null
  currentSegmentId?: number | null
  selectedSegment?: Segment | null
  onSelectSegment?: (segment: Segment | null) => void
  hazardPickMode?: boolean
  onPickLocation?: (lat: number, lon: number) => void
  center?: [number, number]
  zoom?: number
  onReady?: (map: L.Map) => void
=======
  /** Set while driving: the vehicle marker and camera take over. */
  navigation?: MapNavigation | null
  stop?: { lat: number; lon: number; name: string } | null
  selectedSegment?: Segment | null
  onSelectSegment?: (segment: Segment) => void
  pickMode?: boolean
  onPickLocation?: (lat: number, lon: number) => void
  center?: [number, number]
  zoom?: number
  onReady?: (map: MapLibreMap) => void
>>>>>>> Stashed changes
  onFullscreen?: () => void
  isFullscreen?: boolean
  startLabel?: string
  endLabel?: string
<<<<<<< Updated upstream
  dark?: boolean
}

function RouteLayer({
  route,
  selected,
  currentSegmentId,
  onSelect,
}: {
  route: RouteResponse
  selected?: Segment | null
  currentSegmentId?: number | null
  onSelect?: (s: Segment | null) => void
}) {
  const casing = useMemo(
    () => route.geometry.map((p) => [p[0], p[1]] as [number, number]),
    [route],
  )
  return (
    <>
      {/* Electric Blue Glow Casing */}
      <Polyline positions={casing} pathOptions={{ color: '#2563eb', weight: 12, opacity: 0.35, lineCap: 'round', lineJoin: 'round' }} />
      {/* Main Route Line (Electric Blue for safe, amber/red for risk) */}
      {route.segments.map((seg) => {
        const isSelected = selected?.id === seg.id
        const isCurrent = currentSegmentId === seg.id
        // Primary route color is electric blue (#3b82f6) unless elevated risk
        const segColor = seg.risk_level === 'SAFE' ? '#3b82f6' : seg.risk_color
        return (
          <Polyline
            key={seg.id}
            positions={seg.geometry.map((p) => [p[0], p[1]] as [number, number])}
            pathOptions={{
              color: segColor,
              weight: isCurrent ? 9 : isSelected ? 8.5 : 6,
              opacity: isCurrent ? 1 : isSelected ? 1 : 0.95,
              lineCap: 'round',
              lineJoin: 'round',
            }}
            eventHandlers={{ click: () => onSelect?.(seg) }}
          />
        )
      })}
      {/* current segment glow casing */}
      {currentSegmentId != null && route.segments.map((seg) => {
        if (seg.id !== currentSegmentId) return null
        return (
          <Polyline
            key={`glow-${seg.id}`}
            positions={seg.geometry.map((p) => [p[0], p[1]] as [number, number])}
            pathOptions={{
              color: seg.risk_color,
              weight: 18,
              opacity: 0.18,
              lineCap: 'round',
              lineJoin: 'round',
            }}
          />
        )
      })}
    </>
  )
}

function FlyToBounds({ bounds }: { bounds: L.LatLngBounds | null }) {
  const map = useMap()
  useEffect(() => {
    if (bounds) {
      map.fitBounds(bounds, {
        paddingTopLeft: [410, 80],
        paddingBottomRight: [60, 80],
      })
    }
  }, [map, bounds])
  return null
}

function FollowVehicle({ position }: { position: LatLng | null }) {
  const map = useMap()
  useEffect(() => {
    if (!position) return
    map.panTo([position[0], position[1]], { animate: true, duration: 0.4 })
  }, [map, position])
  return null
}

function MapEvents({
  hazardPickMode,
  onPick,
}: {
  hazardPickMode: boolean
  onPick?: (lat: number, lon: number) => void
}) {
  useMapEvents({
    click(e) {
      if (hazardPickMode && onPick) onPick(e.latlng.lat, e.latlng.lng)
    },
  })
  return null
}

function MapControls({
  onFullscreen,
  isFullscreen,
}: {
  onFullscreen: () => void
  isFullscreen: boolean
}) {
  const map = useMap()
  return (
    <div className="absolute bottom-4 right-3 z-[1000] flex flex-col gap-2">
      <button
        className="map-btn"
        title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen map'}
        onClick={onFullscreen}
      >
        {isFullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
      </button>
      <button
        className="map-btn"
        title="Find my location"
        onClick={() => map.locate({ setView: true, maxZoom: 15 })}
      >
        <Crosshair size={17} />
      </button>
    </div>
  )
=======
  emergencyRoute?: EmergencyRoute | null
  emergencyDestinationName?: string
  dark?: boolean
  /** Pixels of map hidden behind overlays, so routes are framed in what is visible. */
  insets?: Insets
  /** What the driver kept. */
  memories?: MemoryLayer | null
  /** Roads driven before, drawn under the route. */
  tracks?: Track[]
  selectedItem?: MapItem | null
  onSelectItem?: (item: MapItem) => void
  /** Press and hold, or right-click. */
  onHold?: (lat: number, lon: number) => void
>>>>>>> Stashed changes
}

export function MapView({
  route = null,
  options = NO_OPTIONS,
  onSelectOption,
  hazards,
  hospitals,
  showHospitals = false,
  userLocation,
  navigation,
  stop,
  selectedSegment,
  onSelectSegment,
  pickMode = false,
  onPickLocation,
  center = DEFAULT_MAP_CENTER,
  zoom = DEFAULT_ZOOM,
  onReady,
  onFullscreen,
  isFullscreen = false,
  startLabel,
  endLabel,
<<<<<<< Updated upstream
  dark,
}: MapViewProps) {
  const bounds = useMemo(() => {
    if (!route || route.geometry.length < 2 || vehiclePosition) return null
    const pts = route.geometry.map((p) => [p[0], p[1]] as [number, number])
    return L.latLngBounds(pts)
  }, [route, vehiclePosition])

  const vehIcon = useMemo(() => vehicleIcon(), [])

  const isDark = dark ?? document.documentElement.classList.contains('dark')
  const tileUrl = isDark
    ? 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png'
    : 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png'

  return (
    <MapContainer
      center={center}
      zoom={zoom}
      zoomControl={false}
      attributionControl={false}
      className="h-full w-full"
      ref={(map) => { if (map) onReady?.(map) }}
    >
      <TileLayer
        key={isDark ? 'dark-tiles' : 'light-tiles'}
        attribution=""
        url={tileUrl}
      />

      {route && (
        <>
          <RouteLayer
            route={route}
            selected={selectedSegment}
            currentSegmentId={currentSegmentId}
            onSelect={onSelectSegment}
          />
          {!vehiclePosition && (
            <>
              <Marker position={[route.start[0], route.start[1]]} icon={startIcon(startLabel ?? 'Start')} />
              <Marker position={[route.end[0], route.end[1]]} icon={endIcon(endLabel ?? 'Destination')} />
            </>
          )}
          {vehiclePosition && (
            <Marker position={[vehiclePosition[0], vehiclePosition[1]]} icon={vehIcon} />
          )}
        </>
      )}

      {userLocation && !vehiclePosition && (
        <Marker position={[userLocation.lat, userLocation.lon]} icon={userLocationIcon()} />
      )}

      {hazards?.map((h) => <HazardMarker key={h.id} hazard={h} />)}
      {showHospitals && hospitals?.map((h) => <HospitalMarker key={h.id} hospital={h} />)}

      {vehiclePosition
        ? <FollowVehicle position={vehiclePosition} />
        : <FlyToBounds bounds={bounds} />
      }
      <MapEvents hazardPickMode={hazardPickMode} onPick={onPickLocation} />
      {onFullscreen && <MapControls onFullscreen={onFullscreen} isFullscreen={isFullscreen} />}
    </MapContainer>
=======
  emergencyRoute = null,
  emergencyDestinationName,
  dark = false,
  insets = NO_INSETS,
  memories = null,
  tracks = NO_TRACKS,
  selectedItem = null,
  onSelectItem,
  onHold,
}: MapViewProps) {
  const box = useRef<HTMLDivElement>(null)
  const [map, setMap] = useState<MapLibreMap | null>(null)
  const [styleVersion, setStyleVersion] = useState(0)
  const [failed, setFailed] = useState(false)
  const first = useRef({ center, zoom, onReady })
  const latest = useRef({ pickMode, onPickLocation, onHold })
  useEffect(() => { latest.current = { pickMode, onPickLocation, onHold } })

  useEffect(() => {
    if (!box.current) return
    const at = first.current
    let created: MapLibreMap
    try {
      created = new MapLibreMap({
        container: box.current,
        center: [at.center[1], at.center[0]],
        zoom: at.zoom,
        attributionControl: false,
        maxPitch: 60,
        dragRotate: false,
        touchPitch: false,
      })
    } catch (error) {
      console.error('The map could not start', error)
      setFailed(true)
      return
    }
    created.touchZoomRotate.disableRotation()
    created.addControl(new AttributionControl({ compact: true }), 'bottom-right')
    created.on('style.load', () => setStyleVersion(v => v + 1))
    created.on('click', event => {
      if (latest.current.pickMode) latest.current.onPickLocation?.(event.lngLat.lat, event.lngLat.lng)
    })
    const hold = (lat: number, lng: number) => {
      if (!latest.current.pickMode) latest.current.onHold?.(lat, lng)
    }
    // iPhones send no contextmenu event, so a still finger is timed as well.
    let timer = 0
    let heldAt = 0
    const letGo = () => window.clearTimeout(timer)
    created.on('touchstart', event => {
      letGo()
      if (event.points.length > 1 || (event.originalEvent.target as Element).closest('.maplibregl-marker')) return
      const { lat, lng } = event.lngLat
      timer = window.setTimeout(() => {
        heldAt = Date.now()
        hold(lat, lng)
      }, HOLD_MS)
    })
    for (const name of ['touchend', 'touchcancel', 'touchmove', 'movestart'] as const) created.on(name, letGo)
    created.on('contextmenu', event => {
      letGo()
      if (Date.now() - heldAt > 1000) hold(event.lngLat.lat, event.lngLat.lng)
    })
    // Signs shrink to plain shapes when many of them share the screen.
    const size = () => {
      const z = created.getZoom()
      created.getContainer().dataset.zoom = z < 11.5 ? 'far' : z < 13.5 ? 'mid' : 'near'
    }
    created.on('zoom', size)
    size()
    setMap(created)
    at.onReady?.(created)
    return () => {
      letGo()
      setMap(null)
      setStyleVersion(0)
      created.remove()
    }
  }, [])

  useEffect(() => {
    if (!map) return
    map.setStyle(styleUrl(dark), {
      diff: false,
      transformStyle: (_previous, next) => (dark ? nightStyle(next) : next),
    })
    // The credit starts open; fold it to its (i) button.
    const timer = window.setTimeout(() => map.getContainer().querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'), 4000)
    return () => window.clearTimeout(timer)
  }, [map, dark])

  const driving = Boolean(navigation)
  useEffect(() => {
    if (!map) return
    if (driving) {
      map.dragRotate.enable()
      map.touchZoomRotate.enableRotation()
    } else {
      map.dragRotate.disable()
      map.touchZoomRotate.disableRotation()
    }
  }, [map, driving])

  // ── framing the route while planning ──
  const geometry: LatLng[] | null = emergencyRoute?.geometry ?? route?.geometry ?? null
  const framed = useRef(false)
  const { top, right, bottom, left } = insets
  useEffect(() => {
    if (!map || driving || !geometry || geometry.length < 2) return
    const bounds = new LngLatBounds()
    for (const [lat, lon] of geometry) bounds.extend([lon, lat])
    // Leave the padding and tilt of a finished drive behind.
    const { clientWidth, clientHeight } = map.getContainer()
    map.jumpTo({ center: map.unproject([clientWidth / 2, clientHeight / 2]), padding: NO_INSETS })
    map.fitBounds(bounds, {
      padding: fitPadding(map, { top, right, bottom, left }, 44),
      bearing: 0,
      pitch: 0,
      maxZoom: 16,
      duration: framed.current ? 700 : 0,
    })
    framed.current = true
  }, [map, driving, geometry, top, right, bottom, left])

  const pins = useMemo(() => (route ? { start: route.start, end: route.end } : null), [route])
  const warnings = useMemo(() => groupWarnings(hazards ?? []), [hazards])
  const showStart = !driving || navigation?.camera === 'overview'

  if (failed) {
    return (
      <div role="alert" className="flex h-full items-center justify-center p-8 text-center text-sm" style={{ background: 'var(--bg-2)', color: 'var(--text-2)' }}>
        The map cannot be shown on this device. Try updating your browser.
      </div>
    )
  }

  return (
    <MapContext value={map}>
      <div
        ref={box}
        className={`map-canvas h-full w-full ${pickMode ? 'map-picking' : ''}`}
        style={{ '--map-inset-bottom': `${bottom}px`, '--map-inset-right': driving ? '92px' : '0px' } as React.CSSProperties}
      />
      {map && (
        <>
          <RouteLayers
            styleVersion={styleVersion}
            dark={dark}
            route={route}
            options={driving ? NO_OPTIONS : options}
            selectedId={selectedSegment?.id ?? null}
            currentId={navigation?.progress.segment?.id ?? null}
            path={navigation?.path ?? null}
            drivenM={navigation?.progress.along_m ?? 0}
            emergencyRoute={emergencyRoute}
            tracks={tracks}
            onSelectSegment={pickMode ? undefined : onSelectSegment}
            onSelectOption={pickMode ? undefined : onSelectOption}
          />
          {pins && showStart && <PlacePin lat={pins.start[0]} lon={pins.start[1]} name={startLabel ?? 'Start'} kind="start" />}
          {pins && <PlacePin lat={pins.end[0]} lon={pins.end[1]} name={endLabel ?? 'Destination'} kind="end" />}
          {stop && <PlacePin lat={stop.lat} lon={stop.lon} name={stop.name} kind="stop" />}
          {userLocation && !driving && <UserDot lat={userLocation.lat} lon={userLocation.lon} />}
          {emergencyRoute && (
            <>
              <PlacePin lat={emergencyRoute.start[0]} lon={emergencyRoute.start[1]} name="You" kind="start" />
              <PlacePin lat={emergencyRoute.end[0]} lon={emergencyRoute.end[1]} name={emergencyDestinationName ?? 'Hospital'} kind="end" />
            </>
          )}
          {memories && onSelectItem && <MemoryMarkers {...memories} selected={selectedItem} onSelect={onSelectItem} />}
          {selectedItem?.kind === 'pin' && <PlacePin lat={selectedItem.lat} lon={selectedItem.lon} name={selectedItem.name} kind="stop" />}
          {warnings.map(group => (
            <WarningMarker
              key={group[0].id}
              hazards={group}
              selected={selectedItem?.kind === 'warning' && selectedItem.hazards[0].id === group[0].id}
              onSelect={() => onSelectItem?.({ kind: 'warning', hazards: group })}
            />
          ))}
          {showHospitals && hospitals?.map(h => <HospitalMarker key={h.id} hospital={h} />)}
          {navigation && <NavVehicle nav={navigation} insets={insets} />}
          {onFullscreen && !driving && <MapControls map={map} onFullscreen={onFullscreen} isFullscreen={isFullscreen} />}
        </>
      )}
    </MapContext>
  )
}

function MapControls({ map, onFullscreen, isFullscreen }: { map: MapLibreMap; onFullscreen: () => void; isFullscreen: boolean }) {
  const [locateFailed, setLocateFailed] = useState(false)
  useEffect(() => {
    if (!locateFailed) return
    const timer = window.setTimeout(() => setLocateFailed(false), 5000)
    return () => window.clearTimeout(timer)
  }, [locateFailed])

  const locate = () => {
    if (!('geolocation' in navigator)) {
      setLocateFailed(true)
      return
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setLocateFailed(false)
        map.flyTo({ center: [coords.longitude, coords.latitude], zoom: 15 })
      },
      () => {
        setLocateFailed(true)
        window.setTimeout(() => setLocateFailed(false), 8000)
      },
      { timeout: 8000, maximumAge: 10000 },
    )
  }

  return (
    <div className="absolute right-3 top-[calc(max(12px,env(safe-area-inset-top))+56px)] z-[1000] flex flex-col items-end gap-2 md:top-[72px]">
      <div className="flex items-center gap-2">
        <button type="button" className="map-btn" title="Find my location" aria-label="Find my location" onClick={locate}>
          <Crosshair size={18} />
        </button>
      </div>
      {/* iPhone browsers have no page fullscreen API */}
      {document.fullscreenEnabled && (
        <button
          type="button"
          className="map-btn"
          title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          onClick={onFullscreen}
        >
          {isFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
        </button>
      )}
      {locateFailed && (
        <span role="alert" className="max-w-[190px] rounded-xl px-3 py-2 text-xs font-medium" style={{ background: 'var(--surface)', color: 'var(--text)', boxShadow: 'var(--shadow-md)' }}>
          Could not find you. Check that location access is on.
        </span>
      )}
    </div>
>>>>>>> Stashed changes
  )
}
