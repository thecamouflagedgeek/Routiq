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

class FakeRecognition {
  static instances = []
  lang = 'en-US'
  continuous = false
  interimResults = false
  maxAlternatives = 1
  onstart = null
  onend = null
  onerror = null
  onresult = null
  onspeechstart = null
  started = false

  constructor() {
    FakeRecognition.instances.push(this)
  }

  start() {
    this.started = true
    this.onstart?.()
  }

  stop() {
    if (!this.started) return
    this.started = false
    this.onend?.()
  }

  abort() {
    this.stop()
  }

  emitFinal(text) {
    const result = { 0: { transcript: text, confidence: 0.9 }, isFinal: true, length: 1 }
    const results = { 0: result, length: 1, item: (i) => result[i] }
    this.onresult?.({ resultIndex: 0, results })
  }
}

globalThis.SpeechRecognition = FakeRecognition
globalThis.SpeechSynthesisUtterance = class FakeUtterance {
  constructor(text) {
    this.text = text
    this.rate = 1
  }
}
globalThis.speechSynthesis = {
  cancel() {},
  speak(utterance) { globalThis._lastUtterance = utterance },
  getVoices: () => [],
  onvoiceschanged: null,
}
globalThis.AudioContext = class FakeAudioContext {
  constructor() {
    this.state = 'running'
    this.sampleRate = 16000
    this.destination = {}
  }
  resume() {
    return Promise.resolve()
  }
  close() {
    return Promise.resolve()
  }
}

const { createRecognition } = await import('../src/services/speech.ts')
const { createBrowserAudioTransport } = await import('../src/services/audio/transport.ts')

const tick = (ms) => new Promise((r) => setTimeout(r, ms))

test('recognition handle pause is restartable and dispose is terminal', () => {
  const starts = []
  const rec = createRecognition({
    language: 'en-US',
    onStart: () => starts.push('start'),
    onEnd: () => starts.push('end'),
    onResult: () => {},
  })
  rec.start()
  rec.stop() // pause after a turn
  rec.start() // must re-arm, not be a no-op
  rec.dispose() // session end/teardown
  rec.start() // must not restart after dispose
  assert.equal(starts.filter((e) => e === 'start').length, 2)
  assert.equal(FakeRecognition.instances.at(-1).started, false)
})

test('browser transport re-arms the recognizer after stopListening/ask and accepts a second turn', async () => {
  FakeRecognition.instances = []
  const transport = createBrowserAudioTransport()
  const speeches = []
  transport.onSpeech((e) => {
    if (e.finalText) speeches.push(e.finalText)
  })

  transport.start()
  transport.ask()
  await tick(50)
  assert.equal(FakeRecognition.instances.length, 1)
  const rec = FakeRecognition.instances[0]

  rec.emitFinal('first turn')
  await tick(30)
  assert.deepEqual(speeches, ['first turn'])

  // This is the lifecycle that used to permanently dispose the recognizer:
  // the manager stops listening for the turn, then re-arms for the next one.
  transport.stopListening()
  transport.ask()
  await tick(50)
  rec.emitFinal('second turn')
  await tick(30)

  assert.deepEqual(speeches, ['first turn', 'second turn'])
  transport.stop()
})

test('browser transport suspends capture during TTS and re-arms after completion and settling', async () => {
  FakeRecognition.instances = []
  const transport = createBrowserAudioTransport()
  transport.start()

  transport.stopListening()
  transport.speak('Please answer now', { lang: 'en-US' })
  await tick(30)
  assert.equal(FakeRecognition.instances.length, 0)

  globalThis._lastUtterance?.onend?.()
  await tick(450)
  assert.equal(FakeRecognition.instances.length, 1)
  assert.equal(FakeRecognition.instances[0].started, true)

  transport.stop()
})