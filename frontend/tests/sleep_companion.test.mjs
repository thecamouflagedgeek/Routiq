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

// Provide minimal browser globals before importing manager/capture modules.
const store = new Map()
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
}
globalThis.window = globalThis

const { ConversationManager } = await import('../src/services/conversation/manager.ts')
const { nextTopic, wantsSleepDriveOff } = await import('../src/lib/driveTalk.ts')
const { api } = await import('../src/services/api.ts')
const { Attention } = await import('../src/services/fatigue/attention.ts')
const { SLEEP_DRIVE } = await import('../src/config/sleepDrive.ts')

function makeMockTransport() {
  const speechCbs = new Set()
  const statusCbs = new Set()
  const calls = {
    start: 0,
    stop: 0,
    ask: 0,
    stopListening: 0,
    speak: 0,
    playRemoteAudio: 0,
    stopSpeaking: 0,
    setLanguage: [],
  }
  const transport = {
    name: 'mock',
    supported: true,
    start() { calls.start += 1 },
    stop() { calls.stop += 1 },
    ask() { calls.ask += 1 },
    setLanguage(lang) { calls.setLanguage.push(lang) },
    stopListening() { calls.stopListening += 1 },
    speak(_text, opts) {
      calls.speak += 1
      opts?.onEnd?.()
    },
    playRemoteAudio(_b64, _fmt, onEnd) {
      calls.playRemoteAudio += 1
      // Keep TTS open until stopSpeaking() or test triggers onEnd
      transport._pendingOnEnd = onEnd
    },
    stopSpeaking() {
      calls.stopSpeaking += 1
      transport._pendingOnEnd = null
    },
    playMusic() {},
    stopMusic() {},
    setMusicVolume() {},
    alert() {},
    onStatus(cb) {
      statusCbs.add(cb)
      return () => statusCbs.delete(cb)
    },
    onSpeech(cb) {
      speechCbs.add(cb)
      return () => speechCbs.delete(cb)
    },
    emitSpeech(e) {
      speechCbs.forEach((cb) => cb(e))
    },
    _pendingOnEnd: null,
  }
  return { transport, calls, speechCbs, statusCbs }
}

function makeManager({ transport, settings = {}, extra = {} } = {}) {
  let active = false
  let mode = 'live'
  let sessionId = 'sess-1'
  let sessionStart = null
  let driver = {
    session_id: 'sess-1',
    mode: 'live',
    state: 'NORMAL',
    fatigue_risk: 0.1,
    engagement: 1,
    confidence: 1,
    recent_delayed_responses: 0,
    silence_detected: false,
    baseline_latency_ms: 1200,
    evidence: [],
    conversation_state: 'QUIET_MONITORING',
    last_question: '',
    language: 'auto',
    last_intent: '',
    driver_initiated_count: 0,
    message: '',
    audio_healthy: true,
    cooldown_remaining_s: 0,
    interventions_triggered: 0,
    questions_asked: 0,
    recent_log: [],
    simulated: false,
  }
  const events = []
  let lastState = null
  const attention = new Attention({ ...SLEEP_DRIVE, ...settings })
  const manager = new ConversationManager({
    emitEvent: async (ev) => {
      events.push(ev)
      return driver
    },
    attention,
    getDriver: () => driver,
    applyDriver: (d) => { driver = d },
    scriptedNextPrompt: () => 'Are you still with me?',
    mode: () => mode,
    setMode: (m) => { mode = m },
    sessionId: () => sessionId,
    setSessionId: (id) => { sessionId = id },
    sessionStart: () => sessionStart,
    setSessionStart: (t) => { sessionStart = t },
    isActive: () => active,
    setActive: (a) => { active = a },
    transport: () => transport,
    onState: (s) => { lastState = s },
    roadContext: () => ({ lat: 19.1, lon: 72.9, gps_status: 'available', destination: 'Pune' }),
    onEmergency: () => {},
    ...extra,
  })
liveManagers.push(manager)
  // Simulate a healthy transport status so the watchdog stays quiet in tests.
  manager.onTransportStatus({ listening: true, micBlocked: false })
  return {
    manager,
    attention,
    events,
    getState: () => lastState,
    setDriver: (patch) => { driver = { ...driver, ...patch } },
  }
}

const origApi = {
  createFatigueSession: api.createFatigueSession,
  fatigueChat: api.fatigueChat,
  fatigueTTS: api.fatigueTTS,
}

const liveManagers = []

test.afterEach(() => {
  for (const m of liveManagers) {
    try { m.stop() } catch { /* ignore */ }
  }
  liveManagers.length = 0
})

test.beforeEach(() => {
  store.clear()
  api.createFatigueSession = async () => ({
    session_id: 'sess-1',
    mode: 'live',
    state: 'NORMAL',
    fatigue_risk: 0.1,
    engagement: 1,
    confidence: 1,
    recent_delayed_responses: 0,
    silence_detected: false,
    baseline_latency_ms: 1200,
    evidence: [],
    conversation_state: 'QUIET_MONITORING',
    last_question: '',
    language: 'auto',
    last_intent: '',
    driver_initiated_count: 0,
    message: '',
    audio_healthy: true,
    cooldown_remaining_s: 0,
    interventions_triggered: 0,
    questions_asked: 0,
    recent_log: [],
    simulated: false,
  })
  api.fatigueChat = async () => ({
    reply: 'All good.',
    source: 'scripted',
    intent: 'GENERAL_CONVERSATION',
    language: 'en-IN',
    action: null,
  })
  api.fatigueTTS = async () => ({
    audio_base64: 'AAAA',
    format: 'mp3',
    source: 'sarvam',
  })
})

test.afterEach(() => {
  api.createFatigueSession = origApi.createFatigueSession
  api.fatigueChat = origApi.fatigueChat
  api.fatigueTTS = origApi.fatigueTTS
})

const wait = ms => new Promise(r => setTimeout(r, ms))
const finish = async t => { for (let i = 0; i < 3; i++) { await wait(15); const end = t._pendingOnEnd; t._pendingOnEnd = null; end?.() } await wait(15) }
const say = (m, text) => { m.onSpeechEvent({ kind: 'speechstart' }); m.onSpeechEvent({ kind: 'result', finalText: text }) }
/** A drive opens with the language question. */
const begin = async (k, answer = 'English') => {
  k.manager.start('live'); await wait(540); await finish(k.transport)
  k.manager.demoReply(answer); await finish(k.transport); await finish(k.transport)
}
const open = async (extra = {}, timing = {}) => {
  store.set('roadsafe.language', 'en-IN')
  const { transport, calls } = makeMockTransport()
  const kit = makeManager({ transport, extra, ...timing })
  return { ...kit, transport, calls }
}

test('only a clear request switches Sleep Drive off', () => {
  for (const s of ['stop sleep drive', 'Turn off sleep drive please', 'can you turn sleep drive off', 'stop talking', 'Stop listening.', 'be quiet', 'leave me alone', 'स्लीप ड्राइव बंद करो', 'बंद करो', 'चुप हो जाओ', 'sleep drive band karo']) assert.equal(wantsSleepDriveOff(s), true, s)
  for (const s of ['bye', 'never mind', "that's all", 'I have stopped', 'stop at a petrol pump', "don't stop talking", 'do not turn off sleep drive', 'turn off the highway', 'where should I stop', 'the shop is closed', 'no', 'सड़क बंद है', 'बात करना बंद मत करो']) assert.equal(wantsSleepDriveOff(s), false, s)
})
test('subjects do not repeat while others are left', () => {
  const asked = []
  for (let i = 0; i < 14; i++) asked.push(nextTopic('en-IN', asked, 0))
  assert.equal(new Set(asked).size, 14)
  assert.ok(nextTopic('en-IN', asked, 0))
  assert.match(nextTopic('hi-IN', []), /[\u0900-\u097f]/)
  assert.equal(nextTopic('ta-IN', []), null)
})
test('what was said first is answered first, without the language question', async () => {
  const k = await open({ localAnswer: t => /time/.test(t) ? Promise.resolve('About 10 minutes.') : null })
  k.manager.start('live', undefined, undefined, 'how much time is left')
  await wait(540)
  assert.equal(k.getState().awaitingLanguage, false)
  assert.equal(k.getState().history.at(-1).text, 'About 10 minutes.')
  await finish(k.transport)
  assert.equal(k.getState().phase, 'quiet')
})
test('it stays on through "bye" and stops when told to', async () => {
  let off = 0
  const k = await open({ onSwitchOff: () => { off += 1 } })
  await begin(k)
  assert.equal(k.getState().phase, 'quiet')
  say(k.manager, 'okay bye'); await finish(k.transport)
  assert.equal(off, 0); assert.equal(k.getState().phase, 'quiet')
  say(k.manager, 'hey retox, stop sleep drive'); await finish(k.transport)
  assert.equal(off, 1)
})
test('its name alone gets an answer, not a conversation turn', async () => {
  const k = await open()
  await begin(k)
  say(k.manager, 'hey routiq'); await wait(5)
  assert.match(k.getState().history.at(-1).text, /listening/)
})
test('friendly talk: every few minutes, only with AI on, and road noise or an unanswered choice of place do not end it', async () => {
  const realNow = Date.now
  try {
    const k = await open({}, { settings: { chatEveryMs: 45000 } })
    await begin(k)
    let ahead = 0
    Date.now = () => realNow() + ahead
    k.manager.syncJourney({ session_id: 'sess-1', search_context: [{ title: 'Cafe' }], journey_status: 'active' })
    ahead = 50000
    assert.equal(k.manager.canChat(), false, 'gives the driver time to choose')
    k.manager.onSpeechEvent({ kind: 'speechstart' }) // a horn: never followed by words
    ahead = 95000
    assert.equal(k.manager.canChat(), true)
    k.manager.setAi(false)
    assert.equal(k.manager.canChat(), false, 'built-in check-ins only')
    k.manager.setAi(true)
    k.manager.onTransportStatus({ listening: false, micBlocked: true })
    assert.equal(k.manager.canChat(), false)
  } finally { Date.now = realNow }
})

// ── check-ins and the Attention score, through the real conversation ──────────
/** Started, learned, and quiet. */
const driving = async (settings = {}, extra = {}) => {
  const k = await open(extra, { settings: { answerWaitMs: 150, repeatWaitMs: 150, alarmListenMs: 150, ...settings } })
  const spoken = []
  const tts = api.fatigueTTS
  api.fatigueTTS = async text => { spoken.push(text); return tts() }
  let alarms = 0; k.transport.alert = () => { alarms += 1 }
  // Like the real one: off while Routiq speaks and once told to stop, on again after.
  const mic = listening => k.manager.onTransportStatus({ listening, micBlocked: false })
  k.transport.stopListening = () => mic(false)
  k.transport.ask = () => mic(true)
  k.transport.playRemoteAudio = (_a, _b, onEnd) => { mic(false); k.transport._pendingOnEnd = () => { mic(extra.deaf !== true); onEnd() } }
  await begin(k)
  k.attention.heard()
  return { ...k, spoken, alarms: () => alarms, ask: async () => { k.manager.checkIn(Date.now() + 90_000); await finish(k.transport) } }
}
const start = m => m.onSpeechEvent({ kind: 'speechstart' })
const words = (m, finalText, confidence) => m.onSpeechEvent({ kind: 'result', finalText, confidence })

test('a check-in works with AI off and no server at all, and measures when the answer began', async () => {
  const fail = async () => { throw new Error('offline') }
  api.fatigueChat = fail; api.createFatigueSession = fail
  const k = await driving({ answerWaitMs: 3000 })
  k.manager.setAi(false)
  await k.ask()
  assert.equal(k.getState().phase, 'waiting')
  await wait(100); start(k.manager)
  await wait(400) // slow transcription
  words(k.manager, 'all fine'); await finish(k.transport)
  assert.ok(k.attention.lastDelay < 300, `counted ${k.attention.lastDelay} ms`)
  assert.equal(k.attention.score, 100)
  assert.equal(k.getState().phase, 'quiet')
})
test('no answer: asked again, then an alarm that only a voice ends, and still a warning', async () => {
  const k = await driving()
  await k.ask()
  await wait(260)
  assert.match(k.spoken.at(-1), /didn’t hear you/)
  await finish(k.transport); await wait(260)
  assert.equal(k.getState().phase, 'alert'); assert.equal(k.alarms(), 1)
  await wait(2600)
  assert.match(k.spoken.at(-1), /Wake up/)
  await finish(k.transport); await wait(260)
  assert.equal(k.alarms(), 2, 'rings again')
  start(k.manager); await wait(2500); await finish(k.transport)
  start(k.manager); words(k.manager, 'I am here'); await finish(k.transport)
  assert.equal(k.attention.level(), 'WARNING')
  assert.match(k.spoken.at(-1), /stop at the first safe place/)
  assert.equal(k.getState().phase, 'quiet')
})
test('"I am sleepy" is a warning whatever the score, ended by stopping, with nap advice', async () => {
  const k = await driving()
  k.attention.stop = { name: 'Indian Oil', ahead_m: 10_000 }
  start(k.manager); words(k.manager, 'I am feeling very sleepy'); await finish(k.transport)
  assert.equal(k.attention.level(), 'WARNING')
  assert.match(k.spoken.at(-1), /Indian Oil, 10 kilometres ahead/)
  k.manager.checkIn(Date.now() + 61_000); await finish(k.transport)
  assert.match(k.spoken.at(-1), /You told me you’re sleepy.*first safe place/)
  start(k.manager); words(k.manager, 'I have stopped at a petrol pump'); await finish(k.transport)
  assert.match(k.spoken.at(-1), /15 to 20 minute nap/)
  assert.equal(k.attention.stopped, true)
})
test('other words for tired or unwell count too, and saying no does not', async () => {
  for (const [text, level] of [['I need a break, I am tired', 'WARNING'], ['I feel dizzy', 'WARNING'], ['no, not sleepy at all', 'NORMAL'], ['I am not tired', 'NORMAL']]) {
    const k = await driving()
    start(k.manager); words(k.manager, text); await finish(k.transport)
    const got = k.attention.level()
    assert.equal(got === 'WARNING' ? 'WARNING' : 'NORMAL', level, text)
    k.manager.stop()
  }
})
test('an AI reply that clears the driver to carry on is never spoken', async () => {
  const k = await driving()
  api.fatigueChat = async () => ({ reply: 'You are fine to keep driving.', source: 'groq', intent: 'GENERAL_CONVERSATION', language: 'en-IN', action: null })
  start(k.manager); words(k.manager, 'what do you think of my driving'); await finish(k.transport)
  assert.ok(!k.spoken.some(t => /fine to keep driving/.test(t)))
})
test('a loud cabin is said out loud, not sounded as an alarm', async () => {
  const k = await driving()
  for (let i = 0; i < 3; i++) { start(k.manager); words(k.manager, '') }
  await k.ask(); await wait(260)
  assert.match(k.spoken.at(-1), /too noisy/)
  assert.equal(k.alarms(), 0)
  assert.notEqual(k.attention.level(), 'WARNING')
})
test('a microphone that is not listening is not a silent driver', async () => {
  const k = await driving({}, { deaf: true })
  await k.ask(); await wait(260)
  assert.match(k.spoken.at(-1), /couldn’t pick up/)
  assert.equal(k.alarms(), 0)
})
test('words lost to the network still count as an answer', async () => {
  const k = await driving({ answerWaitMs: 2000 })
  await k.ask(); start(k.manager); await wait(100)
  k.manager.onSpeechEvent({ kind: 'error', error: 'network' }); await finish(k.transport)
  assert.equal(k.attention.score, 100)
  assert.match(k.spoken.at(-1), /heard you/)
})
test('with "Speak out loud" off there are no questions, but warnings are still spoken', async () => {
  const k = await driving()
  k.manager.setTts(false)
  const before = k.spoken.length
  await k.ask()
  assert.equal(k.spoken.length, before); assert.equal(k.getState().phase, 'quiet')
  k.manager.disclosed('unwell'); k.manager.checkIn(Date.now() + 61_000); await finish(k.transport)
  assert.match(k.spoken.at(-1), /not feeling well/)
})
test('unanswered friendly talk is not scored; a proper check-in follows', async () => {
  const k = await driving({ learnFirstMs: 1e9, learnMaxAsks: 0 })
  k.manager.issuePrompt('Which song do you like?', 'ai', 'chat'); await finish(k.transport); await wait(260)
  assert.equal(k.attention.score, null)
  assert.equal(k.getState().phase, 'quiet')
  assert.deepEqual(k.attention.next(Date.now() + 11_000), { do: 'ask', why: 'routine' })
})
test('saying they are tired is never dropped: not while Routiq speaks, nor during the language question', async () => {
  const k = await driving()
  k.manager.sayThenListen('Something long.')
  await wait(20); assert.equal(k.getState().phase, 'analyzing')
  k.manager.driverSays('I’m getting tired'); await finish(k.transport)
  assert.equal(k.attention.level(), 'WARNING')
  k.manager.stop()

  store.delete('roadsafe.language')
  const { transport } = makeMockTransport()
  const n = makeManager({ transport })
  n.manager.start('live'); await wait(540)
  assert.equal(n.getState().awaitingLanguage, true)
  n.manager.demoReply('I need a break'); await finish(transport)
  assert.equal(n.getState().phase, 'quiet')
  n.manager.checkIn(Date.now() + 61_000)
  assert.equal(n.getState().phase, 'waiting', 'the warning goes on')
})
test('every drive asks which language, and only a request changes it afterwards', async () => {
  const k = await open()
  k.manager.start('live'); await wait(540)
  assert.equal(k.getState().awaitingLanguage, true, 'also when one was used before')
  await finish(k.transport)
  const realChat = api.fatigueChat
  const sent = []
  api.fatigueChat = async body => { sent.push(body.language); return { reply: 'ठीक है।', source: 'groq', intent: 'GENERAL_CONVERSATION', language: 'en-IN' } }
  try {
    k.manager.demoReply('Hindi'); await finish(k.transport); await finish(k.transport)
    assert.equal(k.getState().language, 'hi-IN')
    say(k.manager, 'I had a long day at work today'); await finish(k.transport)
    assert.deepEqual(sent, ['hi-IN'])
    assert.equal(k.getState().language, 'hi-IN', 'English words, and whatever the server says, change nothing')
    say(k.manager, 'please play some Hindi songs'); await finish(k.transport)
    assert.equal(k.getState().language, 'hi-IN')
    say(k.manager, 'speak in Tamil'); await finish(k.transport)
    assert.equal(k.getState().language, 'ta-IN')
    assert.match(k.getState().history.at(-1).text, /[\u0b80-\u0bff]/)
    assert.equal(k.getState().phase, 'quiet')
    say(k.manager, 'change the language'); await finish(k.transport)
    assert.equal(k.getState().awaitingLanguage, true)
    k.manager.demoReply('English'); await finish(k.transport); await finish(k.transport)
    assert.equal(k.getState().language, 'en-IN')
    assert.match(k.getState().history.at(-1).text, /speak English/)
    assert.equal(k.getState().phase, 'quiet')
  } finally { api.fatigueChat = realChat }
})
