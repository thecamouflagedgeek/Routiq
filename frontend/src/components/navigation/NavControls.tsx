import { useEffect, useRef } from 'react'
import { LocateFixed, Route, Search, Volume2, VolumeX } from 'lucide-react'
import type { Map as MapLibreMap } from 'maplibre-gl'
import type { CameraMode, Orientation } from '../map/mapTypes'

/** The needle follows the map directly, so it turns with every frame. */
function Compass({ map, orientation, onClick }: { map: MapLibreMap | null; orientation: Orientation; onClick: () => void }) {
  const needle = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!map) return
    const turn = () => {
      if (needle.current) needle.current.style.transform = `rotate(${-map.getBearing()}deg)`
    }
    turn()
    map.on('rotate', turn)
    return () => { map.off('rotate', turn) }
  }, [map])
  const label = orientation === 'heading' ? 'Compass. Switch to north up' : 'Compass. Switch to driving direction up'
  return (
    <button type="button" className="nav-btn" aria-label={label} title={label} onClick={onClick}>
      <span ref={needle} className="flex flex-col items-center leading-none" style={{ transformOrigin: '50% 50%' }}>
        <svg width="12" height="13" viewBox="0 0 12 13" aria-hidden><path d="M6 0 11 12 6 9.8 1 12Z" fill="#ef4444" /></svg>
        <span aria-hidden className="text-[15px] font-bold">N</span>
      </span>
    </button>
  )
}

export function NavControls({
  map,
  camera,
  orientation,
  voice,
  onCompass,
  onSearch,
  onOverview,
}: {
  map: MapLibreMap | null
  camera: CameraMode
  orientation: Orientation
  voice: { supported: boolean; enabled: boolean; toggle: () => void }
  onCompass: () => void
  onSearch: () => void
  onOverview: () => void
}) {
  const voiceLabel = voice.enabled ? 'Mute voice directions' : 'Turn on voice directions'
  const overview = camera === 'overview'
  return (
    <>
      <Compass map={map} orientation={orientation} onClick={onCompass} />
      <button type="button" className="nav-btn" aria-label="Search for a place" title="Search for a place" onClick={onSearch}><Search size={22} /></button>
      {voice.supported && (
        <button
          type="button"
          className="nav-btn"
          aria-label={voiceLabel}
          title={voiceLabel}
          onClick={voice.toggle}
          style={voice.enabled ? undefined : { color: 'var(--ink-critical)' }}
        >
          {voice.enabled ? <Volume2 size={22} /> : <VolumeX size={22} />}
        </button>
      )}
      <button
        type="button"
        className="nav-btn"
        aria-pressed={overview}
        aria-label={overview ? 'Return to driving view' : 'Show the whole route'}
        title={overview ? 'Return to driving view' : 'Show the whole route'}
        onClick={onOverview}
      >
        <Route size={22} />
      </button>
    </>
  )
}

/** Only moves the camera. The vehicle marker is drawn by the map and is not affected. */
export function RecenterButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="sheet-up flex min-h-[50px] cursor-pointer items-center gap-2 rounded-full border px-5 text-[15px] font-semibold active:scale-[0.97]"
      style={{ background: 'var(--surface)', color: 'var(--accent-ink)', borderColor: 'var(--border)', boxShadow: 'var(--shadow-lg)' }}
    >
      <LocateFixed size={20} /> Re-centre
    </button>
  )
}
