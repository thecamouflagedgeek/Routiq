import { Car, RotateCw, ShieldCheck } from 'lucide-react'
import type { LiveTraffic } from '../hooks/useLiveTraffic'
import { clockTime, NO_TRAFFIC_COLOR, overallLevel, readingFor, TRAFFIC_META, type MapMode, type TrafficReading } from '../lib/traffic'
import type { RouteResponse, TrafficLevel } from '../types'

const MODES = [
  { id: 'safety', label: 'Safety', icon: ShieldCheck },
  { id: 'traffic', label: 'Traffic', icon: Car },
] as const

/** Chooses what the route colours mean. */
export function MapModeSwitch({ mode, onChange }: { mode: MapMode; onChange: (mode: MapMode) => void }) {
  return (
    <div role="group" aria-label="Colour the route by" className="grid grid-cols-2 gap-1 rounded-2xl p-1" style={{ background: 'var(--bg-2)' }}>
      {MODES.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          aria-pressed={mode === id}
          onClick={() => onChange(id)}
          className="flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl text-sm font-semibold"
          style={mode === id
            ? { background: 'var(--surface)', color: 'var(--text)', boxShadow: 'var(--shadow-sm)' }
            : { color: 'var(--text-3)' }}
        >
          <Icon size={17} /> {label}
        </button>
      ))}
    </div>
  )
}

/** Google gives one level for the whole route, measured against its usual time. */
const label = (level: TrafficLevel, reading: TrafficReading) =>
  reading.source === 'google' ? TRAFFIC_META[level].versusUsual : `${TRAFFIC_META[level].label} traffic`

export function TrafficSummary({ route, traffic }: { route: RouteResponse; traffic: LiveTraffic }) {
  const reading = readingFor(traffic.readings, route)
  const level = reading && overallLevel(reading)
  if (!reading) {
    return (
      <p className="max-w-[170px] text-right text-sm font-medium" style={{ color: 'var(--text-3)' }} role="status">
        {traffic.status === 'loading' ? 'Finding the quickest routes now…' : 'No live traffic for this route'}
      </p>
    )
  }
  return (
    <div className="flex flex-col items-end gap-1.5 text-right">
      {level && (
        <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold" style={{ background: `${TRAFFIC_META[level].color}24`, color: TRAFFIC_META[level].ink }}>
          <span className="h-2 w-2 rounded-full" style={{ background: TRAFFIC_META[level].color }} />
          {label(level, reading)}
        </span>
      )}
      {reading.usual_min && <p className="text-sm tabular-nums" style={{ color: 'var(--text-3)' }}>Usually {reading.usual_min[0]}–{reading.usual_min[1]} min</p>}
    </div>
  )
}

/** Where the time on screen comes from. */
export function TimeSource({ route, traffic, mode, choice }: { route: RouteResponse; traffic: LiveTraffic; mode: MapMode; choice: boolean }) {
  const reading = readingFor(traffic.readings, route)
  const text = reading
    ? `Live time from ${reading.source === 'google' ? 'Google Maps' : 'TomTom'}, ${clockTime(reading.checkedAt)}.`
    : mode === 'traffic' && traffic.status === 'failed'
      ? 'Live traffic is unavailable. This time is an estimate.'
      : 'This time is an estimate, not live traffic.'
  return (
    <div className="flex items-center justify-between gap-3 text-xs" style={{ color: 'var(--text-3)' }}>
      <p>{text}{choice ? ' Tap a time on the map to switch routes.' : ''}</p>
      {mode === 'traffic' && traffic.status !== 'loading' && (
        <button type="button" onClick={traffic.refresh} className="-my-2 flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 font-semibold" style={{ color: 'var(--accent-ink)' }}>
          <RotateCw size={13} /> {traffic.status === 'failed' ? 'Try again' : 'Refresh'}
        </button>
      )}
    </div>
  )
}

/** The route as a strip, coloured by traffic. */
export function TrafficRibbon({ reading, progress }: { reading: TrafficReading | null; progress?: number }) {
  const pieces = reading?.pieces.length ? reading.pieces.map(p => ({ km: p.distance_km, color: TRAFFIC_META[p.level].color })) : [{ km: 1, color: NO_TRAFFIC_COLOR }]
  return (
    <div className="relative py-3" aria-hidden>
      <div className="flex overflow-hidden rounded-full">
        {pieces.map((p, i) => <span key={i} className="h-2.5" style={{ flexGrow: Math.max(p.km, 0.02), flexBasis: 0, background: p.color }} />)}
      </div>
      {progress != null && (
        <span
          className="absolute top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white bg-[var(--blue)] transition-[left] duration-300 ease-linear"
          style={{ left: `${Math.min(100, Math.max(0, progress * 100))}%`, boxShadow: 'var(--shadow-md)' }}
        />
      )}
    </div>
  )
}

export function TrafficLegend({ reading, className = '' }: { reading: TrafficReading | null; className?: string }) {
  const levels = Object.keys(TRAFFIC_META) as TrafficLevel[]
  const items = reading?.pieces.length
    ? levels.map(level => ({ color: TRAFFIC_META[level].color, text: reading.source === 'google' ? { light: 'Lighter', moderate: 'About usual', heavy: 'Heavier' }[level] : TRAFFIC_META[level].label }))
    : [{ color: NO_TRAFFIC_COLOR, text: 'No live reading' }]
  return (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs font-medium ${className}`}>
      <p className="font-semibold">{reading?.source === 'google' ? 'Traffic vs usual' : 'Traffic'}</p>
      <ul aria-label="Traffic colours" className="flex flex-wrap gap-x-3 gap-y-1.5">
        {items.map(({ color, text }) => (
          <li key={text} className="flex items-center gap-1.5" style={{ color: 'var(--text-2)' }}>
            <span className="h-2 w-4 rounded-full" style={{ background: color }} />
            {text}
          </li>
        ))}
      </ul>
    </div>
  )
}
