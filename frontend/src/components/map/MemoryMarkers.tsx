import { useMemo } from 'react'
import { Footprints, Image, Route } from 'lucide-react'
import { distanceM } from '../../lib/geo'
import type { Journey, PhotoInfo, SavedPlace, Visit } from '../../lib/memories'
import { categoryIcon } from '../memories/categoryIcons'
import { isSelected, type MapItem } from '../memories/mapItem'
import { Photo } from '../memories/Photos'
import { MapMarker } from './MapMarker'

export interface MemoryLayer {
  places: SavedPlace[]
  visits: Visit[]
  /** Saved journeys, newest first. */
  journeys: Journey[]
  photos: PhotoInfo[]
}

interface Props extends MemoryLayer {
  selected: MapItem | null
  onSelect: (item: MapItem) => void
}

const APART_M = 60

/** What the driver kept, as white discs with an icon or a photo. */
export function MemoryMarkers({ places, visits, journeys, photos, selected, onSelect }: Props) {
  // Journeys to the same place share a marker, so a commute is not a pile.
  const ends = useMemo(() => {
    const groups: Journey[][] = []
    for (const j of journeys) {
      const near = groups.find(g => distanceM([g[0].end.lat, g[0].end.lon], [j.end.lat, j.end.lon]) < APART_M)
      if (near) near.push(j)
      else groups.push([j])
    }
    return groups
  }, [journeys])
  // A photo taken somewhere else than the memory it belongs to gets its own pin.
  const placed = useMemo(() => photos.filter(p => {
    if (p.lat === null || p.lon === null) return false
    const owner = places.find(x => x.photoIds.includes(p.id)) ?? journeys.find(j => j.photoIds.includes(p.id))?.end
    return !owner || distanceM([owner.lat, owner.lon], [p.lat, p.lon]) > APART_M
  }), [photos, places, journeys])
  const tap = (item: MapItem) => (event: React.MouseEvent) => {
    event.stopPropagation()
    onSelect(item)
  }

  return (
    <>
      {visits.map(v => {
        const on = isSelected(selected, 'visit', v.id)
        return (
          <MapMarker key={v.id} lat={v.lat} lon={v.lon} z={on ? 6 : 2}>
            <button type="button" aria-label={`Visited: ${v.name}`} aria-pressed={on} onClick={tap({ kind: 'visit', id: v.id })} className="map-sign">
              <span className="map-disc"><Footprints size={15} /></span>
              {on && <span className="place-name">{v.name}</span>}
            </button>
          </MapMarker>
        )
      })}
      {ends.map(group => {
        const j = group.find(x => isSelected(selected, 'journey', x.id)) ?? group[0]
        const on = isSelected(selected, 'journey', j.id)
        return (
          <MapMarker key={group[0].id} lat={j.end.lat} lon={j.end.lon} z={on ? 6 : 3}>
            <button type="button" aria-label={`Journey: ${j.title}`} aria-pressed={on} onClick={tap({ kind: 'journey', id: j.id })} className="map-sign">
              <span className="map-disc" data-photo={j.photoIds[0] ? true : undefined}>{j.photoIds[0] ? <Photo id={j.photoIds[0]} alt="" className="h-full w-full object-cover" /> : <Route size={16} />}</span>
              {group.length > 1 && <span className="count-tile">{group.length}</span>}
            </button>
          </MapMarker>
        )
      })}
      {placed.map(p => {
        const on = isSelected(selected, 'photo', p.id)
        return (
          <MapMarker key={p.id} lat={p.lat!} lon={p.lon!} z={on ? 6 : 3}>
            <button type="button" aria-label="Photo taken here" aria-pressed={on} onClick={tap({ kind: 'photo', id: p.id })} className="map-sign">
              <span className="map-disc" data-photo><Photo id={p.id} alt="" className="h-full w-full object-cover" /></span>
              <span className="count-tile"><Image size={10} /></span>
            </button>
          </MapMarker>
        )
      })}
      {places.map(p => {
        const on = isSelected(selected, 'place', p.id)
        const Icon = categoryIcon(p.category)
        return (
          <MapMarker key={p.id} lat={p.lat} lon={p.lon} z={on ? 6 : 4}>
            <button type="button" aria-label={`Saved place: ${p.name}`} aria-pressed={on} onClick={tap({ kind: 'place', id: p.id })} className="map-sign">
              <span className="map-disc" data-photo={p.photoIds[0] ? true : undefined}>
                {p.photoIds[0] ? <Photo id={p.photoIds[0]} alt="" className="h-full w-full object-cover" /> : <Icon size={16} />}
              </span>
              <span className="place-name">{p.name}</span>
            </button>
          </MapMarker>
        )
      })}
    </>
  )
}
