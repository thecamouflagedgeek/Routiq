import { useCallback, useState } from 'react'
import type { Hospital } from '../../types'
import { MapMarker, MapPopup } from './MapMarker'

/** Start or destination: a dot on the place with its name beside it. */
export function PlacePin({ lat, lon, name, kind }: { lat: number; lon: number; name: string; kind: 'start' | 'stop' | 'end' }) {
  const above = kind !== 'start'
  return (
    <MapMarker lat={lat} lon={lon} z={kind === 'end' ? 4 : 3}>
      <div className="pointer-events-none relative h-5 w-5">
        <span
          className="absolute inset-0 rounded-full border-4 border-white shadow-[0_1px_5px_rgba(15,23,42,.45)]"
          style={{ background: kind === 'end' ? '#2563eb' : kind === 'stop' ? '#b45309' : '#475569' }}
        />
        <span
          className={`absolute left-1/2 max-w-[170px] -translate-x-1/2 truncate rounded-[9px] bg-white px-2.5 py-1 text-xs font-semibold text-slate-900 shadow-[0_1px_5px_rgba(15,23,42,.3)] ${above ? 'bottom-[26px]' : 'top-[26px]'}`}
          style={{ width: 'max-content' }}
        >
          {name}
        </span>
      </div>
    </MapMarker>
  )
}

export function HospitalMarker({ hospital }: { hospital: Hospital }) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  return (
    <>
      <MapMarker lat={hospital.lat} lon={hospital.lon} z={2}>
        <button
          type="button"
          aria-label={`Hospital: ${hospital.name}`}
          onClick={event => {
            event.stopPropagation()
            setOpen(true)
          }}
          className="flex h-11 w-11 cursor-pointer items-center justify-center"
        >
          <span className="hospital-pin">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden><path d="M9 4h6v6h6v4h-6v6H9v-6H3v-4h6z" /></svg>
          </span>
        </button>
      </MapMarker>
      {open && (
        <MapPopup lat={hospital.lat} lon={hospital.lon} onClose={close}>
          <p className="text-sm font-semibold">{hospital.name}</p>
          <p className="mt-1 text-xs" style={{ color: 'var(--text-3)' }}>
            {hospital.eta_min != null ? `${hospital.eta_min} min, ${hospital.distance_km} km` : 'Driving time unavailable'}
          </p>
        </MapPopup>
      )}
    </>
  )
}

export function UserDot({ lat, lon }: { lat: number; lon: number }) {
  return (
    <MapMarker lat={lat} lon={lon} z={5}>
      <div role="img" aria-label="Your location" className="flex h-6 w-6 items-center justify-center rounded-full border border-blue-500/60 bg-blue-500/25">
        <span className="h-3 w-3 rounded-full border-2 border-white bg-blue-500 shadow" />
      </div>
    </MapMarker>
  )
}
