import { SEVERITY_META } from '../../config'
import { warningLabel } from '../../lib/warnings'
import type { Hazard } from '../../types'
import { WarningSign } from '../warnings/WarningSign'
import { MapMarker } from './MapMarker'

export function WarningMarker({ hazards, selected, onSelect }: { hazards: Hazard[]; selected: boolean; onSelect: () => void }) {
  const main = hazards[0]
  return (
    <MapMarker lat={main.lat} lon={main.lon} z={selected ? 6 : 2}>
      <button
        type="button"
        aria-label={`${warningLabel(main)}, ${SEVERITY_META[main.severity].label.toLowerCase()} severity${hazards.length > 1 ? `, ${hazards.length} records` : ''}`}
        aria-pressed={selected}
        onClick={event => {
          event.stopPropagation()
          onSelect()
        }}
        className="map-sign"
      >
        <WarningSign severity={main.severity} />
        {hazards.length > 1 && <span className="count-tile">{hazards.length}</span>}
      </button>
    </MapMarker>
  )
}
