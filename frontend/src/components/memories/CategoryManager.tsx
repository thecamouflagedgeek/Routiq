import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import type { Category } from '../../lib/memories'
import { removeCategory, saveCategory, storageError, useMemories } from '../../services/memoryStore'
import { Button, IconButton, Modal } from '../ui'
import { categoryIcon } from './categoryIcons'

export function CategoryManager({ onClose }: { onClose: () => void }) {
  const { categories, places } = useMemories()
  const [label, setLabel] = useState('')
  const [error, setError] = useState('')
  const run = (work: Promise<void>) => {
    setError('')
    work.catch(e => setError(storageError(e)))
  }
  const taken = (name: string, id?: string) => categories.some(c => c.id !== id && c.label.toLowerCase() === name.toLowerCase())
  const add = () => {
    const name = label.trim()
    if (!name) return
    if (taken(name)) return setError(`You already have ${name}.`)
    run(saveCategory({ id: crypto.randomUUID(), label: name }).then(() => setLabel('')))
  }
  const rename = (category: Category, name: string) => {
    if (!name || name === category.label) return
    if (taken(name, category.id)) return setError(`You already have ${name}.`)
    run(saveCategory({ ...category, label: name }))
  }
  const used = (id: string) => places.filter(p => p.category === id).length

  return (
    <Modal title="Categories" subtitle="Yours can be renamed or removed. Their places move to Other." onClose={onClose}>
      <div className="flex gap-2 pt-2">
        <input aria-label="New category" value={label} maxLength={20} placeholder="New category" onChange={e => setLabel(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') add() }} className="field min-w-0 flex-1" />
        <Button onClick={add}>Add</Button>
      </div>
      {error && <p role="alert" className="mt-2 text-sm" style={{ color: 'var(--ink-critical)' }}>{error}</p>}
      <ul className="mt-3 divide-y divide-[var(--border)]">
        {categories.map(c => {
          const Icon = categoryIcon(c.id)
          return (
            <li key={c.id} className="flex min-h-[56px] items-center gap-3">
              <Icon size={18} className="shrink-0" style={{ color: 'var(--text-3)' }} />
              {c.custom
                ? <input aria-label={`Rename ${c.label}`} defaultValue={c.label} maxLength={20} onBlur={e => rename(c, e.target.value.trim())} className="min-h-[44px] min-w-0 flex-1 bg-transparent text-base font-semibold" />
                : <span className="flex-1 text-base font-semibold">{c.label}</span>}
              <span className="text-sm tabular-nums" style={{ color: 'var(--text-3)' }}>{used(c.id) || ''}</span>
              {c.custom && <IconButton label={`Remove ${c.label}`} onClick={() => run(removeCategory(c.id))}><Trash2 size={17} /></IconButton>}
            </li>
          )
        })}
      </ul>
    </Modal>
  )
}
