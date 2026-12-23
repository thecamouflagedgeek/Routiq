import { useEffect, useState } from 'react'
import { AlertTriangle, Bike, ChevronUp, MicOff, Pause, Play, Siren, X } from 'lucide-react'
import { RISK_META } from '../../config'
import { formatDistance, formatMinutes } from '../../lib/geo'
import type { NavProgress } from '../../lib/navigation'
import { warningLabel } from '../../lib/warnings'
import { setPreference, usePreferences } from '../../services/preferences'
import type { RouteResponse } from '../../types'
import { clockTime, type MapMode, type TrafficReading } from '../../lib/traffic'
import { MapModeSwitch, TrafficRibbon } from '../TrafficView'
import { RiskRibbon, Switch } from '../ui'
import type { HazardAhead } from './NavBanner'

/** Arrival time, kept right even when the vehicle is standing still. */
function useArrival(remainingS: number): string {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 10000)
    return () => window.clearInterval(timer)
  }, [])
  return new Date(now + remainingS * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

export function NavPanel({
  route,
  progress,
  mode,
  onMode,
  reading,
  demo,
  voice,
  nextHazard,
  gpsNotice,
  stop,
  onExit,
  onEmergency,
  onChooseAvatar,
  onReportHazard,
}: {
  route: RouteResponse
  progress: NavProgress | null
  mode: MapMode
  onMode: (mode: MapMode) => void
  /** Live traffic for this route, when it was looked up. */
  reading: TrafficReading | null
  /** Set only for the demo drive, which can be paused. */
  demo: { paused: boolean; onToggle: () => void } | null
  /** Sleep Drive's spoken check-ins, which only run when the driver wants them. */
  voice: { on: boolean; micBlocked: boolean; onToggle: (on: boolean) => void }
  nextHazard: HazardAhead | null
  /** Shown when live GPS is lost, old or approximate during a real drive. */
  gpsNotice?: string | null
  stop: string | null
  onExit: () => void
  onEmergency: () => void
  onChooseAvatar: () => void
  onReportHazard: () => void
}) {
  const [open, setOpen] = useState(false)
  const { drivingAssistant, voiceMode } = usePreferences()
  const remainingS = progress?.remaining_s ?? route.duration_min * 60
  const remainingKm = (progress?.remaining_m ?? route.distance_km * 1000) / 1000
  const share = progress ? progress.along_m / Math.max(1, progress.along_m + progress.remaining_m) : 0
  const arrival = useArrival(remainingS)
  const segment = progress?.segment ?? null
  const round = 'flex h-14 w-14 shrink-0 cursor-pointer items-center justify-center rounded-full active:scale-95'
  const action = 'flex min-h-[52px] cursor-pointer items-center justify-center gap-2 rounded-2xl px-2 text-sm font-semibold active:scale-[0.97]'
  const quiet = { background: 'var(--quiet)', color: 'var(--on-quiet)' }

  return (
    <section
      aria-label="Journey"
      className="rounded-t-[28px] border px-4 pb-[max(14px,env(safe-area-inset-bottom))] md:rounded-[28px] md:pb-4"
      style={{ background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: 'var(--shadow-xl)' }}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-label={open ? 'Show less about this journey' : 'Show more about this journey'}
        onClick={() => setOpen(o => !o)}
        className="relative mx-auto -mb-4 flex h-11 w-24 cursor-pointer items-start justify-center pt-1.5"
        style={{ color: 'var(--text-4)' }}
      >
        <ChevronUp size={20} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      <div className="flex items-center justify-between gap-3">
        <button type="button" onClick={onExit} aria-label="End navigation" title="End navigation" className={`${round} border`} style={{ borderColor: 'var(--text-4)' }}>
          <X size={26} />
        </button>
        <div className="min-w-0 text-center">
          <p className="font-display text-[34px] font-semibold leading-none tabular-nums">{formatMinutes(Math.max(1, Math.ceil(remainingS / 60)))}</p>
          <p className="mt-1.5 truncate text-[15px] tabular-nums" style={{ color: 'var(--text-3)' }}>
            {remainingKm < 1 ? formatDistance(remainingKm * 1000) : `${remainingKm.toFixed(1)} km`} · {arrival}
          </p>
        </div>
        <button type="button" onClick={onEmergency} aria-label="Emergency help" title="Emergency help" className={`${round} bg-red-600 text-white`}>
          <Siren size={24} />
        </button>
      </div>

      <div className={mode === 'traffic' ? 'mt-1' : 'mt-2.5'}>
        {mode === 'traffic' ? <TrafficRibbon reading={reading} progress={share} /> : <RiskRibbon segments={route.segments} progress={share} />}
      </div>

      {gpsNotice && (
        <p role="status" className="mt-1.5 flex items-center gap-1.5 text-[13px]" style={{ color: 'var(--ink-moderate)' }}>
          <AlertTriangle size={14} className="shrink-0" /> {gpsNotice}
        </p>
      )}

      {demo && (
        <div className="mt-1.5 flex items-center justify-between gap-3 text-[13px]" style={{ color: 'var(--text-3)' }}>
          <span>Demo drive, sped up. Not your real position.</span>
          <button type="button" onClick={demo.onToggle} className="-my-1 flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 px-1 font-semibold" style={{ color: 'var(--accent-ink)' }}>
            {demo.paused ? <><Play size={16} /> Resume</> : <><Pause size={16} /> Pause</>}
          </button>
        </div>
      )}

      {open && (
        <div className="mt-2 space-y-3 border-t pt-3" style={{ borderColor: 'var(--border)' }}>
          <MapModeSwitch mode={mode} onChange={onMode} />
          <dl className="space-y-2 text-sm">
            {(mode === 'traffic' || reading) && <Row label="Traffic">{reading ? `Live time from ${clockTime(reading.checkedAt)}` : 'No live reading'}</Row>}
            {stop && <Row label="Next stop">{stop}</Row>}
            {segment && (
              <Row label="Safety of this road">
                <span className="font-semibold" style={{ color: RISK_META[segment.risk_level].ink }}>{segment.safety_score} / 100</span>
              </Row>
            )}
            <Row label="Next hazard">
              {nextHazard ? `${warningLabel(nextHazard.hazard)} in ${formatDistance(nextHazard.distance_m)}` : 'None known ahead'}
            </Row>
          </dl>
          <div className="border-y" style={{ borderColor: 'var(--border)' }}>
            <Switch
              label="Driving assistant"
              hint={!drivingAssistant ? 'Off. It answers only when you tap Ask Routiq.' : voiceMode === 'wake' ? 'Say “Hey Routiq” to talk.' : 'Tap Ask Routiq to talk.'}
              checked={drivingAssistant}
              onChange={on => setPreference('drivingAssistant', on)}
            />
            <Switch label="Sleep Drive check-ins" hint="Routiq talks to you now and then to notice tiredness." checked={voice.on} onChange={voice.onToggle} />
          </div>
          {voice.on && voice.micBlocked && (
            <p className="flex items-center gap-2 text-[13px]" style={{ color: 'var(--ink-moderate)' }}>
              <MicOff size={15} className="shrink-0" /> Sleep Drive can’t hear you. Allow microphone access.
            </p>
          )}
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={onReportHazard} className={action} style={quiet}><AlertTriangle size={17} /> Report hazard</button>
            <button type="button" onClick={onChooseAvatar} className={action} style={quiet}><Bike size={18} /> Driving avatar</button>
          </div>
        </div>
      )}
    </section>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt style={{ color: 'var(--text-3)' }}>{label}</dt>
      <dd className="min-w-0 truncate text-right font-medium">{children}</dd>
    </div>
  )
}
