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

const { afterWakePhrase, withoutName } = await import('../src/lib/wakePhrase.ts')
const { languageAnswer, languageRequest } = await import('../src/lib/talkLanguage.ts')
const { detectLanguage } = await import('../src/services/conversation/phrases.ts')

test('wake-word variants match only in the wake-phrase position', () => {
  assert.equal(afterWakePhrase("Hey Routiq, I'm feeling sleepy"), "I'm feeling sleepy")
  assert.equal(afterWakePhrase('Routik open the map'), 'open the map')
  assert.equal(afterWakePhrase('Rutik what time is it'), 'what time is it')
  assert.equal(afterWakePhrase('Root ik find cafes'), 'find cafes')
  assert.equal(afterWakePhrase('Route ick English'), 'English')
  assert.equal(afterWakePhrase('rhetoric English please'), 'English please')
  assert.equal(afterWakePhrase('Hey rhetoric'), '')
  assert.equal(afterWakePhrase('Hey Routiq'), '')
  assert.equal(afterWakePhrase("Hey Routiq, I'm not sleepy"), "I'm not sleepy")
  // Ordinary sentences are never rewritten as a wake phrase.
  assert.equal(afterWakePhrase('I like rhetoric class'), null)
  assert.equal(afterWakePhrase('Talk to Routiq later'), null)
  assert.equal(afterWakePhrase('find Sleepy Hollow'), null)
  // A missing wake word while Routiq is already listening keeps the words.
  assert.equal(withoutName("I'm feeling sleepy"), "I'm feeling sleepy")
  assert.equal(withoutName('Hey Routiq, I feel drowsy'), 'I feel drowsy')
})

test('English and Hindi language answers are understood including mishearings', () => {
  assert.equal(languageAnswer('English'), 'en-IN')
  assert.equal(languageAnswer('Hindi'), 'hi-IN')
  assert.equal(languageAnswer('हिंदी'), 'hi-IN')
  assert.equal(languageAnswer('अंग्रेज़ी'), 'en-IN')
  assert.equal(languageAnswer('Inglish please'), 'en-IN')
  assert.equal(languageAnswer('Hindhi'), 'hi-IN')
  assert.equal(languageAnswer('English or Hindi'), null)
  assert.equal(languageAnswer('maybe later'), null)
  assert.equal(languageRequest('switch to Hindi'), 'hi-IN')
  assert.equal(languageRequest('अंग्रेज़ी में बोलो'), 'en-IN')
  assert.equal(detectLanguage('English'), 'en-IN')
  assert.equal(detectLanguage('हिंदी'), 'hi-IN')
  assert.equal(detectLanguage('Hindhi please'), 'hi-IN')
  assert.equal(detectLanguage('Angreji'), 'en-IN')
  assert.equal(detectLanguage('blue'), null)
})

