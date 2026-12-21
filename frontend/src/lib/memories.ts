import { distanceM } from './geo.ts'
import type { LatLng, Place, RiskLevel } from '../types.ts'

export interface Category {
  id: string
  label: string
  /** Set by the driver; the built-in ones cannot be renamed or removed. */
  custom?: boolean
}

export const CATEGORIES: Category[] = [
  { id: 'home', label: 'Home' },
  { id: 'work', label: 'Work' },
  { id: 'favourite', label: 'Favourite' },
  { id: 'restaurant', label: 'Restaurant' },
  { id: 'cafe', label: 'Café' },
  { id: 'travel', label: 'Travel' },
  { id: 'personal', label: 'Personal' },
  { id: 'other', label: 'Other' },
]

export interface SavedPlace {
  id: string
  name: string
  category: string
  address: string
  lat: number
  lon: number
  note: string
  tags: string[]
  photoIds: string[]
  savedAt: number
  /** Last time Routiq saw the driver stop here; null when it never has. */
  visitedAt: number | null
  visits: number
}

/** A stop Routiq noticed, at a place that is not saved. */
export interface Visit {
  id: string
  name: string
  address: string
  lat: number
  lon: number
  firstAt: number
  lastAt: number
  visits: number
}

export interface JourneyPoint {
  name: string
  lat: number
  lon: number
}

export interface Journey {
  id: string
  title: string
  start: JourneyPoint
  end: JourneyPoint
  startedAt: number
  endedAt: number
  /** The positions recorded on the way, thinned out. */
  track: LatLng[]
  distance_m: number
  score: number
  risk: RiskLevel
  /** Warnings the drive went past. */
  warnings: number
  /** A simulated drive, always shown as such. */
  demo: boolean
  /** Kept as a memory. The rest are only journey history. */
  saved: boolean
  note: string
  moment: string
  tags: string[]
  photoIds: string[]
}

export interface PhotoInfo {
  id: string
  addedAt: number
  /** Where it was taken, when the file says so. */
  lat: number | null
  lon: number | null
}

/** Two records closer than this are the same place. */
export const SAME_PLACE_M = 40

export function findAt<T extends { lat: number; lon: number }>(items: T[], lat: number, lon: number, within = SAME_PLACE_M): T | null {
  let best: T | null = null
  let bestM = within
  for (const item of items) {
    const d = distanceM([item.lat, item.lon], [lat, lon])
    if (d <= bestM) {
      best = item
      bestM = d
    }
  }
  return best
}

export function toPlace(p: { name: string; address?: string; lat: number; lon: number }): Place {
  return { label: p.name, name: p.name, sublabel: p.address ?? '', formattedAddress: p.address || undefined, lat: p.lat, lon: p.lon, city: '' }
}

/** "beach, Friends " becomes ["beach", "Friends"], without repeats. */
export function parseTags(text: string): string[] {
  const seen = new Set<string>()
  const tags: string[] = []
  for (const raw of text.split(',')) {
    const tag = raw.trim().replace(/^#/, '').slice(0, 24)
    const key = tag.toLocaleLowerCase()
    if (!tag || seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
  }
  return tags.slice(0, 10)
}

/** Every word typed must appear somewhere in the memory. */
export function matches(query: string, ...fields: (string | string[] | undefined)[]): boolean {
  const text = fields.flat().join(' ').toLocaleLowerCase()
  return query.toLocaleLowerCase().split(/\s+/).every(word => text.includes(word))
}

/** Drop points that add nothing, so a long drive stays small on disk. */
export function thinTrack(track: LatLng[], max = 600): LatLng[] {
  if (track.length <= max) return track
  const step = (track.length - 1) / (max - 1)
  return Array.from({ length: max }, (_, i) => track[Math.round(i * step)])
}

export function formatDate(time: number): string {
  const date = new Date(time)
  return date.toLocaleDateString([], { day: 'numeric', month: 'short', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })
}
