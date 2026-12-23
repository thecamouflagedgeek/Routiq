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
import type { MapMode, TrafficReadings } from '../../lib/traffic'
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
  mode?: MapMode
  traffic?: TrafficReadings
  civic?: { visible: boolean; stale: boolean; toggle: () => void }
  hazards?: Hazard[] | null
  hospitals?: Hospital[] | null
  showHospitals?: boolean
  userLocation?: { lat: number; lon: number } | null
  /** Shared live-location lookup for the locate button; no separate watcher. */
  onLocate?: () => Promise<{ lat: number; lon: number } | null>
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
  onFullscreen?: () => void
  isFullscreen?: boolean
  startLabel?: string
  endLabel?: string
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
}

const NO_TRAFFIC: TrafficReadings = new Map()

export function MapView({
  route = null,
  options = NO_OPTIONS,
  onSelectOption,
  mode = 'safety',
  traffic = NO_TRAFFIC,
  civic,
  hazards,
  hospitals,
  showHospitals = false,
  userLocation,
  onLocate,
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
            mode={mode}
            traffic={traffic}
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
          {civic && <button type="button" aria-pressed={civic.visible} onClick={civic.toggle}
            title={civic.stale ? "Community data may be outdated" : "Show community reports"}
            className={'absolute z-[1000] flex min-h-10 items-center gap-2 rounded-full border px-3 text-xs font-semibold shadow-md ' +
              (driving ? 'left-3 bottom-28' : 'right-16 top-[calc(max(12px,env(safe-area-inset-top))+56px)] md:top-[72px]')}
            style={{background:'var(--surface)', color:'var(--text)', borderColor:'var(--border)'}}>
            <span className="h-2 w-2 rounded-full" style={{background:civic.stale ? '#f59e0b' : civic.visible ? 'var(--blue)' : 'var(--text-4)'}}/>
            Civic Pulse{civic.stale ? ' · stale' : civic.visible ? '' : ' · off'}
          </button>}
          {onFullscreen && !driving && <MapControls map={map} onFullscreen={onFullscreen} isFullscreen={isFullscreen} onLocate={onLocate} />}
        </>
      )}
    </MapContext>
  )
}

function MapControls({ map, onFullscreen, isFullscreen, onLocate }: { map: MapLibreMap; onFullscreen: () => void; isFullscreen: boolean; onLocate?: () => Promise<{ lat: number; lon: number } | null> }) {
  const [locateFailed, setLocateFailed] = useState(false)
  useEffect(() => {
    if (!locateFailed) return
    const timer = window.setTimeout(() => setLocateFailed(false), 5000)
    return () => window.clearTimeout(timer)
  }, [locateFailed])

  const locate = async () => {
    if (!onLocate) {
      setLocateFailed(true)
      return
    }
    try {
      const position = await onLocate()
      if (!position) {
        setLocateFailed(true)
        return
      }
      setLocateFailed(false)
      map.flyTo({ center: [position.lon, position.lat], zoom: 15 })
    } catch {
      setLocateFailed(true)
    }
  }

  return (
    <div className="absolute right-3 top-[calc(max(12px,env(safe-area-inset-top))+56px)] z-[1000] flex flex-col items-end gap-2 md:top-[72px]">
      <div className="flex items-center gap-2">
        <button type="button" className="map-btn" title="Find my location" aria-label="Find my location" onClick={() => void locate()}>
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
          Could not get your current location. Check that location access is on.
        </span>
      )}
    </div>
  )
}
