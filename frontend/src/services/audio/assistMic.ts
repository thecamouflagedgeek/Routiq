/**
 * Ask Routiq's microphone. Sarvam turns the speech into words; when that service
 * refuses or cannot be reached, the browser's own recognition takes over for the
 * rest of the conversation, so the driver is still heard.
 */
import { createRecognition, type RecognitionHandle } from '../speech'
import { voiceDiag } from './diagnostics'
import { SarvamVadCapture, type SarvamCaptureHandlers } from './sarvamCapture'
import type { SttErrorInfo } from './sttErrors'

/** Trouble that asking again does not fix. */
const SERVICE_DOWN = new Set(['auth_error', 'not_found', 'provider_error', 'provider_fallback', 'rate_limited'])
const MAX_MISSES = 2

type Handlers = SarvamCaptureHandlers & {
  /** The browser took over; what was just said was lost and has to be repeated. */
  onSwitch: () => void
}
type Capture = Pick<SarvamVadCapture, 'start' | 'stop' | 'pause' | 'resume'>

export class AssistMic {
  private handlers: Handlers
  private capture: Capture
  private recognise: typeof createRecognition
  private browser: RecognitionHandle | null = null
  private language = 'auto'
  private paused = false
  private stopped = false
  private misses = 0

  constructor(handlers: Handlers, make: (h: SarvamCaptureHandlers) => Capture = h => new SarvamVadCapture(h), recognise = createRecognition) {
    this.handlers = handlers
    this.recognise = recognise
    this.capture = make({
      ...handlers,
      onFinal: (text, language) => {
        if (text) this.misses = 0
        handlers.onFinal?.(text, language)
      },
      onTranscriptionError: info => { if (!this.takeOver(info)) handlers.onTranscriptionError?.(info) },
    })
  }

  start() { return this.capture.start() }

  stop() {
    this.stopped = true
    this.capture.stop()
    this.browser?.dispose()
    this.browser = null
  }

  pause() {
    this.paused = true
    if (this.browser) this.browser.stop()
    else this.capture.pause()
  }

  resume() {
    this.paused = false
    if (this.browser) this.browser.start()
    else this.capture.resume()
  }

  /** Sarvam hears any language; only the browser's recognition has to be told which one. */
  setLanguage(language: string) {
    if (language === this.language) return
    this.language = language
    if (!this.browser) return
    // A recogniser keeps the language it was made with.
    this.browser.dispose()
    this.listen()
  }

  private takeOver(info?: SttErrorInfo): boolean {
    if (this.stopped || this.browser) return false
    this.misses += 1
    if (!SERVICE_DOWN.has(info?.category ?? 'provider_error') && this.misses < MAX_MISSES) return false
    if (!this.listen()) return false
    voiceDiag('stt:fallback', { from: 'sarvam', to: 'browser', reason: info?.category ?? 'unknown' })
    this.capture.stop()
    this.handlers.onSwitch()
    return true
  }

  private listen(): boolean {
    const handle = this.recognise({
      // It hears one language at a time; "auto" is English, which also catches "Hindi".
      language: this.language === 'auto' ? 'en-IN' : this.language,
      onSpeechStart: () => { if (!this.paused) this.handlers.onEvent({ kind: 'speechstart' }) },
      onResult: (final, interim) => {
        if (this.stopped || this.paused) return
        if (final.trim()) this.handlers.onFinal?.(final.trim(), null)
        else if (interim.trim()) this.handlers.onPartial?.(interim.trim())
      },
      onError: error => {
        if (this.stopped) return
        if (error === 'not-allowed' || error === 'service-not-allowed') this.handlers.onEvent({ kind: 'error', error: 'not-allowed' })
        else if (error === 'restart-failed') this.handlers.onEvent({ kind: 'error', error: 'Speech recognition stopped working. Please try again.' })
      },
    })
    if (!handle.isSupported) return false
    this.browser = handle
    if (!this.paused) handle.start()
    return true
  }
}
