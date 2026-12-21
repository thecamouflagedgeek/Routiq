import { ArrowLeft, Flag } from 'lucide-react'
import { DISCLAIMER, RISK_META, SEVERITY_META } from '../config'
import { RISK_LOCATION_SOURCE_LABELS, type RouteResponse, type Segment } from '../types'
import { warningDetail, warningLabel } from '../lib/warnings'
import { WarningSign } from './warnings/WarningSign'
import { Button, RiskBadge, SectionLabel, SidePanel } from './ui'

/** Every stretch of the route with its score, worst one called out. */
export function RouteBreakdown({ route, onClose, onSelect }: { route: RouteResponse; onClose: () => void; onSelect: (segment: Segment) => void }) {
  const worst = route.segments.reduce<Segment | null>((low, s) => (!low || s.safety_score < low.safety_score ? s : low), null)
  return (
    <SidePanel title="Route breakdown" onClose={onClose}>
      <ul className="slim-scroll min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {route.segments.map((segment, i) => (
          <li key={segment.id}>
            <button
              type="button"
              onClick={() => onSelect(segment)}
              className="flex min-h-[56px] w-full cursor-pointer items-center gap-3 rounded-2xl px-3 text-left hover:bg-[var(--bg-2)]"
            >
              <span className="w-1.5 self-stretch rounded-full my-2" style={{ background: RISK_META[segment.risk_level].color }} />
              <span className="w-5 shrink-0 text-sm tabular-nums" style={{ color: 'var(--text-4)' }}>{i + 1}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{segment.name}</span>
                <span className="block text-xs" style={{ color: 'var(--text-3)' }}>
                  {segment.distance_km.toFixed(1)} km · {segment.id === worst?.id ? 'Riskiest stretch' : `${RISK_META[segment.risk_level].label}${segment.risk_level === 'SAFE' ? '' : ' risk'}`}
                </span>
              </span>
              <span className="font-display text-xl font-semibold tabular-nums" style={{ color: RISK_META[segment.risk_level].ink }}>{segment.safety_score}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="shrink-0 border-t px-5 pb-[max(14px,env(safe-area-inset-bottom))] pt-3 text-xs leading-relaxed" style={{ borderColor: 'var(--border)', color: 'var(--text-3)' }}>
        Scores run from 0 to 100; higher is safer. {DISCLAIMER}
      </p>
    </SidePanel>
  )
}

interface Props {
  segment: Segment
  onClose: () => void
  onBack?: () => void
  onReportHazard: (segment: Segment) => void
}

export function SegmentPanel({ segment, onClose, onBack, onReportHazard }: Props) {
  const card = { background: 'var(--surface-2)', borderColor: 'var(--border)' }
  return (
    <SidePanel title={segment.name} onClose={onClose}>
      <div className="slim-scroll min-h-0 flex-1 space-y-5 overflow-y-auto px-5 pb-[max(20px,env(safe-area-inset-bottom))]">
        <div className="flex items-end justify-between gap-3">
          <div>
            <span className="font-display text-5xl font-semibold leading-none tabular-nums" style={{ color: RISK_META[segment.risk_level].ink }}>{segment.safety_score}</span>
            <span className="ml-1.5 text-sm" style={{ color: 'var(--text-3)' }}>out of 100 · {segment.distance_km.toFixed(1)} km</span>
          </div>
          <RiskBadge level={segment.risk_level} />
        </div>

        <div className="flex gap-3 rounded-2xl p-4" style={{ background: 'var(--accent-soft)' }}>
          <Flag size={17} className="mt-0.5 shrink-0" style={{ color: 'var(--accent-ink)' }} />
          <p className="text-sm leading-relaxed">{segment.recommendation}</p>
        </div>

        <section>
          <SectionLabel>What affects this score</SectionLabel>
          {segment.explanation.length === 0 && <p className="mt-2 text-sm" style={{ color: 'var(--text-3)' }}>No risk factors found on this stretch.</p>}
          <ul className="mt-2 space-y-2">
            {segment.explanation.map(e => (
              <li key={e.factor} className="rounded-2xl border p-3.5" style={card}>
                <div className="flex items-center justify-between gap-2 text-sm font-semibold">
                  <span>{e.factor}</span>
                  <span className="shrink-0 tabular-nums" style={{ color: 'var(--ink-critical)' }}>−{e.impact}</span>
                </div>
                <p className="mt-1 text-[13px] leading-relaxed" style={{ color: 'var(--text-3)' }}>{e.detail}</p>
              </li>
            ))}
          </ul>
        </section>

        {segment.risk_locations.length > 0 && (
          <section>
            <SectionLabel>Accident records nearby</SectionLabel>
            <ul className="mt-2 space-y-2">
              {segment.risk_locations.map(m => (
                <li key={m.id} className="rounded-2xl border p-3.5" style={card}>
                  <div className="flex items-start justify-between gap-2 text-sm">
                    <span className="font-semibold">{m.name}</span>
                    <span className="shrink-0 tabular-nums" style={{ color: 'var(--text-3)' }}>{Math.round(m.distance_m)} m</span>
                  </div>
                  <p className="mt-1 text-[13px] leading-relaxed" style={{ color: 'var(--text-3)' }}>{m.detail}</p>
                  <p className="mt-1 text-xs" style={{ color: 'var(--text-4)' }}>
                    {RISK_LOCATION_SOURCE_LABELS[m.source]}{m.period ? `, ${m.period}` : ''}
                  </p>
                </li>
              ))}
            </ul>
          </section>
        )}

        {segment.hazards.length > 0 && (
          <section>
            <SectionLabel>Hazards here</SectionLabel>
            <ul className="mt-2 space-y-2">
              {segment.hazards.map(h => (
                <li key={h.id} className="flex items-start gap-3 rounded-2xl border p-3.5 text-sm" style={card}>
                  <WarningSign severity={h.severity} size={22} />
                  <span className="min-w-0 flex-1"><span className="block font-semibold">{warningLabel(h)}</span>{h.source === 'dataset' ? h.description : warningDetail(h)}</span>
                  <span className="shrink-0 text-xs" style={{ color: SEVERITY_META[h.severity].ink }}>{SEVERITY_META[h.severity].label}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <div className="flex gap-2">
          {onBack && <Button variant="quiet" onClick={onBack}><ArrowLeft size={16} /> All stretches</Button>}
          <Button variant="outline" className="flex-1" onClick={() => onReportHazard(segment)}>Report a hazard here</Button>
        </div>
      </div>
    </SidePanel>
  )
}
