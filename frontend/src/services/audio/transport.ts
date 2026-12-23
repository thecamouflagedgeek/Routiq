/**
 * AudioTransport abstraction.
 *
 * Sleep Drive must not care WHERE audio comes from. In the web prototype the
 * transport is the browser microphone + speakers; in a production vehicle it
 * would be the car's Bluetooth audio pipeline (phone audio routed through the
 * head unit). The rest of the Sleep Drive system talks only to this interface,
 * so swapping transports later is a one-line change at the composition root.
 *
 *     AudioTransport
 *         ├── BrowserAudioTransport   (web prototype — this file)
 *         └── CarBluetoothTransport   (future native/automotive adapter)
 */
import { sharesVoice } from './directions'
import {
  DemoMusic,
  createRecognition,
  hasSpeechRecognition,
  initVoices,
  playAlertSound,
} from '../speech'
import { SarvamVadCapture, type CapturePhase } from './sarvamCapture'
import { voiceDiag } from './diagnostics'

export interface AudioStatus {
  /** transport can operate in this environment */
  supported: boolean
  /** microphone is capturing right now */
  listening: boolean
  /** TTS is currently speaking */
  speaking: boolean
  /** mic permission explicitly blocked */
  micBlocked: boolean
  /** which speech recognizer is feeding the driver's voice in */
  sttSource: 'browser' | 'sarvam' | 'none'
  /** last error message, if any */
  lastError: string | null
  /** VAD capture phase (Sarvam backend); undefined for browser ASR */
  capturePhase?: CapturePhase
}

export interface SpeechEvent {
  kind: 'start' | 'speechstart' | 'result' | 'end' | 'error'
  finalText?: string
  interimText?: string
  /** ASR confidence (0..1) when the browser provides it */
  confidence?: number
  error?: string
}

export interface AudioTransport {
  readonly name: string
  readonly supported: boolean
  /** begin a session: warm up voices + mic standby. NEVER starts music. */
  start(): void
  /** tear everything down (stops any consented music too) */
  stop(): void
  /** begin listening for a spoken response. `revive` also reopens a microphone
   *  that was closed for a turn in which nothing was then spoken. */
  ask(revive?: boolean): void
  setLanguage(language: string): void
  stopListening(): void
  speak(text: string, opts?: { rate?: number; onEnd?: () => void; lang?: string }): void
  /** Play pre-synthesized audio (server TTS base64) instead of browser TTS.
   *  stopSpeaking() also stops any remote audio (barge-in). onError fires if
   *  playback cannot start (autoplay block / decode error). */
  playRemoteAudio(
    base64: string,
    format: string,
    onEnd?: () => void,
    onError?: () => void,
  ): void
  stopSpeaking(): void
  /** Music is an optional INTERVENTION. It plays ONLY after explicit driver
   *  consent — never on session start, fatigue, silence, or demo start. */
  playMusic(): void
  stopMusic(): void
  /** volume of already-consented music; no-op while music is stopped */
  setMusicVolume(v: number): void
  /** critical alert sound (only for HIGH_CONCERN, never routine) */
  alert(): void
  onStatus(cb: (s: AudioStatus) => void): () => void
  onSpeech(cb: (e: SpeechEvent) => void): () => void
}

/** Map browser SpeechRecognition error codes onto Sleep Drive event types. */
export function classifyRecognitionError(code: string): 'microphone_error' | 'asr_error' | null {
  if (code === 'microphone_error' || code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture') {
    return 'microphone_error'
  }
  if (code === 'asr_error' || code === 'network' || code === 'aborted' || code === 'language-not-supported' || code === 'bad-grammar' || code === 'restart-failed') {
    return 'asr_error'
  }
  // 'no-speech' is NOT an error — the silence timer decides what it means.
  return null
}

// ---------------------------------------------------------------------------
// Browser transport
// ---------------------------------------------------------------------------

export class AudioPlaybackManager {
  private queue: Array<{
    kind: 'browser' | 'remote'
    text?: string
    base64?: string
    format?: string
    rate?: number
    lang?: string
    onEnd?: () => void
    onError?: () => void
  }> = []
  private active: {
    kind: 'browser' | 'remote'
    handle: SpeechSynthesisUtterance | HTMLAudioElement | null
    onEnd?: () => void
    onError?: () => void
  } | null = null
  private audioContext: AudioContext | null = null
  private started = false
  /** Paused while a turn direction is spoken. */
  private held = false
  private leave = () => {}

  private hold = () => {
    if (this.active?.kind !== 'remote' || !(this.active.handle instanceof HTMLAudioElement)) return
    this.held = true
    this.active.handle.pause()
  }

  private release = () => {
    if (!this.held) return
    this.held = false
    const current = this.active
    if (current?.kind !== 'remote' || !(current.handle instanceof HTMLAudioElement)) return
    current.handle.play().catch(() => { if (this.active === current && !this.held) this.finishCurrent('error') })
  }

  ensureAudioContext() {
    if (typeof window === 'undefined') return null
    const Ctor = window.AudioContext || (window as any).webkitAudioContext
    if (!Ctor) return null
    if (!this.audioContext) this.audioContext = new Ctor()
    if (this.audioContext.state === 'suspended') {
      void this.audioContext.resume().catch(() => {})
    }
    return this.audioContext
  }

  start() {
    this.started = true
    this.leave()
    this.leave = sharesVoice({ hold: this.hold, release: this.release })
    // Must be called from the user's Start gesture so later TTS playback is
    // allowed by autoplay policies.
    const ctx = this.ensureAudioContext()
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {})
    }
    initVoices()
  }

  stop() {
    this.started = false
    this.leave()
    this.held = false
    this.queue = []
    const current = this.active
    this.active = null
    if (current?.kind === 'remote' && current.handle instanceof HTMLAudioElement) {
      current.handle.pause()
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel()
    }
    if (this.audioContext && this.audioContext.state !== 'closed') {
      void this.audioContext.close().catch(() => {})
      this.audioContext = null
    }
  }

  private finishCurrent(kind: 'end' | 'error' = 'end') {
    const current = this.active
    this.active = null
    if (!current) return
    if (kind === 'error') current.onError?.()
    else current.onEnd?.()
    // A callback may have enqueued/started something (e.g. TTS fallback).
    if (this.active) return
    const next = this.queue.shift()
    if (next) this.play(next)
  }

  private play(item: {
    kind: 'browser' | 'remote'
    text?: string
    base64?: string
    format?: string
    rate?: number
    lang?: string
    onEnd?: () => void
    onError?: () => void
  }) {
    if (!this.started) {
      item.onEnd?.()
      return
    }
    this.ensureAudioContext()
    if (item.kind === 'browser') {
      if (!('speechSynthesis' in window)) {
        item.onError?.()
        return
      }
      const text = (item.text ?? '').trim()
      if (!text) {
        item.onEnd?.()
        return
      }
      const utter = new SpeechSynthesisUtterance(text)
      utter.rate = item.rate ?? 1.0
      if (item.lang) utter.lang = item.lang
      let done = false
      const finish = (kind: 'end' | 'error') => {
        if (done) return
        done = true
        if (this.active?.handle === utter) this.finishCurrent(kind)
      }
      utter.onend = () => finish('end')
      utter.onerror = () => finish('error')
      this.active = { kind: 'browser', handle: utter, onEnd: item.onEnd, onError: item.onError }
      window.speechSynthesis.cancel()
      window.speechSynthesis.speak(utter)
      return
    }
    const mime = item.format === 'mp3' ? 'audio/mpeg' : 'audio/wav'
    let audio: HTMLAudioElement
    try {
      audio = new Audio(`data:${mime};base64,${item.base64 ?? ''}`)
    } catch {
      item.onError?.()
      return
    }
    // Register active BEFORE play(): a rejection handler may fire in the same
    // microtask turn and must find the current item.
    this.active = { kind: 'remote', handle: audio, onEnd: item.onEnd, onError: item.onError }
    let done = false
    const finish = (kind: 'end' | 'error') => {
      if (done) return
      done = true
      if (this.active?.handle === audio) this.finishCurrent(kind)
    }
    audio.onended = () => finish('end')
    audio.onerror = () => finish('error')
    try {
      const p = audio.play()
      if (p && typeof p.catch === 'function') {
        // Pausing for a direction also rejects play(); that is not a failure.
        p.catch(() => { if (!this.held) finish('error') })
      }
    } catch {
      finish('error')
    }
  }

  enqueue(item: {
    kind: 'browser' | 'remote'
    text?: string
    base64?: string
    format?: string
    rate?: number
    lang?: string
    onEnd?: () => void
    onError?: () => void
  }) {
    this.queue.push(item)
    if (!this.active) this.play(this.queue.shift()!)
  }

  interrupt() {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel()
    }
    const current = this.active
    this.active = null
    if (current?.kind === 'remote' && current.handle instanceof HTMLAudioElement) {
      current.handle.onended = null
      current.handle.onerror = null
      current.handle.pause()
      current.handle.removeAttribute('src')
    } else if (current?.kind === 'browser' && current.handle && !(current.handle instanceof HTMLAudioElement)) {
      current.handle.onend = null
      current.handle.onerror = null
    }
    this.queue = []
  }
}

export function createBrowserAudioTransport(): AudioTransport {
  const music = new DemoMusic()
  const playback = new AudioPlaybackManager()
  // Sarvam understands whichever language the driver speaks. The browser's own
  // recognition knows one at a time, so it is only the backup.
  let useSarvamStt = Boolean(navigator.mediaDevices?.getUserMedia) || !hasSpeechRecognition()
  let sarvam: SarvamVadCapture | null = null
  let status: AudioStatus = {
    supported: hasSpeechRecognition() || Boolean(navigator.mediaDevices?.getUserMedia),
    listening: false,
    speaking: false,
    micBlocked: false,
    sttSource: useSarvamStt ? 'none' : 'browser',
    lastError: null,
  }
  const statusCbs = new Set<(s: AudioStatus) => void>()
  const speechCbs = new Set<(e: SpeechEvent) => void>()
  let rec: ReturnType<typeof createRecognition> | null = null
  let started = false
  let sessionSeq = 0
  let currentLang = 'en-IN'
  let sarvamFailures = 0
  /** Chrome can re-deliver the same final result when a recognizer restarts.
   *  Ignore an identical normalized final result within this window. */
  let lastFinalAt = 0
  let lastFinalNorm = ''
  const FINAL_DEDUPE_MS = 1500
  let deviceChangeHandler: (() => void) | null = null
  let micSuppressed = false
  let playbackSeq = 0
  let settlingTimer: number | null = null
  let playbackTimeout: number | null = null
  const DEFAULT_TTS_SETTLING_MS = 350
  const TTS_PLAYBACK_TIMEOUT_MS = 20000
  let settlingMs = DEFAULT_TTS_SETTLING_MS
  try {
    const configured = Number(localStorage.getItem('roadsafe.ttsSettlingMs'))
    if (Number.isFinite(configured) && configured >= 0 && configured <= 3000) {
      settlingMs = configured
    }
  } catch {
    /* use the safe default */
  }

  const clearPlaybackTimers = () => {
    if (settlingTimer != null) {
      window.clearTimeout(settlingTimer)
      settlingTimer = null
    }
    if (playbackTimeout != null) {
      window.clearTimeout(playbackTimeout)
      playbackTimeout = null
    }
  }

  const suppressCapture = () => {
    micSuppressed = true
    if (useSarvamStt) {
      sarvam?.stop()
    } else {
      rec?.stop()
    }
    setStatus({ listening: false })
  }

  const armCaptureAfterPlayback = (seq: number) => {
    if (!started || seq !== playbackSeq) return
    clearPlaybackTimers()
    voiceDiag('tts:complete', { settlingMs })
    settlingTimer = window.setTimeout(() => {
      settlingTimer = null
      if (!started || seq !== playbackSeq) return
      voiceDiag('tts:settling_complete', { settlingMs })
      micSuppressed = false
      if (useSarvamStt) {
        ensureSarvamCapture()
        voiceDiag('mic:reactivated', { sttSource: 'sarvam' })
      } else {
        if (!rec) ensureRecognition()
        if (rec?.isSupported) {
          setStatus({ listening: true })
          try { rec.start() } catch { /* recognizer is already settling */ }
          voiceDiag('mic:reactivated', { sttSource: 'browser' })
        }
      }
    }, settlingMs)
  }

  const setStatus = (patch: Partial<AudioStatus>) => {
    status = { ...status, ...patch }
    statusCbs.forEach((cb) => cb(status))
  }

  const emit = (e: SpeechEvent) => speechCbs.forEach((cb) => cb(e))

  const ensureSarvamCapture = () => {
    if (!useSarvamStt || !started) return
    // A previous capture can stop itself when its mic track ends. Recreate it
    // instead of holding a dead handle that ask() would never restart.
    if (sarvam && !sarvam.isRunning) {
      sarvam.stop()
      sarvam = null
    }
    if (sarvam) return
    const seq = sessionSeq
    sarvam = new SarvamVadCapture({
      onEvent: (e) => {
        if (seq !== sessionSeq || !started) return
        // Only a successful transcript clears the failure streak. Resetting
        // on every speech onset would prevent the fallback from ever firing.
        if (e.kind === 'result') sarvamFailures = 0
        if (e.kind === 'error' && e.error === 'asr_error') {
          sarvamFailures += 1
          // Sarvam is unavailable: fall back to the browser recognizer when it exists.
          if (sarvamFailures >= 2 && hasSpeechRecognition()) {
            voiceDiag('stt:fallback', { from: 'sarvam', to: 'browser' })
            fallbackToBrowserRecognition()
            return
          }
        }
        emit(e)
      },
      onStatus: (s) => {
        if (seq === sessionSeq && started) {
          setStatus({
            listening: s.listening,
            micBlocked: s.micBlocked,
            capturePhase: s.phase,
          })
          voiceDiag('mic:phase', {
            phase: s.phase ?? 'unknown',
            listening: s.listening,
            micBlocked: s.micBlocked,
          })
        }
      },
    })
    void sarvam.start().then((ok) => {
      if (seq !== sessionSeq || !started) return
      if (ok) setStatus({ sttSource: 'sarvam', listening: true })
      else setStatus({ sttSource: 'none', micBlocked: true })
    })
  }

  /** Fall back to the browser recognizer when Sarvam keeps failing. */
  const fallbackToBrowserRecognition = () => {
    if (!hasSpeechRecognition()) return
    useSarvamStt = false
    sarvam?.stop()
    sarvam = null
    ensureRecognition()
    setStatus({ sttSource: 'browser' })
    if (started && !micSuppressed && rec?.isSupported) {
      setStatus({ listening: true })
      try { rec.start() } catch { /* recognizer is already starting */ }
    }
  }

  /** Fall back to the Sarvam Saaras capture when the browser recognizer
   *  hard-fails (permission is still fine — ASR itself broke). */
  const fallbackToSarvamCapture = () => {
    if (useSarvamStt || !navigator.mediaDevices?.getUserMedia) return
    useSarvamStt = true
    sarvamFailures = 0
    rec?.dispose()
    rec = null
    ensureSarvamCapture()
  }

  const handleRecognitionError = (code: string) => {
    const kind = classifyRecognitionError(code)
    if (kind === 'microphone_error') {
      setStatus({ listening: false, micBlocked: true, lastError: code })
    } else if (kind === 'asr_error') {
      setStatus({ listening: false, lastError: code })
      // ASR broke while the mic permission is fine — keep listening via Sarvam.
      fallbackToSarvamCapture()
    } else {
      setStatus({ listening: false })
    }
    emit({ kind: 'error', error: code })
  }

  const makeRecognition = () => {
    const seq = sessionSeq
    return createRecognition({
      language: currentLang,
      onStart: () => {
        if (seq === sessionSeq && started) setStatus({ listening: true })
      },
      onEnd: () => {
        if (seq === sessionSeq && started) setStatus({ listening: false })
      },
      onSpeechStart: () => {
        if (seq === sessionSeq && started) emit({ kind: 'speechstart' })
      },
      onResult: (finalText, interimText, confidence) => {
        if (seq !== sessionSeq || !started) return
        if (finalText) {
          const norm = finalText.trim().toLowerCase().replace(/\s+/g, ' ')
          const now = performance.now()
          if (norm && norm === lastFinalNorm && now - lastFinalAt < FINAL_DEDUPE_MS) return
          lastFinalAt = now
          lastFinalNorm = norm
        }
        emit({ kind: 'result', finalText, interimText, confidence })
      },
      onError: (code) => {
        if (seq === sessionSeq && started) handleRecognitionError(code)
      },
    })
  }

  const ensureRecognition = () => {
    if (!rec) {
      rec = makeRecognition()
      return
    }
    if (rec.isSupported && currentLang && rec.lang !== currentLang) {
      rec.dispose()
      rec = makeRecognition()
    }
  }

  return {
    name: 'browser',
    get supported() {
      return hasSpeechRecognition() || Boolean(navigator.mediaDevices?.getUserMedia)
    },
    start() {
      if (started) return
      started = true
      sessionSeq += 1
      sarvamFailures = 0
      lastFinalAt = 0
      lastFinalNorm = ''
      playback.start()
      initVoices()
      // Strict turn-taking owns capture activation. Opening TTS will call
      // speak(), which suspends capture, and capture starts only after completion.
      if (typeof navigator !== 'undefined' && navigator.mediaDevices?.addEventListener && !deviceChangeHandler) {
        deviceChangeHandler = () => {
          if (!started) return
          if (!useSarvamStt && rec) {
            rec.dispose()
            rec = makeRecognition()
            try {
              rec.start()
            } catch {
              /* ignore */
            }
          }
        }
        navigator.mediaDevices.addEventListener('devicechange', deviceChangeHandler)
      }
      setStatus({ supported: true, micBlocked: false, lastError: null })
    },
    stop() {
      started = false
      sessionSeq += 1
      playbackSeq += 1
      micSuppressed = false
      clearPlaybackTimers()
      if (deviceChangeHandler && typeof navigator !== 'undefined' && navigator.mediaDevices?.removeEventListener) {
        navigator.mediaDevices.removeEventListener('devicechange', deviceChangeHandler)
        deviceChangeHandler = null
      }
      rec?.dispose()
      rec = null
      sarvam?.stop()
      sarvam = null
      playback.stop()
      music.stop()
      setStatus({ listening: false, speaking: false })
    },
    playMusic: () => music.start(),
    stopMusic: () => music.stop(),
    ask(revive = false) {
      if (!started || status.speaking) return
      if (revive && settlingTimer == null) micSuppressed = false
      if (micSuppressed) return
      if (useSarvamStt) {
        ensureSarvamCapture()
        return
      }
      if (!rec) ensureRecognition()
      if (!rec?.isSupported) return
      setStatus({ listening: true })
      try {
        rec.start()
      } catch {
        /* recognition already running */
      }
    },
    setLanguage(language) {
      const requested = language || 'en-IN'
      // The browser recognizer has one language at a time; "auto" uses English.
      const wasListening = status.listening
      currentLang = requested === 'auto' ? 'en-IN' : requested
      // Sarvam recognises whatever language is spoken, so it is told nothing.
      if (useSarvamStt) return
      if (rec) {
        ensureRecognition()
        if (wasListening && !micSuppressed && rec?.isSupported) {
          setStatus({ listening: true })
          try { rec.start() } catch { /* recognizer already running */ }
        }
      }
    },
    stopListening() {
      micSuppressed = true
      if (useSarvamStt) {
        sarvam?.stop()
        sarvam = null
        setStatus({ listening: false })
        return
      }
      // Pause, do not dispose: ask() re-arms the same recognizer. The old
      // handle disposed on stopListening and could never restart, which left
      // the mic dead after the first driver turn.
      rec?.stop()
      setStatus({ listening: false })
    },
    speak(text, opts) {
      if (!started) {
        opts?.onEnd?.()
        return
      }
      suppressCapture()
      clearPlaybackTimers()
      const seq = ++playbackSeq
      voiceDiag('tts:start', { kind: 'browser', chars: text.length })
      playback.enqueue({
        kind: 'browser',
        text,
        rate: opts?.rate,
        lang: opts?.lang,
        onEnd: () => {
          if (!started || seq !== playbackSeq) return
          clearPlaybackTimers()
          setStatus({ speaking: false })
          armCaptureAfterPlayback(seq)
          opts?.onEnd?.()
        },
        onError: () => {
          if (!started || seq !== playbackSeq) return
          clearPlaybackTimers()
          setStatus({ speaking: false })
          armCaptureAfterPlayback(seq)
          opts?.onEnd?.()
        },
      })
      setStatus({ speaking: true })
      playbackTimeout = window.setTimeout(() => {
        if (!started || seq !== playbackSeq) return
        voiceDiag('tts:timeout', { kind: 'browser' })
        playback.interrupt()
        setStatus({ speaking: false })
        armCaptureAfterPlayback(seq)
        opts?.onEnd?.()
      }, TTS_PLAYBACK_TIMEOUT_MS)
    },
    playRemoteAudio(base64, format, onEnd, onError) {
      if (!started) {
        onEnd?.()
        return
      }
      suppressCapture()
      clearPlaybackTimers()
      const seq = ++playbackSeq
      voiceDiag('tts:start', { kind: 'remote', format })
      playback.enqueue({
        kind: 'remote',
        base64,
        format,
        onEnd: () => {
          if (!started || seq !== playbackSeq) return
          clearPlaybackTimers()
          setStatus({ speaking: false })
          armCaptureAfterPlayback(seq)
          onEnd?.()
        },
        onError: () => {
          if (!started || seq !== playbackSeq) return
          clearPlaybackTimers()
          setStatus({ speaking: false })
          armCaptureAfterPlayback(seq)
          onError?.()
        },
      })
      setStatus({ speaking: true })
      playbackTimeout = window.setTimeout(() => {
        if (!started || seq !== playbackSeq) return
        voiceDiag('tts:timeout', { kind: 'remote' })
        playback.interrupt()
        setStatus({ speaking: false })
        armCaptureAfterPlayback(seq)
        onError?.()
      }, TTS_PLAYBACK_TIMEOUT_MS)
    },
    stopSpeaking() {
      playbackSeq += 1
      clearPlaybackTimers()
      playback.interrupt()
      setStatus({ speaking: false })
    },
    setMusicVolume: (v) => music.setVolume(v),
    alert: playAlertSound,
    onStatus(cb) {
      statusCbs.add(cb)
      cb(status)
      return () => statusCbs.delete(cb)
    },
    onSpeech(cb) {
      speechCbs.add(cb)
      return () => speechCbs.delete(cb)
    },
  }
}

// ---------------------------------------------------------------------------
// Future car / Bluetooth transport (architecture seam — not built yet)
// ---------------------------------------------------------------------------

export class CarBluetoothTransport implements AudioTransport {
  readonly name = 'car-bluetooth'
  readonly supported = false
  private readonly cbs = new Set<(s: AudioStatus) => void>()

  private notify(s: AudioStatus) {
    this.cbs.forEach((cb) => cb(s))
  }

  start() {
    this.notify({ supported: false, listening: false, speaking: false, micBlocked: false, sttSource: 'none', lastError: 'native Bluetooth audio adapter not yet available in the web prototype' })
  }
  stop() {}
  ask() {}
  setLanguage() {}
  stopListening() {}
  speak() {}
  playRemoteAudio() {}
  stopSpeaking() {}
  playMusic() {}
  stopMusic() {}
  setMusicVolume() {}
  alert() {}
  onStatus(cb: (s: AudioStatus) => void) {
    this.cbs.add(cb)
    this.notify({ supported: false, listening: false, speaking: false, micBlocked: false, sttSource: 'none', lastError: null })
    return () => this.cbs.delete(cb)
  }
  onSpeech() {
    return () => {}
  }
}

import { createElevenLabsTransport } from './elevenLabsTransport'
import { createLiveKitTransport } from './livekitTransport'

/**
 * Composition root: swap to the car transport here in the native build.
 *
 * The default Sleep Drive transport remains browser-safe and deterministic.
 * The LiveKit room-backed transport is available as an explicit opt-in so the
 * app can move to a persistent realtime voice session without rewriting the
 * fatigue engine or the rest of the product surface.
 */
export function createAudioTransport(kind: 'browser' | 'car' | 'livekit'): AudioTransport {
  if (kind === 'car') return new CarBluetoothTransport()
  if (kind === 'livekit') return createLiveKitTransport()
  try {
    const transport = import.meta.env.VITE_TRANSPORT
    if (transport === 'elevenlabs') return createElevenLabsTransport()
    if (transport === 'livekit') return createLiveKitTransport()
  } catch {
    /* import.meta.env unavailable — default to the browser transport */
  }
  return createBrowserAudioTransport()
}
