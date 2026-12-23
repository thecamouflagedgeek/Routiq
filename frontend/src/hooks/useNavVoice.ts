import { useCallback, useEffect, useRef, useState } from 'react'
import { duePrompt, type NavProgress } from '../lib/navigation'
import { prepareDirection, sayDirection } from '../services/audio/directions'
import { initVoices } from '../services/speech'

const KEY = 'routiq.navVoice'

export const navVoiceSupported = typeof window !== 'undefined' && 'Audio' in window

function readEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off'
  } catch {
    return true
  }
}

/** How long to let Sleep Drive or the assistant finish before speaking over them. */
const WAIT_MS = { urgent: 2500, normal: 5000 }
/** By now the vehicle is at the danger spot, so the warning is too late. */
const DANGER_STALE_MS = 12000

export function useNavVoice({
  routeKey,
  progress,
  active,
  arrived,
  busy,
  fallbackSpeed,
  language,
  onSpeak,
}: {
  /** Changes with the route, so its prompts are spoken afresh. */
  routeKey: unknown
  progress: NavProgress | null
  active: boolean
  arrived: boolean
  /** Another Routiq voice is talking. */
  busy: boolean
  fallbackSpeed: number
  /** Directions are written in English and spoken in this. */
  language: string
  /** Told roughly how long each prompt lasts, so the microphone can ignore it. */
  onSpeak: (durationMs: number) => void
}) {
  const [enabled, setEnabled] = useState(readEnabled)
  const said = useRef(new Set<string>())
  const talking = useRef(false)
  const stop = useRef(() => {})
  const hush = useCallback(() => {
    stop.current()
    stop.current = () => {}
    talking.current = false
  }, [])
  const waiting = useRef<{ key: string; text: string; urgent: boolean; since: number } | null>(null)
  /** A danger ahead. It waits for a turn, and is not lost to one. */
  const danger = useRef<{ text: string; language: string; since: number } | null>(null)
  const latest = useRef({ busy, enabled, active, language, onSpeak })
  useEffect(() => { latest.current = { busy, enabled, active, language, onSpeak } })

  useEffect(() => { initVoices() }, [])
  useEffect(() => {
    said.current.clear()
    waiting.current = null
    danger.current = null
  }, [routeKey])

  const flush = useCallback(() => {
    const prompt = waiting.current
    const { busy: taken, enabled: on, active: driving, onSpeak: notify } = latest.current
    if (!on || !driving) return
    if (!prompt) {
      const warning = danger.current
      if (!warning || talking.current) return
      const since = performance.now() - warning.since
      if (taken && since < WAIT_MS.urgent) return
      danger.current = null
      if (since > DANGER_STALE_MS) return
      talking.current = true
      stop.current = sayDirection(warning.text, {
        language: warning.language,
        onStart: () => notify(1200 + warning.text.length * 75),
        onEnd: () => {
          talking.current = false
          notify(400)
        },
      })
      return
    }
    const waited = performance.now() - prompt.since
    if (talking.current && !prompt.urgent) return
    if (taken && waited < (prompt.urgent ? WAIT_MS.urgent : WAIT_MS.normal)) return
    waiting.current = null
    // A distance that waited this long is wrong by now; the final prompt still comes.
    if (!prompt.urgent && waited >= WAIT_MS.normal) return
    hush()
    talking.current = true
    stop.current = sayDirection(prompt.text, {
      language: latest.current.language,
      onStart: () => notify(1200 + prompt.text.length * 75),
      onEnd: () => {
        talking.current = false
        notify(400)
      },
    })
  }, [hush])

  useEffect(() => {
    if (!active) {
      waiting.current = null
      danger.current = null
      hush()
      return
    }
    const timer = window.setInterval(flush, 250)
    return () => window.clearInterval(timer)
  }, [active, flush, hush])

  // Have the next turn's words ready before it is reached.
  const upcoming = active && enabled ? progress?.next?.instruction : undefined
  useEffect(() => {
    if (upcoming) prepareDirection(`${upcoming.replace(/\.$/, '')}.`, language).catch(() => {})
  }, [upcoming, language])

  const say = useCallback((key: string, text: string, urgent = true) => {
    waiting.current = { key, text, urgent, since: performance.now() }
    flush()
  }, [flush])

  /** Warn of a danger ahead, after a turn that is being announced. */
  const warn = useCallback((text: string, language = 'en-IN') => {
    if (!latest.current.enabled || !latest.current.active) return
    danger.current = { text, language, since: performance.now() }
    flush()
  }, [flush])

  useEffect(() => {
    if (!active || !progress) return
    const prompt = duePrompt(progress, said.current, fallbackSpeed)
    if (!prompt) return
    // Remember it even when muted, so unmuting does not replay old turns.
    said.current.add(prompt.key)
    if (enabled) say(prompt.key, prompt.text, prompt.urgent)
  }, [active, progress, fallbackSpeed, enabled, say])

  // Sleep Drive is shut down at the same moment; let it finish stopping first.
  useEffect(() => {
    if (!arrived) return
    const timer = window.setTimeout(() => {
      if (latest.current.enabled) stop.current = sayDirection('You have arrived.', { language: latest.current.language })
    }, 600)
    return () => window.clearTimeout(timer)
  }, [arrived])

  const toggle = useCallback(() => {
    const on = !latest.current.enabled
    setEnabled(on)
    if (!on) {
      waiting.current = null
      danger.current = null
      hush()
    }
    try {
      localStorage.setItem(KEY, on ? 'on' : 'off')
    } catch {
      /* storage unavailable: the choice lasts until reload */
    }
  }, [hush])

  return { enabled, supported: navVoiceSupported, toggle, warn }
}
