import { useEffect, useState } from 'react'
import { reportLocation } from '../lib/geolocation'
import { CheckCircle2, Crosshair, LoaderCircle, MapPin, Camera, X } from 'lucide-react'
import { HAZARD_TYPES, SEVERITY_META } from '../config'
import { api, friendlyError } from '../services/api'
import type { Hazard, HazardSeverity, HazardType } from '../types'
import { Button, Modal } from './ui'

interface Props {
  /** Hidden while the driver picks a spot on the map; answers are kept. */
  hidden: boolean
  location: { lat: number; lon: number; accuracy_m?: number; location_timestamp?: number } | null
  roadSegmentId?: string | null
  onClose: () => void
  onPickFromMap: () => void
  /** Resolves false when no GPS fix could be obtained. */
  onUseMyLocation: () => Promise<boolean>
  onSubmitted: (hazard: Hazard) => void
}

const chip = 'min-h-[44px] cursor-pointer rounded-xl border px-3 text-sm font-medium active:scale-[0.98]'

export function HazardForm({ hidden, location, roadSegmentId, onClose, onPickFromMap, onUseMyLocation, onSubmitted }: Props) {
  const [type, setType] = useState<HazardType>('pothole')
  const [severity, setSeverity] = useState<HazardSeverity>('medium')
  const [photos, setPhotos] = useState<File[]>([])
  const [previews, setPreviews] = useState<string[]>([])
  useEffect(() => {
    const urls = photos.map(file => URL.createObjectURL(file))
    setPreviews(urls)
    return () => urls.forEach(url => URL.revokeObjectURL(url))
  }, [photos])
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
      onSubmitted(await api.submitHazard({
        type, severity, ...reportLocation(location), description: description.trim(), road_segment_id: roadSegmentId,
      }, photos))
      setDone(true)
    } catch (e) {
      const message = e instanceof Error ? e.message : ''
      setError(message.startsWith('API 409') ? 'This location has reached its attachment limit.'
        : photos.length && /^API (413|422)/.test(message) ? 'Use still JPEG, PNG or WebP images up to 8 MB and 25 megapixels each.'
        : friendlyError(e, 'The report was not sent. Please try again.'))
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

  const idle = { background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-2)' }
  return (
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
        Road conditions <span className="font-normal" style={{ color: 'var(--text-3)' }}>(optional)</span>
      </label>
      <textarea rows={2} disabled={busy === "submit"}
        id="hazard-note"
        value={description}
        maxLength={300}
        onChange={e => setDescription(e.target.value)}
        placeholder="Deep pothole in the right lane"
        className="min-h-[48px] w-full rounded-2xl border px-4 py-3 text-base"
        style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}
      />

      <div className="mt-3 flex items-center justify-between text-xs" style={{ color: 'var(--text-2)' }}>
        <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3 text-sm font-semibold focus-within:ring-2" style={idle}>
          <Camera size={17} /> Add photos ({photos.length}/3)
          <input type="file" multiple accept="image/jpeg,image/png,image/webp" className="sr-only"
            disabled={busy !== null || photos.length >= 3} onChange={e => {
              const files = Array.from(e.target.files ?? [])
              e.target.value = ''
              if (files.length + photos.length > 3) return setError('Choose up to three photos.')
              if (files.some(f => !['image/jpeg', 'image/png', 'image/webp'].includes(f.type) || !f.size || f.size > 8 * 1024 * 1024))
                return setError('Choose JPEG, PNG or WebP photos up to 8 MB each.')
              setError('')
              setPhotos([...photos, ...files])
            }} />
        </label>
        <span>{description.length}/300 characters</span>
      </div>
      {!!previews.length && <div className="mt-3 grid grid-cols-3 gap-2">
        {previews.map((url, i) => <div key={url} className="relative">
          <img src={url} alt={'Road photo ' + (i + 1)} className="aspect-square w-full rounded-xl object-cover" />
          <button type="button" disabled={busy !== null} aria-label={'Remove photo ' + (i + 1)}
            className="absolute right-1 top-1 rounded-full bg-black/75 p-2 text-white"
            onClick={() => { setPhotos(photos.filter((_, index) => index !== i)); setError('') }}><X size={16} /></button>
        </div>)}
      </div>}
      <p className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--text-2)' }}>
        Share only when parked. Photos and notes are public. Avoid faces, plates and personal details. Up to 8 MB per photo.
      </p>

      {error && <p role="alert" className="mt-3 text-sm font-medium" style={{ color: 'var(--ink-critical)' }}>{error}</p>}
      <Button className="mt-5 w-full" onClick={() => void submit()} disabled={busy !== null}>
        {busy === 'submit' && <LoaderCircle size={16} className="animate-spin" />}
        {busy === 'submit' ? 'Sending…' : 'Send report'}
      </Button>
    </Modal>
  )
}
