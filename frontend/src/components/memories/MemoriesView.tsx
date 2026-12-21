import { useMemo, useState } from 'react'
import { Footprints, Route, Search, StickyNote, X } from 'lucide-react'
import { useDialog } from '../../hooks/useDialog'
import { formatDistance } from '../../lib/geo'
import { formatDate, matches } from '../../lib/memories'
import { useMemories } from '../../services/memoryStore'
import { setPreference, usePreferences } from '../../services/preferences'
import { Button, IconButton, SectionLabel } from '../ui'
import { categoryIcon } from './categoryIcons'
import type { MapItem } from './mapItem'
import { Tile } from './MapCard'
import { Photo } from './Photos'

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'places', label: 'Places' },
  { id: 'journeys', label: 'Journeys' },
  { id: 'photos', label: 'Photos' },
  { id: 'visits', label: 'Visited' },
  { id: 'notes', label: 'Notes' },
] as const
export type MemoryFilter = (typeof FILTERS)[number]['id']

/** Everything the driver kept, searchable. Choosing something shows it on the map. */
export function MemoriesView({ initial = 'all', onClose, onSelect }: { initial?: MemoryFilter; onClose: () => void; onSelect: (item: MapItem) => void }) {
  const ref = useDialog<HTMLElement>(onClose)
  const { places, visits, journeys, photos, categories } = useMemories()
  const { placeSuggestions } = usePreferences()
  const [filter, setFilter] = useState<MemoryFilter>(initial)
  const [category, setCategory] = useState<string | null>(null)
  const [query, setQuery] = useState('')

  const found = useMemo(() => {
    const q = query.trim()
    const label = (id: string) => categories.find(c => c.id === id)?.label ?? ''
    const hit = (...fields: (string | string[])[]) => !q || matches(q, ...fields)
    const place = places.filter(p => (!category || p.category === category) && hit(p.name, p.address, p.note, p.tags, label(p.category)))
    const journey = journeys.filter(j => hit(j.title, j.start.name, j.end.name, j.note, j.moment, j.tags))
    const owners = new Map<string, string>()
    for (const p of places) for (const id of p.photoIds) owners.set(id, [p.name, p.note, ...p.tags].join(' '))
    for (const j of journeys) for (const id of j.photoIds) owners.set(id, [j.title, j.note, ...j.tags].join(' '))
    return {
      places: place,
      journeys: journey,
      visits: visits.filter(v => hit(v.name, v.address)),
      photos: photos.filter(p => hit(owners.get(p.id) ?? '')),
    }
  }, [query, category, places, journeys, visits, photos, categories])

  const notes = filter === 'notes'
  const show = (id: MemoryFilter) => filter === 'all' || filter === id
  const shownPlaces = notes ? found.places.filter(p => p.note) : show('places') ? found.places : []
  const shownJourneys = notes ? found.journeys.filter(j => j.note || j.moment) : show('journeys') ? found.journeys : []
  const saved = shownJourneys.filter(j => j.saved)
  const history = shownJourneys.filter(j => !j.saved)
  const shownPhotos = show('photos') ? found.photos : []
  const shownVisits = show('visits') ? found.visits : []
  const nothing = !shownPlaces.length && !shownJourneys.length && !shownPhotos.length && !shownVisits.length
  const empty = !places.length && !visits.length && !journeys.length
  const used = categories.filter(c => places.some(p => p.category === c.id))
  const driven = journeys.filter(j => !j.demo).reduce((sum, j) => sum + j.distance_m, 0)

  const row = 'flex min-h-[64px] w-full cursor-pointer items-center gap-3.5 rounded-2xl px-2 py-2 text-left hover:bg-[var(--bg-2)]'
  return (
    <aside
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label="Memories"
      tabIndex={-1}
      className="sheet-up fixed inset-0 z-[1300] flex flex-col md:inset-y-4 md:left-auto md:right-4 md:w-[420px] md:overflow-hidden md:rounded-[26px] md:border"
      style={{ background: 'var(--surface)', color: 'var(--text)', borderColor: 'var(--border)', boxShadow: 'var(--shadow-xl)' }}
    >
      <header className="shrink-0 px-5 pb-3 pt-[max(14px,env(safe-area-inset-top))]">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-2xl font-semibold leading-tight">Memories</h2>
            {!empty && (
              <p className="text-sm tabular-nums" style={{ color: 'var(--text-3)' }}>
                {count(places.length, 'place')}, {count(journeys.length, 'journey')}{driven > 0 && `, ${formatDistance(driven)} driven`}
              </p>
            )}
          </div>
          <IconButton label="Close memories" onClick={onClose} className="-mr-2"><X size={22} /></IconButton>
        </div>
        {!empty && (
          <>
            <div className="relative mt-3">
              <Search size={18} className="absolute left-4 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-3)' }} />
              <input type="search" aria-label="Search your memories" placeholder="Search names, notes and tags" value={query} onChange={event => setQuery(event.target.value)} className="field w-full !pl-11" />
            </div>
            <div className="scrollbar-hide -mx-5 mt-3 flex gap-2 overflow-x-auto px-5 py-0.5" role="group" aria-label="Show">
              {FILTERS.map(f => (
                <button key={f.id} type="button" aria-pressed={filter === f.id} data-on={filter === f.id || undefined} onClick={() => { setFilter(f.id); setCategory(null) }} className="chip">{f.label}</button>
              ))}
            </div>
            {filter === 'places' && used.length > 1 && (
              <div className="scrollbar-hide -mx-5 mt-2 flex gap-4 overflow-x-auto px-5" role="group" aria-label="Category">
                {[{ id: null, label: 'Every category' }, ...used].map(c => (
                  <button key={c.id ?? 'any'} type="button" aria-pressed={category === c.id} onClick={() => setCategory(c.id)} className="min-h-[44px] shrink-0 cursor-pointer border-b-2 text-sm font-semibold" style={category === c.id ? { borderColor: 'var(--text)' } : { borderColor: 'transparent', color: 'var(--text-3)' }}>
                    {c.label}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </header>

      <div className="slim-scroll min-h-0 flex-1 space-y-6 overflow-y-auto px-5 pb-[max(24px,env(safe-area-inset-bottom))]">
        {empty ? (
          <div className="pt-4">
            <p className="text-base leading-relaxed">Nothing here yet. Save a place, or finish a journey and keep it with photos and a note.</p>
            <p className="mt-3 text-sm leading-relaxed" style={{ color: 'var(--text-3)' }}>To save a place, press and hold anywhere on the map.</p>
            <Button className="mt-5 w-full" onClick={onClose}>Back to the map</Button>
          </div>
        ) : nothing && (
          <p className="py-6 text-sm" style={{ color: 'var(--text-3)' }}>
            {query.trim() ? `Nothing matches “${query.trim()}”.` : filter === 'visits' ? 'No stops noticed yet.' : 'Nothing of this kind yet.'}
          </p>
        )}

        {shownPhotos.length > 0 && (
          <section>
            {filter === 'all' && <SectionLabel>Photos</SectionLabel>}
            <ul className={filter === 'photos' ? 'grid grid-cols-3 gap-3 pt-2' : 'scrollbar-hide -mx-5 flex gap-3 overflow-x-auto px-5 pb-2 pt-3'}>
              {shownPhotos.slice(0, filter === 'photos' ? undefined : 12).map(p => (
                <li key={p.id} className={filter === 'photos' ? '' : 'shrink-0'}>
                  <button type="button" aria-label={`Photo added ${formatDate(p.addedAt)}`} onClick={() => onSelect({ kind: 'photo', id: p.id })} className={`photo cursor-pointer ${filter === 'photos' ? 'aspect-square w-full' : 'h-28 w-28'}`}>
                    <Photo id={p.id} alt="" className="h-full w-full object-cover" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {saved.length > 0 && (
          <section>
            {filter !== 'journeys' && <SectionLabel>Journeys</SectionLabel>}
            <ul className="mt-2 space-y-3">
              {saved.map(j => (
                <li key={j.id}>
                  <button type="button" onClick={() => onSelect({ kind: 'journey', id: j.id })} className="flex w-full cursor-pointer items-center gap-3.5 rounded-2xl border p-3 text-left active:scale-[0.99]" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
                    <DateChip time={j.endedAt} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base font-semibold">{j.title}</span>
                      <span className="block truncate text-sm" style={{ color: 'var(--text-3)' }}>{j.start.name} to {j.end.name}</span>
                      <span className="mt-0.5 block truncate text-xs tabular-nums" style={{ color: 'var(--text-3)' }}>{formatDistance(j.distance_m)}{j.demo && ', demo drive'}{notes && (j.moment || j.note) ? `. ${j.moment || j.note}` : ''}</span>
                    </span>
                    {j.photoIds[0] && <span className="photo h-14 w-14 shrink-0"><Photo id={j.photoIds[0]} alt="" className="h-full w-full object-cover" /></span>}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {shownPlaces.length > 0 && (
          <section>
            {filter !== 'places' && <SectionLabel>Saved places</SectionLabel>}
            <ul className="-mx-2 mt-1">
              {shownPlaces.map(p => {
                const Icon = categoryIcon(p.category)
                return (
                  <li key={p.id}>
                    <button type="button" onClick={() => onSelect({ kind: 'place', id: p.id })} className={row}>
                      {p.photoIds[0] ? <span className="photo h-11 w-11 shrink-0"><Photo id={p.photoIds[0]} alt="" className="h-full w-full object-cover" /></span> : <Tile><Icon size={19} /></Tile>}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-base font-semibold">{p.name}</span>
                        <span className="block truncate text-sm" style={{ color: 'var(--text-3)' }}>{notes ? p.note : p.address || categories.find(c => c.id === p.category)?.label}</span>
                      </span>
                      {p.note && !notes && <StickyNote size={16} aria-label="Has a note" style={{ color: 'var(--text-4)' }} />}
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        )}

        {shownVisits.length > 0 && (
          <section>
            {filter !== 'visits' && <SectionLabel>Visited</SectionLabel>}
            <ul className="-mx-2 mt-1">
              {shownVisits.map(v => (
                <li key={v.id}>
                  <button type="button" onClick={() => onSelect({ kind: 'visit', id: v.id })} className={row}>
                    <span className="flex w-11 shrink-0 justify-center"><Tile><Footprints size={18} /></Tile></span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base font-semibold">{v.name}</span>
                      <span className="block truncate text-sm" style={{ color: 'var(--text-3)' }}>{formatDate(v.lastAt)}{v.visits > 1 && `, ${v.visits} visits`}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {history.length > 0 && (
          <section>
            <SectionLabel>Journey history</SectionLabel>
            <ul className="-mx-2 mt-1">
              {history.map(j => (
                <li key={j.id}>
                  <button type="button" onClick={() => onSelect({ kind: 'journey', id: j.id })} className={row}>
                    <span className="flex w-11 shrink-0 justify-center" style={{ color: 'var(--text-3)' }}><Route size={20} /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base font-semibold">{j.start.name} to {j.end.name}</span>
                      <span className="block text-sm tabular-nums" style={{ color: 'var(--text-3)' }}>{formatDate(j.endedAt)}, {formatDistance(j.distance_m)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {filter === 'visits' && !placeSuggestions && (
          <div className="rounded-2xl p-4" style={{ background: 'var(--bg-2)' }}>
            <p className="text-sm leading-relaxed">Routiq can notice where you stop and offer to save it. It uses your location while the app is open, and keeps the result on this device.</p>
            <Button variant="outline" className="mt-3 w-full" onClick={() => setPreference('placeSuggestions', true)}>Turn on place suggestions</Button>
          </div>
        )}
        {!empty && <p className="text-xs leading-relaxed" style={{ color: 'var(--text-3)' }}>Kept only in this browser, on this device. Clearing its site data removes them.</p>}
      </div>
    </aside>
  )
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

function DateChip({ time }: { time: number }) {
  const date = new Date(time)
  return (
    <span className="w-11 shrink-0 text-center" aria-label={formatDate(time)} role="img">
      <span className="block text-xs font-semibold" style={{ color: 'var(--accent-ink)' }}>{date.toLocaleDateString([], { month: 'short' })}</span>
      <span className="block font-display text-xl font-semibold leading-tight">{date.getDate()}</span>
    </span>
  )
}
