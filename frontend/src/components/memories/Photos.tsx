import { useEffect, useMemo, useRef, useState } from 'react'
import { ImagePlus, LoaderCircle, Trash2, X } from 'lucide-react'
import { MAX_PHOTOS, preparePhoto, usePhotoUrl, type PhotoDraft } from '../../services/photos'
import { IconButton, Modal } from '../ui'

export function Photo({ id, size = 'thumb', alt, className = '' }: { id: string; size?: 'thumb' | 'full'; alt: string; className?: string }) {
  const url = usePhotoUrl(id, size)
  return url ? <img src={url} alt={alt} className={className} draggable={false} /> : <span role="img" aria-label={alt} className={`skeleton block ${className}`} />
}

/** Photos in a row; tapping one opens it. */
export function PhotoStrip({ ids, label }: { ids: string[]; label: string }) {
  const [open, setOpen] = useState<string | null>(null)
  if (!ids.length) return null
  return (
    <>
      <ul className="scrollbar-hide -mx-4 flex gap-2.5 overflow-x-auto px-4 py-2" aria-label={`Photos of ${label}`}>
        {ids.map((id, i) => (
          <li key={id} className="shrink-0">
            <button type="button" onClick={() => setOpen(id)} aria-label={`Open photo ${i + 1} of ${ids.length}`} className={"photo h-24 w-24 cursor-pointer"}>
              <Photo id={id} alt="" className="h-full w-full object-cover" />
            </button>
          </li>
        ))}
      </ul>
      {open && (
        <Modal title={label} onClose={() => setOpen(null)}>
          <Photo id={open} size="full" alt={`Photo of ${label}`} className="max-h-[70dvh] min-h-[200px] w-full rounded-2xl object-contain" />
        </Modal>
      )}
    </>
  )
}

function Draft({ draft }: { draft: PhotoDraft }) {
  const [url] = useState(() => URL.createObjectURL(draft.thumb))
  useEffect(() => () => URL.revokeObjectURL(url), [url])
  return <img src={url} alt="" className="h-full w-full object-cover" />
}

/** Choose photos from the device. Nothing is stored until the form is saved. */
export function PhotoPicker({ ids, drafts, onChange }: {
  ids: string[]
  drafts: PhotoDraft[]
  onChange: (ids: string[], drafts: PhotoDraft[]) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const latest = useRef({ ids, drafts })
  useEffect(() => { latest.current = { ids, drafts } })
  const byId = useMemo(() => new Map(drafts.map(d => [d.id, d])), [drafts])

  const add = async (files: File[]) => {
    const room = MAX_PHOTOS - ids.length
    setBusy(true)
    setError(files.length > room ? `You can keep up to ${MAX_PHOTOS} photos here.` : '')
    const added: PhotoDraft[] = []
    for (const file of files.slice(0, room)) {
      try {
        added.push(await preparePhoto(file))
      } catch {
        setError(`${file.name} could not be opened. Try a JPG or PNG.`)
      }
    }
    setBusy(false)
    const now = latest.current
    onChange([...now.ids, ...added.map(d => d.id)], [...now.drafts, ...added])
  }

  return (
    <fieldset>
      <legend className="mb-2 text-sm font-semibold">Photos</legend>
      <div className="flex flex-wrap gap-3">
        {ids.map((id, i) => {
          const draft = byId.get(id)
          return (
            <div key={id} className="relative h-24 w-24">
              <div className="photo h-full w-full">{draft ? <Draft draft={draft} /> : <Photo id={id} alt="" className="h-full w-full object-cover" />}</div>
              <button
                type="button"
                aria-label={`Remove photo ${i + 1}`}
                onClick={() => onChange(ids.filter(p => p !== id), drafts.filter(d => d.id !== id))}
                className="absolute -right-3 -top-3 flex h-11 w-11 cursor-pointer items-center justify-center"
              >
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-900 text-white"><X size={15} /></span>
              </button>
            </div>
          )
        })}
        {ids.length < MAX_PHOTOS && (
          <button
            type="button"
            disabled={busy}
            onClick={() => input.current?.click()}
            className="flex h-24 w-24 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed text-xs font-semibold"
            style={{ borderColor: 'var(--text-4)', color: 'var(--text-2)' }}
          >
            {busy ? <LoaderCircle size={20} className="animate-spin" /> : <ImagePlus size={20} />}
            {busy ? 'Adding' : 'Add'}
          </button>
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept="image/*"
        multiple
        hidden
        aria-label="Choose photos"
        onChange={event => {
          const files = [...(event.target.files ?? [])]
          event.target.value = ''
          if (files.length) void add(files)
        }}
      />
      {error && <p role="alert" className="mt-2 text-sm" style={{ color: 'var(--ink-critical)' }}>{error}</p>}
    </fieldset>
  )
}

export function RemoveButton({ what, onRemove }: { what: string; onRemove: () => void }) {
  const [sure, setSure] = useState(false)
  useEffect(() => {
    if (!sure) return
    const timer = window.setTimeout(() => setSure(false), 5000)
    return () => window.clearTimeout(timer)
  }, [sure])
  if (!sure) return <IconButton label={`Remove ${what}`} onClick={() => setSure(true)}><Trash2 size={18} /></IconButton>
  return (
    <button type="button" autoFocus onClick={onRemove} className="min-h-[44px] shrink-0 cursor-pointer rounded-full px-4 text-sm font-semibold text-white" style={{ background: 'var(--danger)' }}>
      Remove?
    </button>
  )
}
