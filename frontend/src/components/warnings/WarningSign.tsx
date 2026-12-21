import { SEVERITY_META } from '../../config'
import type { HazardSeverity } from '../../types'

/** A small warning triangle, coloured by severity. The words beside it say what it is. */
export function WarningSign({ severity, size = 26 }: { severity: HazardSeverity; size?: number }) {
  const meta = SEVERITY_META[severity]
  return (
    <svg width={size} height={size} viewBox="0 0 26 26" aria-hidden className="warning-sign shrink-0">
      <path d="M13 3.5 23 21.5H3Z" fill={meta.color} stroke={meta.color} strokeWidth="2.5" strokeLinejoin="round" />
      <path d="M13 10v5M13 18v.2" stroke={meta.glyph} strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  )
}
