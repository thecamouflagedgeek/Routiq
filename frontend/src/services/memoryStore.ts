/**
 * Saved places, visits, journeys and photos.
 *
 * Routiq has no accounts, so these stay in this browser (IndexedDB) and are
 * never sent to the server. A copy without the images is held in memory, which
 * lets the map and the search read it at once.
 */
import { useSyncExternalStore } from 'react'
import { CATEGORIES, findAt, type Category, type Journey, type PhotoInfo, type SavedPlace, type Visit } from '../lib/memories'
import type { PhotoDraft } from './photos'

export interface Memories {
  places: SavedPlace[]
  visits: Visit[]
  journeys: Journey[]
  photos: PhotoInfo[]
  /** Built-in categories first, then the driver's own. */
  categories: Category[]
  /** False when the browser refuses storage: everything is gone after a reload. */
  persistent: boolean
}

type StoreName = 'places' | 'visits' | 'journeys' | 'photos' | 'categories'
const STORES: StoreName[] = ['places', 'visits', 'journeys', 'photos', 'categories']
interface PhotoRecord extends PhotoInfo { full: Blob; thumb: Blob }

let state: Memories = { places: [], visits: [], journeys: [], photos: [], categories: CATEGORIES, persistent: true }
let db: IDBDatabase | null = null
/** Photos of this session when the browser refuses storage. */
const unsaved = new Map<string, PhotoRecord>()
const listeners = new Set<() => void>()
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('routiq-memories')

function set(next: Partial<Memories>) {
  state = { ...state, ...next }
  for (const listener of listeners) listener()
}

export const memories = () => state
export function onMemories(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export function useMemories(): Memories {
  return useSyncExternalStore(onMemories, memories)
}

// ── database ──

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('routiq', 1)
    request.onupgradeneeded = () => {
      for (const name of STORES) request.result.createObjectStore(name, { keyPath: 'id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('database blocked'))
  })
}

function all<T>(name: StoreName): Promise<T[]> {
  return new Promise((resolve, reject) => {
    if (!db) return resolve([])
    const request = db.transaction(name).objectStore(name).getAll()
    request.onsuccess = () => resolve(request.result as T[])
    request.onerror = () => reject(request.error)
  })
}

/** Write everything or nothing. Rejects when the device is out of space. */
function write(names: StoreName[], work: (store: (name: StoreName) => IDBObjectStore) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!db) return resolve()
    const tx = db.transaction(names, 'readwrite')
    tx.oncomplete = () => {
      channel?.postMessage('changed')
      resolve()
    }
    tx.onabort = () => reject(tx.error)
    work(name => tx.objectStore(name))
  })
}

/** What to tell the driver when saving failed. */
export const storageError = (error: unknown) =>
  error instanceof DOMException && error.name === 'QuotaExceededError'
    ? 'This device is out of storage. Remove some photos and try again.'
    : 'This could not be saved. Please try again.'

async function readAll() {
  const [places, visits, journeys, photos, custom] = await Promise.all([
    all<SavedPlace>('places'), all<Visit>('visits'), all<Journey>('journeys'), all<PhotoRecord>('photos'), all<Category>('categories'),
  ])
  set({
    places: places.sort((a, b) => b.savedAt - a.savedAt),
    visits: visits.sort((a, b) => b.lastAt - a.lastAt),
    journeys: journeys.sort((a, b) => b.endedAt - a.endedAt),
    photos: photos.map(({ id, addedAt, lat, lon }) => ({ id, addedAt, lat, lon })).sort((a, b) => b.addedAt - a.addedAt),
    categories: [...CATEGORIES, ...custom],
  })
}

/** Places kept by earlier versions of Routiq, moved over once. */
async function migrate() {
  const read = (key: string): unknown => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? 'null')
    } catch {
      return null
    }
  }
  const usable = (p: unknown): p is { lat: number; lon: number; name?: string; label?: string; sublabel?: string; formattedAddress?: string } =>
    Boolean(p) && typeof (p as { lat?: unknown }).lat === 'number' && typeof (p as { lon?: unknown }).lon === 'number'
  const list = read('routiq_saved_places')
  const old = [
    { category: 'home', name: 'Home', place: read('routiq_home_place') },
    { category: 'work', name: 'Work', place: read('routiq_work_place') },
    ...(Array.isArray(list) ? list : []).map(place => ({ category: 'other', name: '', place })),
  ]
  for (const { category, name, place } of old) {
    if (!usable(place) || findAt(state.places, place.lat, place.lon)) continue
    await savePlace({
      id: crypto.randomUUID(), name: name || place.name || place.label || 'Saved place', category,
      address: place.formattedAddress || place.sublabel || '', lat: place.lat, lon: place.lon,
      note: '', tags: [], photoIds: [], savedAt: Date.now(), visitedAt: null, visits: 0,
    })
  }
  for (const key of ['routiq_saved_places', 'routiq_home_place', 'routiq_work_place']) localStorage.removeItem(key)
}

let loading: Promise<void> | null = null
export function loadMemories(): Promise<void> {
  loading ??= (async () => {
    try {
      db = await open()
      await readAll()
      await migrate()
    } catch (error) {
      console.warn('memories cannot be stored in this browser', error)
      db = null
      set({ persistent: false })
    }
  })()
  return loading
}
channel?.addEventListener('message', () => { void readAll().catch(() => {}) })

// ── photos ──

export async function getPhotoBlob(id: string, size: 'full' | 'thumb'): Promise<Blob | null> {
  const held = unsaved.get(id)
  if (held) return held[size]
  if (!db) return null
  return new Promise(resolve => {
    const request = db!.transaction('photos').objectStore('photos').get(id)
    request.onsuccess = () => resolve((request.result as PhotoRecord | undefined)?.[size] ?? null)
    request.onerror = () => resolve(null)
  })
}

const infoOf = ({ id, lat, lon }: PhotoDraft): PhotoInfo => ({ id, lat, lon, addedAt: Date.now() })

/** Save a record together with its new photos, and forget the ones taken off it. */
async function saveWithPhotos<T extends SavedPlace | Journey>(name: 'places' | 'journeys', record: T, drafts: PhotoDraft[], others: T[] = []) {
  const before = [...state.places, ...state.journeys].find(r => r.id === record.id)?.photoIds ?? []
  const dropped = before.filter(id => !record.photoIds.includes(id))
  const added = drafts.filter(d => record.photoIds.includes(d.id)).map(d => ({ ...infoOf(d), full: d.full, thumb: d.thumb }))
  await write([name, 'photos'], store => {
    for (const item of [record, ...others]) store(name).put(item)
    for (const photo of added) store('photos').put(photo)
    for (const id of dropped) store('photos').delete(id)
  })
  if (!db) for (const photo of added) unsaved.set(photo.id, photo)
  if (added.length) void navigator.storage?.persist?.().catch(() => false)
  return [
    ...added.map(({ id, addedAt, lat, lon }) => ({ id, addedAt, lat, lon })),
    ...state.photos.filter(p => !dropped.includes(p.id)),
  ]
}

export async function removePhoto(id: string): Promise<void> {
  const without = <T extends { photoIds: string[] }>(r: T): T => (r.photoIds.includes(id) ? { ...r, photoIds: r.photoIds.filter(p => p !== id) } : r)
  const places = state.places.map(without)
  const journeys = state.journeys.map(without)
  await write(['places', 'journeys', 'photos'], store => {
    places.forEach((p, i) => { if (p !== state.places[i]) store('places').put(p) })
    journeys.forEach((j, i) => { if (j !== state.journeys[i]) store('journeys').put(j) })
    store('photos').delete(id)
  })
  unsaved.delete(id)
  set({ places, journeys, photos: state.photos.filter(p => p.id !== id) })
}

// ── places ──

/** Add or update a place. Home and work are single, so an older one steps down. */
export async function savePlace(place: SavedPlace, drafts: PhotoDraft[] = []): Promise<void> {
  const single = place.category === 'home' || place.category === 'work'
  const demoted = single
    ? state.places.filter(p => p.id !== place.id && p.category === place.category).map(p => ({
      ...p, category: 'other', name: p.name.toLowerCase() === place.category ? p.address.split(',')[0] || `Old ${place.category}` : p.name,
    }))
    : []
  const photos = await saveWithPhotos('places', place, drafts, demoted)
  const visit = findAt(state.visits, place.lat, place.lon)
  if (visit) await removeVisit(visit.id) // it is a saved place from now on
  const rest = state.places.filter(p => p.id !== place.id).map(p => demoted.find(d => d.id === p.id) ?? p)
  set({ photos, places: [place, ...rest].sort((a, b) => b.savedAt - a.savedAt) })
}

export async function removePlace(id: string): Promise<void> {
  const place = state.places.find(p => p.id === id)
  if (!place) return
  await write(['places', 'photos'], store => {
    store('places').delete(id)
    for (const photo of place.photoIds) store('photos').delete(photo)
  })
  set({ places: state.places.filter(p => p.id !== id), photos: state.photos.filter(p => !place.photoIds.includes(p.id)) })
}

// ── visits ──

export async function saveVisit(visit: Visit): Promise<void> {
  await write(['visits'], store => store('visits').put(visit))
  set({ visits: [visit, ...state.visits.filter(v => v.id !== visit.id)] })
}

export async function removeVisit(id: string): Promise<void> {
  await write(['visits'], store => store('visits').delete(id))
  set({ visits: state.visits.filter(v => v.id !== id) })
}

// ── journeys ──

export async function saveJourney(journey: Journey, drafts: PhotoDraft[] = []): Promise<void> {
  const photos = await saveWithPhotos('journeys', journey, drafts)
  set({ photos, journeys: [journey, ...state.journeys.filter(j => j.id !== journey.id)].sort((a, b) => b.endedAt - a.endedAt) })
}

export async function removeJourney(id: string): Promise<void> {
  const journey = state.journeys.find(j => j.id === id)
  if (!journey) return
  await write(['journeys', 'photos'], store => {
    store('journeys').delete(id)
    for (const photo of journey.photoIds) store('photos').delete(photo)
  })
  set({ journeys: state.journeys.filter(j => j.id !== id), photos: state.photos.filter(p => !journey.photoIds.includes(p.id)) })
}

/** Forget visits and unsaved journeys. Saved places and memories stay. */
export async function clearHistory(): Promise<void> {
  const gone = state.journeys.filter(j => !j.saved)
  await write(['visits', 'journeys'], store => {
    store('visits').clear()
    for (const j of gone) store('journeys').delete(j.id)
  })
  set({ visits: [], journeys: state.journeys.filter(j => j.saved) })
}

// ── categories ──

export async function saveCategory(category: Category): Promise<void> {
  const next = { ...category, custom: true }
  await write(['categories'], store => store('categories').put(next))
  const known = state.categories.some(c => c.id === next.id)
  set({ categories: known ? state.categories.map(c => (c.id === next.id ? next : c)) : [...state.categories, next] })
}

/** Places in a removed category move to Other. */
export async function removeCategory(id: string): Promise<void> {
  const places = state.places.map(p => (p.category === id ? { ...p, category: 'other' } : p))
  await write(['categories', 'places'], store => {
    store('categories').delete(id)
    for (const p of places) store('places').put(p)
  })
  set({ places, categories: state.categories.filter(c => c.id !== id) })
}
