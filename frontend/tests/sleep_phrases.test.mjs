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

const { afterWakePhrase } = await import('../src/lib/wakePhrase.ts')
const { detectSleepTrigger, sleepTriggerNotice } = await import('../src/lib/voiceVocabulary.ts')
const {
  detectSleepDisclosure,
  classifyIntentClient,
} = await import('../src/services/conversation/phrases.ts')

test('sleepiness and dizziness phrases are detected in English, Hindi and Hinglish', () => {
  const sleepy = [
    "I'm feeling sleepy",
    'I am drowsy',
    "I can't keep my eyes open",
    "I'm falling asleep",
    'mujhe neend aa rahi hai',
    'mujhe nind aa rahi hai',
    'मुझे नींद आ रही है',
    'नींद आ रही है',
    'mujhe chakkar aa raha hai',
    'मुझे चक्कर आ रहा है',
    "I'm feeling dizzy",
  ]
  for (const text of sleepy) {
    assert.ok(detectSleepTrigger(text), `expected trigger: ${text}`)
  }
  // Negations and unrelated uses never trigger.
  for (const text of [
    "I'm not sleepy",
    'I am not drowsy',
    "I can't say I'm not sleepy",
    'mujhe neend nahi aa rahi',
    'मुझे नींद नहीं आ रही',
    'find Sleepy Hollow',
    'Take me to Sleepy Hollow',
    "I'm not dizzy",
  ]) {
    assert.equal(detectSleepTrigger(text), null, `must not trigger: ${text}`)
  }
  assert.equal(detectSleepTrigger("I'm feeling sleepy")?.kind, 'sleepy')
  assert.equal(detectSleepTrigger("I can't keep my eyes open")?.severity, 'severe')
  const dizzy = detectSleepTrigger("I'm feeling dizzy")
  assert.equal(dizzy?.kind, 'dizzy')
  assert.match(sleepTriggerNotice(dizzy), /pull over somewhere safe and legal/i)
  assert.match(sleepTriggerNotice(dizzy), /medical assistance/i)
  assert.match(sleepTriggerNotice(dizzy), /When you are safely stopped/i)
  assert.doesNotMatch(sleepTriggerNotice(dizzy), /hazard warning lights/i)
  assert.match(sleepTriggerNotice(detectSleepTrigger("I'm falling asleep")), /pull over/i)
  assert.equal(detectSleepDisclosure('मुझे नींद आ रही है')?.kind, 'sleepy')
  assert.equal(classifyIntentClient("I'm feeling dizzy"), 'MEDICAL_SAFETY')
  assert.match(sleepTriggerNotice(dizzy), /slow down carefully/i)
})

test('wake phrase and sleepiness in one sentence or two turns map to a local trigger', () => {
  const oneTurn = afterWakePhrase("Hey Routiq, I'm feeling sleepy")
  assert.equal(oneTurn, "I'm feeling sleepy")
  assert.equal(detectSleepTrigger(oneTurn)?.kind, 'sleepy')

  const firstTurn = afterWakePhrase('Hey Routik')
  assert.equal(firstTurn, '')
  // Routiq is now listening; the wake word is not needed again.
  const secondTurn = 'mujhe neend aa rahi hai'
  assert.equal(detectSleepTrigger(secondTurn)?.kind, 'sleepy')
})

