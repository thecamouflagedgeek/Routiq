import { useEffect, useRef, useState } from 'react'
import { AVATARS, AVATAR_COLORS, DEFAULT_AVATAR, avatarPainter, type Avatar } from '../../lib/avatars'
import { Button, Modal } from '../ui'

/** Angled view, so the picker shows the vehicle's side and front. */
const PREVIEW_HEADING = 135
const PREVIEW_TILT = 48

function Preview({ avatar, size }: { avatar: Avatar; size: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let current = true
    avatarPainter(avatar)
      .then(paint => {
        if (!current || !canvas.current) return
        setFailed(false)
        paint(canvas.current, avatar.id === 'arrow' ? 0 : PREVIEW_HEADING, PREVIEW_TILT)
      })
      .catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [avatar])
  return (
    <span className="relative block" style={{ width: size, height: size }}>
      <canvas ref={canvas} className="h-full w-full" aria-hidden />
      {failed && <span className="absolute inset-0 flex items-center justify-center text-center text-xs" style={{ color: 'var(--text-3)' }}>Could not load</span>}
    </span>
  )
}

export function AvatarPicker({ value, onDone, onClose }: { value: Avatar; onDone: (avatar: Avatar) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(value)
  const list = useRef<HTMLDivElement>(null)
  const color = AVATAR_COLORS.find(c => c.value === draft.color)

  useEffect(() => {
    list.current?.querySelector('[aria-checked="true"]')?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' })
  }, [draft.id])

  return (
    <Modal title="Choose driving avatar" onClose={onClose}>
      <div
        ref={list}
        role="radiogroup"
        aria-label="Vehicle"
        className="scrollbar-hide -mx-5 flex snap-x snap-mandatory gap-2 overflow-x-auto px-[calc(50%-74px)] py-2"
      >
        {AVATARS.map(({ id, label }) => {
          const selected = draft.id === id
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => setDraft(d => ({ ...d, id }))}
              className="flex w-[148px] shrink-0 cursor-pointer snap-center flex-col items-center rounded-3xl border-2 px-1 pb-3 pt-1"
              style={{
                borderColor: selected ? 'var(--accent-ink)' : 'transparent',
                background: selected ? 'var(--accent-soft)' : 'transparent',
              }}
            >
              <Preview avatar={id === draft.id ? draft : { id, color: draft.color }} size={128} />
              <span className="text-sm font-semibold" style={{ color: selected ? 'var(--text)' : 'var(--text-3)' }}>{label}</span>
            </button>
          )
        })}
      </div>

      <div className="pb-3 pt-4 text-center">
        <h3 id="avatar-colour" className="text-base font-semibold">Colour</h3>
        <p className="text-sm" style={{ color: 'var(--text-3)' }} aria-live="polite">{color?.label}</p>
      </div>
      <div role="radiogroup" aria-labelledby="avatar-colour" className="mx-auto grid max-w-[320px] grid-cols-4 justify-items-center gap-y-3">
        {AVATAR_COLORS.map(({ value: hex, label }) => {
          const selected = hex === draft.color
          return (
            <button
              key={hex}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={label}
              title={label}
              onClick={() => setDraft(d => ({ ...d, color: hex }))}
              className="flex h-14 w-14 cursor-pointer items-center justify-center rounded-full border-[3px] active:scale-95"
              style={{ borderColor: selected ? 'var(--accent-ink)' : 'transparent' }}
            >
              <span className="h-11 w-11 rounded-full border" style={{ background: hex, borderColor: 'var(--text-4)' }} />
            </button>
          )
        })}
      </div>

      <div className="mt-6 grid grid-cols-2 gap-2">
        <Button variant="quiet" onClick={() => setDraft(DEFAULT_AVATAR)}>Reset</Button>
        <Button onClick={() => onDone(draft)}>Done</Button>
      </div>
    </Modal>
  )
}
