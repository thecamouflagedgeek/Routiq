/**
 * Listens for "Hey Routiq" with the browser's own speech recognition.
 *
 * What it cannot do, because browsers do not allow it: listen while the screen
 * is locked, while another app or tab is in front, or before the microphone
 * was allowed. In most browsers the sound is turned into text by the browser's
 * maker; where recognition on the device itself is offered, that is used.
 */
import { afterWakePhrase } from '../../lib/wakePhrase'

export type WakeState = 'off' | 'listening' | 'heard' | 'blocked' | 'failed'

interface Recognition {
  lang: string
  continuous: boolean
  interimResults: boolean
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

const LANG = 'en-IN'
/** After the phrase, wait this long for the rest of the sentence. */
const REST_MS = 1300
const MAX_FAILURES = 5

/** Returns a function that stops listening and releases the microphone. */
export function listenForWakePhrase(onWake: (command: string) => void, onState: (state: WakeState) => void): () => void {
  const Recognizer = recognitionClass()
  if (!Recognizer) {
    onState('failed')
    return () => {}
  }
  const rec = new Recognizer()
  rec.lang = LANG
  rec.continuous = true
  rec.interimResults = true
  let stopped = false
  let restart = 0
  let wake = 0
  let startedAt = 0
  let failures = 0
  let command: string | null = null

  const stop = () => {
    if (stopped) return
    stopped = true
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
    stop()
    onWake(said)
  }

  rec.onstart = () => onState('listening')
  rec.onresult = event => {
    failures = 0
    const result = event.results[event.results.length - 1]
    const rest = afterWakePhrase(result[0].transcript)
    if (rest === null) return
    if (command === null) onState('heard')
    if (command !== rest) {
      command = rest
      window.clearTimeout(wake)
      wake = window.setTimeout(fire, REST_MS)
    }
    if (result.isFinal) fire()
  }
  rec.onerror = event => {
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
      if (await Recognizer.available?.({ langs: [LANG], processLocally: true }) === 'available') rec.processLocally = true
    } catch {
      /* this browser cannot tell: use its normal recognition */
    }
    begin()
  })()
  return stop
}
