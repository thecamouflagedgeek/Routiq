import { useMemo, useState } from 'react'
import { Briefcase, Home, MapPin, Plus } from 'lucide-react'
import { PLACES } from '../config'
import { areaPhoto } from '../lib/areaPhotos'
import { toPlace, type SavedPlace } from '../lib/memories'
import { useMemories } from '../services/memoryStore'
import { loadAnchor, samePlace } from '../services/places'
import type { Place } from '../types'
import { categoryIcon } from './memories/categoryIcons'
import { Photo } from './memories/Photos'
import { PlacePicker } from './PlacePicker'
import { Button, SectionLabel } from './ui'

const COLLAPSED = 4

function listPlaces(all: SavedPlace[]) {
  const home = loadAnchor('home')
  const work = loadAnchor('work')
  const saved = all.filter(p => p.category !== 'home' && p.category !== 'work')
  const suggested = PLACES.filter(p => ![home, work, ...saved.map(toPlace)].some(known => samePlace(known, p)))
  return [
    { label: 'Home', place: home, Icon: Home, photo: null, area: null },
    { label: 'Work', place: work, Icon: Briefcase, photo: null, area: null },
    ...saved.map(p => ({ label: p.name, place: toPlace(p), Icon: categoryIcon(p.category), photo: p.photoIds[0] ?? null, area: null })),
    ...suggested.map(place => ({ label: place.name || place.label, place, Icon: MapPin, photo: null, area: areaPhoto(place.name) })),
  ]
}

export function SavedPlaces({ onSelectPlace, onAdd, onOpenMemories }: {
  onSelectPlace: (place: Place) => void
  onAdd: () => void
  onOpenMemories: () => void
}) {
  const { places: all } = useMemories()
  const places = useMemo(() => listPlaces(all), [all])
  const [showAll, setShowAll] = useState(false)
  const [editing, setEditing] = useState(false)

  const textButton = 'min-h-[44px] cursor-pointer px-2 text-sm font-semibold'
  return (
    <section aria-label="Your places">
      <div className="flex items-center justify-between">
        <SectionLabel>Your places</SectionLabel>
        <div className="-mr-2 flex" style={{ color: 'var(--accent-ink)' }}>
          <button type="button" onClick={onAdd} aria-label="Save a place" className={`${textButton} flex items-center gap-1`}><Plus size={15} /> Add</button>
          <button type="button" onClick={onOpenMemories} className={textButton}>Memories</button>
          <button type="button" aria-expanded={showAll} onClick={() => setShowAll(v => !v)} className={textButton}>
            {showAll ? 'Show less' : 'See all'}
          </button>
        </div>
      </div>
      <div className="grid grid-cols-4 gap-2">
        {(showAll ? places : places.slice(0, COLLAPSED)).map(({ label, place, Icon, photo, area }, i) => (
          <button
            key={`${place.lat}-${place.lon}-${i}`}
            type="button"
            title={place.formattedAddress || place.sublabel}
            onClick={() => onSelectPlace(place)}
            className="flex min-h-[84px] min-w-0 cursor-pointer flex-col overflow-hidden rounded-2xl border text-center hover:border-[var(--blue)] active:scale-[0.97]"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <span className="flex h-14 w-full items-center justify-center">
              {photo ? <Photo id={photo} alt="" className="h-full w-full object-cover" />
                : area ? <img src={area} alt="" loading="lazy" className="h-full w-full object-cover" />
                : <Icon size={20} style={{ color: 'var(--accent-ink)' }} />}
            </span>
            <span className="w-full truncate px-1.5 py-1.5 text-xs font-medium">{label}</span>
          </button>
        ))}
      </div>
      {showAll && (
        <Button variant="quiet" className="mt-2 w-full" onClick={() => setEditing(true)}>Set home and work</Button>
      )}
      {editing && <PlacePicker onClose={() => setEditing(false)} />}
    </section>
  )
}
