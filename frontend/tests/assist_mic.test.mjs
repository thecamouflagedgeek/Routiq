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
      if (fs.existsSync(tsPath)) {
        return nextResolve(pathToFileURL(tsPath).href, context)
      }
    }
    return nextResolve(specifier, context)
  },
})

globalThis.window = globalThis
const { AssistMic } = await import('../src/services/audio/assistMic.ts')

function setup(isSupported = true) {
  const log = []
  let sarvam
  const made = []
  const capture = { start: async () => true, stop: () => log.push('sarvam stop'), pause() {}, resume() {}, setLanguage: l => log.push('sarvam ' + l) }
  const mic = new AssistMic({
    onEvent: e => log.push('event ' + (e.error ?? e.kind)), onFinal: t => log.push('heard ' + t),
    onTranscriptionError: () => log.push('error'), onSwitch: () => log.push('switch'),
  }, h => { sarvam = h; return capture }, h => {
    const handle = { h, on: false, gone: false, isSupported, lang: h.language, start() { this.on = true }, stop() { this.on = false }, dispose() { this.gone = true } }
    made.push(handle)
    return handle
  })
  return { mic, log, made, fail: category => sarvam.onTranscriptionError({ category }), hear: t => sarvam.onFinal(t, null) }
}

test('the browser takes over when the speech service refuses', () => {
  const k = setup()
  k.fail('provider_error')
  assert.deepEqual(k.log, ['sarvam stop', 'switch'])
  assert.equal(k.made[0].on, true)
  k.made[0].h.onResult('find petrol', '')
  assert.equal(k.log.at(-1), 'heard find petrol')
})
test('one slow answer is not a reason to switch, two in a row are', () => {
  const k = setup()
  k.fail('timeout'); k.hear('hello'); k.fail('timeout')
  assert.equal(k.made.length, 0)
  k.fail('timeout')
  assert.equal(k.made.length, 1)
})
test('it does not listen to Routiq, and follows the language', () => {
  const k = setup()
  k.fail('auth_error')
  k.mic.pause()
  k.made[0].h.onResult('its own voice', '')
  assert.ok(!k.log.includes('heard its own voice'))
  k.mic.setLanguage('hi-IN')
  assert.equal(k.made[0].gone, true)
  assert.equal(k.made[1].lang, 'hi-IN')
  assert.equal(k.made[1].on, false)
  k.mic.resume()
  assert.equal(k.made[1].on, true)
  k.mic.stop()
  assert.equal(k.made[1].gone, true)
})
test('without browser recognition the problem is reported', () => {
  const k = setup(false)
  k.fail('provider_error')
  assert.deepEqual(k.log, ['error'])
})
