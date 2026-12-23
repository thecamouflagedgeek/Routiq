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

const { supportRequest, supportReply } = await import('../src/lib/supportTalk.ts')

const later = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms))
const PUMP = { name: 'HP Petrol Pump', kind: 'fuel', ahead_m: 1200 }

async function driving(stops = { ahead: PUMP }) {
  const { transport } = makeMockTransport()
  const made = makeManager({ transport })
  let server = 0
  api.createFatigueSession = async () => ({ session_id: 'sess-1' })
  api.fatigueChat = async () => { server += 1; return { reply: 'From the server.', source: 'ai', intent: 'GENERAL_CONVERSATION', language: 'en-IN', action: null } }
  const { manager } = made
  manager.language = 'en-IN'
  manager.deps.setActive(true)
  manager.phase = 'quiet'
  manager.deps.attention.start(Date.now())
  manager.deps.attention.stop = stops.ahead
  const say = async (text) => {
    manager.onDriverSpeech(text, 0.95)
    await later()
    const reply = manager.history.filter((h) => h.role === 'routiq').at(-1)?.text ?? ''
    await finish(transport)
    return reply
  }
  return { manager, say, attention: manager.deps.attention, server: () => server }
}

test('the ways a tired driver asks for company or a stop are understood', () => {
  const cases = {
    'Talk to me for a bit': 'talk',
    'Can you talk to me a little until I get there?': 'talk',
    'Keep talking while I find somewhere to stop': 'talk',
    'Tell me something interesting': 'fact',
    'Can you share a fun fact?': 'fact',
    "I'm getting a little nervous": 'nervous',
    'How far is the nearest safe place to stop?': 'stop',
    'How far is the nearest suitable stopping point?': 'stop',
    'Where can I safely pull over?': 'stop',
    'मुझसे बात करो': 'talk',
    'Find petrol nearby': null,
    'How much time is left': null,
    "I'm not nervous": null,
  }
  for (const [text, want] of Object.entries(cases)) assert.equal(supportRequest(text), want, text)
})

test('replies are short, ask nothing, invent no stop and always come back to stopping', () => {
  for (const ask of ['talk', 'fact', 'nervous']) {
    for (const stop of [PUMP, null, undefined]) {
      for (let said = 0; said < 6; said++) {
        const reply = supportReply(ask, { language: 'en-IN', stop, nearM: 3000, severe: false, history: [], said })
        assert.ok(!reply.includes('?'), reply)
        assert.match(reply, /stop|off the road/i, reply)
        assert.ok(reply.split(/\s+/).length <= 60, `${reply.split(/\s+/).length} words: ${reply}`)
        assert.doesNotMatch(reply, /coffee|music|keep driving|safe to drive|available|free parking/i)
        if (!stop) assert.doesNotMatch(reply, /\d+(\.\d)? (km|kilomet|metres ahead)/, 'no made-up stop')
      }
    }
  }
  assert.match(supportReply('stop', { language: 'en-IN', stop: null, nearM: 3000, severe: false, history: [], said: 0 }), /no stop on record/)
})

test('"I\'m feeling sleepy, can you talk to me" is answered with company and the stop ahead', async () => {
  const { say, attention, server, manager } = await driving()
  const first = await say("I'm feeling sleepy. Can you talk to me while I find somewhere safe to stop?")
  assert.match(first, /^Of course\. I’m here with you\./)
  assert.match(first, /pull over and rest/)
  assert.match(first, /HP Petrol Pump is 1\.2 kilometres ahead/)
  assert.equal(attention.level(), 'WARNING')

  const fact = await say('Tell me a fun fact')
  assert.match(fact, /^Of course\. /)
  assert.match(fact, /stop/i)
  const company = await say('Keep talking while I find somewhere to stop')
  assert.match(company, /I’m still with you/)
  assert.notEqual(company, fact, 'a new fact each time')
  assert.match(await say('How far is the nearest suitable stopping point?'), /HP Petrol Pump is 1\.2 kilometres ahead\. Stop there\./)
  assert.match(await say("I'm getting a little nervous"), /That’s understandable/)

  assert.equal(server(), 0, 'nothing waited for the internet')
  assert.equal(attention.level(), 'WARNING', 'talking does not end the warning')
  assert.equal(manager.phase, 'quiet', 'listening again, with nothing demanded')
})

test('a driver fighting sleep is only told to stop', async () => {
  const { say } = await driving()
  await say("I can't stay awake")
  const reply = await say('Tell me a fun fact')
  assert.match(reply, /don’t drive any further than the first safe place/)
  assert.doesNotMatch(reply, /Venus|octopus/i)
})

test('company is allowed while a safe stop is awaited, and opens nothing', async () => {
  const { say, manager } = await driving()
  await say("I'm feeling dizzy right now")
  assert.equal(manager.medicalSafetyGateActive(), true)
  const reply = await say('Can you talk to me a little until I get there?')
  assert.match(reply, /I’m here with you/)
  assert.match(reply, /confirm you are safely stopped/)
  assert.equal(manager.medicalSafetyGateActive(), true)
  assert.equal(manager.lastAction.navigation_unlocked, false)
  assert.match(await say('Start navigation to Goa'), /confirm you are safely stopped before I start navigation/)
  assert.equal(manager.attention.stopped, false, 'standing still or talking is not proof of a stop')
})

test('with no stops looked up, the server searches around the driver', async () => {
  const { say, server } = await driving({})
  const before = server()
  await say('How far is the nearest safe place to stop?')
  assert.equal(server(), before + 1)
})

test('once stopped, ordinary conversation is back', async () => {
  const { say, server } = await driving()
  await say("I'm feeling sleepy")
  assert.match(await say("I've pulled over"), /nap/)
  await say('Tell me a fun fact')
  assert.equal(server(), 1)
})
