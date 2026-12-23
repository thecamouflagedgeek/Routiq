import { SEVERITY_META } from '../../config'
import { formatDistance } from '../../lib/geo'
import { warningAdvice, warningDetail, warningLabel, warningSource } from '../../lib/warnings'
import type { Hazard, HazardSeverity } from '../../types'
import { roadPhotoUrl } from '../../services/api'
import { MapCard } from '../memories/MapCard'
import { WarningSign } from './WarningSign'

export function SeverityChip({ severity }: { severity: HazardSeverity }) {
  const meta = SEVERITY_META[severity]
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold" style={{ borderColor: meta.color, color: meta.ink }}>
      <span aria-hidden className="flex gap-0.5">
        {(Object.keys(SEVERITY_META) as HazardSeverity[]).map((level, i, all) => (
          <span key={level} className="h-2.5 w-1 rounded-full" style={{ background: i <= all.indexOf(severity) ? meta.ink : 'var(--bg-3)' }} />
        ))}
      </span>
      {meta.label}
    </span>
  )
}

function Observations({ hazard }: { hazard: Hazard }) {
  return hazard.observations?.map((item, i) => (
    <div key={i} className="mt-2 text-sm">
      {item.description && item.description !== hazard.description &&
        <p className="whitespace-pre-wrap break-words">{item.description}</p>}
      {!!item.photos.length && <div className="mt-2 flex gap-2 overflow-x-auto">
        {item.photos.map((id, index) => <a key={id} href={roadPhotoUrl(id)} target="_blank" rel="noopener noreferrer"
          className="shrink-0" aria-label={'Open road photo ' + (index + 1)}>
          <img src={roadPhotoUrl(id)} loading="lazy" alt={warningLabel(hazard) + ' photo ' + (index + 1)}
            className="h-24 w-32 rounded-xl object-cover" />
        </a>)}
      </div>}
    </div>
  ))
}

/** Everything known about the warnings at one spot, the most serious first. */
export function WarningCard({ hazards, road, distance, onClose }: {
  hazards: Hazard[]
  road: string | null
  /** From the driver, when their position is known. */
  distance: { m: number; ahead: boolean } | null
  onClose: () => void
}) {
  const [main, ...rest] = hazards
  const detail = warningDetail(main)
  return (
    <MapCard
      lead={<WarningSign severity={main.severity} size={40} />}
      title={warningLabel(main)}
      subtitle={road}
      onClose={onClose}
    >
      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <SeverityChip severity={main.severity} />
        {distance && <span className="font-semibold tabular-nums">{distance.m < 20 ? 'Right where you are' : `${formatDistance(distance.m)} ${distance.ahead ? 'ahead' : 'from you'}`}</span>}
      </div>
      <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed">{detail ? `${detail} ` : ''}{warningAdvice(main)}</p>
      <p className="mt-2 text-xs" style={{ color: 'var(--text-3)' }}>{warningSource(main)}</p>
      <Observations hazard={main} />
      {rest.length > 0 && (
        <ul className="mt-3 space-y-1 border-t pt-2" style={{ borderColor: 'var(--border)' }} aria-label="Also here">
          {rest.map(h => (
            <li key={h.id} className="flex min-h-[40px] items-center gap-2.5 text-sm leading-snug">
              <WarningSign severity={h.severity} size={24} />
              <div className="min-w-0 flex-1 break-words">{h.source === 'user' ? warningLabel(h) : h.detail ?? warningDetail(h) ?? warningLabel(h)}
                {h.source === 'user' && <small className="block">{h.severity} · {warningSource(h)}</small>}
                {h.source === 'user' && <><p>{warningDetail(h)}</p><Observations hazard={h} /></>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </MapCard>
  )
}
