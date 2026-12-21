import { useCallback, useEffect, useRef, useState } from 'react'
import { duePrompt, type NavProgress } from '../lib/navigation'
import { initVoices, speak, stopSpeaking } from '../services/speech'

const KEY = 'routiq.navVoice'

export const navVoiceSupported = typeof window !== 'undefined' && 'speechSynthesis' in window

function readEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off'
  } catch {
    return true
  }
}

/** How long to let Sleep Drive or the assistant finish before speaking over them. */
const WAIT_MS = { urgent: 2500, normal: 5000 }

export function useNavVoice({
  routeKey,
  progress,
  active,
  arrived,
  busy,
  fallbackSpeed,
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
  /** Told roughly how long each prompt lasts, so the microphone can ignore it. */
  onSpeak: (durationMs: number) => void
}) {
  const [enabled, setEnabled] = useState(readEnabled)
  const said = useRef(new Set<string>())
  const talking = useRef(false)
  const waiting = useRef<{ key: string; text: string; urgent: boolean; since: number } | null>(null)
  const latest = useRef({ busy, enabled, active, onSpeak })
  useEffect(() => { latest.current = { busy, enabled, active, onSpeak } })

  useEffect(() => { initVoices() }, [])
  useEffect(() => {
    said.current.clear()
    waiting.current = null
  }, [routeKey])

  const flush = useCallback(() => {
    const prompt = waiting.current
    const { busy: taken, enabled: on, active: driving, onSpeak: notify } = latest.current
    if (!prompt || !on || !driving) return
    const waited = performance.now() - prompt.since
    if (talking.current && !prompt.urgent) return
    if (taken && waited < (prompt.urgent ? WAIT_MS.urgent : WAIT_MS.normal)) return
    waiting.current = null
    // A distance that waited this long is wrong by now; the final prompt still comes.
    if (!prompt.urgent && waited >= WAIT_MS.normal) return
    talking.current = true
    notify(1200 + prompt.text.length * 75)
    speak(prompt.text, {
      rate: 1.02,
      onEnd: () => {
        talking.current = false
        notify(400)
      },
    })
  }, [])

  useEffect(() => {
    if (!active) {
      waiting.current = null
      if (talking.current) {
        talking.current = false
        stopSpeaking()
      }
      return
    }
    const timer = window.setInterval(flush, 250)
    return () => window.clearInterval(timer)
  }, [active, flush])

  const say = useCallback((key: string, text: string, urgent = true) => {
    waiting.current = { key, text, urgent, since: performance.now() }
    flush()
  }, [flush])

  /** Something worth hearing that must not push a turn aside. */
  const announce = useCallback((text: string) => {
    if (latest.current.enabled && latest.current.active && !waiting.current) say(text, text, false)
  }, [say])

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
      if (latest.current.enabled) speak('You have arrived.', { rate: 1.02 })
    }, 600)
    return () => window.clearTimeout(timer)
  }, [arrived])

  const toggle = useCallback(() => {
    const on = !latest.current.enabled
    setEnabled(on)
    if (!on) {
      waiting.current = null
      if (talking.current) stopSpeaking()
      talking.current = false
    }
    try {
      localStorage.setItem(KEY, on ? 'on' : 'off')
    } catch {
      /* storage unavailable: the choice lasts until reload */
    }
  }, [])

  return { enabled, supported: navVoiceSupported, toggle, announce }
}
