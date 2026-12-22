import { useCallback, useEffect, useRef, useState } from 'react'
import {
  GeoAcquirer,
  browserGeoEnvironment,
  type GeoAcquireResult,
  type GeoPosition,
  type GeoSnapshot,
} from '../lib/geolocation.ts'

export type { GeoAcquireResult, GeoPermission, GeoPosition, GeoStatus } from '../lib/geolocation.ts'

/**
 * One shared location watcher for the page. `acquire()` returns a validated,
 * fresh fix when one is available, waits briefly for a new fix when needed,
 * and reports why location is unavailable (denied, pending, timeout, low
 * accuracy, unsupported) instead of silently returning null.
 */
export function useGeolocation() {
  const ref = useRef<GeoAcquirer | null>(null)
  if (!ref.current) ref.current = new GeoAcquirer(browserGeoEnvironment())
  const acquirer = ref.current
  const [snap, setSnap] = useState<GeoSnapshot>(() => acquirer.getSnapshot())

  useEffect(() => {
    const unsubscribe = acquirer.subscribe(setSnap)
    acquirer.start()
    setSnap(acquirer.getSnapshot())
    return () => {
      unsubscribe()
      acquirer.stop()
    }
  }, [acquirer])

  const acquire = useCallback((): Promise<GeoAcquireResult> => acquirer.acquire(), [acquirer])
  const getPosition = useCallback(
    async (): Promise<GeoPosition | null> => (await acquirer.acquire()).position,
    [acquirer],
  )

  return {
    position: snap.position,
    error: snap.error,
    status: snap.status,
    permission: snap.permission,
    loading: snap.loading,
    getPosition,
    acquire,
  }
}
