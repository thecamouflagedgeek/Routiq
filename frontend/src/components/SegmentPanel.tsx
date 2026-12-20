<<<<<<< Updated upstream
import { AlertTriangle, Flag, Info, X } from 'lucide-react'
import { SEVERITY_META } from '../config'
import type { Segment } from '../types'
import { RiskBadge, SectionLabel } from './ui'

interface Props {
  segment: Segment
  onClose: () => void
  onReportHazard: (segment: Segment) => void
=======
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
>>>>>>> Stashed changes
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
<<<<<<< Updated upstream
    <aside
      className="slide-in-right absolute right-4 top-16 bottom-24 z-[1050] flex w-[320px] max-w-[calc(100%-2rem)] flex-col overflow-hidden rounded-2xl shadow-2xl"
      style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
    >
      <div className="flex items-start justify-between p-4" style={{ backgroundColor: `${segment.risk_color}12`, borderBottom: '1px solid var(--border)' }}>
        <div>
          <SectionLabel>Safety Score</SectionLabel>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="text-4xl font-extrabold tracking-tight" style={{ color: segment.risk_color }}>
              {segment.safety_score}
            </span>
            <span className="text-sm font-semibold" style={{ color: 'var(--text-4)' }}>/ 100</span>
          </div>
          <div className="mt-1.5">
            <RiskBadge level={segment.risk_level} />
=======
    <SidePanel title={segment.name} onClose={onClose}>
      <div className="slim-scroll min-h-0 flex-1 space-y-5 overflow-y-auto px-5 pb-[max(20px,env(safe-area-inset-bottom))]">
        <div className="flex items-end justify-between gap-3">
          <div>
            <span className="font-display text-5xl font-semibold leading-none tabular-nums" style={{ color: RISK_META[segment.risk_level].ink }}>{segment.safety_score}</span>
            <span className="ml-1.5 text-sm" style={{ color: 'var(--text-3)' }}>out of 100 · {segment.distance_km.toFixed(1)} km</span>
>>>>>>> Stashed changes
          </div>
          <RiskBadge level={segment.risk_level} />
        </div>
<<<<<<< Updated upstream
        <div className="flex flex-col items-end gap-1">
          <button onClick={onClose} className="cursor-pointer rounded-full p-1.5 transition-colors" style={{ color: 'var(--text-3)' }}>
            <X size={16} />
          </button>
          <span className="text-[11px] font-medium" style={{ color: 'var(--text-3)' }}>{segment.name}</span>
          <span className="text-[10px]" style={{ color: 'var(--text-4)' }}>{segment.distance_km.toFixed(1)} km</span>
        </div>
      </div>

      <div className="slim-scroll flex-1 overflow-y-auto p-4" style={{ background: 'var(--surface)' }}>
        <div className="mb-2 flex items-center gap-1.5">
          <Info size={13} className="text-neutral-400" />
          <SectionLabel>Why this score?</SectionLabel>
        </div>
        <ul className="space-y-2">
          {segment.explanation.map((e) => (
            <li
              key={e.factor}
              className="rounded-xl p-3 border transition-all"
              style={{ background: 'var(--bg-2)', borderColor: 'var(--border)' }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold" style={{ color: 'var(--text)' }}>{e.factor}</span>
                <span className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-black text-rose-500 bg-rose-500/10 border border-rose-500/20">
                  +{e.impact} Risk
                </span>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed" style={{ color: 'var(--text-3)' }}>{e.detail}</p>
            </li>
          ))}
          {segment.explanation.length === 0 && (
            <li className="rounded-xl p-3 text-xs font-semibold border" style={{ background: 'rgba(34,197,94,0.08)', borderColor: 'rgba(34,197,94,0.2)', color: '#22c55e' }}>
              ✓ Optimal Road Conditions — No active risk factors.
            </li>
          )}
        </ul>

        {segment.hazards.length > 0 && (
          <>
            <div className="mb-2 mt-4 flex items-center gap-1.5">
              <AlertTriangle size={13} className="text-orange-500" />
              <SectionLabel>Live Road Hazards</SectionLabel>
            </div>
            <ul className="space-y-2">
              {segment.hazards.map((h) => {
                const meta = SEVERITY_META[h.severity]
                return (
                  <li
                    key={h.id}
                    className="flex items-center justify-between gap-2 rounded-xl p-2.5 border"
                    style={{ background: 'var(--bg-2)', borderColor: 'var(--border)' }}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-[10px] font-bold text-white shadow-sm"
                        style={{ backgroundColor: meta.color }}
                      >
                        <AlertTriangle size={12} />
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-bold truncate" style={{ color: 'var(--text)' }}>{h.description}</div>
                        <div className="text-[9px] font-semibold uppercase tracking-wider" style={{ color: meta.color }}>
                          {meta.label} Severity
                        </div>
                      </div>
                    </div>
                    <span className="shrink-0 text-[10px] font-bold" style={{ color: 'var(--text-4)' }}>
                      {h.distance_m != null ? `${Math.round(h.distance_m)} m` : ''}
                    </span>
                  </li>
                )
              })}
=======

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
>>>>>>> Stashed changes
            </ul>
          </section>
        )}

<<<<<<< Updated upstream
        <div className="mt-4 rounded-xl px-3 py-2.5" style={{ background: 'var(--text)' }}>
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-widest" style={{ color: 'var(--orange)' }}>
            <Flag size={11} /> Recommended action
          </div>
          <p className="mt-1 text-xs leading-relaxed" style={{ color: 'rgba(255,255,255,0.85)' }}>{segment.recommendation}</p>
        </div>

        <button
          onClick={() => onReportHazard(segment)}
          className="mt-3 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-semibold transition-colors"
          style={{ border: '1px solid var(--border)', color: 'var(--text-2)', background: 'var(--surface)' }}
        >
          <AlertTriangle size={13} className="text-orange-500" />
          Report a hazard on this segment
        </button>
      </div>
    </aside>
=======
        <div className="flex gap-2">
          {onBack && <Button variant="quiet" onClick={onBack}><ArrowLeft size={16} /> All stretches</Button>}
          <Button variant="outline" className="flex-1" onClick={() => onReportHazard(segment)}>Report a hazard here</Button>
        </div>
      </div>
    </SidePanel>
>>>>>>> Stashed changes
  )
}
