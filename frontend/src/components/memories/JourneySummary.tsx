import { useState } from 'react'
import { BookmarkPlus, Check } from 'lucide-react'
import { RISK_META } from '../../config'
import { formatDistance, formatMinutes } from '../../lib/geo'
import { findAt, type Journey } from '../../lib/memories'
import { useMemories } from '../../services/memoryStore'
import type { Segment } from '../../types'
import { Button, Modal, RiskRibbon } from '../ui'
import { JourneyEditor } from './JourneyEditor'

export function JourneyStats({ journey }: { journey: Journey }) {
  const stats = [
    { label: 'Distance', value: formatDistance(journey.distance_m) },
    { label: journey.demo ? 'Demo time' : 'Time', value: formatMinutes(Math.max(1, (journey.endedAt - journey.startedAt) / 60000)) },
    { label: 'Road safety', value: String(Math.round(journey.score)), color: RISK_META[journey.risk].ink },
    { label: 'Warnings', value: String(journey.warnings) },
  ]
  return (
    <dl className="my-3 grid grid-cols-4 gap-1 text-center">
      {stats.map(s => (
        <div key={s.label} className="flex flex-col-reverse justify-end">
          <dt className="text-xs" style={{ color: 'var(--text-3)' }}>{s.label}</dt>
          <dd className="font-display whitespace-nowrap text-base font-bold tabular-nums min-[360px]:text-lg" style={{ color: s.color }}>{s.value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Shown on arrival. Saving is offered, never required. */
export function JourneySummary({ journey, segments, ask, onSavePlace, onSaved, onClose }: {
  journey: Journey
  segments: Segment[]
  /** Off when the driver turned journey suggestions off; saving stays one tap away. */
  ask: boolean
  onSavePlace: () => void
  onSaved: (journey: Journey) => void
  onClose: () => void
}) {
  const [editing, setEditing] = useState(false)
  const { places } = useMemories()
  const known = findAt(places, journey.end.lat, journey.end.lon)
  if (editing) return <JourneyEditor journey={journey} onClose={() => setEditing(false)} onSaved={onSaved} />
  return (
    <Modal title="You have arrived" subtitle={journey.end.name} onClose={onClose}>
      <JourneyStats journey={journey} />
      <RiskRibbon segments={segments} />
      <button
        type="button"
        disabled={Boolean(known)}
        onClick={onSavePlace}
        className="mt-3 flex min-h-[52px] w-full cursor-pointer items-center gap-3 rounded-2xl px-4 text-left text-sm font-semibold disabled:cursor-default"
        style={{ background: 'var(--bg-2)', color: known ? 'var(--text-3)' : 'var(--text)' }}
      >
        {known ? <Check size={18} /> : <BookmarkPlus size={18} style={{ color: 'var(--accent-ink)' }} />}
        <span className="min-w-0 truncate">{known ? `${known.name} is in your places` : `Save ${journey.end.name} to your places`}</span>
      </button>
      {ask ? (
        <>
          <h3 className="mt-5 text-lg font-bold">How was your journey?</h3>
          <p className="mt-0.5 text-sm" style={{ color: 'var(--text-3)' }}>
            Would you like to save it? You can add photos and a note.{journey.demo && ' It will be marked as a demo.'}
          </p>
          <div className="mt-4 grid grid-cols-[auto_1fr] gap-2">
            <Button variant="quiet" onClick={onClose}>Skip</Button>
            <Button onClick={() => setEditing(true)}>Save journey</Button>
          </div>
        </>
      ) : (
        <div className="mt-4 grid grid-cols-[auto_1fr] gap-2">
          <Button variant="quiet" onClick={() => setEditing(true)}>Save journey</Button>
          <Button onClick={onClose}>Done</Button>
        </div>
      )}
    </Modal>
  )
}
