import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = '/Users/deonraj/Desktop/VSCODE/Routiq/frontend'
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

class FakeAudioNode {
  constructor(ctx, kind) {
    this.ctx = ctx
    this.kind = kind
    this.connections = []
    this.gain = { value: 1 }
    this.disconnected = false
  }
  connect(dest) {
    this.connections.push(dest)
    if (dest && Array.isArray(dest.__inputs)) dest.__inputs.push(this)
    return dest
  }
  disconnect() {
    this.disconnected = true
    this.connections = []
  }
}

class FakeAudioContext {
  static instances = []
  constructor() {
    this.sampleRate = 16000
    this.state = 'running'
    this.destination = { __inputs: [] }
    this.nodes = []
    this.processors = []
    this.gains = []
    FakeAudioContext.instances.push(this)
  }
  createMediaStreamSource() {
    const n = new FakeAudioNode(this, 'source')
    this.nodes.push(n)
    return n
  }
  createScriptProcessor() {
    const p = new FakeAudioNode(this, 'processor')
    p.onaudioprocess = null
    this.processors.push(p)
    this.nodes.push(p)
    return p
  }
  createGain() {
    const g = new FakeAudioNode(this, 'gain')
    this.gains.push(g)
    this.nodes.push(g)
    return g
  }
  async resume() {
    this.state = 'running'
  }
  close() {
    this.state = 'closed'
    return Promise.resolve()
  }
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
const { api } = await import('../src/services/api.ts')

const tick = (ms) => new Promise((r) => setTimeout(r, ms))

function audio(seconds, amplitude) {
  const data = new Float32Array(Math.floor(seconds * 16000))
  data.fill(amplitude)
  return data
}

function feed(processor, data) {
  processor.onaudioprocess({ inputBuffer: { getChannelData: () => data } })
}

async function waitFor(fn, label, timeout = 2500) {
  const start = performance.now()
  while (!fn()) {
    if (performance.now() - start > timeout) throw new Error(`timeout: ${label}`)
    await tick(20)
  }
}

function newCapture(events) {
  const capture = new SarvamVadCapture({
    onEvent: (e) => events.push(e),
    onStatus: () => {},
  })
  return capture
}

test('mic capture keeps the graph alive without routing audio to the speakers', async () => {
  const capture = newCapture([])
  assert.equal(await capture.start(), true)
  const ctx = FakeAudioContext.instances.at(-1)
  const processor = ctx.processors[0]
  const mute = ctx.gains.find((g) => g.gain.value === 0)
  assert.ok(mute, 'expected a zero-gain node between processor and destination')
  assert.ok(processor.connections.includes(mute))
  assert.ok(mute.connections.includes(ctx.destination))
  assert.ok(!processor.connections.includes(ctx.destination), 'mic must not play directly to speakers')
  capture.stop()
  assert.equal(capture.getPhase(), 'idle')
})

test('short 300ms answer is finalized after ~800ms silence and keeps its audio', async () => {
  let sttAt = 0
  let blobSize = 0
  let tSpeech = 0
  api.fatigueTranscribe = async (blob) => {
    sttAt = performance.now() - tSpeech
    blobSize = blob.size
    return { transcript: 'yes', source: 'sarvam' }
  }
  const events = []
  const capture = newCapture(events)
  assert.equal(await capture.start(), true)
  const ctx = FakeAudioContext.instances.at(-1)
  const processor = ctx.processors[0]

  feed(processor, audio(0.3, 0.002))
  await tick(100)
  feed(processor, audio(0.6, 0.15))
  tSpeech = performance.now()
  await tick(300)
  feed(processor, audio(1.0, 0.002))

  await waitFor(() => sttAt > 0, 'short-answer STT', 5000)
  await tick(50)

  assert.ok(sttAt >= 650 && sttAt < 1250, `endpoint latency was ${sttAt}ms`)
  assert.ok(blobSize > 44 + 16000 * 2 * 0.3, `payload too short: ${blobSize} bytes`)
  const results = events.filter((e) => e.kind === 'result')
  assert.equal(results.length, 1)
  assert.equal(results[0].finalText, 'yes')

  capture.stop()
})

test('a temporary STT failure does not disable later input', async () => {
  let call = 0
  api.fatigueTranscribe = async () => {
    call += 1
    if (call === 1) return { transcript: '', source: 'error' }
    return { transcript: 'still listening', source: 'sarvam' }
  }
  const events = []
  const capture = newCapture(events)
  assert.equal(await capture.start(), true)
  const processor = FakeAudioContext.instances.at(-1).processors[0]

  // First utterance: STT fails/empties.
  feed(processor, audio(0.3, 0.002))
  await tick(100)
  feed(processor, audio(0.6, 0.15))
  await tick(300)
  feed(processor, audio(1.0, 0.002))
  await waitFor(() => call === 1, 'first STT')
  assert.ok(events.some((e) => e.kind === 'error'))
  assert.equal(capture.isRunning, true)

  // Second utterance: must work without restarting the capture/session.
  feed(processor, audio(0.3, 0.002))
  await tick(100)
  feed(processor, audio(0.6, 0.15))
  await tick(300)
  feed(processor, audio(1.0, 0.002))
  await waitFor(() => call === 2 && events.some((e) => e.kind === 'result'), 'recovery STT')
  assert.equal(events.find((e) => e.kind === 'result').finalText, 'still listening')
  assert.equal(capture.isRunning, true)
  assert.equal(capture.getPhase(), 'listening')

  capture.stop()
})

test('a transcription result arriving after stop() cannot emit a stale turn', async () => {
  let release
  let sttCalls = 0
  const pending = new Promise((resolve) => {
    release = resolve
  })
  api.fatigueTranscribe = () => {
    sttCalls += 1
    return pending
  }
  const events = []
  const capture = newCapture(events)
  assert.equal(await capture.start(), true)
  const processor = FakeAudioContext.instances.at(-1).processors[0]

  feed(processor, audio(0.3, 0.002))
  await tick(100)
  feed(processor, audio(0.6, 0.15))
  await tick(300)
  feed(processor, audio(1.0, 0.002))
  await waitFor(() => sttCalls === 1, 'stt start')

  capture.stop()
  release({ transcript: 'late', source: 'sarvam' })
  await tick(150)

  assert.equal(events.filter((e) => e.kind === 'result').length, 0)
  assert.equal(capture.isRunning, false)
  assert.equal(capture.getPhase(), 'idle')
})
