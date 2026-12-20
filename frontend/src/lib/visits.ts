import { distanceM } from './geo.ts'
import type { SavedPlace } from './memories.ts'

/**
 * Deciding that someone stopped at a place, and did not just pass it.
 *
 * A stay needs good readings, close together, at walking speed or less, for
 * several minutes. A long silence between readings starts the count again,
 * because nobody knows where the phone was in between.
 */
export const STAY = {
  radius_m: 60,
  minutes: 8,
  readings: 4,
  maxAccuracy_m: 50,
  maxSpeed: 1.5,
  maxGap_ms: 5 * 60000,
} as const

export interface Reading {
  lat: number
  lon: number
  accuracy?: number | null
  speed?: number | null
  timestamp: number
}

export interface Stay {
  lat: number
  lon: number
  since: number
  last: number
  readings: number
  /** Already reported, so one long stop counts once. */
  reported: boolean
}

export function nextStay(stay: Stay | null, at: Reading): { stay: Stay | null; visited: boolean } {
  // A vague reading says nothing, for or against.
  if (at.accuracy == null || at.accuracy > STAY.maxAccuracy_m) return { stay, visited: false }
  const fresh: Stay = { lat: at.lat, lon: at.lon, since: at.timestamp, last: at.timestamp, readings: 1, reported: false }
  if ((at.speed ?? 0) > STAY.maxSpeed) return { stay: null, visited: false }
  if (!stay) return { stay: fresh, visited: false }
  if (at.timestamp <= stay.last) return { stay, visited: false }
  if (distanceM([stay.lat, stay.lon], [at.lat, at.lon]) > STAY.radius_m) return { stay: fresh, visited: false }
  if (at.timestamp - stay.last > STAY.maxGap_ms) return { stay: { ...fresh, reported: stay.reported }, visited: false }
  const next: Stay = { ...stay, last: at.timestamp, readings: stay.readings + 1 }
  const visited = !stay.reported && next.readings >= STAY.readings && next.last - next.since >= STAY.minutes * 60000
  return { stay: visited ? { ...next, reported: true } : next, visited }
}

export const NEARBY = {
  radius_m: 150,
  maxAccuracy_m: 80,
  /** The same place is not mentioned again for this long. */
  cooldown_ms: 20 * 3600000,
  /** A place saved a moment ago needs no reminder. */
  minAge_ms: 3600000,
} as const

/** A saved place close enough to mention. Home and work never are. */
export function nearbyPlace(places: SavedPlace[], at: Reading, asked: Record<string, number>): SavedPlace | null {
  if (at.accuracy == null || at.accuracy > NEARBY.maxAccuracy_m) return null
  let best: SavedPlace | null = null
  let bestM: number = NEARBY.radius_m
  for (const place of places) {
    if (place.category === 'home' || place.category === 'work') continue
    if (at.timestamp - place.savedAt < NEARBY.minAge_ms) continue
    if (at.timestamp - (asked[place.id] ?? 0) < NEARBY.cooldown_ms) continue
    const d = distanceM([place.lat, place.lon], [at.lat, at.lon])
    if (d <= bestM) {
      best = place
      bestM = d
    }
  }
  return best
}
