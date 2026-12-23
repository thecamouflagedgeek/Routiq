import { useState } from 'react'
import { Camera, Check, LoaderCircle, ThumbsDown } from 'lucide-react'
import { SEVERITY_META } from '../../config'
import { formatDistance } from '../../lib/geo'
import { warningAdvice, warningDetail, warningLabel, warningSource } from '../../lib/warnings'
import type { Hazard, HazardSeverity } from '../../types'
import { friendlyError, roadPhotoUrl } from '../../services/api'
import { Button } from '../ui'
import { MapCard } from '../memories/MapCard'
import { WarningSign } from './WarningSign'

function contributionError(error: unknown): string {
  if (error instanceof Error) {
    const response = /^API (\d+): (.*)$/.exec(error.message)
    if (response) {
      const status = Number(response[1])
      let detail = ''
      try {
        const body = JSON.parse(response[2]) as { detail?: unknown }
        if (typeof body.detail === 'string') detail = body.detail
      } catch {
        detail = ''
      }
      if (status === 404) return detail === 'Unknown report'
        ? 'This hazard is no longer available. Refresh the map and try again.'
        : 'Civic Pulse evidence is unavailable on this server. Restart the updated backend and retry.'
      if (status === 401) return 'Could not verify your Civic Pulse session. Please try again.'
      if (status === 429) return 'Too many updates. Wait a minute, then try again.'
      if (detail === 'Fresh, accurate GPS required') return 'Get a fresh GPS fix with accuracy within 100 metres, then retry.'
      if (detail === 'Too far from report') return 'Move closer to the hazard before adding evidence.'
      if (detail) return detail
    }
  }
  return friendlyError(error, 'Could not update this report. Please try again.')
}

export function SeverityChip({ severity }: { severity: HazardSeverity }) {
  const meta = SEVERITY_META[severity]
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold" style={{ borderColor: meta.color, color: meta.ink }}>
      <span aria-hidden className="flex gap-0.5">
        {(Object.keys(SEVERITY_META) as HazardSeverity[]).map((level, i, all) => (
          <span key={level} className="h-2.5 w-1 rounded-full" style={{ background: i <= all.indexOf(severity) ? meta.ink : 'var(--bg-3)' }} />
        ))}
      </span>
      {meta.label}
    </span>
  )
}

function Observations({ hazard }: { hazard: Hazard }) {
  return hazard.observations?.map((item, i) => (
    <div key={i} className="mt-2 text-sm">
      {item.description && item.description !== hazard.description &&
        <p className="whitespace-pre-wrap break-words">{item.description}</p>}
      {(item.description || item.photos.length > 0) && item.created_at &&
        <p className="mt-1 text-xs" style={{ color: 'var(--text-3)' }}>Community update · {new Date(item.created_at).toLocaleString()}</p>}
      {!!item.photos.length && <div className="mt-2 flex gap-2 overflow-x-auto">
        {item.photos.map((id, index) => <a key={id} href={roadPhotoUrl(id)} target="_blank" rel="noopener noreferrer"
          className="shrink-0" aria-label={'Open road photo ' + (index + 1)}>
          <img src={roadPhotoUrl(id)} loading="lazy" alt={warningLabel(hazard) + ' photo ' + (index + 1)}
            className="h-24 w-32 rounded-xl object-cover" />
        </a>)}
      </div>}
    </div>
  ))
}

/** Everything known about the warnings at one spot, the most serious first. */
export function WarningCard({ hazards, road, distance, onClose, canContribute, onVote, onEvidence, onUpdated }: {
  hazards: Hazard[]
  road: string | null
  /** From the driver, when their position is known. */
  distance: { m: number; ahead: boolean } | null
  onClose: () => void
  canContribute?: boolean
  onVote?: (hazard: Hazard, action: 'confirm' | 'dispute') => Promise<Hazard>
  onEvidence?: (hazard: Hazard, description: string, photos: File[]) => Promise<Hazard>
  onUpdated?: (hazard: Hazard) => void
}) {
  const [main, ...rest] = hazards
  const detail = warningDetail(main)
  return (
    <MapCard
      lead={<WarningSign severity={main.severity} size={40} />}
      title={warningLabel(main)}
      subtitle={road}
      onClose={onClose}
    >
      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <SeverityChip severity={main.severity} />
        {distance && <span className="font-semibold tabular-nums">{distance.m < 20 ? 'Right where you are' : `${formatDistance(distance.m)} ${distance.ahead ? 'ahead' : 'from you'}`}</span>}
      </div>
      <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed">{detail ? `${detail} ` : ''}{warningAdvice(main)}</p>
      <p className="mt-2 text-xs" style={{ color: 'var(--text-3)' }}>{warningSource(main)}</p>
      {main.source === 'user' && <>
        <p className="mt-2 text-xs" style={{ color: 'var(--text-2)' }}>
          {main.status ?? 'unverified'} · {main.confirmations ?? 0} confirmations · {main.disputes ?? 0} disputes
          {main.confidence != null ? ` · ${Math.round(main.confidence * 100)}% estimated confidence` : ''}
        </p>
        <p className="mt-1 text-xs" style={{ color: 'var(--text-3)' }}>
          {road ? `Location: ${road} · ` : 'Location: '}
          {main.lat.toFixed(5)}, {main.lon.toFixed(5)}
          {main.updated_at ? ` · Updated ${new Date(main.updated_at).toLocaleString()}` : ''}
        </p>
      </>}
      <Observations hazard={main} />
      {main.source === 'user' && <ContributionActions
        hazard={main}
        canContribute={canContribute ?? false}
        onVote={onVote}
        onEvidence={onEvidence}
        onUpdated={onUpdated}
      />}
      {rest.length > 0 && (
        <ul className="mt-3 space-y-1 border-t pt-2" style={{ borderColor: 'var(--border)' }} aria-label="Also here">
          {rest.map(h => (
            <li key={h.id} className="min-h-[40px] text-sm leading-snug">
              <div className="flex items-center gap-2.5">
                <WarningSign severity={h.severity} size={24} />
                <div className="min-w-0 flex-1 break-words">{h.source === 'user' ? warningLabel(h) : h.detail ?? warningDetail(h) ?? warningLabel(h)}
                  {h.source === 'user' && <small className="block">{h.severity} · {warningSource(h)}</small>}
                  {h.source === 'user' && <><p>{warningDetail(h)}</p><Observations hazard={h} /></>}
                </div>
              </div>
              {h.source === 'user' && <ContributionActions hazard={h} canContribute={canContribute ?? false}
                onVote={onVote} onEvidence={onEvidence} onUpdated={onUpdated} />}
            </li>
          ))}
        </ul>
      )}
    </MapCard>
  )
}

function ContributionActions({ hazard, canContribute, onVote, onEvidence, onUpdated }: {
  hazard: Hazard
  canContribute: boolean
  onVote?: (hazard: Hazard, action: 'confirm' | 'dispute') => Promise<Hazard>
  onEvidence?: (hazard: Hazard, description: string, photos: File[]) => Promise<Hazard>
  onUpdated?: (hazard: Hazard) => void
}) {
  const [description, setDescription] = useState('')
  const [photos, setPhotos] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = hazard.status !== 'resolved' && hazard.status !== 'expired'
  const act = async (operation: () => Promise<Hazard>) => {
    setBusy(true)
    setError('')
    try {
      onUpdated?.(await operation())
    } catch (reason) {
      setError(contributionError(reason))
    } finally {
      setBusy(false)
    }
  }
  const validateFiles = (files: File[]) => {
    if (files.length > 3 || files.some(file => !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)
      || !file.size || file.size > 8 * 1024 * 1024)) {
      setError('Choose up to three JPEG, PNG or WebP photos, each up to 8 MB.')
      return false
    }
    return true
  }
  if (!active) return null
  if (!canContribute) return <p className="mt-3 text-xs" style={{ color: 'var(--text-3)' }}>Stop safely to confirm, dispute or add evidence.</p>
  return (
    <div className="mt-3 border-t pt-3" style={{ borderColor: 'var(--border)' }}>
      <div className="grid grid-cols-2 gap-2">
        <Button variant="outline" disabled={busy || !onVote} onClick={() => onVote && void act(() => onVote(hazard, 'confirm'))}>
          <Check size={16} /> Confirm
        </Button>
        <Button variant="outline" disabled={busy || !onVote} onClick={() => onVote && void act(() => onVote(hazard, 'dispute'))}>
          <ThumbsDown size={16} /> Dispute
        </Button>
      </div>
      {onEvidence && <>
        <label className="mt-3 block text-xs font-semibold" htmlFor={`evidence-note-${hazard.id}`}>Add evidence to this report</label>
        <textarea id={`evidence-note-${hazard.id}`} value={description} maxLength={300} rows={2}
          onChange={event => setDescription(event.target.value)} placeholder="Describe the current road condition"
          disabled={busy} className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
          style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }} />
        <div className="mt-2 flex items-center justify-between gap-2">
          <label className="flex min-h-10 cursor-pointer items-center gap-2 rounded-xl border px-3 text-xs font-semibold"
            style={{ borderColor: 'var(--border)', color: 'var(--text-2)' }}>
            <Camera size={15} /> Photos ({photos.length}/3)
            <input type="file" multiple accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={busy}
              onChange={event => {
                const files = [...photos, ...Array.from(event.target.files ?? [])]
                event.target.value = ''
                if (validateFiles(files)) { setPhotos(files); setError('') }
              }} />
          </label>
          <Button disabled={busy || (!description.trim() && photos.length === 0)} onClick={() => void act(async () => {
            const updated = await onEvidence(hazard, description.trim(), photos)
            setDescription('')
            setPhotos([])
            return updated
          })}>
            {busy ? <LoaderCircle size={15} className="animate-spin" /> : null}
            Add evidence
          </Button>
        </div>
      </>}
      {error && <p role="alert" className="mt-2 text-xs" style={{ color: 'var(--ink-critical)' }}>{error}</p>}
      <p className="mt-2 text-xs" style={{ color: 'var(--text-3)' }}>Only add updates when safely stopped. Photo metadata is removed.</p>
    </div>
  )
}
