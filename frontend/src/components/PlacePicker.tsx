import { useState } from 'react'
import { Briefcase, Home, LoaderCircle, MapPin } from 'lucide-react'
import { usePlaceSearch } from '../hooks/usePlaceSearch'
import { useMemories } from '../services/memoryStore'
import { loadAnchor, saveAnchor, type AnchorKind } from '../services/places'
import type { Place } from '../types'
import { Modal } from './ui'

/** Set Home or Work from a real search result, so the pin always matches the name. */
export function PlacePicker({ initial = 'home', onClose }: { initial?: AnchorKind; onClose: () => void }) {
  const [kind, setKind] = useState<AnchorKind>(initial)
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const { results, loading, failed } = usePlaceSearch(query, null)
  const current = loadAnchor(kind)
  const isSet = useMemories().places.some(p => p.category === kind)

  const choose = (place: Place) => {
    saveAnchor(kind, place).then(onClose, () => setError('The place could not be saved. Please try again.'))
  }

  return (
    <Modal title="Home and work" subtitle="Search for the address, then tap it to save." onClose={onClose}>
      <div className="grid grid-cols-2 gap-1 rounded-2xl p-1" style={{ background: 'var(--bg-2)' }}>
        {([['home', 'Home', Home], ['work', 'Work', Briefcase]] as const).map(([value, label, Icon]) => (
          <button
            key={value}
            type="button"
            aria-pressed={kind === value}
            onClick={() => setKind(value)}
            className="flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl text-sm font-semibold"
            style={kind === value ? { background: 'var(--surface)', boxShadow: 'var(--shadow-sm)' } : { color: 'var(--text-3)' }}
          >
            <Icon size={16} /> {label}
          </button>
        ))}
      </div>
      <p className="mt-3 text-sm" style={{ color: 'var(--text-3)' }}>
        {isSet ? 'Now set to' : 'Not set yet. Until then the shortcut opens an example,'} <strong style={{ color: 'var(--text)' }}>{current.sublabel || current.name}</strong>{!isSet && '.'}
      </p>
      <label htmlFor="anchor-search" className="sr-only">Search for an address</label>
      <input
        id="anchor-search"
        value={query}
        onChange={event => setQuery(event.target.value)}
        placeholder="Street, building or landmark"
        autoComplete="off"
        className="mt-2 min-h-[48px] w-full rounded-2xl border px-4 text-base"
        style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}
      />
      <div className="min-h-[160px] py-2" aria-live="polite">
        {loading && <p className="flex items-center gap-2 px-1 py-3 text-sm" style={{ color: 'var(--text-3)' }}><LoaderCircle size={16} className="animate-spin" /> Searching…</p>}
        {(failed || error) && <p role="alert" className="px-1 py-3 text-sm" style={{ color: 'var(--ink-critical)' }}>{error || 'Search is unavailable. Check your connection and try again.'}</p>}
        {!loading && !failed && query.trim().length >= 2 && results.length === 0 && <p className="px-1 py-3 text-sm" style={{ color: 'var(--text-3)' }}>No match. Try a nearby landmark.</p>}
        {results.slice(0, 6).map((place, i) => (
          <button
            key={`${place.lat}-${place.lon}-${i}`}
            type="button"
            onClick={() => choose(place)}
            className="flex min-h-[56px] w-full cursor-pointer items-center gap-3 rounded-xl px-1 text-left hover:bg-[var(--bg-2)]"
          >
            <MapPin size={18} className="shrink-0" style={{ color: 'var(--accent-ink)' }} />
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold">{place.name}</span>
              <span className="block truncate text-xs" style={{ color: 'var(--text-3)' }}>{place.formattedAddress}</span>
            </span>
          </button>
        ))}
      </div>
    </Modal>
  )
}
