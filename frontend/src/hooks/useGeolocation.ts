import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  bestKnown,
  type GeoAcquireResult,
  type GeoPosition,
  type GeoSnapshot,
} from '../lib/geolocation.ts'
import { sharedGeoAcquirer } from '../services/location/sharedLocation.ts'

export type { GeoAcquireResult, GeoPermission, GeoPosition, GeoStatus, LocationLiveness } from '../lib/geolocation.ts'

/**
 * Subscribes to the one shared live-location service. The app shell owns the
 * watcher, so mounting or unmounting a screen never stops or duplicates it.
 * `acquire()` returns a validated fresh fix when one is available, waits
 * briefly for a new fix when needed, and reports why location is unavailable.
 */
export function useGeolocation() {
  const service = sharedGeoAcquirer()
  const [snap, setSnap] = useState<GeoSnapshot>(() => service.getSnapshot())

  useEffect(() => {
    const unsubscribe = service.subscribe(setSnap)
    setSnap(service.getSnapshot())
    return unsubscribe
  }, [service])

  const acquire = useCallback((): Promise<GeoAcquireResult> => service.acquire(), [service])
  const locate = useCallback((): Promise<GeoAcquireResult> => service.locate(), [service])
  const getPosition = useCallback(
    async (): Promise<GeoPosition | null> => (await service.acquire()).position,
    [service],
  )
  // Read again on every update, and recomputed only when one of the readings changes.
  const known = useMemo(
    () => bestKnown({ position: snap.position, cached: snap.cached, rough: snap.rough }),
    [snap.position, snap.cached, snap.rough],
  )
  const revalidate = useCallback(() => service.handleForeground(), [service])

  return {
    position: snap.position,
    cached: snap.cached,
    /** Live, else rough or last known. Check it with assessFix before calling it live. */
    known,
    liveness: snap.liveness,
    tracking: snap.tracking,
    error: snap.error,
    lastError: snap.lastError,
    status: snap.status,
    permission: snap.permission,
    loading: snap.loading,
    accuracyM: snap.accuracyM,
    timestamp: snap.timestamp,
    recoveredAt: snap.recoveredAt,
    getPosition,
    acquire,
    locate,
    revalidate,
  }
}
