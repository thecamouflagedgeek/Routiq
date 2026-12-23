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
const {
  detectSleepTrigger,
  dizzinessSafetyNotice,
  sleepTriggerNotice,
} = await import('../src/lib/voiceVocabulary.ts')
const { sleepDisclosureReply } = await import('../src/services/conversation/phrases.ts')
const { ConversationManager } = await import('../src/services/conversation/manager.ts')
const { api } = await import('../src/services/api.ts')
const { DEFAULT_THRESHOLDS } = await import('../src/config.ts')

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

async function reachQuiet(transport, manager) {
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
  const hospitalRoute = {
    source: 'live', provider: 'mock', start: [19.07, 72.87], end: [19.05, 72.9],
    distance_km: 1.2, duration_min: 4, geometry: [[19.07, 72.87], [19.05, 72.9]],
    segments: [], overall_score: 80, overall_risk: 'SAFE', overall_color: 'green', hazards: [],
    computed_at: '2026-01-01T00:00:00Z',
  }
  const medicalJourney = {
    session_id: 'sess-1', original_destination: 'Pune Station',
    original_destination_coordinates: [18.5204, 73.8567],
    temporary_destination: null,
    stop_status: 'not_active', journey_status: 'original',
    search_context: [],
    medical_safety_state: 'awaiting_safe_stop_confirmation',
    medical_safety_results_status: 'available',
    safe_stop_confirmed: false,
    medical_safety_hospitals: [{ title: 'City Hospital', address: '1 Hospital Road', lat: 19.05, lon: 72.9, distance_km: 1.2, rating: 4.4, eta_min: 4, emergency_confirmed: true }],
    active_route: { start: [19.07, 72.87], end: [18.52, 73.85], distance_km: 140, duration_min: 200 },
  }
  const medicalReply = {
    reply: `${dizzinessSafetyNotice('en-IN')} These are the verified hospitals I found: City Hospital, 1 Hospital Road, 1.2 km away. I have not started navigation and will not start it while you are still driving and feeling dizzy. Confirm you are safely stopped first.`,
    source: 'scripted', intent: 'MEDICAL_SAFETY', language: 'en-IN',
    action: {
      type: 'medical_safety', severity: 'dizzy',
      state: 'awaiting_safe_stop_confirmation',
      medical_safety_state: 'awaiting_safe_stop_confirmation',
      safe_stop_confirmed: false, navigation_unlocked: false,
      requires_safe_stop_confirmation: true, route_preview: false,
    },
    journey: medicalJourney,
    journey_action: 'none',
    journey_route: null,
  }
  const stopReply = {
    reply: 'Thank you for confirming you are safely stopped. If your vehicle is blocking traffic, switch on your hazard warning lights. City Hospital route is ready. If you feel too unwell to drive yourself, ask a passenger or someone nearby for help.',
    source: 'scripted', intent: 'MEDICAL_SAFETY', language: 'en-IN',
    action: {
      type: 'medical_safety', severity: 'dizzy',
      state: 'hospital_route_ready', medical_safety_state: 'hospital_route_ready',
      safe_stop_confirmed: true, navigation_unlocked: true,
      requires_safe_stop_confirmation: false, route_preview: true,
    },
    journey: { ...medicalJourney, medical_safety_state: 'hospital_route_ready', safe_stop_confirmed: true },
    journey_action: 'none',
    journey_route: hospitalRoute,
  }
  api.fatigueChat = async (req) => {
    chatCalls += 1
    if (req.driver_text && /dizzy/i.test(req.driver_text)) return medicalReply
    if (req.driver_text && /pulled over|safely parked|car is stopped/i.test(req.driver_text)) return stopReply
    return { reply: 'All good.', source: 'scripted', intent: 'GENERAL_CONVERSATION', language: 'en-IN', action: null }
  }
  const { manager, getState } = makeManager(transport)
  await reachQuiet(transport, manager)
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
  assert.equal(getState().lastIntent, 'MEDICAL_SAFETY')
  assert.equal(getState().lastAction?.type, 'medical_safety')
  assert.equal(getState().lastAction?.severity, 'dizzy')
  const afterDizzy = getState().history.filter((h) => h.role === 'routiq')
  assert.match(afterDizzy.at(-1).text, /medical assistance/i)
  assert.match(afterDizzy.at(-1).text, /When you are safely stopped/i)
  assert.equal(getState().lastAction?.state, 'awaiting_safe_stop_confirmation')
  assert.equal(getState().journey.original_destination, 'Pune Station')
  // Finish the pull-over notice, then the backend hospital follow-up.
  transport._pendingOnEnd?.()
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(chatCalls, 1, 'dizziness asks the backend for verified hospitals')
  assert.equal(getState().lastAction?.navigation_unlocked, false)
  assert.equal(getState().lastAction?.requires_safe_stop_confirmation, true)
  assert.equal(getState().journey.medical_safety_state, 'awaiting_safe_stop_confirmation')
  assert.equal(getState().journey.safe_stop_confirmed, false)
  assert.equal(getState().journey.temporary_destination, null)
  assert.equal(getState().journey.original_destination, 'Pune Station')
  assert.equal(getState().journeyRoute, null, 'no route before safe-stop confirmation')
  const hospitalReply = getState().history.filter((h) => h.role === 'routiq').at(-1).text
  assert.match(hospitalReply, /City Hospital/)
  assert.match(hospitalReply, /not started navigation/i)
  transport._pendingOnEnd?.()
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(getState().phase, 'quiet')

  // Explicit confirmation unlocks the hospital route presentation only.
  transport.emitSpeech({ kind: 'result', finalText: "I've pulled over." })
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(chatCalls, 2)
  assert.equal(getState().lastAction?.navigation_unlocked, true)
  assert.equal(getState().journey.medical_safety_state, 'hospital_route_ready')
  assert.equal(getState().journey.safe_stop_confirmed, true)
  assert.equal(getState().journey.original_destination, 'Pune Station')
  assert.equal(getState().journeyRoute?.end[0], 19.05)
  transport._pendingOnEnd?.()
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(getState().phase, 'quiet')

  // A negation is not treated as sleepiness and keeps normal conversation.
  chatCalls = 0
  transport.emitSpeech({ kind: 'result', finalText: "I'm not sleepy" })
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(chatCalls, 1)
  const dizzyTrigger = detectSleepTrigger("I'm feeling dizzy")
  assert.match(sleepDisclosureReply(dizzyTrigger), /medical assistance/i)
})

test('sleepiness without a wake word still starts Sleep Drive while Routiq is listening', async () => {
  const { transport } = makeMockTransport()
  let chatCalls = 0
  api.fatigueChat = async () => { chatCalls += 1; return { reply: 'All good.', source: 'scripted', intent: 'GENERAL_CONVERSATION', language: 'en-IN', action: null } }
  const { manager, getState } = makeManager(transport)
  await reachQuiet(transport, manager)
  chatCalls = 0
  // The wake word is absent, so the whole utterance is the driver's reply.
  transport.emitSpeech({ kind: 'result', finalText: "I'm feeling sleepy" })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(chatCalls, 0, 'detected locally without an LLM call')
  assert.equal(getState().lastIntent, 'FATIGUE_DISCLOSURE')
  assert.equal(getState().lastAction?.type, 'fatigue_check')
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
