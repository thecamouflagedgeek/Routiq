import { useState } from 'react'
import { LoaderCircle, Plus } from 'lucide-react'
import { parseTags, type SavedPlace } from '../../lib/memories'
import { saveCategory, savePlace, storageError, useMemories } from '../../services/memoryStore'
import type { PhotoDraft } from '../../services/photos'
import { Button, Modal } from '../ui'
import { categoryIcon } from './categoryIcons'
import { Field } from './Field'
import { PhotoPicker } from './Photos'

/** Add or change a saved place. `known` means it was already saved when the driver tried to add it. */
export function PlaceEditor({ place, mode, onClose, onSaved }: {
  place: SavedPlace
  mode: 'new' | 'edit' | 'known'
  onClose: () => void
  onSaved: (place: SavedPlace) => void
}) {
  const { categories, persistent } = useMemories()
  const [name, setName] = useState(place.name)
  const [category, setCategory] = useState(place.category)
  const [note, setNote] = useState(place.note)
  const [tags, setTags] = useState(place.tags.join(', '))
  const [photos, setPhotos] = useState<{ ids: string[]; drafts: PhotoDraft[] }>({ ids: place.photoIds, drafts: [] })
  const [adding, setAdding] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const addCategory = async () => {
    const label = adding?.trim()
    if (!label) return setAdding(null)
    const known = categories.find(c => c.label.toLowerCase() === label.toLowerCase())
    const id = known?.id ?? crypto.randomUUID()
    try {
      if (!known) await saveCategory({ id, label })
      setCategory(id)
      setAdding(null)
    } catch (e) {
      setError(storageError(e))
    }
  }

  const save = async () => {
    if (!name.trim()) return setError('Give this place a name.')
    setBusy(true)
    setError('')
    const next: SavedPlace = { ...place, name: name.trim(), category, note: note.trim(), tags: parseTags(tags), photoIds: photos.ids }
    try {
      await savePlace(next, photos.drafts)
      onSaved(next)
    } catch (e) {
      setError(storageError(e))
      setBusy(false)
    }
  }

  return (
    <Modal title={mode === 'new' ? 'Save this place' : mode === 'known' ? 'You already saved this place' : 'Edit place'} subtitle={place.address || undefined} onClose={onClose}>
      <div className="space-y-5 pt-2">
        <Field label="Name" value={name} onChange={setName} maxLength={60} />
        <fieldset>
          <legend className="mb-2 text-sm font-semibold">Category</legend>
          <div className="flex flex-wrap gap-2">
            {categories.map(c => {
              const Icon = categoryIcon(c.id)
              const on = c.id === category
              return (
                <button key={c.id} type="button" aria-pressed={on} onClick={() => setCategory(c.id)} className="chip" data-on={on || undefined}>
                  <Icon size={15} /> {c.label}
                </button>
              )
            })}
            {adding === null ? (
              <button type="button" onClick={() => setAdding('')} className="chip"><Plus size={15} /> New</button>
            ) : (
              <span className="flex w-full gap-2">
                <input
                  autoFocus
                  aria-label="New category name"
                  value={adding}
                  maxLength={20}
                  onChange={event => setAdding(event.target.value)}
                  onKeyDown={event => { if (event.key === 'Enter') void addCategory() }}
                  placeholder="Category name"
                  className="field min-w-0 flex-1"
                />
                <Button variant="quiet" onClick={() => void addCategory()}>Add</Button>
              </span>
            )}
          </div>
        </fieldset>
        <PhotoPicker ids={photos.ids} drafts={photos.drafts} onChange={(ids, drafts) => setPhotos({ ids, drafts })} />
        <Field label="Note" optional value={note} onChange={setNote} multiline maxLength={500} placeholder="Park behind the building" />
        <Field label="Tags" optional value={tags} onChange={setTags} maxLength={120} placeholder="friends, sea view" />
        {!persistent && <p className="text-sm" style={{ color: 'var(--ink-moderate)' }}>This browser is blocking storage, so this will be lost when you close the page.</p>}
        {error && <p role="alert" className="text-sm font-medium" style={{ color: 'var(--ink-critical)' }}>{error}</p>}
        <Button className="w-full" disabled={busy} onClick={() => void save()}>
          {busy && <LoaderCircle size={16} className="animate-spin" />} {mode === 'new' ? 'Save place' : 'Save changes'}
        </Button>
      </div>
    </Modal>
  )
}
