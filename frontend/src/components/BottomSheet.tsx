import { useRef, useState } from 'react'
import type { PointerEvent, ReactNode } from 'react'

export type SheetSnap = 'peek' | 'half' | 'full'

const PEEK_PX = 188

function snapHeight(snap: SheetSnap, half: number): string {
  if (snap === 'peek') return `calc(${PEEK_PX}px + env(safe-area-inset-bottom))`
  if (snap === 'half') return `${half * 100}dvh`
  return 'calc(100dvh - max(env(safe-area-inset-top), 12px) - 56px)'
}

/** Draggable sheet for phones. The handle also works with a tap or the keyboard. */
export function BottomSheet({
  label,
  snap,
  half,
  onSnap,
  onClose,
  away = false,
  children,
}: {
  label: string
  snap: SheetSnap
  /** Share of the screen the sheet covers at its resting height. */
  half: number
  onSnap: (snap: SheetSnap) => void
  /** When set, dragging down closes the sheet instead of shrinking it to a peek. */
  onClose?: () => void
  /** Out of sight, but keeping its place, while something else needs the space. */
  away?: boolean
  children: ReactNode
}) {
  const [height, setHeight] = useState<number | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; startY: number; startHeight: number; lastY: number; lastTime: number; velocity: number } | null>(null)
  const dragged = useRef(false)

  const begin = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !ref.current) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const startHeight = ref.current.getBoundingClientRect().height
    drag.current = { id: event.pointerId, startY: event.clientY, startHeight, lastY: event.clientY, lastTime: performance.now(), velocity: 0 }
    dragged.current = false
  }

  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current
    if (!d || d.id !== event.pointerId) return
    const now = performance.now()
    d.velocity = (event.clientY - d.lastY) / Math.max(1, now - d.lastTime)
    d.lastY = event.clientY
    d.lastTime = now
    if (Math.abs(event.clientY - d.startY) > 5) dragged.current = true
    if (dragged.current) setHeight(Math.max(140, Math.min(window.innerHeight - 12, d.startHeight + d.startY - event.clientY)))
  }

  const finish = (event: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current
    if (!d || d.id !== event.pointerId) return
    drag.current = null
    setHeight(null)
    if (!dragged.current) return
    // Project the flick a little ahead, then settle on the nearest height.
    const viewport = window.innerHeight
    const landed = d.startHeight + d.startY - event.clientY - d.velocity * 160
    const middle = viewport * half
    if (landed < (PEEK_PX + middle) / 2) {
      if (onClose) onClose()
      else onSnap('peek')
    } else {
      onSnap(landed > (middle + viewport) / 2 ? 'full' : 'half')
    }
  }

  const toggle = () => {
    if (dragged.current) {
      dragged.current = false
      return
    }
    onSnap(snap === 'half' ? 'full' : 'half')
  }

  return (
    <section
      ref={ref}
      aria-label={label}
      inert={away}
      className="fixed inset-x-0 bottom-0 z-[1050] flex flex-col overflow-hidden rounded-t-[28px] border-t"
      style={{
        background: 'var(--surface)',
        borderColor: 'var(--border)',
        boxShadow: 'var(--shadow-xl)',
        height: height != null ? `${height}px` : snapHeight(snap, half),
        transform: away ? 'translateY(105%)' : undefined,
        transition: height != null ? 'none' : 'height 320ms cubic-bezier(0.2, 0, 0, 1), transform 320ms cubic-bezier(0.2, 0, 0, 1)',
      }}
    >
      <button
        type="button"
        aria-label={snap === 'half' ? 'Expand panel' : 'Restore panel'}
        onClick={toggle}
        onPointerDown={begin}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={finish}
        className="flex h-8 w-full shrink-0 cursor-grab touch-none items-center justify-center active:cursor-grabbing"
      >
        <span className="h-1.5 w-11 rounded-full" style={{ background: 'var(--bg-3)' }} />
      </button>
      <div className="min-h-0 flex-1">{children}</div>
    </section>
  )
}
