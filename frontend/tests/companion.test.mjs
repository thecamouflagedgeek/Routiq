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

const {
  companionshipFallback,
  companionshipSafetyReminder,
  recentUnresolvedFatigue,
} = await import('../src/lib/companionship.ts')
const {
  classifyIntentClient,
  fatigueReply,
  fatigueSeverityClient,
  scriptedForIntent,
} = await import('../src/services/conversation/phrases.ts')
const { PULL_OVER_WARNING, TIRED_BREAK_ADVICE } = await import('../src/services/conversation/phrases.ts')

test('talk-more, facts, stories, questions and topics are companionship (not emergency)', () => {
  for (const text of [
    'Routiq, can you talk to me a bit more?',
    'Tell me something interesting.',
    'Share some fun facts.',
    'Tell me a short story.',
    'Ask me something interesting.',
    "Let's talk about technology.",
    'Can you tell me something about space?',
    'Tell me another one.',
  ]) {
    assert.equal(classifyIntentClient(text), 'COMPANIONSHIP', text)
  }
  const reminder = companionshipSafetyReminder('en-IN')
  assert.match(reminder, /pull over somewhere safe first and rest/i)
  assert.match(reminder, /do not make driving while drowsy safe/i)
})

test('deterministic companionship gives engaging facts, stories, questions and topic answers', () => {
  const fact = companionshipFallback('Tell me something interesting.', [], 'en-IN')
  assert.match(fact, /interesting/i)
  assert.match(fact, /octopus|honey|venus|banana/i)

  const space = companionshipFallback('Can you tell me something about space?', [], 'en-IN')
  assert.match(space, /space/i)
  assert.match(space, /venus|stars/i)

  const story = companionshipFallback('Tell me a short story.', [], 'en-IN')
  assert.match(story, /short one/i)
  assert.ok(story.length > 80)

  const question = companionshipFallback('Ask me something interesting.', [], 'en-IN')
  assert.match(question, /\?/)
  assert.doesNotMatch(question, /emergency/i)
})

test('follow-up replies use context and avoid repeating the previous fact', () => {
  const first = companionshipFallback('Tell me something interesting.', [], 'en-IN')
  const history = [
    { role: 'user', text: 'Tell me something interesting.' },
    { role: 'routiq', text: first },
  ]
  const followUp = companionshipFallback('Tell me another one.', history, 'en-IN')
  assert.match(followUp, /one more/i)
  assert.notEqual(followUp, first)
  assert.ok(!followUp.toLowerCase().includes('octopus'), 'must not repeat the octopus fact')
})

test('respects the selected Hindi language', () => {
  const reply = companionshipFallback('मुझे कुछ रोचक बताओ', [], 'hi-IN')
  assert.match(reply, /रोचक/)
  const reminder = companionshipSafetyReminder('hi-IN')
  assert.match(reminder, /सुरक्षित/)
})

test('unresolved drowsiness prioritises pulling over over a fun fact', () => {
  const drowsy = [
    { role: 'driver', text: "I'm feeling sleepy" },
    { role: 'routiq', text: 'Please pull over safely and rest.' },
  ]
  assert.equal(recentUnresolvedFatigue(drowsy), true)
  const reply = companionshipFallback('Can you talk to me a bit more?', drowsy, 'en-IN')
  assert.match(reply, /pull over somewhere safe first and rest/i)
  assert.match(reply, /do not make driving while drowsy safe/i)
  assert.doesNotMatch(reply, /octopus/i)
  // Once safely stopped, chatting is allowed again.
  const safe = [
    { role: 'driver', text: "I'm feeling sleepy" },
    { role: 'driver', text: 'I have pulled over and parked safely' },
  ]
  assert.equal(recentUnresolvedFatigue(safe), false)
  assert.match(companionshipFallback('Tell me something interesting.', safe, 'en-IN'), /interesting/i)
})

test('mild tiredness gets practical, safety-conscious advice without calling things a treatment', () => {
  assert.equal(fatigueSeverityClient("I'm a little tired. Can you suggest a break?"), 'tired')
  const advice = fatigueReply('tired')
  assert.match(advice, /proper break/i)
  assert.match(advice, /once you are parked/i)
  assert.match(advice, /water/i)
  assert.match(advice, /eaten/i)
  assert.match(advice, /rest before you drive on/i)
  assert.match(advice, /hazard warning lights/i)
  assert.match(advice, /ask for assistance/i)
  assert.doesNotMatch(advice, /diagnos|cure|treatment/i)
  assert.equal(TIRED_BREAK_ADVICE, advice)
  assert.match(PULL_OVER_WARNING, /Do not keep driving/i)
  assert.match(PULL_OVER_WARNING, /Do not rely on coffee, water, music or conversation/i)
  assert.match(PULL_OVER_WARNING, /call 112/i)
  const severe = fatigueReply('severe')
  assert.match(severe, /pull over/i)
  assert.match(severe, /Do not rely on coffee, water, music or conversation/i)
})

test('scripted companionship fallback is engaging and not an emergency script', () => {
  const reply = scriptedForIntent('COMPANIONSHIP', 'Tell me something interesting.')
  assert.match(reply, /interesting/i)
  assert.doesNotMatch(reply, /emergency assistance|activating emergency/i)
})
