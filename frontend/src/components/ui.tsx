import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { RISK_META } from '../config'
import { useDialog } from '../hooks/useDialog'
import type { RiskLevel, Segment } from '../types'

export function RiskBadge({ level, className = '' }: { level: RiskLevel; className?: string }) {
  const meta = RISK_META[level]
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${className}`}
      style={{ backgroundColor: `${meta.color}24`, color: meta.ink }}
    >
      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: meta.color }} />
      {level === 'SAFE' ? 'Safe' : `${meta.label} risk`}
    </span>
  )
}

/** Names what the route colours mean, so they are not taken for traffic. */
export function SafetyLegend({ className = '' }: { className?: string }) {
  return (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs font-medium ${className}`}>
      <p className="font-semibold">Road safety</p>
      <ul aria-label="Road safety colours" className="flex flex-wrap gap-x-3 gap-y-1.5">
        {(Object.keys(RISK_META) as RiskLevel[]).map(level => (
          <li key={level} className="flex items-center gap-1.5" style={{ color: 'var(--text-2)' }}>
            <span className="h-2 w-4 rounded-full" style={{ background: RISK_META[level].color }} />
            {level === 'SAFE' ? 'Safe' : `${RISK_META[level].label} risk`}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The same key on one line, for small screens. */
export function SafetyScale({ className = '' }: { className?: string }) {
  return (
    <p className={`flex items-center gap-2 text-xs font-medium ${className}`} style={{ color: 'var(--text-3)' }}>
      <span className="mr-auto font-semibold" style={{ color: 'var(--text-2)' }}>Road safety</span>
      Safe
      <span aria-hidden className="flex gap-0.5">
        {(Object.keys(RISK_META) as RiskLevel[]).map(level => (
          <span key={level} className="h-2 w-5 first:rounded-l-full last:rounded-r-full" style={{ background: RISK_META[level].color }} />
        ))}
      </span>
      Critical risk
    </p>
  )
}

export function SectionLabel({ children }: { children: ReactNode }) {
  return <h3 className="text-sm font-semibold" style={{ color: 'var(--text-2)' }}>{children}</h3>
}

/** The route as a strip, each stretch sized by length and coloured by risk. */
export function RiskRibbon({
  segments,
  progress,
  onSelect,
}: {
  segments: Segment[]
  progress?: number
  onSelect?: (segment: Segment) => void
}) {
  return (
    <div className="relative">
      <div className="flex gap-[3px]">
        {segments.map((segment, i) => {
          const bar = (
            <span
              className={`block h-2.5 w-full ${i === 0 ? 'rounded-l-full' : ''} ${i === segments.length - 1 ? 'rounded-r-full' : ''}`}
              style={{ background: RISK_META[segment.risk_level].color }}
            />
          )
          const style = { flexGrow: Math.max(segment.distance_km, 0.05), flexBasis: 0 }
          return onSelect ? (
            <button
              key={segment.id}
              type="button"
              style={style}
              onClick={() => onSelect(segment)}
              aria-label={`${segment.name}, ${RISK_META[segment.risk_level].label} risk, ${segment.safety_score} out of 100`}
              className="min-w-0 cursor-pointer py-3 hover:opacity-75"
            >
              {bar}
            </button>
          ) : <span key={segment.id} style={style} className="min-w-0 py-1.5">{bar}</span>
        })}
      </div>
      {progress != null && (
        <span
          aria-hidden
          className="absolute top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white bg-[var(--blue)] transition-[left] duration-300 ease-linear"
          style={{ left: `${Math.min(100, Math.max(0, progress * 100))}%`, boxShadow: 'var(--shadow-md)' }}
        />
      )}
    </div>
  )
}

/** `color` replaces the safe-to-critical colours, for scores that say nothing about being safe. */
export function ScoreGauge({ score, size = 112, caption, color }: { score: number | null; size?: number; caption: string; color?: string }) {
  const level: RiskLevel = score == null || score >= 80 ? 'SAFE' : score >= 60 ? 'MODERATE' : score >= 45 ? 'HIGH' : 'CRITICAL'
  const r = (size - 12) / 2
  const circ = 2 * Math.PI * r
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={`${caption}: ${score ?? 'not measured yet'}`}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--bg-3)" strokeWidth={9} />
        {score != null && score > 0 && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={color ?? RISK_META[level].color}
            strokeWidth={9}
            strokeLinecap="round"
            strokeDasharray={`${(score / 100) * circ} ${circ}`}
            style={{ transition: 'stroke-dasharray 0.8s cubic-bezier(0.2,0.8,0.3,1)' }}
          />
        )}
      </svg>
      <span className="absolute inset-0 flex items-center justify-center font-display text-3xl font-semibold tabular-nums">
        {score ?? '–'}
      </span>
    </div>
  )
}

export function Switch({ checked, onChange, label, hint }: { checked: boolean; onChange: (on: boolean) => void; label: string; hint?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex min-h-[52px] w-full cursor-pointer items-center justify-between gap-4 py-2 text-left"
    >
      <span>
        <span className="block text-sm font-semibold">{label}</span>
        {hint && <span className="block text-xs leading-relaxed" style={{ color: 'var(--text-3)' }}>{hint}</span>}
      </span>
      <span
        className="relative h-7 w-12 shrink-0 rounded-full transition-colors"
        style={{ background: checked ? 'var(--blue)' : 'var(--text-4)' }}
      >
        <span className={`absolute left-1 top-1 h-5 w-5 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-5' : ''}`} />
      </span>
    </button>
  )
}

export function IconButton({ label, onClick, children, className = '' }: { label: string; onClick: () => void; children: ReactNode; className?: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-[var(--bg-2)] active:scale-95 ${className}`}
      style={{ color: 'var(--text-2)' }}
    >
      {children}
    </button>
  )
}

const BUTTON_STYLES = {
  primary: { background: 'var(--blue)', color: 'var(--on-accent)' },
  quiet: { background: 'var(--quiet)', color: 'var(--on-quiet)' },
  outline: { border: '1px solid var(--border)', color: 'var(--text)', background: 'var(--surface)' },
  danger: { background: 'var(--danger)', color: '#fff' },
} as const

export function Button({
  children,
  onClick,
  variant = 'primary',
  className = '',
  disabled,
}: {
  children: ReactNode
  onClick?: () => void
  variant?: keyof typeof BUTTON_STYLES
  className?: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex min-h-[48px] cursor-pointer items-center justify-center gap-2 rounded-2xl px-5 text-sm font-semibold hover:brightness-95 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
      style={BUTTON_STYLES[variant]}
    >
      {children}
    </button>
  )
}

/** Centred dialog that docks to the bottom edge on phones. */
export function Modal({ title, subtitle, onClose, children }: { title: string; subtitle?: string; onClose: () => void; children: ReactNode }) {
  const ref = useDialog<HTMLDivElement>(onClose)
  // In a portal, so no ancestor's stacking order can cover it.
  return createPortal(
    <div className="fixed inset-0 z-[1400] flex items-end justify-center bg-slate-950/45 sm:items-center sm:p-4" onClick={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onClick={event => event.stopPropagation()}
        className="sheet-up flex max-h-[92dvh] w-full max-w-md flex-col overflow-hidden rounded-t-[28px] sm:rounded-[28px]"
        style={{ background: 'var(--surface)', color: 'var(--text)', boxShadow: 'var(--shadow-xl)' }}
      >
        <header className="flex items-start justify-between gap-3 pb-2 pl-5 pr-3 pt-4">
          <div className="pt-1.5">
            <h2 className="text-xl font-semibold leading-tight">{title}</h2>
            {subtitle && <p className="mt-1 line-clamp-3 text-sm" style={{ color: 'var(--text-3)' }}>{subtitle}</p>}
          </div>
          <IconButton label="Close" onClick={onClose}><X size={20} /></IconButton>
        </header>
        <div className="slim-scroll min-h-0 flex-1 overflow-y-auto px-5 pb-[max(20px,env(safe-area-inset-bottom))]">{children}</div>
      </div>
    </div>,
    document.body,
  )
}

/** Map-side detail panel: bottom sheet on phones, right-hand card from md up. */
export function SidePanel({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useDialog<HTMLElement>(onClose)
  return (
    <>
      <div className="fixed inset-0 z-[1299] bg-slate-950/35 md:hidden" onClick={onClose} />
      <aside
        ref={ref}
        role="dialog"
        aria-label={title}
        tabIndex={-1}
        className="sheet-up fixed inset-x-0 bottom-0 z-[1300] flex max-h-[82dvh] flex-col overflow-hidden rounded-t-[28px] md:absolute md:inset-x-auto md:bottom-28 md:right-4 md:top-4 md:max-h-none md:w-[360px] md:rounded-[24px] lg:right-8 lg:top-8"
        style={{ background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)', boxShadow: 'var(--shadow-xl)' }}
      >
        <header className="flex shrink-0 items-center justify-between gap-3 py-2 pl-5 pr-2">
          <h2 className="truncate text-lg font-semibold">{title}</h2>
          <IconButton label="Close" onClick={onClose}><X size={20} /></IconButton>
        </header>
        {children}
      </aside>
    </>
  )
}
