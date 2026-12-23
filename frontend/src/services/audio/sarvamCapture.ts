/**
 * SarvamVadCapture — always-on microphone via Sarvam Saaras v3 STT.
 *
 * Browser SpeechRecognition only exists in Chromium. For Firefox, Safari and
 * any environment where webkitSpeechRecognition is unavailable or dies, this
 * capture takes over: it opens the mic with getUserMedia, runs a lightweight
 * VAD (RMS energy on a ScriptProcessor tap), records only the speech segment
 * as 16-bit PCM WAV, and sends it to `POST /api/fatigue/audio/transcribe`
 * (Sarvam Saaras v3). The transcript is emitted as a normal SpeechEvent, so
 * the ConversationManager never knows whether the words came from the
 * browser recognizer or from Sarvam — same turn-taking, same barge-in filter,
 * same response-latency measurement.
 *
 * Fail-safe: if the mic permission is denied the capture reports
 * `micBlocked` and stays quiet — silence is NEVER treated as fatigue (that
 * decision belongs to the fatigue engine, and it already handles it).
 */
import { api } from '../api'
import { voiceDiag } from './diagnostics'
import { classifySttError, classifySttResponse, type SttErrorInfo } from './sttErrors.ts'
import type { SpeechEvent } from './transport'

/** Minimum RMS threshold (0..1 normalized) to start speech in a quiet cabin. */
const MIN_START_RMS = 0.015
/** Maximum adaptive RMS threshold so loud cabin noise doesn't block speech. */
const MAX_START_RMS = 0.06
/** Adaptive noise-floor multiplier for speech onset. */
const NOISE_MULTIPLIER = 2.5
/** Hysteresis ratio for continuing active speech (avoids clipping soft endings). */
const CONTINUE_RATIO = 0.65
/** sustained loudness (ms) before speech is considered started */
const SPEECH_START_MS = 200
/** pre-roll audio (ms) kept before speech onset so short words aren't clipped */
const PRE_ROLL_MS = 300
/** sustained silence (ms) before the segment is finalized. 800ms keeps a
 * one-word answer prompt (roughly 500-800ms of genuine silence) while still
 * allowing natural pauses inside longer utterances. */
const SPEECH_END_MS = 800
/** hard cap on a single segment (ms) — a long utterance is still sent */
const MAX_SEGMENT_MS = 18000
/** rolling buffer cap (ms) — larger than MAX_SEGMENT_MS + PRE_ROLL_MS */
const ROLLING_CAP_MS = 22000
/** pad (ms) preserved when trimming leading/trailing silence */
const TRIM_PAD_MS = 150
/** minimum usable utterance after trimming (30ms) — VAD onset already
 * requires ~200ms of sustained loudness, so real words never land here */
export const MIN_SEGMENT_SAMPLES = 480
/** hard ceiling for one STT request; the queue must always drain */
const STT_TIMEOUT_MS = 12000

export type CapturePhase =
  | 'idle'
  | 'listening'
  | 'speech_detected'
  | 'recording'
  | 'finalizing'
  | 'transcribing'
  | 'recovering'
  | 'error'

interface Chunk {
  at: number // samples written before this chunk
  data: Int16Array
}

export interface SarvamCaptureHandlers {
  onLevel?: (level: number) => void
  onTranscriptionError?: (info?: SttErrorInfo) => void
  onPartial?: (text: string) => void
  onFinal?: (text: string, language: string | null) => void
  onEvent: (e: SpeechEvent) => void
  onStatus?: (s: { listening: boolean; micBlocked: boolean; phase?: CapturePhase }) => void
}

export class SarvamVadCapture {
  private lifetime = new AbortController()
  private preview = 0
  private stream: MediaStream | null = null
  private ctx: AudioContext | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private processor: ScriptProcessorNode | null = null
  private running = false
  private paused = false
  private starting = false
  private micBlocked = false
  private sampleRate = 16000
  private chunks: Chunk[] = []
  private totalSamples = 0
  private segmentStart: number | null = null
  private pendingStartSample: number | null = null
  private speechActive = false
  private noiseFloor = 0.006
  private speechStartTimer: number | null = null
  private silenceTimer: number | null = null
  private segmentTimer: number | null = null
  private transcribeQueue: Promise<void> = Promise.resolve()
  private language = 'auto'
  private phase: CapturePhase = 'idle'
  private mute: GainNode | null = null
  private firstAudioLogged = false
  private lastRms = 0
  /** incremented on stop() so in-flight transcription results are ignored */
  private runToken = 0
  private deviceChangeHandler: (() => void) | null = null
  private handlers: SarvamCaptureHandlers

  constructor(handlers: SarvamCaptureHandlers) {
    this.handlers = handlers
  }

  setLanguage(lang: string) {
    const value = (lang || 'auto').trim()
    if (!value || value === 'auto') {
      this.language = 'auto'
      return
    }
    // Sarvam expects BCP-47 codes such as en-IN / hi-IN.
    const short: Record<string, string> = { en: 'en-IN', hi: 'hi-IN', ta: 'ta-IN', te: 'te-IN', kn: 'kn-IN', ml: 'ml-IN', mr: 'mr-IN', bn: 'bn-IN', gu: 'gu-IN', pa: 'pa-IN', od: 'od-IN', or: 'od-IN' }
    this.language = short[value.toLowerCase()] ?? value
  }

  get isRunning(): boolean {
    return this.running
  }

  get isPaused(): boolean {
    return this.paused
  }

  /**
   * Suspend VAD and discard any in-progress segment without closing the mic
   * stream. Used during TTS playback for strict half-duplex turn-taking so
   * resume() immediately reactivates capture with zero re-prompt overhead.
   */
  pause(): void {
    if (this.paused) return
    this.paused = true
    window.clearInterval(this.preview)
    this.preview = 0
    if (this.speechStartTimer != null) {
      window.clearTimeout(this.speechStartTimer)
      this.speechStartTimer = null
    }
    if (this.silenceTimer != null) {
      window.clearTimeout(this.silenceTimer)
      this.silenceTimer = null
    }
    if (this.segmentTimer != null) {
      window.clearTimeout(this.segmentTimer)
      this.segmentTimer = null
    }
    this.speechActive = false
    this.segmentStart = null
    this.pendingStartSample = null
    this.chunks = []
    this.totalSamples = 0
    this.handlers.onLevel?.(0)
    voiceDiag('capture:paused', { running: this.running })
    if (this.running) {
      this.setPhase('idle')
      this.handlers.onStatus?.({ listening: false, micBlocked: this.micBlocked, phase: 'idle' })
    }
  }

  /** Reactivate VAD after TTS playback + settling delay. */
  resume(): void {
    if (!this.paused) return
    this.paused = false
    this.chunks = []
    this.totalSamples = 0
    this.segmentStart = null
    this.pendingStartSample = null
    this.speechActive = false
    voiceDiag('capture:resumed', { running: this.running })
    if (this.running) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {})
      }
      this.setPhase('listening')
      this.handlers.onStatus?.({ listening: true, micBlocked: this.micBlocked, phase: 'listening' })
    }
  }

  /** Current language hint sent to Sarvam (BCP-47 or "auto"). */
  getLanguageHint(): string {
    return this.language
  }

  getPhase(): CapturePhase {
    return this.phase
  }

  private setPhase(phase: CapturePhase) {
    if (this.phase === phase) return
    const previous = this.phase
    this.phase = phase
    voiceDiag('capture:phase', { from: previous, to: phase })
    this.handlers.onStatus?.({
      listening: this.running,
      micBlocked: this.micBlocked,
      phase,
    })
  }

  /** Never let one hung STT request block the queue or the capture forever. */
  private withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error(`${label}-timeout`)), ms)
      p.then(
        (value) => {
          window.clearTimeout(timer)
          resolve(value)
        },
        (error) => {
          window.clearTimeout(timer)
          reject(error)
        },
      )
    })
  }

  /** Open the mic and start continuous VAD. Returns true when the mic is up. */
  async start(): Promise<boolean> {
    if (this.running) return true
    if (this.starting) return false
    if (this.lifetime.signal.aborted) this.lifetime = new AbortController()
    const lifetime = this.lifetime
    if (this.micBlocked) return false
    if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      this.micBlocked = true
      this.handlers.onStatus?.({ listening: false, micBlocked: true })
      return false
    }
    this.starting = true
    const token = this.runToken
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
    } catch {
      if (lifetime.signal.aborted || token !== this.runToken) return false
      this.starting = false
      this.micBlocked = true
      this.setPhase('error')
      this.handlers.onStatus?.({ listening: false, micBlocked: true })
      this.handlers.onEvent({ kind: 'error', error: 'not-allowed' })
      return false
    }
    if (lifetime.signal.aborted || token !== this.runToken) {
      stream.getTracks().forEach((track) => track.stop())
      return false
    }
    this.stream = stream
    const Ctor = window.AudioContext || (window as any).webkitAudioContext
    if (!Ctor) {
      this.starting = false
      this.teardownStream()
      this.micBlocked = true
      this.setPhase('error')
      this.handlers.onStatus?.({ listening: false, micBlocked: true })
      return false
    }
    this.ctx = new Ctor()
    // Browsers may create the AudioContext suspended until a user gesture —
    // without resuming it the ScriptProcessor never fires and the mic looks
    // dead. Resume explicitly (start() is invoked from the Start gesture).
    if (this.ctx.state === 'suspended') {
      try {
        void this.ctx.resume().catch(() => {})
      } catch {
        /* older browsers: resume may throw synchronously */
      }
    }
    // Keep the real capture rate for resampling. The WAV sent to Sarvam is
    // always 16 kHz mono; the downsampling ratio must use the context's real
    // sample rate (usually 44.1/48 kHz), not the 16 kHz target.
    this.sampleRate = this.ctx.sampleRate || 16000
    this.source = this.ctx.createMediaStreamSource(this.stream)
    this.processor = this.ctx.createScriptProcessor(4096, 1, 1)
    // The ScriptProcessor must stay alive, but it must NOT be routed to the
    // speakers: doing so played the mic back (feedback/howling) and put the
    // assistant's TTS into the mic as acoustic echo. Route through a muted
    // gain node so the graph is alive without audible/echoed playback.
    this.mute = this.ctx.createGain()
    this.mute.gain.value = 0
    this.source.connect(this.processor)
    this.processor.connect(this.mute)
    this.mute.connect(this.ctx.destination)
    this.processor.onaudioprocess = (e) => this.onAudio(e.inputBuffer.getChannelData(0))
    this.stream.getAudioTracks().forEach((track) => {
      track.onended = () => {
        if (this.running && token === this.runToken) {
          this.stop()
          this.handlers.onEvent({ kind: 'error', error: 'audio-capture' })
        }
      }
    })
    if (navigator.mediaDevices?.addEventListener && !this.deviceChangeHandler) {
      this.deviceChangeHandler = () => {
        if (!this.running) return
        const alive = this.stream?.getAudioTracks().some((t) => t.readyState === 'live') ?? false
        if (!alive) {
          this.stop()
          this.handlers.onEvent({ kind: 'error', error: 'audio-capture' })
        }
      }
      navigator.mediaDevices.addEventListener('devicechange', this.deviceChangeHandler)
    }
    this.running = true
    this.starting = false
    if (this.paused) {
      this.setPhase('idle')
      this.handlers.onStatus?.({ listening: false, micBlocked: this.micBlocked, phase: 'idle' })
    } else {
      this.setPhase('listening')
    }
    return true
  }

  private onAudio(samples: Float32Array) {
    if (!this.running || this.paused) return
    // compute RMS + downsample to 16k mono Int16
    const ratio = this.sampleRate / 16000
    const outLen = Math.max(1, Math.ceil(samples.length / Math.max(ratio, 1e-6)))
    const out = new Int16Array(outLen)
    let sum = 0
    let count = 0
    for (let oi = 0; oi < outLen; oi++) {
      const start = Math.min(samples.length - 1, Math.floor(oi * ratio))
      const end = Math.min(samples.length, Math.max(start + 1, Math.floor((oi + 1) * ratio)))
      let acc = 0
      let n = 0
      for (let j = start; j < end; j++) {
        const s = samples[j]
        acc += s
        sum += s * s
        n += 1
        count += 1
      }
      const avg = n > 0 ? acc / n : samples[start]
      out[oi] = Math.max(-32768, Math.min(32767, Math.round(avg * 32767)))
    }
    const rms = count > 0 ? Math.sqrt(sum / count) : 0
    this.handlers.onLevel?.(rms)
    this.lastRms = rms
    if (!this.firstAudioLogged) {
      this.firstAudioLogged = true
      voiceDiag('capture:first_audio', {
        samples: samples.length,
        rms: Number(rms.toFixed(5)),
        ctxState: this.ctx?.state ?? 'unknown',
        sampleRate: this.sampleRate,
      })
    }
    const startThreshold = Math.max(
      MIN_START_RMS,
      Math.min(MAX_START_RMS, this.noiseFloor * NOISE_MULTIPLIER),
    )
    const activeThreshold = startThreshold * CONTINUE_RATIO
    if (!this.speechActive && rms <= startThreshold) {
      this.noiseFloor = 0.95 * this.noiseFloor + 0.05 * Math.min(rms, 0.05)
    }
    this.pushChunk(out)

    if (rms > (this.speechActive ? activeThreshold : startThreshold)) {
      if (!this.speechActive) {
        if (this.pendingStartSample == null) {
          const preRollSamples = Math.round((PRE_ROLL_MS / 1000) * 16000)
          this.pendingStartSample = Math.max(0, this.totalSamples - out.length - preRollSamples)
        }
        if (this.speechStartTimer == null) {
          this.speechStartTimer = window.setTimeout(() => {
            this.speechStartTimer = null
            if (this.running && !this.speechActive) this.beginSpeech()
          }, SPEECH_START_MS)
        }
      } else if (this.silenceTimer != null) {
        window.clearTimeout(this.silenceTimer)
        this.silenceTimer = null
      }
    } else {
      if (this.speechStartTimer != null) {
        window.clearTimeout(this.speechStartTimer)
        this.speechStartTimer = null
      }
      if (!this.speechActive) {
        this.pendingStartSample = null
      } else if (this.silenceTimer == null) {
        // Keep a full pause window so a natural breath never cuts speech early.
        this.silenceTimer = window.setTimeout(
          () => this.endSpeech(),
          SPEECH_END_MS,
        )
      }
    }
  }

  private pushChunk(data: Int16Array) {
    this.chunks.push({ at: this.totalSamples, data })
    this.totalSamples += data.length
    const cap = (ROLLING_CAP_MS / 1000) * 16000
    while (this.totalSamples - this.chunks[0].at > cap) {
      // Evict the oldest chunk WITHOUT touching totalSamples: chunk `at`
      // positions are absolute, so totalSamples must stay the true stream
      // end. Decrementing it here made the next chunk's `at` overlap the
      // retained tail, so collect() could write past the end of its buffer
      // (RangeError: offset is out of bounds) and kill the fallback STT.
      this.chunks.shift()
    }
  }

  private beginSpeech() {
    if (this.speechActive) return
    this.speechActive = true
    this.setPhase('speech_detected')
    const earliest = this.chunks[0]?.at ?? this.totalSamples
    this.segmentStart = Math.max(earliest, this.pendingStartSample ?? this.totalSamples)
    this.pendingStartSample = null
    voiceDiag('capture:speech_onset', {
      rms: Number(this.lastRms.toFixed(5)),
      preRollMs: PRE_ROLL_MS,
    })
    this.setPhase('recording')
    const start = this.segmentStart ?? this.totalSamples
    if (this.handlers.onPartial) {
      let inFlight = false
      this.preview = window.setInterval(async () => {
        if (inFlight || this.paused || !this.running || !this.speechActive) return
        inFlight = true
        const wav = encodeWav(this.collect(start, this.totalSamples), 16000)
        try {
          const res = await api.fatigueTranscribe(wav, this.language, this.lifetime.signal)
          if (this.running && !this.paused && this.segmentStart === start && res.transcript) {
            this.handlers.onPartial?.(res.transcript)
          }
        } catch {
          /* final transcript supersedes partials */
        } finally {
          inFlight = false
        }
      }, 1900)
    }
    this.handlers.onEvent({ kind: 'speechstart' })
    this.segmentTimer = window.setTimeout(() => this.endSpeech(), MAX_SEGMENT_MS)
  }

  private endSpeech() {
    if (this.silenceTimer != null) {
      window.clearTimeout(this.silenceTimer)
      this.silenceTimer = null
    }
    if (this.segmentTimer != null) {
      window.clearTimeout(this.segmentTimer)
      this.segmentTimer = null
    }
    if (!this.speechActive) return
    window.clearInterval(this.preview)
    this.speechActive = false
    this.setPhase('finalizing')
    const start = this.segmentStart ?? this.totalSamples
    this.segmentStart = null
    const rawPcm = this.collect(start, this.totalSamples)
    // Keep a lower trim floor than the VAD onset: a soft-clipped "Yes"/"No"
    // must not be trimmed away, while the 150ms pad preserves onset/offset.
    const pcm = trimSilence(rawPcm, 16000, Math.max(0.004, this.noiseFloor * 1.25))
    if (pcm.length < MIN_SEGMENT_SAMPLES) {
      voiceDiag('capture:short_utterance_ignored', {
        samples: pcm.length,
        minSamples: MIN_SEGMENT_SAMPLES,
        rawSamples: rawPcm.length,
      })
      this.setPhase('listening')
      // Speech was announced, so say that nothing came of it.
      this.handlers.onFinal?.('', null)
      return
    }
    const durationMs = (pcm.length / 16000) * 1000
    let sum = 0
    for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i]
    const rms = Math.sqrt(sum / Math.max(1, pcm.length))
    voiceDiag('capture:recording_end', {
      durationMs: Math.round(durationMs),
      samples: pcm.length,
      bytes: pcm.length * 2,
      rms: Number(rms.toFixed(5)),
      rawSamples: rawPcm.length,
    })
    const token = this.runToken
    this.transcribeQueue = this.transcribeQueue
      .then(() => this.transcribe(pcm, token))
      .catch(() => {})
  }

  private collect(from: number, to: number): Int16Array {
    const earliest = this.chunks[0]?.at ?? to
    const safeFrom = Math.max(from, earliest)
    if (to <= safeFrom) return new Int16Array(0)
    const out = new Int16Array(to - safeFrom)
    let o = 0
    for (const c of this.chunks) {
      const cFrom = Math.max(c.at, safeFrom)
      const cTo = Math.min(c.at + c.data.length, to)
      if (cTo > cFrom) out.set(c.data.subarray(cFrom - c.at, cTo - c.at), o)
      o += Math.max(0, cTo - cFrom)
    }
    return out
  }

  private async transcribe(pcm: Int16Array, token: number) {
    if (token !== this.runToken || !this.running || this.paused) return
    this.setPhase('transcribing')
    const wav = encodeWav(pcm, 16000)
    const started = performance.now()
    voiceDiag('stt:request_start', {
      provider: 'sarvam',
      language: this.language,
      bytes: wav.size,
      durationMs: Math.round((pcm.length / 16000) * 1000),
    })
    try {
      const res = await this.withTimeout(
        api.fatigueTranscribe(wav, this.language, this.lifetime.signal),
        STT_TIMEOUT_MS,
        'transcribe',
      )
      if (token !== this.runToken || !this.running || this.paused) return
      const text = (res.transcript || '').trim()
      const elapsedMs = Math.round(performance.now() - started)
      voiceDiag('stt:response', {
        provider: res.provider ?? res.source,
        source: res.source,
        httpStatus: res.http_status ?? 200,
        errorCode: res.error_code ?? '',
        fallback: Boolean(res.fallback),
        elapsedMs,
        chars: text.length,
      })
      if (this.handlers.onFinal) {
        if (res.source === 'sarvam') {
          if (text) voiceDiag('capture:transcript_accepted', { chars: text.length, elapsedMs })
          else voiceDiag('capture:transcript_rejected', { reason: 'empty_transcript', elapsedMs })
          this.handlers.onFinal(text, res.language_code)
        } else {
          const info = classifySttResponse(res)
          voiceDiag('capture:transcript_rejected', {
            reason: info.category,
            httpStatus: info.httpStatus ?? 0,
            elapsedMs,
          })
          if (this.handlers.onTranscriptionError) {
            this.handlers.onTranscriptionError(info)
          } else {
            this.handlers.onEvent({ kind: 'error', error: 'asr_error' })
          }
        }
      } else if (text) {
        voiceDiag('capture:transcript_accepted', { chars: text.length, elapsedMs })
        this.handlers.onEvent({ kind: 'result', finalText: text })
      } else if (res.source === 'sarvam') {
        // Provider returned 200 with an empty transcript: do not count it as
        // a provider failure or trip the fallback streak.
        voiceDiag('capture:transcript_rejected', {
          reason: 'empty_transcript',
          elapsedMs,
        })
      } else {
        // Provider failure / fallback response: recover by re-arming rather
        // than wedging. The manager treats asr_error as a transient failure.
        const info = classifySttResponse(res)
        voiceDiag('capture:transcript_rejected', {
          reason: info.category,
          httpStatus: info.httpStatus ?? 0,
          elapsedMs,
        })
        this.handlers.onEvent({ kind: 'error', error: 'asr_error' })
      }
    } catch (error) {
      if (token === this.runToken && this.running && !this.paused) {
        const info = classifySttError(error)
        const elapsedMs = Math.round(performance.now() - started)
        voiceDiag('stt:response', {
          provider: 'sarvam',
          source: 'error',
          httpStatus: info.httpStatus ?? 0,
          errorCode: info.category,
          fallback: false,
          elapsedMs,
          chars: 0,
        })
        voiceDiag('capture:transcript_rejected', {
          reason: info.category,
          httpStatus: info.httpStatus ?? 0,
          elapsedMs,
        })
        if (this.handlers.onTranscriptionError) {
          this.handlers.onTranscriptionError(info)
        } else {
          this.handlers.onEvent({ kind: 'error', error: 'asr_error' })
        }
      }
    } finally {
      if (token === this.runToken && this.running && !this.paused) {
        this.setPhase(this.speechActive ? 'recording' : 'listening')
      }
    }
  }

  stop() {
    this.lifetime.abort()
    this.runToken += 1
    this.running = false
    this.paused = false
    this.starting = false
    this.setPhase('idle')
    window.clearInterval(this.preview)
    this.preview = 0
    if (this.speechStartTimer != null) {
      window.clearTimeout(this.speechStartTimer)
      this.speechStartTimer = null
    }
    if (this.silenceTimer != null) {
      window.clearTimeout(this.silenceTimer)
      this.silenceTimer = null
    }
    if (this.segmentTimer != null) {
      window.clearTimeout(this.segmentTimer)
      this.segmentTimer = null
    }
    if (this.deviceChangeHandler && navigator.mediaDevices?.removeEventListener) {
      navigator.mediaDevices.removeEventListener('devicechange', this.deviceChangeHandler)
      this.deviceChangeHandler = null
    }
    if (this.processor) {
      this.processor.onaudioprocess = null
      this.processor.disconnect()
    }
    this.mute?.disconnect()
    this.source?.disconnect()
    this.ctx?.close().catch(() => {})
    this.teardownStream()
    this.processor = null
    this.source = null
    this.ctx = null
    this.chunks = []
    this.totalSamples = 0
    this.segmentStart = null
    this.pendingStartSample = null
    this.speechActive = false
    this.handlers.onStatus?.({ listening: false, micBlocked: this.micBlocked })
  }

  private teardownStream() {
    this.stream?.getTracks().forEach((t) => t.stop())
    this.stream = null
  }
}

/** Encode 16-bit mono PCM as a WAV blob (Sarvam Saaras v3 accepts WAV). */
export function encodeWav(samples: Int16Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(buffer)
  const str = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i))
  }
  str(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  str(8, 'WAVE')
  str(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  str(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  new Int16Array(buffer, 44).set(samples)
  return new Blob([buffer], { type: 'audio/wav' })
}

/** Trim leading and trailing near-silence while keeping a short pad. */
export function trimSilence(
  samples: Int16Array,
  sampleRate: number,
  rmsThreshold: number,
): Int16Array {
  if (samples.length === 0) return samples
  const win = Math.max(160, Math.round(sampleRate * 0.02)) // 20ms windows
  const ampThresh = rmsThreshold * 32767
  let first = -1
  let last = -1
  for (let i = 0; i < samples.length; i += win) {
    const end = Math.min(samples.length, i + win)
    let sum = 0
    for (let j = i; j < end; j++) {
      const v = samples[j]
      sum += v * v
    }
    const rms = Math.sqrt(sum / (end - i))
    if (rms >= ampThresh) {
      if (first === -1) first = i
      last = end
    }
  }
  if (first === -1) return new Int16Array(0)
  const pad = Math.round((TRIM_PAD_MS / 1000) * sampleRate)
  const from = Math.max(0, first - pad)
  const to = Math.min(samples.length, last + pad)
  return samples.subarray(from, to)
}
