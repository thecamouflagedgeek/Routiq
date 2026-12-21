import type { Place } from '../types'
import { DEFAULT_HOME_PLACE, DEFAULT_WORK_PLACE } from '../config'
import { findAt, toPlace } from '../lib/memories'
import { memories, savePlace } from './memoryStore'

const HISTORY_KEY = 'routiq_place_history'

export interface PlaceHistoryEntry {
  place: Place
  visits: number
  lastVisited: number
}

function isPlace(value: unknown): value is Place {
  if (!value || typeof value !== 'object') return false
  const place = value as Partial<Place>
  return typeof place.label === 'string'
    && typeof place.lat === 'number'
    && typeof place.lon === 'number'
}

function distanceMeters(a: Place, b: Place): number {
  const rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad
  const dLon = (b.lon - a.lon) * rad
  const lat1 = a.lat * rad
  const lat2 = b.lat * rad
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h))
}

/** Same spot on the map. Names are not compared: two branches of a chain share
 *  a name but are different places. */
export function samePlace(a: Place, b: Place): boolean {
  return distanceMeters(a, b) < 120
}

export type AnchorKind = 'home' | 'work'

const FALLBACK: Record<AnchorKind, Place> = { home: DEFAULT_HOME_PLACE, work: DEFAULT_WORK_PLACE }

export function loadAnchor(kind: AnchorKind): Place {
  const saved = memories().places.find(p => p.category === kind)
  return saved ? toPlace(saved) : FALLBACK[kind]
}

export async function saveAnchor(kind: AnchorKind, place: Place): Promise<void> {
  const { places } = memories()
  const now = Date.now()
  const known = places.find(p => p.category === kind) ?? findAt(places, place.lat, place.lon)
  await savePlace({
    id: crypto.randomUUID(), note: '', tags: [], photoIds: [], savedAt: now, visitedAt: null, visits: 0,
    ...known,
    category: kind,
    name: kind === 'home' ? 'Home' : 'Work',
    address: place.formattedAddress || place.sublabel || place.name || '',
    lat: place.lat,
    lon: place.lon,
  })
}

export function clearPlaceHistory(): void {
  try {
    localStorage.removeItem(HISTORY_KEY)
  } catch {
    // Nothing stored, nothing to clear.
  }
}

export function loadSmartSavedPlaces(): Place[] {
  const places = [loadAnchor('home'), loadAnchor('work'), ...memories().places.map(toPlace)]
  return places.filter((place, index) => !places.slice(0, index).some(saved => samePlace(saved, place)))
}

export function loadPlaceHistory(): PlaceHistoryEntry[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]')
    if (!Array.isArray(value)) return []
    return value.filter((entry): entry is PlaceHistoryEntry =>
      Boolean(entry && typeof entry === 'object' && isPlace((entry as PlaceHistoryEntry).place)
        && typeof (entry as PlaceHistoryEntry).visits === 'number'
        && typeof (entry as PlaceHistoryEntry).lastVisited === 'number'),
    ).sort((a, b) => b.lastVisited - a.lastVisited)
  } catch {
    return []
  }
}

export function recordPlaceSelection(place: Place): void {
  const now = Date.now()
  const history = loadPlaceHistory()
  const previous = history.find(entry => samePlace(entry.place, place))
  const next: PlaceHistoryEntry[] = [
    { place, visits: previous?.visits ?? 0, lastVisited: now },
    ...history.filter(entry => !samePlace(entry.place, place)),
  ].slice(0, 12)
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next))
  } catch {
    // Browsing still works when local storage is unavailable.
  }
}

export function recordPlaceVisit(place: Place): void {
  const now = Date.now()
  const history = loadPlaceHistory()
  const previous = history.find(entry => samePlace(entry.place, place))
  const next: PlaceHistoryEntry[] = [
    { place, visits: (previous?.visits ?? 0) + 1, lastVisited: now },
    ...history.filter(entry => !samePlace(entry.place, place)),
  ].slice(0, 12)
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next))
  } catch {
    // Browsing still works when local storage is unavailable.
  }
}
