import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !path.extname(specifier) && context.parentURL) {
      const parentPath = fileURLToPath(context.parentURL)
      const tsPath = path.resolve(path.dirname(parentPath), `${specifier}.ts`)
      if (fs.existsSync(tsPath)) return nextResolve(pathToFileURL(tsPath).href, context)
    }
    return nextResolve(specifier, context)
  },
})

const store = new Map([['roadsafe.ttsSettlingMs', '25']])
globalThis.window = globalThis
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, v),
  removeItem: (k) => store.delete(k),
}

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

class FakeAudioNode {
  constructor() {
    this.connections = []
    this.gain = { value: 1 }
  }
  connect(dest) { this.connections.push(dest); return dest }
  disconnect() { this.connections = [] }
}

class FakeAudioContext {
  static instances = []
  constructor() {
    this.sampleRate = 16000
    this.state = 'running'
    this.destination = {}
    this.processors = []
    FakeAudioContext.instances.push(this)
  }
  createMediaStreamSource() { return new FakeAudioNode() }
  createScriptProcessor() {
    const p = new FakeAudioNode()
    p.onaudioprocess = null
    this.processors.push(p)
    return p
  }
  createGain() { return new FakeAudioNode() }
  resume() { return Promise.resolve() }
  close() { this.state = 'closed'; return Promise.resolve() }
}

class FakeRecognition {
  static instances = []
  constructor() {
    this.lang = 'en-IN'
    this.continuous = false
    this.interimResults = false
    this.maxAlternatives = 1
    this.onstart = null
    this.onend = null
    this.onerror = null
    this.onresult = null
    this.onspeechstart = null
    this.started = false
    this.startCount = 0
    this.stopCount = 0
    FakeRecognition.instances.push(this)
  }
  start() {
    this.started = true
    this.startCount += 1
    this.onstart?.()
  }
  stop() {
    this.started = false
    this.stopCount += 1
    this.onend?.()
  }
  abort() {
    this.started = false
  }
  emitResult(text, isFinal = true) {
    const entry = [{ transcript: text, confidence: 0.95 }]
    entry.isFinal = isFinal
    entry.length = 1
    this.onresult?.({ resultIndex: 0, results: [entry] })
  }
}

let lastUtterance = null
globalThis.HTMLAudioElement = class {}
globalThis.SpeechSynthesisUtterance = class {
  constructor(text) {
    this.text = text
    this.onend = null
    this.onerror = null
    lastUtterance = this
  }
}
globalThis.speechSynthesis = {
  cancel() {},
  speak(u) { lastUtterance = u },
  getVoices: () => [],
  onvoiceschanged: null,
}
globalThis.AudioContext = FakeAudioContext
const track = { readyState: 'live', onended: null, stop() { this.readyState = 'ended' } }
const stream = { getAudioTracks: () => [track], getTracks: () => [track] }
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    mediaDevices: {
      getUserMedia: async () => stream,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  },
})

const { SarvamVadCapture } = await import('../src/services/audio/sarvamCapture.ts')
const { createBrowserAudioTransport } = await import('../src/services/audio/transport.ts')
const { api } = await import('../src/services/api.ts')
const { afterWakePhrase } = await import('../src/lib/wakePhrase.ts')
const { detectSleepTrigger, isEmergencyDisclosure } = await import('../src/lib/voiceVocabulary.ts')
const {
  SttHttpError,
  classifySttError,
  classifySttResponse,
} = await import('../src/services/audio/sttErrors.ts')

function audio(seconds, amplitude) {
  const data = new Float32Array(Math.floor(seconds * 16000))
  data.fill(amplitude)
  return data
}

function feed(processor, data) {
  processor.onaudioprocess({ inputBuffer: { getChannelData: () => data } })
}

async function waitFor(fn, label, timeout = 4000) {
  const start = performance.now()
  while (!fn()) {
    if (performance.now() - start > timeout) throw new Error(`timeout: ${label}`)
    await tick(15)
  }
}

test('combined wake phrase preserves dizziness and emergency safety priority', () => {
  const dizzy = afterWakePhrase("Hey Routiq, I'm feeling dizzy right now.")
  assert.equal(dizzy, "I'm feeling dizzy right now.")
  assert.equal(detectSleepTrigger(dizzy)?.kind, 'dizzy')

  const emergency = afterWakePhrase('Hey Routiq, I have chest pain call an ambulance')
  assert.equal(emergency, 'I have chest pain call an ambulance')
  assert.equal(isEmergencyDisclosure(emergency), true)
})

test('SarvamVadCapture pauses during TTS and resumes cleanly after settling delay', async () => {
  let sttCalls = 0
  const original = api.fatigueTranscribe
  api.fatigueTranscribe = async () => {
    sttCalls += 1
    return {
      transcript: "I'm feeling dizzy right now.",
      language_code: 'en-IN',
      source: 'sarvam',
      provider: 'sarvam',
      fallback: false,
      error: '',
    }
  }
  const finals = []
  const capture = new SarvamVadCapture({
    onEvent: () => {},
    onFinal: (text) => finals.push(text),
  })
  assert.equal(await capture.start(), true)
  const processor = FakeAudioContext.instances.at(-1).processors[0]

  // Pause during greeting TTS: no audio should trigger VAD or STT.
  capture.pause()
  assert.equal(capture.isPaused, true)
  feed(processor, audio(0.6, 0.2))
  await tick(260)
  feed(processor, audio(1.0, 0.002))
  await tick(100)
  assert.equal(sttCalls, 0, 'STT must not fire while capture is paused for TTS')

  // Resume after TTS completes + settling delay: capture must remain reusable.
  capture.resume()
  assert.equal(capture.isPaused, false)
  assert.equal(capture.getPhase(), 'listening')
  feed(processor, audio(0.3, 0.002))
  await tick(40)
  feed(processor, audio(0.6, 0.15))
  await tick(260)
  feed(processor, audio(1.0, 0.002))
  await waitFor(() => finals.length === 1, 'post-greeting transcript')
  assert.equal(finals[0], "I'm feeling dizzy right now.")
  assert.equal(detectSleepTrigger(finals[0])?.kind, 'dizzy')

  capture.stop()
  api.fatigueTranscribe = original
})

test('BrowserAudioTransport keeps recognizer reusable across turns and blocks stale TTS callbacks', async () => {
  globalThis.SpeechRecognition = FakeRecognition
  FakeRecognition.instances = []
  const events = []
  // Without recorded sound only the browser's recognition is left.
  const { getUserMedia } = navigator.mediaDevices
  navigator.mediaDevices.getUserMedia = undefined
  const transport = createBrowserAudioTransport()
  transport.onSpeech((e) => events.push(e))
  transport.start()

  let firstEnded = false
  transport.speak('Hello driver.', { onEnd: () => { firstEnded = true } })
  const staleUtterance = lastUtterance
  assert.equal(firstEnded, false)

  // Interrupt with a newer turn (matching ConversationManager.speakText);
  // stale onend must be ignored.
  let secondEnded = false
  transport.stopSpeaking()
  transport.speak('I am listening.', { onEnd: () => { secondEnded = true } })
  const secondUtterance = lastUtterance
  staleUtterance.onend?.()
  await tick(10)
  assert.equal(firstEnded, false, 'stale TTS callback must not fire')
  assert.equal(secondEnded, false)

  // Finish the active utterance and wait for settling delay.
  secondUtterance.onend?.()
  assert.equal(secondEnded, true)
  await tick(60)
  assert.equal(FakeRecognition.instances.length, 1, 'single reusable recognizer across turns')
  const rec = FakeRecognition.instances[0]
  assert.equal(rec.started, true, 'microphone reactivated after settling delay')

  // Duplicate final result within dedupe window is emitted only once.
  rec.emitResult("I'm feeling dizzy")
  rec.emitResult("I'm feeling dizzy")
  const finals = events.filter((e) => e.kind === 'result' && e.finalText)
  assert.equal(finals.length, 1)

  // Turn 2: speak again and verify the same recognizer restarts after settling.
  transport.speak('Please pull over safely.', {})
  assert.equal(rec.started, false, 'mic paused during TTS')
  lastUtterance.onend?.()
  await tick(60)
  assert.equal(FakeRecognition.instances.length, 1, 'recognizer preserved across consecutive turns')
  assert.equal(rec.started, true)

  transport.stop()
  navigator.mediaDevices.getUserMedia = getUserMedia
})

test('STT error classification separates HTTP 400, 401/403, 404, 429, 500/502, timeout, and empty transcript', () => {
  assert.equal(classifySttError(new SttHttpError(400, 'invalid_request', 'API 400')).category, 'invalid_request')
  assert.equal(classifySttError(new SttHttpError(401, 'auth_error', 'API 401')).category, 'auth_error')
  assert.equal(classifySttError(new SttHttpError(403, 'auth_error', 'API 403')).category, 'auth_error')
  assert.equal(classifySttError(new SttHttpError(404, 'not_found', 'API 404')).category, 'not_found')
  assert.equal(classifySttError(new SttHttpError(429, 'rate_limited', 'API 429')).category, 'rate_limited')
  assert.equal(classifySttError(new SttHttpError(500, 'provider_error', 'API 500')).category, 'provider_error')
  assert.equal(classifySttError(new SttHttpError(502, 'provider_error', 'API 502')).category, 'provider_error')
  assert.equal(classifySttError(new Error('Request timed out')).category, 'timeout')
  assert.equal(classifySttError(new Error('Failed to fetch')).category, 'network_error')

  const authResp = classifySttResponse({
    transcript: null,
    language_code: 'en-IN',
    source: 'browser',
    provider: 'browser',
    fallback: true,
    fallback_reason: 'SARVAM_AUTH_ERROR',
    error: 'auth failed',
    error_code: 'auth_error',
    http_status: 401,
  })
  assert.equal(authResp.category, 'auth_error')
  assert.equal(authResp.httpStatus, 401)
  assert.match(authResp.userMessage, /authentication/i)

  const emptyResp = classifySttResponse({
    transcript: '',
    language_code: 'en-IN',
    source: 'sarvam',
    provider: 'sarvam',
    fallback: false,
    error: '',
  })
  assert.equal(emptyResp.category, 'empty_transcript')
})

test('failed STT reports sanitized category and recovers on subsequent utterance', async () => {
  const original = api.fatigueTranscribe
  let call = 0
  api.fatigueTranscribe = async () => {
    call += 1
    if (call === 1) {
      throw new SttHttpError(429, 'rate_limited', 'API 429: rate_limited')
    }
    return {
      transcript: 'Find hospital nearby',
      language_code: 'en-IN',
      source: 'sarvam',
      provider: 'sarvam',
      fallback: false,
      error: '',
    }
  }
  const errors = []
  const finals = []
  const capture = new SarvamVadCapture({
    onEvent: () => {},
    onTranscriptionError: (info) => errors.push(info),
    onFinal: (text) => finals.push(text),
  })
  assert.equal(await capture.start(), true)
  const processor = FakeAudioContext.instances.at(-1).processors[0]

  // Utterance 1: HTTP 429
  feed(processor, audio(0.3, 0.002))
  await tick(40)
  feed(processor, audio(0.6, 0.15))
  await tick(260)
  feed(processor, audio(1.0, 0.002))
  await waitFor(() => errors.length === 1, 'rate limit error')
  assert.equal(errors[0].category, 'rate_limited')
  assert.equal(errors[0].httpStatus, 429)
  assert.equal(capture.isRunning, true)

  // Utterance 2: succeeds without recreating capture
  feed(processor, audio(0.3, 0.002))
  await tick(40)
  feed(processor, audio(0.6, 0.15))
  await tick(260)
  feed(processor, audio(1.0, 0.002))
  await waitFor(() => finals.length === 1, 'recovery transcript')
  assert.equal(finals[0], 'Find hospital nearby')

  capture.stop()
  api.fatigueTranscribe = original
})

test('empty sarvam transcript (200 OK) recovers cleanly without triggering provider fallback', async () => {
  const original = api.fatigueTranscribe
  api.fatigueTranscribe = async () => ({
    transcript: '',
    language_code: 'en-IN',
    source: 'sarvam',
    provider: 'sarvam',
    fallback: false,
    error: '',
  })
  const events = []
  const capture = new SarvamVadCapture({ onEvent: (e) => events.push(e) })
  assert.equal(await capture.start(), true)
  const processor = FakeAudioContext.instances.at(-1).processors[0]

  feed(processor, audio(0.3, 0.002))
  await tick(40)
  feed(processor, audio(0.6, 0.15))
  await tick(260)
  feed(processor, audio(1.0, 0.002))
  await tick(1200)
  assert.equal(events.filter((e) => e.kind === 'error').length, 0, 'empty 200 OK is not a provider error')
  assert.equal(capture.isRunning, true)

  capture.stop()
  api.fatigueTranscribe = original
})
