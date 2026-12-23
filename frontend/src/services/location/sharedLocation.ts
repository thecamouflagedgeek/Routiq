/**
 * One shared live-location service for the whole app session.
 *
 * The app shell owns its lifecycle. Screens subscribe through useGeolocation
 * and never start, stop or recreate the watcher when they mount or unmount.
 */
import { GeoAcquirer, browserGeoEnvironment } from '../../lib/geolocation.ts'
import { locationDiag } from './diagnostics.ts'

let acquirer: GeoAcquirer | null = null
let owners = 0
let visibilityBound = false

export function sharedGeoAcquirer(): GeoAcquirer {
  if (!acquirer) acquirer = new GeoAcquirer(browserGeoEnvironment())
  return acquirer
}

function onVisibilityChange(): void {
  if (typeof document !== 'undefined' && !document.hidden) {
    locationDiag('foreground_visible', {})
    sharedGeoAcquirer().handleForeground()
  }
}

/**
 * Keep the shared watcher alive for as long as the caller (the app shell)
 * lives. Several holders share one watcher; it stops only after the last one
 * releases it.
 */
export function retainSharedLocation(): () => void {
  owners += 1
  const service = sharedGeoAcquirer()
  service.start()
  if (!visibilityBound && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange)
    visibilityBound = true
  }
  let released = false
  return () => {
    if (released) return
    released = true
    owners = Math.max(0, owners - 1)
    if (owners > 0) return
    if (visibilityBound && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      visibilityBound = false
    }
    service.stop()
  }
}

/** Test hook: drop the singleton between test cases. */
export function resetSharedLocation(): void {
  acquirer = null
  owners = 0
  visibilityBound = false
}
