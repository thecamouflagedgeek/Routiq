import { useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { parseTags, type Journey } from '../../lib/memories'
import { saveJourney, storageError, useMemories } from '../../services/memoryStore'
import type { PhotoDraft } from '../../services/photos'
import { Button, Modal } from '../ui'
import { Field } from './Field'
import { PhotoPicker } from './Photos'

export function JourneyEditor({ journey, onClose, onSaved }: { journey: Journey; onClose: () => void; onSaved: (journey: Journey) => void }) {
  const { persistent } = useMemories()
  const [title, setTitle] = useState(journey.title)
  const [moment, setMoment] = useState(journey.moment)
  const [note, setNote] = useState(journey.note)
  const [tags, setTags] = useState(journey.tags.join(', '))
  const [photos, setPhotos] = useState<{ ids: string[]; drafts: PhotoDraft[] }>({ ids: journey.photoIds, drafts: [] })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const save = async () => {
    setBusy(true)
    setError('')
    const next: Journey = {
      ...journey, saved: true, title: title.trim() || `${journey.start.name} to ${journey.end.name}`,
      moment: moment.trim(), note: note.trim(), tags: parseTags(tags), photoIds: photos.ids,
    }
    try {
      await saveJourney(next, photos.drafts)
      onSaved(next)
    } catch (e) {
      setError(storageError(e))
      setBusy(false)
    }
  }

  return (
    <Modal title={journey.saved ? 'Edit journey' : 'Save this journey'} subtitle={`${journey.start.name} to ${journey.end.name}`} onClose={onClose}>
      <div className="space-y-5 pt-2">
        <Field label="Title" value={title} onChange={setTitle} maxLength={60} />
        <PhotoPicker ids={photos.ids} drafts={photos.drafts} onChange={(ids, drafts) => setPhotos({ ids, drafts })} />
        <Field label="Favourite moment" optional value={moment} onChange={setMoment} maxLength={100} placeholder="Sunset over the bridge" />
        <Field label="Note" optional value={note} onChange={setNote} multiline maxLength={500} />
        <Field label="Tags" optional value={tags} onChange={setTags} maxLength={120} placeholder="weekend, family" />
        {!persistent && <p className="text-sm" style={{ color: 'var(--ink-moderate)' }}>This browser is blocking storage, so this will be lost when you close the page.</p>}
        {error && <p role="alert" className="text-sm font-medium" style={{ color: 'var(--ink-critical)' }}>{error}</p>}
        <Button className="w-full" disabled={busy} onClick={() => void save()}>
          {busy && <LoaderCircle size={16} className="animate-spin" />} {journey.saved ? 'Save changes' : 'Save journey'}
        </Button>
      </div>
    </Modal>
  )
}
