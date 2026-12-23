import { useEffect, useState } from 'react'
import { DEFAULT_MAP_CENTER } from '../config'
import { api } from '../services/api'
import type { GeocodeResult, Place } from '../types'

const MIN_QUERY = 2

export function toPlace(result: GeocodeResult): Place {
  return {
    label: result.formattedAddress || result.name,
    sublabel: result.formattedAddress || result.name,
    lat: result.latitude,
    lon: result.longitude,
    city: '',
    name: result.name || result.formattedAddress,
    formattedAddress: result.formattedAddress,
    category: result.category,
  }
}

/** The provider can return one place several times; the driver could not tell them apart. */
function distinct(places: Place[]): Place[] {
  const seen = new Set<string>()
  return places.filter(p => {
    const key = `${p.name}|${p.formattedAddress}`
    return !seen.has(key) && seen.add(key)
  })
}

/** Debounced place search, biased to the driver or, without GPS, to the service area. */
export function usePlaceSearch(query: string, near: [number, number] | null) {
  const text = query.trim()
  const [answer, setAnswer] = useState<{ text: string; places: Place[]; failed: boolean }>(
    { text: '', places: [], failed: false },
  )
  // Round so GPS jitter does not restart the search on every fix.
  const lat = Number((near?.[0] ?? DEFAULT_MAP_CENTER[0]).toFixed(2))
  const lon = Number((near?.[1] ?? DEFAULT_MAP_CENTER[1]).toFixed(2))

  useEffect(() => {
    if (text.length < MIN_QUERY) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      api.geocode(text, controller.signal, [lat, lon])
        .then(items => {
          if (!controller.signal.aborted) setAnswer({ text, places: distinct(items.map(toPlace)), failed: false })
        })
        .catch(error => {
          if (controller.signal.aborted) return
          console.warn('Location search failed:', error)
          setAnswer({ text, places: [], failed: true })
        })
    }, 300)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [text, lat, lon])

  const ready = text.length >= MIN_QUERY
  const settled = ready && answer.text === text
  return {
    results: settled ? answer.places : [],
    loading: ready && !settled,
    failed: settled && answer.failed,
  }
}
