import { useState } from 'react'
import { LoaderCircle, MapPin, X } from 'lucide-react'
import { usePlaceSearch } from '../../hooks/usePlaceSearch'
import type { Place } from '../../types'
import { Button, IconButton, Modal } from '../ui'

/** Find a place mid-drive, then add it as a stop or go there instead. Navigation keeps running. */
export function NavSearch({
  near,
  stop,
  busy,
  error,
  onAddStop,
  onNewDestination,
  onRemoveStop,
  onClose,
}: {
  near: [number, number] | null
  stop: string | null
  busy: boolean
  error: string | null
  onAddStop: (place: Place) => void
  onNewDestination: (place: Place) => void
  onRemoveStop: () => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [chosen, setChosen] = useState<Place | null>(null)
  const { results, loading, failed } = usePlaceSearch(chosen ? '' : query, near)

  return (
    <Modal title={chosen ? (chosen.name ?? chosen.label) : 'Search on the way'} subtitle={chosen ? chosen.formattedAddress : undefined} onClose={onClose}>
      {chosen ? (
        <div className="space-y-2 pt-3">
          {error && <p role="alert" className="pb-1 text-sm" style={{ color: 'var(--ink-critical)' }}>{error}</p>}
          <Button className="w-full" disabled={busy} onClick={() => onAddStop(chosen)}>
            {busy && <LoaderCircle size={16} className="animate-spin" />} {stop ? 'Replace my stop' : 'Add as a stop'}
          </Button>
          <Button variant="quiet" className="w-full" disabled={busy} onClick={() => onNewDestination(chosen)}>Go here instead</Button>
          <Button variant="outline" className="w-full" disabled={busy} onClick={() => setChosen(null)}>Back to results</Button>
        </div>
      ) : (
        <>
          <label htmlFor="nav-search" className="sr-only">Search for a place</label>
          <input
            id="nav-search"
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="Place or address"
            autoComplete="off"
            autoFocus
            className="mt-1 min-h-[52px] w-full rounded-2xl border px-4 text-base"
            style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}
          />
          {stop && (
            <div className="mt-3 flex items-center gap-2 rounded-2xl py-1 pl-4 pr-1" style={{ background: 'var(--accent-soft)' }}>
              <p className="min-w-0 flex-1 truncate text-sm"><span style={{ color: 'var(--text-3)' }}>Your stop: </span><strong>{stop}</strong></p>
              <IconButton label="Remove stop" onClick={onRemoveStop}><X size={18} /></IconButton>
            </div>
          )}
          {error && <p role="alert" className="pt-3 text-sm" style={{ color: 'var(--ink-critical)' }}>{error}</p>}
          <div className="min-h-[200px] py-2" aria-live="polite">
            {loading && <p className="flex items-center gap-2 px-1 py-3 text-sm" style={{ color: 'var(--text-3)' }}><LoaderCircle size={16} className="animate-spin" /> Searching…</p>}
            {failed && <p role="alert" className="px-1 py-3 text-sm" style={{ color: 'var(--ink-critical)' }}>Search is unavailable. Check your connection and try again.</p>}
            {!loading && !failed && query.trim().length >= 2 && results.length === 0 && <p className="px-1 py-3 text-sm" style={{ color: 'var(--text-3)' }}>No match. Try a nearby landmark.</p>}
            {results.slice(0, 6).map((place, i) => (
              <button
                key={`${place.lat}-${place.lon}-${i}`}
                type="button"
                onClick={() => setChosen(place)}
                className="flex min-h-[60px] w-full cursor-pointer items-center gap-3 rounded-xl px-1 text-left hover:bg-[var(--bg-2)]"
              >
                <MapPin size={20} className="shrink-0" style={{ color: 'var(--accent-ink)' }} />
                <span className="min-w-0">
                  <span className="block truncate text-[15px] font-semibold">{place.name}</span>
                  <span className="block truncate text-[13px]" style={{ color: 'var(--text-3)' }}>{place.formattedAddress}</span>
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </Modal>
  )
}
