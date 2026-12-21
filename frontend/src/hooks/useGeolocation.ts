import { useCallback, useEffect, useState } from 'react'

export interface GeoPosition {
  lat: number
  lon: number
  accuracy_m?: number
  accuracy?: number | null
  speed?: number | null
  heading?: number | null
  timestamp?: number
}

/** Normalized geolocation outcome so the assistant can distinguish a denied
 *  permission from unavailable/timeout hardware. */
export type GeoStatus =
  | 'unknown'
  | 'available'
  | 'denied'
  | 'unavailable'
  | 'timeout'
  | 'unsupported'

function statusFromError(err: GeolocationPositionError): GeoStatus {
  if (err.code === 1) return 'denied'
  if (err.code === 2) return 'unavailable'
  if (err.code === 3) return 'timeout'
  return 'unavailable'
}

export function useGeolocation() {
  const [position, setPosition] = useState<GeoPosition | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<GeoStatus>('unknown')
  const [loading, setLoading] = useState(false)

  const getPosition = useCallback((): Promise<GeoPosition | null> => {
    return new Promise((resolve) => {
      if (!('geolocation' in navigator)) {
        setError('Geolocation not available in this browser.')
        setStatus('unsupported')
        resolve(null)
        return
      }
      setLoading(true)
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const p = { lat: pos.coords.latitude, lon: pos.coords.longitude, speed: pos.coords.speed, accuracy: pos.coords.accuracy, accuracy_m: pos.coords.accuracy, heading: pos.coords.heading, timestamp: pos.timestamp }
          setPosition(p)
          setError(null)
          setStatus('available')
          setLoading(false)
          resolve(p)
        },
        (err) => {
          setError(err.message || 'Location unavailable')
          setStatus(statusFromError(err))
          setLoading(false)
          resolve(null)
        },
        { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 },
      )
    })
  }, [])

  useEffect(() => {
    if (!('geolocation' in navigator)) {
      setError('Geolocation not available in this browser.')
      setStatus('unsupported')
      return
    }
    const id = navigator.geolocation.watchPosition(
      (pos) => {
        setPosition({ lat: pos.coords.latitude, lon: pos.coords.longitude, speed: pos.coords.speed, accuracy: pos.coords.accuracy, accuracy_m: pos.coords.accuracy, heading: pos.coords.heading, timestamp: pos.timestamp })
        setError(null)
        setStatus('available')
      },
      (err) => {
        // Previously a silent no-op — errors (denied permission, timeout,
        // unavailable) now surface so the UI can react instead of just
        // showing a stuck "no GPS fix" with no explanation.
        setError(err.message || 'Location unavailable')
        setStatus(statusFromError(err))
      },
      { enableHighAccuracy: true, maximumAge: 1000 },
    )
    // Always clear the watcher in cleanup. A module-level "already watching"
    // guard kept the subscription dead after React StrictMode's dev
    // mount/unmount/mount cycle, leaving roadContext permanently null.
    return () => navigator.geolocation.clearWatch(id)
  }, [])

  return { position, error, status, loading, getPosition }
}
