import { useContext, useEffect, useRef } from 'react'
import { LngLatBounds, Marker } from 'maplibre-gl'
import type { PaddingOptions } from 'maplibre-gl'
import { avatarPainter } from '../../lib/avatars'
import { headingAlong, pointAlong, type NavProgress, type RouteLine } from '../../lib/navigation'
import type { LatLng } from '../../types'
import { fitPadding } from './fit'
import { MapContext } from './mapContext'
import type { CameraMode, Insets, MapNavigation } from './mapTypes'

const NAV_PITCH = 48
const BLEND_MS = 900
const ZERO: PaddingOptions = { top: 0, right: 0, bottom: 0, left: 0 }

interface Shown {
  position: LatLng
  heading: number
  /** Distance along `path`, or null while away from the route. */
  along: number | null
  path: RouteLine
}

interface CameraView {
  center: LatLng
  zoom: number
  bearing: number
  pitch: number
  padding: Required<PaddingOptions>
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t
const turnTo = (from: number, to: number) => ((((to - from) % 360) + 540) % 360) - 180

/**
 * Draws the vehicle and drives the camera, once per frame.
 *
 * The two are separate on purpose: the vehicle always moves with the location
 * readings; the camera only copies it while following. Exploring the map stops
 * the camera part and nothing else.
 */
export function NavVehicle({ nav, insets }: { nav: MapNavigation; insets: Insets }) {
  const map = useContext(MapContext)
  const { path, progress, camera, orientation, avatar, zoom, onExplore, onVehicleClick } = nav

  const latest = useRef({ orientation, zoom, insets, onExplore, onVehicleClick })
  useEffect(() => { latest.current = { orientation, zoom, insets, onExplore, onVehicleClick } })

  // ── vehicle state ──
  const shown = useRef<Shown>({ position: progress.position, heading: progress.heading, along: progress.snapped ? progress.along_m : null, path })
  const motion = useRef<{ from: Shown; to: NavProgress; path: RouteLine; start: number; duration: number }>({
    from: { position: progress.position, heading: progress.heading, along: progress.snapped ? progress.along_m : null, path },
    to: progress, path, start: 0, duration: 1,
  })
  const painter = useRef<Awaited<ReturnType<typeof avatarPainter>> | null>(null)

  useEffect(() => {
    const now = performance.now()
    // Spread each move over the time between readings, so it arrives as the next one does.
    const duration = Math.max(200, Math.min(1600, now - motion.current.start))
    motion.current = { from: { ...shown.current }, to: progress, path, start: now, duration }
  }, [progress, path])

  useEffect(() => {
    let current = true
    avatarPainter(avatar)
      .then(paint => { if (current) painter.current = paint })
      .catch(async () => {
        // Vehicle images unavailable offline: the arrow needs no download.
        const paint = await avatarPainter({ id: 'arrow', color: avatar.color })
        if (current) painter.current = paint
      })
    return () => { current = false }
  }, [avatar])

  // ── camera state ──
  const holding = useRef(false)
  const mode = useRef<CameraMode>(camera)
  const blend = useRef<{ from: CameraView; start: number } | null>(null)

  useEffect(() => {
    mode.current = camera
    if (!map) return
    if (camera === 'follow') {
      const center = map.getCenter()
      map.stop()
      blend.current = {
        from: { center: [center.lat, center.lng], zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch(), padding: { ...ZERO, ...map.getPadding() } as Required<PaddingOptions> },
        start: performance.now(),
      }
    } else if (camera === 'overview') {
      // Drop the follow padding without moving the picture, then frame the route.
      const { clientWidth, clientHeight } = map.getContainer()
      map.jumpTo({ center: map.unproject([clientWidth / 2, clientHeight / 2]), padding: ZERO })
      const bounds = new LngLatBounds()
      for (const [lat, lon] of path.line) bounds.extend([lon, lat])
      const { top, right, bottom, left } = latest.current.insets
      // 60: the re-centre button sits just above the panel.
      map.fitBounds(bounds, { padding: fitPadding(map, { top, right, bottom: bottom + 60, left }, 40), bearing: 0, pitch: 0, duration: BLEND_MS })
    }
    // Switching heading/north or resizing panels also eases instead of jumping.
  }, [map, camera, orientation, path, insets.top, insets.bottom, insets.left, zoom])

  // The driver's own gestures take over the camera.
  useEffect(() => {
    if (!map) return
    const explore = () => {
      if (mode.current === 'free') return
      mode.current = 'free'
      latest.current.onExplore()
    }
    const gesture = (event: { originalEvent?: unknown }) => { if (event.originalEvent) explore() }
    const canvas = map.getCanvasContainer()
    const hold = () => { holding.current = true }
    const release = () => { holding.current = false }
    const gestures = ['dragstart', 'zoomstart', 'rotatestart', 'pitchstart'] as const
    for (const name of gestures) map.on(name, gesture)
    canvas.addEventListener('pointerdown', hold)
    canvas.addEventListener('wheel', explore, { passive: true })
    canvas.addEventListener('dblclick', explore)
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    return () => {
      for (const name of gestures) map.off(name, gesture)
      canvas.removeEventListener('pointerdown', hold)
      canvas.removeEventListener('wheel', explore)
      canvas.removeEventListener('dblclick', explore)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
    }
  }, [map])

  // ── the frame loop ──
  useEffect(() => {
    if (!map) return
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'nav-vehicle'
    button.setAttribute('aria-label', 'Your vehicle. Change driving avatar')
    const canvas = document.createElement('canvas')
    button.append(canvas)
    // Keep the map from treating a tap on the vehicle as the start of a drag.
    button.addEventListener('pointerdown', event => event.stopPropagation())
    button.addEventListener('click', event => {
      event.stopPropagation()
      latest.current.onVehicleClick()
    })
    const marker = new Marker({ element: button })
      .setLngLat([shown.current.position[1], shown.current.position[0]])
      .addTo(map)

    let frame = 0
    let before = performance.now()
    let drawn = ''
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick)
      const dt = Math.min(0.1, (now - before) / 1000)
      before = now
      moveVehicle(now, dt)
      if (mode.current === 'follow' && !holding.current) moveCamera(now)

      const { position, heading } = shown.current
      marker.setLngLat([position[1], position[0]])
      // Seen from far away, a full-size vehicle would hide the route.
      canvas.style.transform = map.getZoom() < 13 ? 'scale(0.65)' : ''
      const paint = painter.current
      if (!paint) return
      const relative = Math.round(heading - map.getBearing())
      const tilt = Math.round(map.getPitch())
      const key = `${relative}/${tilt}`
      if (key === drawn && canvas.dataset.by === String(painterId(paint))) return
      drawn = key
      canvas.dataset.by = String(painterId(paint))
      paint(canvas, relative, tilt)
    }

    const moveVehicle = (now: number, dt: number) => {
      const { from, to, path: line, start, duration } = motion.current
      // A frame's time can be a little before the moment the move was recorded.
      const t = Math.max(0, Math.min(1, (now - start) / duration))
      const alongRoute = to.snapped && from.along != null && from.path === line && Math.abs(to.along_m - from.along) < 2000
      let heading = to.heading
      if (alongRoute) {
        const along = mix(from.along!, to.along_m, t)
        shown.current.position = pointAlong(line, along)
        shown.current.along = along
        if (to.moving && t < 1) heading = headingAlong(line, along)
      } else {
        shown.current.position = [mix(from.position[0], to.position[0], t), mix(from.position[1], to.position[1], t)]
        shown.current.along = t >= 1 && to.snapped ? to.along_m : null
      }
      shown.current.path = line
      const turn = turnTo(shown.current.heading, heading)
      shown.current.heading = (shown.current.heading + turn * (1 - Math.exp(-dt / 0.18)) + 360) % 360
    }

    const moveCamera = (now: number) => {
      const { orientation: facing, zoom: level, insets: inset } = latest.current
      const height = map.getContainer().clientHeight
      const free = Math.max(0, height - inset.top - inset.bottom)
      const target: CameraView = {
        center: shown.current.position,
        zoom: level,
        bearing: facing === 'heading' ? shown.current.heading : 0,
        pitch: facing === 'heading' ? NAV_PITCH : 0,
        // Heading up: the vehicle sits low, leaving most of the view for the road ahead.
        padding: { top: inset.top + (facing === 'heading' ? free * 0.4 : 0), right: inset.right, bottom: inset.bottom, left: inset.left },
      }
      let view = target
      if (blend.current) {
        const t = Math.max(0, Math.min(1, (now - blend.current.start) / BLEND_MS))
        const ease = 1 - (1 - t) ** 3
        const { from } = blend.current
        view = {
          center: [mix(from.center[0], target.center[0], ease), mix(from.center[1], target.center[1], ease)],
          zoom: mix(from.zoom, target.zoom, ease),
          bearing: from.bearing + turnTo(from.bearing, target.bearing) * ease,
          pitch: mix(from.pitch, target.pitch, ease),
          padding: {
            top: mix(from.padding.top, target.padding.top, ease),
            right: mix(from.padding.right, target.padding.right, ease),
            bottom: mix(from.padding.bottom, target.padding.bottom, ease),
            left: mix(from.padding.left, target.padding.left, ease),
          },
        }
        if (t >= 1) blend.current = null
      } else if (still(map.getCenter(), view, map.getBearing())) {
        return // nothing moved: let the map rest
      }
      map.jumpTo({ center: [view.center[1], view.center[0]], zoom: view.zoom, bearing: view.bearing, pitch: view.pitch, padding: view.padding })
    }

    frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      marker.remove()
    }
  }, [map])

  return null
}

function still(center: { lat: number; lng: number }, view: CameraView, bearing: number): boolean {
  return Math.abs(center.lat - view.center[0]) < 1e-7
    && Math.abs(center.lng - view.center[1]) < 1e-7
    && Math.abs(turnTo(bearing, view.bearing)) < 0.05
}

const ids = new WeakMap<object, number>()
let nextId = 1
/** A new painter means a new avatar, so the same heading must be redrawn. */
function painterId(paint: object): number {
  let id = ids.get(paint)
  if (!id) ids.set(paint, (id = nextId++))
  return id
}
