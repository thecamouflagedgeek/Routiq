import { X } from 'lucide-react'
import type { Suggestion } from '../../hooks/usePlaceSuggestions'
import { formatDate, type SavedPlace } from '../../lib/memories'
import { setPreference } from '../../services/preferences'
import { Button, IconButton } from '../ui'
import { categoryIcon } from './categoryIcons'
import { Tile } from './MapCard'

const NAMED: Record<string, string> = { cafe: 'café', restaurant: 'restaurant' }

function nearText(place: SavedPlace): { title: string; detail: string } {
  if (!place.visitedAt) return { title: 'You’re near a place you saved!', detail: place.name }
  return { title: `Remember this ${NAMED[place.category] ?? 'place'}?`, detail: `You visited ${place.name} on ${formatDate(place.visitedAt)}.` }
}

export function SuggestionCard({ suggestion, onView, onSave, onDismiss }: {
  suggestion: Suggestion
  onView: (place: SavedPlace) => void
  onSave: (at: { name: string; address: string; lat: number; lon: number }) => void
  onDismiss: () => void
}) {
  const near = suggestion.kind === 'near'
  const { title, detail } = near
    ? nearText(suggestion.place)
    : { title: `You’ve visited ${suggestion.visit.name}`, detail: 'Would you like to save it?' }
  const Icon = categoryIcon(near ? suggestion.place.category : 'other')
  return (
    <section role="status" className="map-card sheet-up">
      <div className="flex items-start gap-3.5">
        <Tile><Icon size={20} /></Tile>
        <div className="min-w-0 flex-1">
          <p className="text-base font-bold leading-tight">{title}</p>
          <p className="mt-1 text-sm" style={{ color: 'var(--text-3)' }}>{detail}</p>
        </div>
        <IconButton label="Dismiss" onClick={onDismiss} className="-mr-2 -mt-2"><X size={18} /></IconButton>
      </div>
      <div className="mt-3 flex items-center gap-2">
        {near
          ? <Button className="min-h-[44px] flex-1" onClick={() => { onDismiss(); onView(suggestion.place) }}>Show place</Button>
          : <Button className="min-h-[44px] flex-1" onClick={() => { onDismiss(); onSave(suggestion.visit) }}>Save place</Button>}
        <Button variant="quiet" className="min-h-[44px]" onClick={() => { onDismiss(); setPreference('placeSuggestions', false) }}>Stop suggesting</Button>
      </div>
    </section>
  )
}
