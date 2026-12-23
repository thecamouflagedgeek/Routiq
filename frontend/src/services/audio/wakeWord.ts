/**
 * Listens for "Hey Routiq" with the browser's own speech recognition.
 *
 * What it cannot do, because browsers do not allow it: listen while the screen
 * is locked, while another app or tab is in front, or before the microphone
 * was allowed. In most browsers the sound is turned into text by the browser's
 * maker; where recognition on the device itself is offered, that is used.
 */
import { afterWakePhrase } from '../../lib/wakePhrase'
import { voiceDiag } from './diagnostics'

export type WakeState = 'off' | 'listening' | 'heard' | 'blocked' | 'failed'

interface Recognition {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  processLocally?: boolean
  onstart: (() => void) | null
  onend: (() => void) | null
  onerror: ((event: { error: string }) => void) | null
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  start: () => void
  abort: () => void
}
type RecognitionClass = { new (): Recognition; available?: (options: { langs: string[]; processLocally: boolean }) => Promise<string> }

function recognitionClass(): RecognitionClass | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

export const wakeWordSupported = () => recognitionClass() !== null

/** After the phrase, wait this long for the rest of the sentence. */
const REST_MS = 1300
/** The name alone was finished: a driver who pauses after it may still go on. */
const PAUSE_MS = 700
const MAX_FAILURES = 5

/** Returns a function that stops listening and releases the microphone. */
export function listenForWakePhrase(onWake: (command: string) => void, onState: (state: WakeState) => void, language = 'en-IN'): () => void {
  const Recognizer = recognitionClass()
  if (!Recognizer) {
    onState('failed')
    return () => {}
  }
  const rec = new Recognizer()
  const lang = language && language !== 'auto' ? language : 'en-IN'
  rec.lang = lang
  rec.continuous = true
  rec.interimResults = true
  voiceDiag('wake:start', { lang, variants: 1 })
  // The name is often in a second guess when the first one is another word.
  rec.maxAlternatives = 5
  let stopped = false
  let restart = 0
  let wake = 0
  let startedAt = 0
  let failures = 0
  let command: string | null = null

  const stop = () => {
    if (stopped) return
    stopped = true
    voiceDiag('wake:stop', {})
    window.clearTimeout(restart)
    window.clearTimeout(wake)
    rec.onend = rec.onerror = rec.onresult = rec.onstart = null
    try {
      rec.abort()
    } catch {
      /* it was not running */
    }
  }
  const giveUp = (state: WakeState) => {
    voiceDiag('wake:failed', { state })
    stop()
    onState(state)
  }
  const begin = () => {
    if (stopped) return
    startedAt = Date.now()
    try {
      rec.start()
    } catch {
      /* already running */
    }
  }
  const fire = () => {
    const said = command ?? ''
    voiceDiag('wake:matched', { hasCommand: said.trim().length > 0, chars: said.length })
    stop()
    onWake(said)
  }

  rec.onstart = () => {
    voiceDiag('wake:listening', { lang })
    onState('listening')
  }
  rec.onresult = event => {
    failures = 0
    const results = event.results
    if (!results || results.length === 0) return
    // The wake phrase may be in an earlier result and the command in a later
    // one, or in a second alternative. Check the whole tail of the session.
    let rest: string | null = null
    let final = false
    for (let i = results.length - 1; i >= 0 && rest === null; i--) {
      const result = results[i]
      if (!result) continue
      for (let a = 0; a < result.length && rest === null; a++) {
        let combined = result[a]?.transcript ?? ''
        for (let j = i + 1; j < results.length; j++) {
          combined += ' ' + (results[j]?.[0]?.transcript ?? '')
        }
        const found = afterWakePhrase(combined)
        if (found !== null) {
          rest = found
          final = true
          for (let j = i; j < results.length; j++) {
            if (!results[j]?.isFinal) final = false
          }
        }
      }
    }
    if (rest === null) return
    voiceDiag('wake:heard', { chars: rest.length, final })
    if (command === null) onState('heard')
    if (command !== rest) {
      command = rest
      window.clearTimeout(wake)
      wake = window.setTimeout(fire, REST_MS)
    }
    if (final && rest) fire()
    else if (final) {
      window.clearTimeout(wake)
      wake = window.setTimeout(fire, PAUSE_MS)
    }
  }
  rec.onerror = event => {
    voiceDiag('wake:error', { error: event.error })
    if (event.error === 'not-allowed' || event.error === 'service-not-allowed') giveUp('blocked')
    else if (event.error !== 'no-speech' && event.error !== 'aborted') failures += 1
  }
  // Browsers end a session every minute or so; carry on, slower when it keeps failing.
  rec.onend = () => {
    if (command !== null) return fire()
    if (Date.now() - startedAt < 1000) failures += 1
    if (failures >= MAX_FAILURES) return giveUp('failed')
    restart = window.setTimeout(begin, 250 * 2 ** failures)
  }

  void (async () => {
    try {
      if (await Recognizer.available?.({ langs: [language], processLocally: true }) === 'available') rec.processLocally = true
    } catch {
      /* this browser cannot tell: use its normal recognition */
    }
    begin()
  })()
  return stop
}
