import { ArrowRight, LoaderCircle, Navigation, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { RISK_META, SEVERITY_META } from '../../config'
import { formatDistance, type RouteHazard } from '../../lib/geo'
import { formatTurnDistance, type NavProgress, type PlacedStep } from '../../lib/navigation'
import { warningAdvice, warningDetail, warningLabel } from '../../lib/warnings'
import type { Segment } from '../../types'
import { IconButton } from '../ui'
import { WarningSign } from '../warnings/WarningSign'
import { ManeuverIcon } from './ManeuverIcon'

export interface HazardAhead {
  hazard: RouteHazard
  distance_m: number
}

/** What to do at the manoeuvre, and on which road. */
function describe(step: PlacedStep, destination: string, stop: string | null): { title: string; detail: string } {
  if (step.maneuver === 'arrive') return { title: destination, detail: 'Arrive at your destination' }
  if (step.maneuver === 'waypoint') return { title: stop ?? 'Your stop', detail: 'Arrive at your stop' }
  const instruction = step.instruction.replace(/\.$/, '')
  return step.name
    // The road is the headline, so drop it from the sentence.
    ? { title: step.name, detail: instruction.replace(new RegExp(`\\s*(onto|on|to stay on|toward|towards)?\\s*${step.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*$`), '') || instruction }
    : { title: instruction, detail: '' }
}

export function NavBanner({
  progress,
  hasSteps,
  destination,
  stop,
  rerouting,
  offRoute,
}: {
  progress: NavProgress | null
  hasSteps: boolean
  destination: string
  stop: string | null
  rerouting: boolean
  offRoute: boolean
}) {
  let body: ReactNode
  const next = progress?.next ?? null
  if (rerouting || offRoute || !progress) {
    body = (
      <div className="flex min-h-[76px] items-center gap-4 px-5 py-4" role="status">
        {rerouting || !progress ? <LoaderCircle size={30} className="shrink-0 animate-spin" /> : <Navigation size={30} className="shrink-0" />}
        <p className="text-xl font-semibold leading-tight">
          {rerouting ? 'Finding a new route' : !progress ? 'Finding your position' : 'Off the route. Finding a new one'}
        </p>
      </div>
    )
  } else if (!next) {
    body = (
      <div className="flex min-h-[76px] items-center gap-4 px-5 py-4" role="status">
        <Navigation size={30} className="shrink-0" />
        <div>
          <p className="text-xl font-semibold leading-tight">Follow the route</p>
          {!hasSteps && <p className="mt-0.5 text-sm text-white/85">Turn instructions are not available for this route.</p>}
        </div>
      </div>
    )
  } else {
    const { title, detail } = describe(next, destination, stop)
    body = (
      <div className="flex items-center gap-4 px-5 py-4">
        <ManeuverIcon key={`${next.index}${next.maneuver}`} maneuver={next.maneuver} size={52} />
        <div className="min-w-0 flex-1">
          <p className="font-display text-[26px] font-medium leading-none tabular-nums">{formatTurnDistance(progress.next_m)}</p>
          <p className="mt-1.5 line-clamp-2 text-[22px] font-semibold leading-[1.15]">{title}</p>
          {detail && <p className="mt-1 truncate text-sm text-white/85">{detail}</p>}
        </div>
      </div>
    )
  }

  const then = !rerouting && !offRoute && next ? progress?.then : null
  const gap = then && next ? then.along_m - next.along_m : 0
  return (
    <section aria-label="Next turn" className="text-white">
      <div className={`rounded-[22px] ${then ? 'rounded-bl-none' : ''}`} style={{ background: 'var(--nav)', boxShadow: 'var(--shadow-lg)' }}>{body}</div>
      {then && (
        <p className="nav-then inline-flex min-h-[40px] items-center gap-2 rounded-b-[18px] px-5 pb-1 text-base font-medium" style={{ background: 'var(--nav-2)', boxShadow: 'var(--shadow-md)' }}>
          Then <ManeuverIcon maneuver={then.maneuver} size={22} />
          <span className="sr-only">{then.instruction}</span>
          {gap > 250 && <span className="text-sm text-white/85 tabular-nums">after {formatTurnDistance(gap)}</span>}
        </p>
      )}
    </section>
  )
}

/** One message at a time, most urgent first. Nothing is shown when nothing is wrong. */
export function NavAlert({
  hazard,
  risk,
  notice,
  onDismissHazard,
  onOpenHazard,
  onOpenRisk,
}: {
  hazard: HazardAhead | null
  risk: Segment | null
  notice: { text: string; action?: { label: string; run: () => void }; onDismiss?: () => void } | null
  onDismissHazard: () => void
  onOpenHazard: (hazard: HazardAhead) => void
  onOpenRisk: (segment: Segment) => void
}) {
  const box = 'sheet-up mt-2 flex min-h-[60px] w-full items-center gap-3 rounded-2xl border-2 px-3.5 py-2 text-left'
  const base = { background: 'var(--surface)', color: 'var(--text)', boxShadow: 'var(--shadow-lg)' }
  if (hazard) {
    const meta = SEVERITY_META[hazard.hazard.severity]
    return (
      <div role="alert" key={hazard.hazard.id} className={box} style={{ ...base, borderColor: meta.color }}>
        <button type="button" onClick={() => onOpenHazard(hazard)} className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left">
          <WarningSign severity={hazard.hazard.severity} size={30} />
          <span className="min-w-0 flex-1">
            <span className="block text-base font-semibold leading-tight">{warningLabel(hazard.hazard)} in {formatDistance(hazard.distance_m)}</span>
            <span className="mt-0.5 block truncate text-[13px]">
              <strong style={{ color: meta.ink }}>{meta.label}.</strong> {warningDetail(hazard.hazard) && hazard.hazard.source === 'user' ? warningDetail(hazard.hazard) : warningAdvice(hazard.hazard)}
            </span>
          </span>
        </button>
        <IconButton label="Dismiss hazard alert" onClick={onDismissHazard} className="-mr-2"><X size={18} /></IconButton>
      </div>
    )
  }
  if (risk) {
    const meta = RISK_META[risk.risk_level]
    return (
      <button type="button" key={`risk-${risk.id}`} onClick={() => onOpenRisk(risk)} className={`${box} cursor-pointer`} style={{ ...base, borderColor: meta.color }}>
        <span className="font-display text-2xl font-semibold tabular-nums" style={{ color: meta.ink }}>{risk.safety_score}</span>
        <span className="min-w-0 flex-1" role="status">
          <span className="block text-base font-semibold leading-tight">{risk.risk_level === 'SAFE' ? 'Safer road now' : `${meta.label} risk road now`}</span>
          <span className="mt-0.5 block truncate text-[13px]" style={{ color: 'var(--text-3)' }}>{risk.name}</span>
        </span>
        <ArrowRight size={18} className="shrink-0" style={{ color: 'var(--text-3)' }} />
      </button>
    )
  }
  if (notice) {
    return (
      <div role="status" className={box} style={{ ...base, borderColor: 'var(--border)' }}>
        <p className="min-w-0 flex-1 text-sm font-medium leading-snug">{notice.text}</p>
        {notice.action && (
          <button type="button" onClick={notice.action.run} className="min-h-[44px] shrink-0 cursor-pointer px-2 text-sm font-semibold" style={{ color: 'var(--accent-ink)' }}>
            {notice.action.label}
          </button>
        )}
        {notice.onDismiss && <IconButton label="Dismiss message" onClick={notice.onDismiss} className="-mr-2"><X size={18} /></IconButton>}
      </div>
    )
  }
  return null
}
