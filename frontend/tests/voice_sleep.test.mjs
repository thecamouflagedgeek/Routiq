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

const storage = new Map()
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k),
}
globalThis.window = globalThis

const { afterWakePhrase, withoutName } = await import('../src/lib/wakePhrase.ts')
const { languageAnswer, languageRequest } = await import('../src/lib/talkLanguage.ts')
const {
  detectSleepTrigger,
  sleepTriggerNotice,
} = await import('../src/lib/voiceVocabulary.ts')
const {
  detectLanguage,
  detectSleepDisclosure,
  sleepDisclosureReply,
  classifyIntentClient,
} = await import('../src/services/conversation/phrases.ts')
const { ConversationManager } = await import('../src/services/conversation/manager.ts')
const { api } = await import('../src/services/api.ts')
const { DEFAULT_THRESHOLDS } = await import('../src/config.ts')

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
  assert.match(sleepTriggerNotice(dizzy), /pull over/i)
  assert.match(sleepTriggerNotice(dizzy), /112/)
  assert.match(sleepTriggerNotice(detectSleepTrigger("I'm falling asleep")), /pull over/i)
  assert.equal(detectSleepDisclosure('मुझे नींद आ रही है')?.kind, 'sleepy')
  assert.equal(classifyIntentClient("I'm feeling dizzy"), 'FATIGUE_DISCLOSURE')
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

// --- manager integration ----------------------------------------------------

function makeMockTransport() {
  const speechCbs = new Set()
  const calls = { start: 0, stop: 0, speak: 0, playRemoteAudio: 0, stopSpeaking: 0, ask: 0, stopListening: 0 }
  const transport = {
    name: 'mock',
    supported: true,
    start() { calls.start += 1 },
    stop() { calls.stop += 1 },
    ask() { calls.ask += 1 },
    setLanguage() {},
    stopListening() { calls.stopListening += 1 },
    speak(_text, opts) { calls.speak += 1; opts?.onEnd?.() },
    playRemoteAudio(_b64, _fmt, onEnd) { calls.playRemoteAudio += 1; transport._pendingOnEnd = onEnd },
    stopSpeaking() { calls.stopSpeaking += 1; transport._pendingOnEnd = null },
    playMusic() {},
    stopMusic() {},
    setMusicVolume() {},
    alert() {},
    onStatus() { return () => {} },
    onSpeech(cb) { speechCbs.add(cb); return () => speechCbs.delete(cb) },
    emitSpeech(e) { speechCbs.forEach((cb) => cb(e)) },
    _pendingOnEnd: null,
  }
  return { transport, calls }
}

const liveManagers = []
const originalApi = {
  createFatigueSession: api.createFatigueSession,
  fatigueChat: api.fatigueChat,
  fatigueTTS: api.fatigueTTS,
}

function baseDriver() {
  return {
    session_id: 'sess-1', mode: 'live', state: 'NORMAL', fatigue_risk: 0.1, engagement: 1,
    confidence: 1, recent_delayed_responses: 0, silence_detected: false, baseline_latency_ms: 1200,
    evidence: [], conversation_state: 'QUIET_MONITORING', last_question: '', language: 'auto',
    last_intent: '', driver_initiated_count: 0, message: '', audio_healthy: true,
    cooldown_remaining_s: 0, interventions_triggered: 0, questions_asked: 0, recent_log: [], simulated: false,
  }
}

function makeManager(transport) {
  let active = false
  let driver = baseDriver()
  let lastState = null
  const manager = new ConversationManager({
    emitEvent: async () => driver,
    thresholds: () => DEFAULT_THRESHOLDS,
    getDriver: () => driver,
    applyDriver: (d) => { driver = d },
    scriptedNextPrompt: () => 'Are you still with me?',
    mode: () => 'live',
    setMode: () => {},
    sessionId: () => 'sess-1',
    setSessionId: () => {},
    sessionStart: () => null,
    setSessionStart: () => {},
    isActive: () => active,
    setActive: (a) => { active = a },
    transport: () => transport,
    onState: (s) => { lastState = s },
    roadContext: () => ({ lat: 19.1, lon: 72.9, gps_status: 'available' }),
    onEmergency: () => {},
  })
  liveManagers.push(manager)
  transport.onSpeech((e) => manager.onSpeechEvent(e))
  manager.onTransportStatus({ listening: true, micBlocked: false })
  return {
    manager,
    getState: () => lastState,
  }
}

test.beforeEach(() => {
  storage.clear()
  api.createFatigueSession = async () => { sessionCreatesCount += 1; return baseDriver() }
  api.fatigueChat = async () => ({ reply: 'All good.', source: 'scripted', intent: 'GENERAL_CONVERSATION', language: 'en-IN', action: null })
  api.fatigueTTS = async () => ({ audio_base64: 'AAAA', format: 'mp3', source: 'sarvam' })
})

let sessionCreatesCount = 0

test.afterEach(() => {
  for (const m of liveManagers) { try { m.stop() } catch { /* ignore */ } }
  liveManagers.length = 0
  sessionCreatesCount = 0
  api.createFatigueSession = originalApi.createFatigueSession
  api.fatigueChat = originalApi.fatigueChat
  api.fatigueTTS = originalApi.fatigueTTS
})

async function reachQuiet(transport, manager, getState) {
  manager.start('live')
  await new Promise((r) => setTimeout(r, 650))
  transport._pendingOnEnd?.()
  await new Promise((r) => setTimeout(r, 40))
  transport.emitSpeech({ kind: 'result', finalText: 'English' })
  await new Promise((r) => setTimeout(r, 60))
  transport._pendingOnEnd?.()
  await new Promise((r) => setTimeout(r, 40))
  transport._pendingOnEnd?.()
  await new Promise((r) => setTimeout(r, 40))
}

test('Sleep Drive handles sleepiness locally, does not restart, and preserves the journey', async () => {
  const journey = {
    state: {
      session_id: 'journey-1',
      original_destination: 'Pune Station',
      temporary_destination: { title: 'Cafe', lat: 19.05, lon: 72.9 },
      stop_status: 'en_route',
      journey_status: 'visiting_stop',
      active_route: { start: [19.07, 72.87], end: [18.52, 73.85], distance_km: 140, duration_min: 200 },
    },
    route: null,
  }
  storage.set('roadsafe.activeJourney', JSON.stringify(journey))
  const { transport, calls } = makeMockTransport()
  let chatCalls = 0
  api.fatigueChat = async () => { chatCalls += 1; return { reply: 'All good.', source: 'scripted', intent: 'GENERAL_CONVERSATION', language: 'en-IN', action: null } }
  const { manager, getState } = makeManager(transport)
  await reachQuiet(transport, manager, getState)
  assert.equal(getState().phase, 'quiet')
  const createsBefore = sessionCreatesCount
  const startBefore = calls.start
  chatCalls = 0

  // Garbled wake word included; the sleepiness part still triggers locally.
  transport.emitSpeech({ kind: 'result', finalText: "Hey Routik, I'm feeling sleepy" })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(chatCalls, 0, 'sleepiness must not wait for an LLM')
  assert.equal(getState().lastIntent, 'FATIGUE_DISCLOSURE')
  assert.equal(getState().lastAction?.type, 'fatigue_check')
  const driverTurns = getState().history.filter((h) => h.role === 'driver')
  assert.match(driverTurns.at(-1).text, /sleepy/i)
  const replies = getState().history.filter((h) => h.role === 'routiq')
  assert.ok(replies.at(-1).text.length > 0)
  // The existing journey and temporary stop are untouched.
  assert.equal(getState().journey.original_destination, 'Pune Station')
  assert.equal(getState().journey.temporary_destination.title, 'Cafe')
  assert.equal(getState().journey.stop_status, 'en_route')
  transport._pendingOnEnd?.()
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(getState().phase, 'quiet')

  // A second sleepiness or dizziness statement does not restart the session.
  transport.emitSpeech({ kind: 'result', finalText: 'I feel dizzy' })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(sessionCreatesCount, createsBefore)
  assert.equal(calls.start, startBefore)
  assert.equal(getState().lastAction?.severity, 'severe')
  const afterDizzy = getState().history.filter((h) => h.role === 'routiq')
  assert.match(afterDizzy.at(-1).text, /112/)
  assert.equal(getState().journey.original_destination, 'Pune Station')
  transport._pendingOnEnd?.()
  await new Promise((r) => setTimeout(r, 30))

  // A negation is not treated as sleepiness and keeps normal conversation.
  transport.emitSpeech({ kind: 'result', finalText: "I'm not sleepy" })
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(chatCalls, 1)
  const dizzyTrigger = detectSleepTrigger("I'm feeling dizzy")
  assert.match(sleepDisclosureReply(dizzyTrigger), /112/)
})

test('starting Sleep Drive from voice speaks the pull-over notice before the language question', async () => {
  const { transport } = makeMockTransport()
  const { manager, getState } = makeManager(transport)
  const notice = sleepTriggerNotice({ kind: 'dizzy', severity: 'severe' }, 'en-IN')
  manager.start('live', notice)
  await new Promise((r) => setTimeout(r, 650))
  assert.equal(getState().speaking, true)
  assert.equal(getState().history.at(-1).text, notice)
  assert.equal(getState().awaitingLanguage, false)
  transport._pendingOnEnd?.()
  await new Promise((r) => setTimeout(r, 650))
  assert.equal(getState().awaitingLanguage, true)
})
