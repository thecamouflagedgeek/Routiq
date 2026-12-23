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

globalThis.window = globalThis
globalThis.localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
}

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

const { SarvamVadCapture } = await import('../src/services/audio/sarvamCapture.ts')

test('Sarvam capture normalizes language codes before sending them', () => {
  const capture = new SarvamVadCapture({ onEvent: () => {} })
  capture.setLanguage('hi')
  assert.equal(capture.getLanguageHint(), 'hi-IN')
  capture.setLanguage('en')
  assert.equal(capture.getLanguageHint(), 'en-IN')
  capture.setLanguage('auto')
  assert.equal(capture.getLanguageHint(), 'auto')
  capture.setLanguage('mr-IN')
  assert.equal(capture.getLanguageHint(), 'mr-IN')
})

// --- provider fallback: browser ASR -> Sarvam -> browser --------------------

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
    this.started = false
    FakeRecognition.instances.push(this)
  }
  start() { this.started = true; this.onstart?.() }
  stop() { this.started = false; this.onend?.() }
  abort() { this.started = false }
  emitError(error) { this.onerror?.({ error }) }
}

globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text } }
globalThis.speechSynthesis = { cancel() {}, speak() {}, getVoices: () => [], onvoiceschanged: null }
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

const { createBrowserAudioTransport } = await import('../src/services/audio/transport.ts')
const { api } = await import('../src/services/api.ts')

function audio(seconds, amplitude) {
  const data = new Float32Array(Math.floor(seconds * 16000))
  data.fill(amplitude)
  return data
}

async function waitFor(fn, label, timeout = 4000) {
  const start = performance.now()
  while (!fn()) {
    if (performance.now() - start > timeout) throw new Error(`timeout: ${label}`)
    await tick(20)
  }
}

test('browser ASR failure falls back to Sarvam, and repeated Sarvam failures fall back to browser', async () => {
  globalThis.SpeechRecognition = FakeRecognition
  FakeRecognition.instances = []
  FakeAudioContext.instances = []
  let sttCalls = 0
  const original = api.fatigueTranscribe
  api.fatigueTranscribe = async () => {
    sttCalls += 1
    return { transcript: '', source: 'error' }
  }
  const transport = createBrowserAudioTransport()
  const statuses = []
  transport.onStatus((s) => statuses.push({ ...s }))
  transport.start()
  transport.ask()
  await tick(20)
  const first = FakeRecognition.instances[0]
  assert.ok(first)

  // Browser recognizer breaks: switch to Sarvam capture without losing the mic.
  first.emitError('asr_error')
  await tick(20)
  assert.equal(statuses.at(-1)?.sttSource, 'sarvam')
  assert.ok(FakeAudioContext.instances.length > 0)
  const processor = FakeAudioContext.instances.at(-1).processors[0]
  assert.ok(processor)

  const feed = (seconds, amplitude) => {
    processor.onaudioprocess({ inputBuffer: { getChannelData: () => audio(seconds, amplitude) } })
  }
  // Two failed Sarvam transcripts trigger the fallback back to the browser.
  for (let i = 0; i < 2; i++) {
    feed(0.3, 0.002)
    await tick(60)
    feed(0.6, 0.15)
    await tick(240)
    feed(1.0, 0.002)
    await waitFor(() => sttCalls >= i + 1, `stt call ${i + 1}`)
    await tick(60)
  }
  await waitFor(() => statuses.at(-1)?.sttSource === 'browser', 'browser fallback')
  assert.ok(FakeRecognition.instances.length >= 2, 'a fresh browser recognizer is armed')
  assert.equal(statuses.at(-1)?.listening, true)
  transport.stop()
  api.fatigueTranscribe = original
})
