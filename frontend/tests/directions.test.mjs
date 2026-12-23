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
const robot = []
globalThis.SpeechSynthesisUtterance = class { constructor(t) { this.text = t } }
globalThis.speechSynthesis = { cancel() {}, getVoices: () => [], speak(u) { robot.push(u.text); setTimeout(() => u.onend(), 5) } }
const players = []
globalThis.Audio = class { constructor(src) { this.src = src; players.push(this) } play() { this.on = true; return Promise.resolve() } pause() { this.on = false } }
let answer = { audio_base64: 'QQ==', format: 'mp3', source: 'elevenlabs' }
let asked = 0
globalThis.fetch = async () => { asked += 1; if (!answer) throw new TypeError('offline'); return { ok: true, json: async () => answer } }
const d = await import('../src/services/audio/directions.ts')
const tick = (ms = 10) => new Promise(r => setTimeout(r, ms))

test('a turn uses the natural voice, and the conversation waits for it', async () => {
  const log = []
  const leave = d.sharesVoice({ hold: () => log.push('hold'), release: () => log.push('release') })
  await d.prepareDirection('Turn right.')
  d.sayDirection('Turn right.', { onEnd: () => log.push('end') })
  await tick()
  assert.equal(asked, 1)
  assert.equal(players.at(-1).on, true)
  assert.deepEqual(log, ['hold'])
  let free = false
  void d.directionsDone().then(() => { free = true })
  await tick()
  assert.equal(free, false)
  players.at(-1).onended()
  await tick()
  assert.equal(free, true)
  assert.deepEqual(log, ['hold', 'release', 'end'])
  assert.deepEqual(robot, [])
  leave()
})
test('stopping a direction lets the conversation go on', async () => {
  const log = []
  const leave = d.sharesVoice({ hold: () => log.push('hold'), release: () => log.push('release') })
  const stop = d.sayDirection('Turn left.', { onEnd: () => log.push('end') })
  await tick()
  stop()
  assert.equal(players.at(-1).on, false)
  assert.deepEqual(log, ['hold', 'release'])
  leave()
})
test('without a server the turn is still spoken, once', async () => {
  answer = null
  let ends = 0
  d.sayDirection('Keep left.', { onEnd: () => { ends += 1 } })
  for (let i = 0; i < 200 && !ends; i++) await tick()
  await tick(30) // long enough to notice a second ending
  assert.deepEqual(robot, ['Keep left.'])
  assert.equal(ends, 1)
})
