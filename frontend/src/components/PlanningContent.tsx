import { ArrowRight, LoaderCircle, Navigation, Play, Thermometer } from 'lucide-react'
import { RISK_META, SEVERITY_META } from '../config'
import type { LiveTraffic } from '../hooks/useLiveTraffic'
import { readingFor, routeMinutes, type MapMode } from '../lib/traffic'
import { warningDetail, warningLabel } from '../lib/warnings'
import { formatDistance, formatMinutes, type RouteHazard } from '../lib/geo'
import type { JourneyState, Place, RouteResponse, Segment } from '../types'
import { PlaceFields } from './PlaceAutocomplete'
import { SavedPlaces } from './SavedPlaces'
import { MapModeSwitch, TimeSource, TrafficLegend, TrafficRibbon, TrafficSummary } from './TrafficView'
import { Button, RiskBadge, RiskRibbon, SafetyScale, SectionLabel } from './ui'

export function PlanningContent({
  start,
  end,
  route,
  routeOptions,
  onChooseRoute,
  mode,
  onMode,
  traffic,
  choice,
  starting,
  onStartDemo,
  loading,
  routeError,
  hazards,
  locationNotice,
  journey,
  onRetry,
  onOpenPlanner,
  onStartDrive,
  onOpenBreakdown,
  onSelectSegment,
  onReportHazard,
  onSelectSavedPlace,
  onSavePlace,
  onOpenMemories,
  onSelectHazard,
}: {
  start: Place | null
  end: Place | null
  route: RouteResponse | null
  routeOptions?: RouteResponse[]
  onChooseRoute?: (route: RouteResponse) => void
  mode: MapMode
  onMode: (mode: MapMode) => void
  traffic: LiveTraffic
  /** The map offers more than one route. */
  choice: boolean
  /** Waiting for a first location before the drive starts. */
  starting: boolean
  onStartDemo: () => void
  loading: boolean
  routeError: string | null
  hazards: RouteHazard[]
  /** Live/cached/error location status; never shown as live when cached. */
  locationNotice?: string | null
  journey: { state: JourneyState; error: string | null; canResume: boolean; onResume: () => void; onDismiss: () => void } | null
  onRetry: () => void
  onOpenPlanner: (field: 'start' | 'end') => void
  onStartDrive: () => void
  onOpenBreakdown: () => void
  onSelectSegment: (segment: Segment) => void
  onReportHazard: () => void
  onSelectSavedPlace: (place: Place) => void
  onSavePlace: () => void
  onOpenMemories: () => void
  onSelectHazard: (hazard: RouteHazard) => void
}) {
  return (
    <div className="space-y-4">
      <PlaceFields start={start} end={end} onOpen={onOpenPlanner} />

      {locationNotice && (
        <p role="status" className="rounded-xl border px-3 py-2 text-sm" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)', color: 'var(--text-2)' }}>
          {locationNotice}
        </p>
      )}

      <div aria-live="polite" aria-busy={loading}>
        {loading ? (
          <div className="space-y-3" role="status" aria-label="Checking the route">
            <div className="flex justify-between"><div className="skeleton h-9 w-32" /><div className="skeleton h-9 w-20" /></div>
            <div className="skeleton h-2.5 w-full" />
            <div className="skeleton h-[52px] w-full" />
          </div>
        ) : routeError ? (
          <div role="alert" className="rounded-2xl border p-4" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
            <p className="text-sm font-medium">{routeError}</p>
            <Button variant="outline" className="mt-3 w-full" onClick={onRetry}>Try again</Button>
          </div>
        ) : route ? (
          <>
            <MapModeSwitch mode={mode} onChange={onMode} />
            <div className="mt-4 flex items-start justify-between gap-3">
              <div>
                <p className="font-display text-[32px] font-semibold leading-none tabular-nums">{formatMinutes(routeMinutes(route, traffic.readings))}</p>
                <p className="mt-1.5 flex items-center gap-2 text-sm tabular-nums" style={{ color: 'var(--text-3)' }}>
                  {route.distance_km.toFixed(1)} km
                  {route.weather?.source === 'live' && route.weather.temp_c != null && <span className="flex items-center gap-0.5"><Thermometer size={14} />{Math.round(route.weather.temp_c)}°C</span>}
                </p>
              </div>
              {mode === 'traffic' ? <TrafficSummary route={route} traffic={traffic} /> : <div className="flex flex-col items-end gap-1.5">
                <p className="leading-none">
                  <span className="font-display text-[32px] font-semibold tabular-nums" style={{ color: RISK_META[route.overall_risk].ink }}>{Math.round(route.overall_score)}</span>
                  <span className="ml-1 text-sm" style={{ color: 'var(--text-3)' }}>/ 100</span>
                </p>
                <RiskBadge level={route.overall_risk} />
              </div>}
            </div>
            {mode === 'traffic' ? (
              <>
                <TrafficRibbon reading={readingFor(traffic.readings, route)} />
                <TrafficLegend reading={readingFor(traffic.readings, route)} className="-mt-1 mb-2 lg:hidden" />
              </>
            ) : (
              <>
                <RiskRibbon segments={route.segments} onSelect={onSelectSegment} />
                <SafetyScale className="-mt-1.5 mb-2 lg:hidden" />
              </>
            )}
            <div className="mb-3"><TimeSource route={route} traffic={traffic} mode={mode} choice={choice} /></div>
            <div className={`mt-1 grid gap-2 ${mode === 'safety' ? 'grid-cols-[1fr_auto]' : ''}`}>
              <Button onClick={onStartDrive} disabled={starting} className="text-[15px]">
                {starting ? <><LoaderCircle size={17} className="animate-spin" /> Finding you…</> : <><Navigation size={17} fill="currentColor" /> Start navigation</>}
              </Button>
              {mode === 'safety' && <Button variant="quiet" onClick={onOpenBreakdown}>Breakdown</Button>}
            </div>
            <button type="button" onClick={onStartDemo} className="mt-1 flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 text-sm font-semibold" style={{ color: 'var(--accent-ink)' }}>
              <Play size={14} fill="currentColor" /> Watch a demo drive
            </button>
          </>
        ) : null}
      </div>

      {journey && <JourneyCard {...journey} />}

      {mode === 'safety' && routeOptions && routeOptions.length > 1 && (
        <section>
          <SectionLabel>Hazard impact by route</SectionLabel>
          <ul className="mt-1 space-y-1">
            {routeOptions.map((candidate, index) => {
              const routeHazards = new Map(candidate.segments.flatMap(segment =>
                segment.hazards.map(h => [h.id, h] as const)))
              const community = [...routeHazards.values()].filter(h => h.source === 'user')
              const critical = [...routeHazards.values()].filter(h => h.severity === 'critical').length
              const high = [...routeHazards.values()].filter(h => h.severity === 'high').length
              const impact = community.reduce((sum, h) => sum + (h.risk_points ?? 0), 0)
              const selected = candidate.geometry === route?.geometry
              return (
                <li key={index}>
                  <button type="button" onClick={() => onChooseRoute?.(candidate)}
                    className="-mx-2 flex min-h-[50px] w-[calc(100%+16px)] cursor-pointer flex-col items-start justify-center rounded-xl px-2 text-left hover:bg-[var(--bg-2)]"
                    aria-pressed={selected}>
                    <span className="text-sm font-semibold">{`Route ${index + 1}${selected ? ' · selected' : ''}`} · {routeHazards.size} active hazards</span>
                    <span className="text-xs" style={{ color: 'var(--text-3)' }}>
                      {critical} critical · {high} high · {community.length} community · safety {Math.round(candidate.overall_score)}/100 · {impact.toFixed(1)} estimated community impact points
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      <SavedPlaces onSelectPlace={onSelectSavedPlace} onAdd={onSavePlace} onOpenMemories={onOpenMemories} />

      {mode === 'safety' && <section>
        <div className="flex items-center justify-between">
          <SectionLabel>Hazards on this route</SectionLabel>
          <button type="button" onClick={onReportHazard} className="-mr-2 min-h-[44px] cursor-pointer px-2 text-sm font-semibold" style={{ color: 'var(--accent-ink)' }}>Report one</button>
        </div>
        {hazards.length === 0 ? (
          <p className="text-sm" style={{ color: 'var(--text-3)' }}>{route ? 'None known. Reports from drivers will show up here.' : 'Choose a route to see its hazards.'}</p>
        ) : (
          <ul className="space-y-1">
            {hazards.slice(0, 5).map(h => (
              <li key={h.id}>
                <button type="button" onClick={() => onSelectHazard(h)} className="-mx-2 flex min-h-[44px] w-[calc(100%+16px)] cursor-pointer items-center gap-3 rounded-xl px-2 text-left text-sm hover:bg-[var(--bg-2)]">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: SEVERITY_META[h.severity].color }} title={`${SEVERITY_META[h.severity].label} severity`} />
                  <span className="line-clamp-2 min-w-0 flex-1 leading-snug">{h.source === 'dataset' ? h.description : warningDetail(h) ? `${warningLabel(h)}. ${warningDetail(h)}` : warningLabel(h)}</span>
                  <span className="shrink-0 text-xs tabular-nums" style={{ color: 'var(--text-3)' }}>{h.along_m < 100 ? 'at start' : `${formatDistance(h.along_m)} in`}</span>
                </button>
              </li>
            ))}
            {hazards.length > 5 && (
              <li>
                <button type="button" onClick={onOpenBreakdown} className="flex min-h-[44px] cursor-pointer items-center gap-1 text-sm font-semibold" style={{ color: 'var(--accent-ink)' }}>
                  {hazards.length - 5} more along the way <ArrowRight size={15} />
                </button>
              </li>
            )}
          </ul>
        )}
      </section>}
    </div>
  )
}

function JourneyCard({ state, error, canResume, onResume, onDismiss }: {
  state: JourneyState
  error: string | null
  canResume: boolean
  onResume: () => void
  onDismiss: () => void
}) {
  const stop = state.temporary_destination
  return (
    <section className="rounded-2xl p-4" style={{ background: 'var(--accent-soft)' }} aria-label="Active journey">
      <p className="text-sm font-semibold">{stop ? `Stopping at ${stop.title}` : `On the way to ${state.original_destination ?? 'your destination'}`}</p>
      <p className="mt-0.5 text-sm" style={{ color: 'var(--text-3)' }}>
        {stop && state.stop_status === 'arrived' ? 'You have arrived. ' : ''}
        {stop && state.original_destination ? `Then on to ${state.original_destination}.` : 'Saved from your last Sleep Drive session.'}
      </p>
      {state.pending_permanent_change && <p className="mt-2 text-sm font-medium" style={{ color: 'var(--ink-moderate)' }}>Change destination to {state.pending_permanent_change}? Say “yes” to Routiq to confirm.</p>}
      <div className="mt-3 flex gap-2">
        {stop && state.stop_status !== 'ended' && <Button className="flex-1" onClick={onResume} disabled={!canResume}>Resume journey</Button>}
        <Button variant="outline" className="flex-1" onClick={onDismiss}>Clear</Button>
      </div>
      {stop && !canResume && <p className="mt-2 text-xs" style={{ color: 'var(--text-3)' }}>Turn on location access to resume.</p>}
      {error && <p role="alert" className="mt-2 text-sm" style={{ color: 'var(--ink-critical)' }}>{error}</p>}
    </section>
  )
}
