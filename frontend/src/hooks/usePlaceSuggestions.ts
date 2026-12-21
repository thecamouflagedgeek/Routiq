import { useCallback, useEffect, useRef, useState } from 'react'
import { findAt, type SavedPlace, type Visit } from '../lib/memories'
import { nearbyPlace, nextStay, type Reading, type Stay } from '../lib/visits'
import { api } from '../services/api'
import { memories, savePlace, saveVisit } from '../services/memoryStore'
import type { GeoPosition } from './useGeolocation'

export type Suggestion = { kind: 'near'; place: SavedPlace } | { kind: 'visit'; visit: Visit }

const KEY = 'routiq.suggestionsAsked'
/** Quiet time after any suggestion, and after one about the same stop. */
const BETWEEN_MS = 30 * 60000
const SAME_VISIT_MS = 14 * 86400000
const POLL_MS = 60000
const SHOW_MS = 25000

function readAsked(): Record<string, number> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return value && typeof value === 'object' ? (value as Record<string, number>) : {}
  } catch {
    return {}
  }
}

function markAsked(id: string) {
  try {
    const now = Date.now()
    const recent = Object.entries(readAsked()).filter(([, time]) => now - time < SAME_VISIT_MS)
    localStorage.setItem(KEY, JSON.stringify({ ...Object.fromEntries(recent), [id]: now, any: now }))
  } catch {
    /* storage unavailable: it may ask again after a reload */
  }
}

async function recordVisit(at: Stay): Promise<Visit | null> {
  const { places, visits } = memories()
  const saved = findAt(places, at.lat, at.lon, 60)
  if (saved) {
    await savePlace({ ...saved, visitedAt: at.last, visits: saved.visits + 1 })
    return null
  }
  const known = findAt(visits, at.lat, at.lon, 60)
  if (known) {
    const visit = { ...known, lastAt: at.last, visits: known.visits + 1 }
    await saveVisit(visit)
    return visit
  }
  let name = 'Unnamed stop'
  let address = `${at.lat.toFixed(4)}, ${at.lon.toFixed(4)}`
  try {
    const found = await api.reverseGeocode(at.lat, at.lon)
    name = found.name || name
    address = found.formattedAddress || address
  } catch {
    /* offline: the coordinates are kept */
  }
  const visit: Visit = { id: crypto.randomUUID(), name, address, lat: at.lat, lon: at.lon, firstAt: at.since, lastAt: at.last, visits: 1 }
  await saveVisit(visit)
  return visit
}

/**
 * Notices stops and saved places nearby while the app is open.
 * Does nothing at all unless the driver turned place suggestions on.
 */
export function usePlaceSuggestions({ enabled, position, driving, getPosition }: {
  enabled: boolean
  position: GeoPosition | null
  /** Passing a place while navigating is never a visit, and no time for questions. */
  driving: boolean
  getPosition: () => Promise<GeoPosition | null>
}) {
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null)
  const stay = useRef<Stay | null>(null)

  useEffect(() => {
    if (enabled && !driving) return
    stay.current = null
    setSuggestion(null)
  }, [enabled, driving])

  // A phone that lies still sends no updates, so ask now and then.
  useEffect(() => {
    if (!enabled || driving) return
    const timer = window.setInterval(() => { if (!document.hidden) void getPosition() }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [enabled, driving, getPosition])

  useEffect(() => {
    if (!enabled || driving || !position) return
    const at: Reading = { ...position, timestamp: position.timestamp ?? Date.now() }
    const show = (id: string, next: Suggestion) => {
      if (Date.now() - (readAsked().any ?? 0) < BETWEEN_MS) return
      markAsked(id)
      setSuggestion(next)
    }
    const step = nextStay(stay.current, at)
    stay.current = step.stay
    if (step.visited && step.stay) {
      recordVisit(step.stay)
        .then(visit => {
          if (visit && !readAsked()[`visit:${visit.id}`]) show(`visit:${visit.id}`, { kind: 'visit', visit })
        })
        .catch(error => console.warn('visit not recorded', error))
      return
    }
    const near = nearbyPlace(memories().places, at, readAsked())
    if (near) show(near.id, { kind: 'near', place: near })
  }, [enabled, driving, position])

  useEffect(() => {
    if (!suggestion) return
    const timer = window.setTimeout(() => setSuggestion(null), SHOW_MS)
    return () => window.clearTimeout(timer)
  }, [suggestion])

  return { suggestion, dismiss: useCallback(() => setSuggestion(null), []) }
}
