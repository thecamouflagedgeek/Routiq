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

class FakeWakeRecognition {
  static instances = []
  constructor() {
    this.lang = ''
    this.continuous = false
    this.interimResults = false
    this.maxAlternatives = 1
    this.onstart = null
    this.onend = null
    this.onerror = null
    this.onresult = null
    this.started = false
    this.aborted = false
    FakeWakeRecognition.instances.push(this)
  }
  start() {
    this.started = true
    queueMicrotask(() => { if (this.started) this.onstart?.() })
  }
  abort() {
    this.aborted = true
    this.started = false
  }
  emit(results) {
    this.onresult?.({ resultIndex: 0, results })
  }
  emitError(error) {
    this.onerror?.({ error })
  }
}

function result(alts, isFinal = true) {
  const entry = alts.map((transcript) => ({ transcript }))
  entry.isFinal = isFinal
  entry.length = alts.length
  return entry
}

const { listenForWakePhrase } = await import('../src/services/audio/wakeWord.ts')
const { detectSleepTrigger } = await import('../src/lib/voiceVocabulary.ts')

test('wake listener combines trailing results and alternatives, and defaults auto language', async () => {
  globalThis.SpeechRecognition = FakeWakeRecognition
  FakeWakeRecognition.instances = []
  const woke = []
  const states = []
  const stop = listenForWakePhrase((cmd) => woke.push(cmd), (s) => states.push(s), 'auto')
  await tick(5)
  const rec = FakeWakeRecognition.instances.at(-1)
  assert.equal(rec.lang, 'en-IN')
  assert.equal(rec.continuous, true)
  assert.equal(rec.maxAlternatives, 5)

  // The wake phrase is in an earlier final result; the command arrives in a later one.
  rec.emit([
    result(['Hey Rhetoric']),
    result(["I'm feeling sleepy"]),
  ])
  assert.deepEqual(woke, ["I'm feeling sleepy"])
  assert.equal(detectSleepTrigger(woke[0])?.kind, 'sleepy')
  assert.ok(states.includes('listening'))
  

  stop()
  assert.equal(rec.aborted, true)
})

test('wake listener reads second alternatives and keeps a chosen Hindi language', async () => {
  globalThis.SpeechRecognition = FakeWakeRecognition
  FakeWakeRecognition.instances = []
  const woke = []
  const stop = listenForWakePhrase((cmd) => woke.push(cmd), () => {}, 'hi-IN')
  const rec = FakeWakeRecognition.instances.at(-1)
  assert.equal(rec.lang, 'hi-IN')
  // First alternative is unrelated; the second is the misheard name.
  rec.emit([result(['hi there', 'hey retoric'])])
  assert.deepEqual(woke, [], 'a request may still follow the name')
  await tick(750)
  assert.deepEqual(woke, [''])
  stop()
})

test('wake listener ignores ordinary speech and reports blocked permission', () => {
  globalThis.SpeechRecognition = FakeWakeRecognition
  FakeWakeRecognition.instances = []
  const woke = []
  const states = []
  const stop = listenForWakePhrase((cmd) => woke.push(cmd), (s) => states.push(s), 'en-IN')
  const rec = FakeWakeRecognition.instances.at(-1)
  rec.emit([result(["I'm feeling sleepy"])])
  assert.deepEqual(woke, [])
  rec.emitError('not-allowed')
  assert.equal(states.at(-1), 'blocked')
  assert.equal(rec.aborted, true)
  stop()
})


test('the name is heard in its misspellings, and the request after it is kept', async () => {
  const { afterWakePhrase } = await import('../src/lib/wakePhrase.ts')
  for (const name of ['Hey Routiq', 'Hey Rutik', 'Hey Rutuik', 'Hey Rhetoric', 'Hey Route ick', 'hey RHETORIC', 'Hi there Routiq', 'Hey Rutvik', 'Hey Rhetorical', 'हाय रुतिक']) {
    assert.equal(afterWakePhrase(name), '', name)
    assert.equal(afterWakePhrase(`${name}, I'm feeling dizzy right now.`), "I'm feeling dizzy right now.", name)
  }
  assert.equal(detectSleepTrigger(afterWakePhrase("Hey Rhetoric, I'm feeling dizzy right now."))?.kind, 'dizzy')
  assert.equal(afterWakePhrase('Hey Routiq, hey Routiq, start navigation'), 'start navigation')
  assert.equal(afterWakePhrase('Rutik is there a petrol pump ahead'), 'is there a petrol pump ahead')
})

test('ordinary sentences with similar words do not wake it', async () => {
  const { afterWakePhrase } = await import('../src/lib/wakePhrase.ts')
  for (const text of ['Rhetoric is the art of persuasion', 'rhetoric and logic', 'The rhetoric was strong', 'hey the rhetoric was strong',
    'that is just political rhetoric', 'Rutik is my friend', 'Ruthik called me', 'Route 66 is nice', 'the route to Bandra', 'hey route to Bandra',
    'hey router', 'hey erratic driver', 'hey Arctic Monkeys', 'my daily routine', 'Rhetorical question']) {
    assert.equal(afterWakePhrase(text), null, text)
  }
})

test('a pause after the name does not lose the request, session after session', async () => {
  globalThis.SpeechRecognition = FakeWakeRecognition
  const woke = []
  for (const [name, request] of [['Hey Routiq', 'demo drive to Bandra West'], ['Hey Rhetoric', "I'm feeling dizzy"], ['Hey Rutik', 'show me a preview of the route']]) {
    const stop = listenForWakePhrase((cmd) => woke.push(cmd), () => {}, 'en-IN')
    await tick(5)
    const rec = FakeWakeRecognition.instances.at(-1)
    rec.emit([result([name])])
    await tick(100)
    rec.emit([result([name]), result([request])])
    assert.equal(woke.at(-1), request)
    assert.equal(rec.aborted, true, 'the microphone is handed over')
    stop()
  }
  assert.equal(woke.length, 3)
})
