import { MapPin, Navigation, Search } from 'lucide-react'
import type { Place } from '../types'

/** From / To pair. Tapping either row opens the route planner on that field. */
export function PlaceFields({
  start,
  end,
  onOpen,
}: {
  start: Place | null
  end: Place | null
  onOpen: (field: 'start' | 'end') => void
}) {
  const rows = [
    { field: 'start' as const, tag: 'From', place: start, Icon: MapPin, empty: 'Choose a starting point' },
    { field: 'end' as const, tag: 'To', place: end, Icon: Navigation, empty: 'Choose a destination' },
  ]
  return (
    <div className="overflow-hidden rounded-2xl border" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
      {rows.map(({ field, tag, place, Icon, empty }, i) => (
        <button
          key={field}
          type="button"
          onClick={() => onOpen(field)}
          className={`flex min-h-[48px] w-full cursor-pointer items-center gap-3 px-3.5 text-left hover:bg-[var(--bg-2)] ${i ? 'border-t' : ''}`}
          style={{ borderColor: 'var(--border)' }}
        >
          <Icon size={17} className="shrink-0" style={{ color: 'var(--accent-ink)' }} />
          <span className="w-10 shrink-0 text-sm" style={{ color: 'var(--text-3)' }}>{tag}</span>
          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold" style={{ color: place ? 'var(--text)' : 'var(--text-4)' }}>
            {place ? place.name || place.label : empty}
          </span>
          <Search size={16} className="shrink-0" style={{ color: 'var(--text-4)' }} />
        </button>
      ))}
    </div>
  )
}
