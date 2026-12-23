import { useEffect, useState } from 'react'
import { BookmarkPlus, CalendarDays, Footprints, Image, MapPin, Navigation, Pencil, Route, TriangleAlert } from 'lucide-react'
import { formatDate, type Journey, type SavedPlace } from '../../lib/memories'
import { api } from '../../services/api'
import { removeJourney, removePhoto, removePlace, removeVisit, useMemories } from '../../services/memoryStore'
import type { Hazard, Place } from '../../types'
import { Button, IconButton } from '../ui'
import { WarningCard } from '../warnings/WarningCard'
import { categoryIcon } from './categoryIcons'
import { JourneyStats } from './JourneySummary'
import { MapCard, Tags, Tile } from './MapCard'
import type { MapItem } from './mapItem'
import { Photo, PhotoStrip, RemoveButton } from './Photos'

interface Props {
  item: MapItem
  onClose: () => void
  onSelect: (item: MapItem) => void
  onNavigate: (to: { name: string; address?: string; lat: number; lon: number }) => void
  /** Words for the main button: a drive in progress changes its route instead. */
  driving: boolean
  onSavePlace: (at: { name: string; address: string; lat: number; lon: number }) => void
  onEditPlace: (place: SavedPlace) => void
  onEditJourney: (journey: Journey) => void
  onReport: (lat: number, lon: number) => void
  /** Road name of a warning, when the route covers it. */
  roadOf: (hazard: Hazard) => string | null
  distanceTo: (lat: number, lon: number) => { m: number; ahead: boolean } | null
  canContribute?: boolean
  onVote?: (hazard: Hazard, action: 'confirm' | 'dispute') => Promise<Hazard>
  onEvidence?: (hazard: Hazard, description: string, photos: File[]) => Promise<Hazard>
  onHazardUpdated?: (hazard: Hazard) => void
}

export function ItemCard(props: Props) {
  const { item, onClose, onNavigate, driving } = props
  const { places, visits, journeys, photos, categories } = useMemories()
  const go = (to: { name: string; address?: string; lat: number; lon: number }) => (
    <Button className="flex-1" onClick={() => onNavigate(to)}><Navigation size={16} fill="currentColor" /> {driving ? 'Go here instead' : 'Navigate'}</Button>
  )
  const failed = (error: unknown) => console.error('could not remove', error)

  if (item.kind === 'warning') return <Warning {...props} hazards={item.hazards} />

  if (item.kind === 'pin') {
    return (
      <MapCard lead={<Tile><MapPin size={20} /></Tile>} title={item.name} subtitle={item.address} onClose={onClose}>
        <div className="mt-4 flex gap-2">
          {go(item)}
          <Button variant="quiet" className="flex-1" onClick={() => props.onSavePlace(item)}><BookmarkPlus size={16} /> Save</Button>
        </div>
        <button type="button" onClick={() => props.onReport(item.lat, item.lon)} className="mt-1 flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 text-sm font-semibold" style={{ color: 'var(--accent-ink)' }}>
          <TriangleAlert size={15} /> Report a hazard here
        </button>
      </MapCard>
    )
  }

  if (item.kind === 'place') {
    const place = places.find(p => p.id === item.id)
    if (!place) return null
    const Icon = categoryIcon(place.category)
    return (
      <MapCard
        lead={<Tile><Icon size={20} /></Tile>}
        title={place.name}
        subtitle={<><span className="font-semibold" style={{ color: 'var(--text-2)' }}>{categories.find(c => c.id === place.category)?.label ?? 'Other'}</span>{place.address && `, ${place.address}`}</>}
        onClose={onClose}
      >
        <div className="mt-1.5"><PhotoStrip ids={place.photoIds} label={place.name} /></div>
        {place.note && <p className="mt-2 whitespace-pre-line text-sm leading-relaxed">{place.note}</p>}
        <Tags tags={place.tags} />
        <p className="mt-2.5 text-xs" style={{ color: 'var(--text-3)' }}>
          Saved {formatDate(place.savedAt)}
          {place.visitedAt ? `. Visited ${place.visits === 1 ? 'once' : `${place.visits} times`}, last on ${formatDate(place.visitedAt)}.` : ''}
        </p>
        <div className="mt-3 flex items-center gap-1">
          {go(place)}
          <IconButton label="Edit place" onClick={() => props.onEditPlace(place)} className="ml-1"><Pencil size={18} /></IconButton>
          <RemoveButton what="place" onRemove={() => { onClose(); removePlace(place.id).catch(failed) }} />
        </div>
      </MapCard>
    )
  }

  if (item.kind === 'visit') {
    const visit = visits.find(v => v.id === item.id)
    if (!visit) return null
    return (
      <MapCard lead={<Tile><Footprints size={20} /></Tile>} title={visit.name} subtitle={visit.address} onClose={onClose}>
        <p className="mt-3 text-sm">You stopped here {visit.visits === 1 ? `on ${formatDate(visit.lastAt)}` : `${visit.visits} times, last on ${formatDate(visit.lastAt)}`}.</p>
        <div className="mt-3 flex items-center gap-2">
          <Button className="flex-1" onClick={() => props.onSavePlace(visit)}><BookmarkPlus size={16} /> Save place</Button>
          <IconButton label={driving ? 'Go here instead' : 'Navigate'} onClick={() => onNavigate(visit)}><Navigation size={18} /></IconButton>
          <RemoveButton what="visit" onRemove={() => { onClose(); removeVisit(visit.id).catch(failed) }} />
        </div>
      </MapCard>
    )
  }

  if (item.kind === 'photo') {
    const photo = photos.find(p => p.id === item.id)
    if (!photo) return null
    const place = places.find(p => p.photoIds.includes(photo.id))
    const journey = journeys.find(j => j.photoIds.includes(photo.id))
    const owner = place?.name ?? journey?.title ?? 'Photo'
    return (
      <MapCard lead={<Tile><Image size={20} /></Tile>} title={owner} subtitle={`Added ${formatDate(photo.addedAt)}`} onClose={onClose}>
        <div className="photo mt-3"><Photo id={photo.id} size="full" alt={`Photo from ${owner}`} className="max-h-[34dvh] min-h-[140px] w-full object-cover" /></div>
        <div className="mt-3 flex items-center gap-2">
          {(place || journey) && (
            <Button variant="quiet" className="flex-1" onClick={() => props.onSelect(place ? { kind: 'place', id: place.id } : { kind: 'journey', id: journey!.id })}>
              {place ? 'Open place' : 'Open journey'}
            </Button>
          )}
          <RemoveButton what="photo" onRemove={() => { onClose(); removePhoto(photo.id).catch(failed) }} />
        </div>
      </MapCard>
    )
  }

  const journey = journeys.find(j => j.id === item.id)
  if (!journey) return null
  return (
    <MapCard
      lead={<Tile><Route size={20} /></Tile>}
      title={journey.title}
      subtitle={<span className="flex items-center gap-1.5"><CalendarDays size={14} /> {formatDate(journey.endedAt)}{journey.demo && ', demo drive'}</span>}
      onClose={onClose}
    >
      <p className="mt-3 text-sm">{journey.start.name} to {journey.end.name}</p>
      <JourneyStats journey={journey} />
      <PhotoStrip ids={journey.photoIds} label={journey.title} />
      {journey.moment && <p className="mt-2 text-sm leading-relaxed"><strong>Favourite moment:</strong> {journey.moment}</p>}
      {journey.note && <p className="mt-2 whitespace-pre-line text-sm leading-relaxed">{journey.note}</p>}
      <Tags tags={journey.tags} />
      <div className="mt-3 flex items-center gap-1">
        {go(journey.end)}
        <IconButton label={journey.saved ? 'Edit journey' : 'Save journey'} onClick={() => props.onEditJourney(journey)} className="ml-1">{journey.saved ? <Pencil size={18} /> : <BookmarkPlus size={18} />}</IconButton>
        <RemoveButton what="journey" onRemove={() => { onClose(); removeJourney(journey.id).catch(failed) }} />
      </div>
    </MapCard>
  )
}

function Warning({ hazards, roadOf, distanceTo, onClose, canContribute, onVote, onEvidence, onHazardUpdated }: Props & { hazards: Hazard[] }) {
  const main = hazards[0]
  // An accident record is named after its place already.
  const known = main.source === 'dataset' ? main.description : roadOf(main)
  const [found, setFound] = useState<{ id: string; name: string } | null>(null)
  useEffect(() => {
    if (known) return
    let live = true
    api.reverseGeocode(main.lat, main.lon)
      .then((place: Place | { name?: string }) => { if (live && place.name) setFound({ id: main.id, name: place.name }) })
      .catch(() => { /* offline: the card works without a road name */ })
    return () => { live = false }
  }, [known, main.id, main.lat, main.lon])
  return <WarningCard hazards={hazards} road={known ?? (found?.id === main.id ? found.name : null)}
    distance={distanceTo(main.lat, main.lon)} onClose={onClose} canContribute={canContribute}
    onVote={onVote} onEvidence={onEvidence} onUpdated={onHazardUpdated} />
}
