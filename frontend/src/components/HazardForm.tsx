import { useState } from 'react'
<<<<<<< Updated upstream
import { Crosshair, Loader2, MapPin, Send, X } from 'lucide-react'
import { HAZARD_TYPES, SEVERITY_META } from '../config'
import { api } from '../services/api'
import type { Hazard, HazardSeverity, HazardType } from '../types'
import { SectionLabel } from './ui'

interface Props {
  open: boolean
  onClose: () => void
  defaultLocation: { lat: number; lon: number } | null
  onPicking: (active: boolean) => void
  picking: boolean
  onPickFromMap: () => void
  onUseMyLocation: () => void
  onSubmitted: (hazard: Hazard) => void
  preset?: { type?: HazardType; lat?: number; lon?: number }
}

export function HazardForm({
  open,
  onClose,
  defaultLocation,
  picking,
  onPickFromMap,
  onUseMyLocation,
  onSubmitted,
  preset,
}: Omit<Props, 'onPicking'>) {
  const [type, setType] = useState<HazardType>(preset?.type ?? 'pothole')
  const [severity, setSeverity] = useState<HazardSeverity>('medium')
  const [description, setDescription] = useState('')
  const location = defaultLocation

  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  if (!open) return null

  const locationLabel = location
    ? `${location.lat.toFixed(4)}, ${location.lon.toFixed(4)}`
    : 'No location set'

  const submit = async () => {
    if (!location) {
      setError('Pick a location on the map first.')
      return
    }
    setSubmitting(true)
    setError('')
    try {
      const created = await api.submitHazard({
        type,
        severity,
        lat: location.lat,
        lon: location.lon,
        description: description.trim(),
      })
      onSubmitted(created)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to submit hazard')
    } finally {
      setSubmitting(false)
    }
  }
=======
import { CheckCircle2, Crosshair, LoaderCircle, MapPin } from 'lucide-react'
import { HAZARD_TYPES, SEVERITY_META } from '../config'
import { api, friendlyError } from '../services/api'
import type { Hazard, HazardSeverity, HazardType } from '../types'
import { Button, Modal } from './ui'

interface Props {
  /** Hidden while the driver picks a spot on the map; answers are kept. */
  hidden: boolean
  location: { lat: number; lon: number } | null
  onClose: () => void
  onPickFromMap: () => void
  /** Resolves false when no GPS fix could be obtained. */
  onUseMyLocation: () => Promise<boolean>
  onSubmitted: (hazard: Hazard) => void
}

const chip = 'min-h-[44px] cursor-pointer rounded-xl border px-3 text-sm font-medium active:scale-[0.98]'

export function HazardForm({ hidden, location, onClose, onPickFromMap, onUseMyLocation, onSubmitted }: Props) {
  const [type, setType] = useState<HazardType>('pothole')
  const [severity, setSeverity] = useState<HazardSeverity>('medium')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState<'gps' | 'submit' | null>(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)

  if (hidden) return null

  const locate = async () => {
    setBusy('gps')
    setError('')
    const ok = await onUseMyLocation()
    setBusy(null)
    if (!ok) setError('Could not get your location. Pick the spot on the map instead.')
  }

  const submit = async () => {
    if (!location) {
      setError('Add the location first.')
      return
    }
    setBusy('submit')
    setError('')
    try {
      onSubmitted(await api.submitHazard({ type, severity, ...location, description: description.trim() }))
      setDone(true)
    } catch (e) {
      setError(friendlyError(e, 'The report was not sent. Please try again.'))
    } finally {
      setBusy(null)
    }
  }

  if (done) {
    return (
      <Modal title="Report sent" onClose={onClose}>
        <div className="flex items-center gap-3 py-3">
          <CheckCircle2 size={28} className="shrink-0" style={{ color: 'var(--ink-safe)' }} />
          <p className="text-sm leading-relaxed" style={{ color: 'var(--text-2)' }}>The hazard is on the map now, for you and for other drivers.</p>
        </div>
        <Button className="mt-2 w-full" onClick={onClose}>Done</Button>
      </Modal>
    )
  }
>>>>>>> Stashed changes

  const idle = { background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-2)' }
  return (
<<<<<<< Updated upstream
    <div
      className="fixed inset-0 z-[1400] flex items-center justify-center bg-black/35 p-4"
      onClick={picking ? undefined : onClose}
    >
      <div
        className="slide-in-up w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold text-neutral-900">Report Hazard</h2>
            <p className="text-xs text-neutral-400">Help other drivers — reports appear on the map instantly.</p>
          </div>
          <button onClick={onClose} className="cursor-pointer rounded-full p-1.5 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-900">
            <X size={17} />
          </button>
        </div>

        <div className="mb-3">
          <SectionLabel>Type</SectionLabel>
          <div className="mt-1.5 grid grid-cols-2 gap-1.5">
            {HAZARD_TYPES.map((t) => (
              <button
                key={t.value}
                onClick={() => setType(t.value)}
                className={`cursor-pointer rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors ${
                  type === t.value
                    ? 'border-neutral-900 bg-neutral-900 text-white'
                    : 'border-neutral-200 bg-white text-neutral-600 hover:border-neutral-300'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="mb-3">
          <SectionLabel>Severity</SectionLabel>
          <div className="mt-1.5 flex gap-1.5">
            {(Object.keys(SEVERITY_META) as HazardSeverity[]).map((s) => (
              <button
                key={s}
                onClick={() => setSeverity(s)}
                className={`flex-1 cursor-pointer rounded-lg border py-1.5 text-xs font-semibold transition-colors ${
                  severity === s
                    ? 'border-transparent text-white'
                    : 'border-neutral-200 bg-white text-neutral-600'
                }`}
                style={severity === s ? { backgroundColor: SEVERITY_META[s].color } : undefined}
              >
                {SEVERITY_META[s].label}
              </button>
            ))}
          </div>
        </div>

        <div className="mb-3">
          <SectionLabel>Location</SectionLabel>
          <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-neutral-200 px-3 py-2">
            <MapPin size={14} className="shrink-0 text-neutral-400" />
            <span className={`flex-1 truncate text-xs font-medium ${location ? 'text-neutral-900' : 'text-neutral-400'}`}>
              {locationLabel}
            </span>
            {picking && <span className="text-[10px] font-bold text-orange-500 animate-pulse">PICK ON MAP…</span>}
          </div>
          <div className="mt-1.5 flex gap-1.5">
            <button
              onClick={onPickFromMap}
              className="flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg bg-neutral-100 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-200"
            >
              <MapPin size={12} /> Pick on map
            </button>
            <button
              onClick={onUseMyLocation}
              className="flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg bg-neutral-100 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-200"
            >
              <Crosshair size={12} /> My location
            </button>
          </div>
        </div>

        <div className="mb-4">
          <SectionLabel>Description (optional)</SectionLabel>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="e.g. Deep pothole on the right lane"
            className="mt-1.5 w-full rounded-lg border border-neutral-200 px-3 py-2 text-sm outline-none placeholder:text-neutral-400 focus:border-neutral-400"
          />
        </div>

        {error && <p className="mb-2 text-xs font-medium text-red-500">{error}</p>}

        <button
          onClick={submit}
          disabled={submitting}
          className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-neutral-900 py-3 text-sm font-bold text-white transition-colors hover:bg-neutral-700 disabled:opacity-60"
        >
          {submitting ? <Loader2 size={15} className="animate-spin" /> : <Send size={14} />}
          Submit report
        </button>
      </div>
    </div>
=======
    <Modal title="Report a hazard" subtitle="It appears on the map for other drivers." onClose={onClose}>
      <fieldset className="mt-1">
        <legend className="mb-2 text-sm font-semibold">What is it?</legend>
        <div className="flex flex-wrap gap-2">
          {HAZARD_TYPES.map(t => (
            <button
              key={t.value}
              type="button"
              aria-pressed={type === t.value}
              onClick={() => setType(t.value)}
              className={chip}
              style={type === t.value ? { background: 'var(--blue)', borderColor: 'var(--blue)', color: 'var(--on-accent)' } : idle}
            >
              {t.label}
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset className="mt-5">
        <legend className="mb-2 text-sm font-semibold">How bad is it?</legend>
        <div className="grid grid-cols-2 gap-2">
          {(Object.keys(SEVERITY_META) as HazardSeverity[]).map(s => (
            <button
              key={s}
              type="button"
              aria-pressed={severity === s}
              onClick={() => setSeverity(s)}
              className={`${chip} flex items-center justify-center gap-2`}
              style={severity === s
                ? { background: `${SEVERITY_META[s].color}24`, borderColor: SEVERITY_META[s].ink, color: SEVERITY_META[s].ink }
                : idle}
            >
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: SEVERITY_META[s].color }} />
              {SEVERITY_META[s].label}
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset className="mt-5">
        <legend className="mb-2 text-sm font-semibold">Where is it?</legend>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="quiet" onClick={onPickFromMap}><MapPin size={16} /> Pick on map</Button>
          <Button variant="quiet" onClick={() => void locate()} disabled={busy === 'gps'}>
            {busy === 'gps' ? <LoaderCircle size={16} className="animate-spin" /> : <Crosshair size={16} />} My location
          </Button>
        </div>
        <p className="mt-2 flex items-center gap-1.5 text-sm tabular-nums" style={{ color: location ? 'var(--ink-safe)' : 'var(--text-3)' }}>
          {location ? <><CheckCircle2 size={15} /> Location set ({location.lat.toFixed(4)}, {location.lon.toFixed(4)})</> : 'No location yet'}
        </p>
      </fieldset>

      <label htmlFor="hazard-note" className="mb-2 mt-5 block text-sm font-semibold">
        Details <span className="font-normal" style={{ color: 'var(--text-3)' }}>(optional)</span>
      </label>
      <input
        id="hazard-note"
        value={description}
        maxLength={140}
        onChange={e => setDescription(e.target.value)}
        placeholder="Deep pothole in the right lane"
        className="min-h-[48px] w-full rounded-2xl border px-4 text-base"
        style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}
      />

      {error && <p role="alert" className="mt-3 text-sm font-medium" style={{ color: 'var(--ink-critical)' }}>{error}</p>}
      <Button className="mt-5 w-full" onClick={() => void submit()} disabled={busy !== null}>
        {busy === 'submit' && <LoaderCircle size={16} className="animate-spin" />}
        {busy === 'submit' ? 'Sending…' : 'Send report'}
      </Button>
    </Modal>
>>>>>>> Stashed changes
  )
}
