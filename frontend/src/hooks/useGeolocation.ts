import { useCallback, useEffect, useRef, useState } from 'react'

export interface GeoPosition {
  lat: number
  lon: number
<<<<<<< Updated upstream
=======
  heading?: number | null
  /** Metres per second, when the device knows it. */
  speed?: number | null
  /** Radius in metres the true position is likely within. */
  accuracy?: number | null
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
>>>>>>> Stashed changes
}

function toPosition(pos: GeolocationPosition): GeoPosition {
  const { latitude, longitude, heading, speed, accuracy } = pos.coords
  return { lat: latitude, lon: longitude, heading, speed, accuracy, timestamp: pos.timestamp }
}

export function useGeolocation() {
  const [position, setPosition] = useState<GeoPosition | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const watching = useRef(false)

  const getPosition = useCallback((): Promise<GeoPosition | null> => {
    return new Promise((resolve) => {
      if (!('geolocation' in navigator)) {
        setError('Geolocation not available in this browser.')
        resolve(null)
        return
      }
      setLoading(true)
      navigator.geolocation.getCurrentPosition(
        (pos) => {
<<<<<<< Updated upstream
          const p = { lat: pos.coords.latitude, lon: pos.coords.longitude }
=======
          const p = toPosition(pos)
>>>>>>> Stashed changes
          setPosition(p)
          setLoading(false)
          resolve(p)
        },
        (err) => {
          setError(err.message || 'Location unavailable')
          setLoading(false)
          resolve(null)
        },
        { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 },
      )
    })
  }, [])

  useEffect(() => {
    if (watching.current) return
    watching.current = true
    if (!('geolocation' in navigator)) return
    const id = navigator.geolocation.watchPosition(
<<<<<<< Updated upstream
      (pos) => setPosition({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
      () => {},
      { enableHighAccuracy: true, maximumAge: 15000 },
=======
      (pos) => {
        setPosition(toPosition(pos))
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
>>>>>>> Stashed changes
    )
    return () => navigator.geolocation.clearWatch(id)
  }, [])

  return { position, error, loading, getPosition }
}
