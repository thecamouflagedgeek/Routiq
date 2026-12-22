import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { DISCLAIMER } from '../config'
import { AREA_PHOTOS } from '../lib/areaPhotos'
import { loadAvatar, saveAvatar } from '../lib/avatars'
import { wakeWordSupported } from '../services/audio/wakeWord'
import { clearHistory, useMemories } from '../services/memoryStore'
import { clearPlaceHistory } from '../services/places'
import { setPreference, usePreferences, type Preferences } from '../services/preferences'
import { AvatarPicker } from './navigation/AvatarPicker'
import { CategoryManager } from './memories/CategoryManager'
import type { MemoryFilter } from './memories/MemoriesView'
import { PlacePicker } from './PlacePicker'
import { Button, Modal, Switch } from './ui'

function readAi(): boolean {
  try {
    return localStorage.getItem('roadsafe.ai') !== 'off'
  } catch {
    return true
  }
}

type MicState = 'granted' | 'denied' | 'prompt' | 'unknown'

/** The browser's own answer about the microphone, kept up to date where it can be. */
function useMicrophone() {
  const [state, setState] = useState<MicState>('unknown')
  useEffect(() => {
    let status: PermissionStatus | null = null
    const sync = () => { if (status) setState(status.state) }
    navigator.permissions?.query({ name: 'microphone' as PermissionName })
      .then(s => {
        status = s
        sync()
        s.addEventListener('change', sync)
      })
      .catch(() => { /* this browser does not say */ })
    return () => status?.removeEventListener('change', sync)
  }, [])
  const ask = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      stream.getTracks().forEach(track => track.stop())
      setState('granted')
      return true
    } catch {
      setState('denied')
      return false
    }
  }
  return { state, ask }
}

const MIC_TEXT: Record<MicState, string> = {
  granted: 'Allowed. To take it away, use your browser’s settings for this site.',
  denied: 'Blocked. Allow the microphone for this site in your browser’s settings.',
  prompt: 'Not allowed yet.',
  unknown: 'Your browser asks when Routiq first needs it.',
}

export function SettingsSheet({ dark, onToggleDark, onOpenMemories, onClose }: {
  dark: boolean
  onToggleDark: () => void
  onOpenMemories: (filter: MemoryFilter) => void
  onClose: () => void
}) {
  const prefs = usePreferences()
  const { places, journeys, photos } = useMemories()
  const mic = useMicrophone()
  const [ai, setAi] = useState(readAi)
  const [cleared, setCleared] = useState(false)
  const [editing, setEditing] = useState<'places' | 'avatar' | 'categories' | null>(null)
  const canWake = wakeWordSupported()

  if (editing === 'places') return <PlacePicker onClose={() => setEditing(null)} />
  if (editing === 'categories') return <CategoryManager onClose={() => setEditing(null)} />
  if (editing === 'avatar') {
    return <AvatarPicker value={loadAvatar()} onClose={() => setEditing(null)} onDone={avatar => { saveAvatar(avatar); setEditing(null) }} />
  }

  const toggle = (key: { [K in keyof Preferences]: Preferences[K] extends boolean ? K : never }[keyof Preferences], label: string, hint?: string) => (
    <Switch label={label} hint={hint} checked={prefs[key]} onChange={on => setPreference(key, on)} />
  )

  return (
    <Modal title="Settings" onClose={onClose}>
      <Group title="Voice assistant">
        <fieldset className="py-3">
          <legend className="float-left mb-2 w-full text-sm font-semibold">Voice activation</legend>
          <div className="clear-both grid grid-cols-2 gap-1 rounded-2xl p-1" style={{ background: 'var(--bg-2)' }}>
            {([['wake', 'Hey Routiq'], ['manual', 'Tap to talk']] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={prefs.voiceMode === value}
                disabled={value === 'wake' && !canWake}
                onClick={() => {
                  if (value === 'manual') setPreference('voiceMode', 'manual')
                  else void mic.ask().then(ok => { if (ok) setPreference('voiceMode', 'wake') })
                }}
                className="min-h-[44px] cursor-pointer rounded-xl text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                style={prefs.voiceMode === value ? { background: 'var(--surface)', boxShadow: 'var(--shadow-sm)' } : { color: 'var(--text-3)' }}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--text-3)' }}>
            {!canWake
              ? 'This browser cannot listen for “Hey Routiq”. Chrome, Edge and Safari can. Tap Ask Routiq to talk instead.'
              : prefs.voiceMode === 'wake'
                ? 'The microphone stays open while the map is on screen. It stops when you lock the phone or switch apps. Your browser may send the sound to its maker to turn it into text. Uses more battery.'
                : 'The microphone is off until you tap Ask Routiq.'}
          </p>
        </fieldset>
        <fieldset className="py-3">
          <legend className="float-left mb-2 w-full text-sm font-semibold">Conversation language</legend>
          <div className="clear-both grid grid-cols-2 gap-1 rounded-2xl p-1" style={{ background: 'var(--bg-2)' }}>
            {([['en-IN', 'English'], ['hi-IN', 'हिंदी']] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                lang={value}
                aria-pressed={prefs.language === value}
                onClick={() => setPreference('language', value)}
                className="min-h-[44px] cursor-pointer rounded-xl text-sm font-semibold"
                style={prefs.language === value ? { background: 'var(--surface)', boxShadow: 'var(--shadow-sm)' } : { color: 'var(--text-3)' }}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--text-3)' }}>
            {prefs.language ? 'You can also say “switch to Hindi” or “switch to English”. Sleep Drive asks you separately.' : 'Routiq asks you the first time you talk to it.'}
          </p>
        </fieldset>
        {toggle('drivingAssistant', 'Driving assistant', 'When off, Routiq does not listen during navigation unless you tap Ask Routiq.')}
        {toggle('sleepDriveAuto', 'Start Sleep Drive with every journey', 'Routiq starts talking to you during the drive to notice tiredness.')}
        <label className="block py-3">
          <span className="flex justify-between text-sm font-semibold">Voice volume <span className="tabular-nums" style={{ color: 'var(--text-3)' }}>{prefs.voiceVolume === 0 ? 'Silent' : `${Math.round(prefs.voiceVolume * 100)}%`}</span></span>
          <input type="range" min={0} max={1} step={0.05} value={prefs.voiceVolume} onChange={e => setPreference('voiceVolume', Number(e.target.value))} className="h-11 w-full cursor-pointer accent-[var(--blue)]" />
        </label>
        <div className="flex items-center justify-between gap-4 py-3">
          <div>
            <p className="text-sm font-semibold">Microphone</p>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-3)' }}>{MIC_TEXT[mic.state]}</p>
          </div>
          {mic.state !== 'granted' && mic.state !== 'denied' && <Button variant="quiet" className="shrink-0" onClick={() => void mic.ask()}>Allow</Button>}
        </div>
        <Switch
          label="AI replies in Sleep Drive"
          hint="When off, Routiq uses its built-in safety replies. Applies to the next session."
          checked={ai}
          onChange={on => {
            setAi(on)
            try {
              localStorage.setItem('roadsafe.ai', on ? 'on' : 'off')
            } catch {
              /* storage unavailable: the choice lasts until reload */
            }
          }}
        />
      </Group>

      <Group title="Saved places">
        {toggle('placeSuggestions', 'Place suggestions', 'Notices where you stop and when you are near a saved place. Uses your location while the app is open.')}
        <Row label="Manage places" value={places.length} onClick={() => onOpenMemories('places')} />
        <Row label="Home and work" onClick={() => setEditing('places')} />
        <Row label="Manage categories" onClick={() => setEditing('categories')} />
      </Group>

      <Group title="Journey memories">
        {toggle('journeySuggestions', 'Ask to save a journey', 'After you arrive.')}
        {toggle('journeyHistory', 'Keep journey history', 'Also remembers the route of journeys you skip.')}
        <Row label="Manage journeys" value={journeys.length} onClick={() => onOpenMemories('journeys')} />
        <Row label="Manage photos" value={photos.length} onClick={() => onOpenMemories('photos')} />
      </Group>

      <Group title="On the map">
        {toggle('showWarnings', 'Road warnings', 'Alerts during navigation stay on.')}
        {toggle('showPlaces', 'Saved places')}
        {toggle('showVisits', 'Visited places')}
        {toggle('showMemories', 'Journey memories and photos')}
        {toggle('showRoutes', 'Routes you have driven')}
      </Group>

      <Group title="General">
        <Switch label="Dark mode" hint="Easier on the eyes at night" checked={dark} onChange={onToggleDark} />
        <Row label="Driving avatar" onClick={() => setEditing('avatar')} />
        <div className="py-4">
          <Button
            variant="quiet"
            className="w-full"
            disabled={cleared}
            onClick={() => {
              clearPlaceHistory()
              clearHistory().then(() => setCleared(true), error => console.error('history not cleared', error))
            }}
          >
            {cleared ? 'History cleared' : 'Clear visits and history'}
          </Button>
          <p className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--text-3)' }}>Recent searches, visited places and journeys you did not save. Saved places and memories stay.</p>
        </div>
      </Group>
      <p className="pt-4 text-xs leading-relaxed" style={{ color: 'var(--text-3)' }}>Your places, journeys and photos are kept only in this browser. {DISCLAIMER}</p>
      <details className="pt-3 text-xs" style={{ color: 'var(--text-3)' }}>
        <summary className="min-h-[44px] cursor-pointer py-3 font-semibold">Photo credits</summary>
        <ul className="space-y-1.5 leading-relaxed">
          {AREA_PHOTOS.map(p => <li key={p.src}><a href={p.page} target="_blank" rel="noreferrer" className="underline">{p.title}</a> by {p.artist}, {p.license}. Resized.</li>)}
        </ul>
      </details>
    </Modal>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="pt-4">
      <h3 className="pb-1 text-base font-semibold">{title}</h3>
      <div className="divide-y divide-[var(--border)]">{children}</div>
    </section>
  )
}

function Row({ label, value, onClick }: { label: string; value?: number; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex min-h-[52px] w-full cursor-pointer items-center justify-between gap-3 text-left text-sm font-semibold">
      {label}
      <span className="flex items-center gap-1 tabular-nums" style={{ color: 'var(--text-3)' }}>{value || ''}<ChevronRight size={18} /></span>
    </button>
  )
}
