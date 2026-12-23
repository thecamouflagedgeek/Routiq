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

const { classifyIntentClient } = await import('../src/services/conversation/phrases.ts')
const {
  DIZZINESS_PULL_OVER_INSTRUCTION,
  SAFE_STOP_CONFIRMATION_PROMPT,
  awaitingSafeStopReminder,
  detectSleepTrigger,
  dizzinessSafetyNotice,
  isSafeStopConfirmation,
  sleepTriggerNotice,
} = await import('../src/lib/voiceVocabulary.ts')
const { ConversationManager } = await import('../src/services/conversation/manager.ts')
const { api } = await import('../src/services/api.ts')

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

function makeMockTransport() {
  const speechCbs = new Set()
  const calls = { start: 0, stop: 0, speak: 0, playRemoteAudio: 0, stopSpeaking: 0, ask: 0, stopListening: 0 }
  const transport = {
    name: 'mock', supported: true,
    start() { calls.start += 1 },
    stop() { calls.stop += 1 },
    ask() { calls.ask += 1 },
    setLanguage() {},
    stopListening() { calls.stopListening += 1 },
    speak(_text, opts) { calls.speak += 1; opts?.onEnd?.() },
    playRemoteAudio(_b64, _fmt, onEnd) { calls.playRemoteAudio += 1; transport._pendingOnEnd = onEnd },
    stopSpeaking() { calls.stopSpeaking += 1; transport._pendingOnEnd = null },
    playMusic() {}, stopMusic() {}, setMusicVolume() {}, alert() {},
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

function makeManager(transport, roadContext = { lat: 19.05, lon: 72.87, gps_status: 'available' }) {
  let active = false
  let driver = baseDriver()
  let lastState = null
  const emergencyCalls = []
  const manager = new ConversationManager({
    emitEvent: async () => driver,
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
    roadContext: () => roadContext,
    onEmergency: (opts) => { emergencyCalls.push(opts ?? {}) },
  })
  liveManagers.push(manager)
  transport.onSpeech((e) => manager.onSpeechEvent(e))
  manager.onTransportStatus({ listening: true, micBlocked: false })
  return { manager, getState: () => lastState, emergencyCalls }
}

test.beforeEach(() => {
  storage.clear()
  api.createFatigueSession = async () => baseDriver()
  api.fatigueChat = async () => ({ reply: 'All good.', source: 'scripted', intent: 'GENERAL_CONVERSATION', language: 'en-IN', action: null })
  api.fatigueTTS = async () => ({ audio_base64: 'AAAA', format: 'mp3', source: 'sarvam' })
})

test.afterEach(() => {
  for (const m of liveManagers) { try { m.stop() } catch { /* ignore */ } }
  liveManagers.length = 0
  api.createFatigueSession = originalApi.createFatigueSession
  api.fatigueChat = originalApi.fatigueChat
  api.fatigueTTS = originalApi.fatigueTTS
})

async function reachQuiet(transport, manager) {
  manager.start('live')
  await delay(650)
  transport._pendingOnEnd?.()
  await delay(40)
  transport.emitSpeech({ kind: 'result', finalText: 'English' })
  await delay(60)
  transport._pendingOnEnd?.()
  await delay(40)
  transport._pendingOnEnd?.()
  await delay(40)
}

// ---------------------------------------------------------------------------
// Shared fixtures: original journey + verified hospital discovery/route
// ---------------------------------------------------------------------------

const ORIGINAL_ROUTE = {
  start: [19.05, 72.87], end: [18.5204, 73.8567],
  geometry: [[19.05, 72.87], [18.5204, 73.8567]],
  distance_km: 148, duration_min: 210, overall_score: 82, overall_risk: 'SAFE',
  overall_color: 'green', source: 'live', provider: 'osrm', computed_at: '2026-01-01T00:00:00Z',
}

const HOSPITAL = {
  title: 'City Hospital', address: '1 Hospital Road', lat: 19.06, lon: 72.88,
  distance_km: 1.4, rating: 4.4, eta_min: 5, emergency_confirmed: true, types: ['hospital'],
}

const AWAITING_ACTION = {
  type: 'medical_safety', severity: 'dizzy',
  state: 'awaiting_safe_stop_confirmation',
  medical_safety_state: 'awaiting_safe_stop_confirmation',
  safe_stop_confirmed: false, navigation_unlocked: false,
  requires_safe_stop_confirmation: true, route_preview: false,
  hospitals: [HOSPITAL],
}

const AWAITING_JOURNEY = {
  session_id: 'sess-1',
  original_destination: 'Pune Station',
  original_destination_coordinates: [18.5204, 73.8567],
  original_route: ORIGINAL_ROUTE,
  temporary_destination: null,
  temporary_route: null,
  active_route: ORIGINAL_ROUTE,
  journey_status: 'original',
  stop_status: 'not_active',
  search_context: [],
  medical_safety_state: 'awaiting_safe_stop_confirmation',
  medical_safety_results_status: 'available',
  safe_stop_confirmed: false,
  medical_safety_hospitals: [HOSPITAL],
}

function awaitingResponse() {
  return {
    reply: `${dizzinessSafetyNotice('en-IN')} These are the verified hospitals I found: City Hospital, 1 Hospital Road, 1.4 km away. I have not started navigation and will not start it while you are still driving and feeling dizzy. Confirm you are safely stopped first.`,
    source: 'scripted', intent: 'MEDICAL_SAFETY', language: 'en-IN',
    action: AWAITING_ACTION, journey: AWAITING_JOURNEY,
    journey_action: 'none', journey_route: null,
  }
}

const ROUTE_PREVIEW = {
  source: 'live', provider: 'mock', start: [19.05, 72.87], end: [19.06, 72.88],
  distance_km: 1.4, duration_min: 5, geometry: [[19.05, 72.87], [19.06, 72.88]],
  segments: [], overall_score: 80, overall_risk: 'SAFE', overall_color: 'green',
  hazards: [], computed_at: '2026-01-01T00:00:00Z',
}

const READY_JOURNEY = {
  ...AWAITING_JOURNEY,
  medical_safety_state: 'hospital_route_ready',
  safe_stop_confirmed: true,
}

const READY_ACTION = {
  ...AWAITING_ACTION,
  state: 'hospital_route_ready',
  medical_safety_state: 'hospital_route_ready',
  safe_stop_confirmed: true,
  navigation_unlocked: true,
  requires_safe_stop_confirmation: false,
  route_preview: true,
}

function readyResponse() {
  return {
    reply: 'Thank you for confirming you are safely stopped. If your vehicle is blocking traffic, switch on your hazard warning lights. These are the verified hospitals I found: City Hospital, 1 Hospital Road, 1.4 km away. A route from your current location to City Hospital is ready: about 1.4 km, roughly 5 minutes. Choose the hospital by name or number to start navigation, or stay stopped and ask someone nearby for help. If you feel too unwell to drive yourself, ask a passenger or someone nearby to drive you or call for help. Do not drive yourself if you feel unsafe.',
    source: 'scripted', intent: 'MEDICAL_SAFETY', language: 'en-IN',
    action: READY_ACTION, journey: READY_JOURNEY,
    journey_action: 'none', journey_route: ROUTE_PREVIEW,
  }
}

const SELECTED_JOURNEY = {
  ...READY_JOURNEY,
  temporary_destination: HOSPITAL,
  temporary_route: ORIGINAL_ROUTE,
  journey_status: 'visiting_stop',
  stop_status: 'en_route',
}

function selectedResponse() {
  return {
    reply: "Sure. I've updated your destination to City Hospital. It's approximately 1.4 km away. I've kept your original destination, Pune Station, saved. If you feel too unwell to drive yourself, ask a passenger or someone nearby to drive you or call for help. Do not drive yourself if you feel unsafe.",
    source: 'scripted', intent: 'MEDICAL_SAFETY', language: 'en-IN',
    action: { ...READY_ACTION, navigation_started: true, selected_hospital: HOSPITAL },
    journey: SELECTED_JOURNEY,
    journey_action: 'select_place', journey_route: ROUTE_PREVIEW,
  }
}

async function reachAwaiting(transport, manager, chatImpl = awaitingResponse) {
  await reachQuiet(transport, manager)
  api.fatigueChat = async (req) => {
    if (req.driver_text && /dizzy/i.test(req.driver_text)) return chatImpl(req)
    return { reply: 'All good.', source: 'scripted', intent: 'GENERAL_CONVERSATION', language: 'en-IN', action: null }
  }
  transport.emitSpeech({ kind: 'result', finalText: "Hey Routiq, I'm feeling dizzy right now." })
  await delay(30)
  transport._pendingOnEnd?.() // finish the immediate pull-over notice
  await delay(30) // backend discovery reply arrives
  transport._pendingOnEnd?.() // finish the hospital information reply
  await delay(30)
}

// ---------------------------------------------------------------------------
// Client gate rules and intent priority
// ---------------------------------------------------------------------------

test('safe-stop confirmation needs an explicit non-negated confirmation, never GPS or traffic', () => {
  for (const text of ["I've pulled over.", "I'm safely parked.", 'The car is stopped.']) {
    assert.equal(isSafeStopConfirmation(text), true, text)
  }
  for (const text of [
    "I'm still driving",
    "I haven't pulled over",
    "I'm not safely parked",
    'The car is not stopped',
    "I'm stopped at a red light",
    'stopped in traffic',
    "What if I said I've pulled over?",
    "I'm dizzy",
  ]) {
    assert.equal(isSafeStopConfirmation(text), false, text)
  }
  assert.ok(classifyIntentClient("I'm feeling dizzy") === 'MEDICAL_SAFETY')
  assert.ok(classifyIntentClient("I'm dizzy and having chest pain") === 'EMERGENCY')
  assert.ok(classifyIntentClient("I'm about to faint") === 'EMERGENCY')
  assert.ok(classifyIntentClient('I have severe weakness') === 'EMERGENCY')
  assert.ok(classifyIntentClient("I'm a little tired. Can you suggest a break?") === 'FATIGUE_DISCLOSURE')
  assert.ok(classifyIntentClient('Tell me something interesting.') === 'COMPANIONSHIP')
})

test('dizziness local notice gives the exact instruction and asks for safe-stop confirmation', () => {
  const notice = sleepTriggerNotice({ kind: 'dizzy', severity: 'severe' }, 'en-IN')
  assert.ok(notice.startsWith(DIZZINESS_PULL_OVER_INSTRUCTION))
  assert.ok(notice.includes(SAFE_STOP_CONFIRMATION_PROMPT))
  assert.match(notice, /pull over somewhere safe and legal/i)
  assert.doesNotMatch(notice, /cafe|coffee|petrol|rest stop/i)
  assert.match(awaitingSafeStopReminder('en-IN'), /confirm you are safely stopped/i)
  assert.match(dizzinessSafetyNotice('hi-IN'), /सुरक्षित/)
  assert.equal(detectSleepTrigger("I'm feeling dizzy")?.kind, 'dizzy')
})

// ---------------------------------------------------------------------------
// Required safety-gate flows
// ---------------------------------------------------------------------------

test('dizziness speaks the exact pull-over instruction immediately, then shows hospitals without navigation', async () => {
  const { transport } = makeMockTransport()
  const { manager, getState, emergencyCalls } = makeManager(transport)
  await reachQuiet(transport, manager)
  let chatCalls = 0
  let lastRequest = null
  api.fatigueChat = async (req) => {
    chatCalls += 1
    lastRequest = req
    return awaitingResponse()
  }

  transport.emitSpeech({ kind: 'result', finalText: "Hey Routiq, I'm feeling dizzy right now." })
  await delay(30)

  assert.equal(chatCalls, 0, 'the pull-over instruction must not wait for the backend')
  assert.equal(emergencyCalls.length, 0)
  assert.equal(getState().lastIntent, 'MEDICAL_SAFETY')
  assert.equal(getState().lastAction?.type, 'medical_safety')
  assert.equal(getState().lastAction?.state, 'awaiting_safe_stop_confirmation')
  assert.equal(getState().lastAction?.navigation_unlocked, false)
  assert.equal(getState().lastAction?.requires_safe_stop_confirmation, true)
  const notice = getState().history.filter((h) => h.role === 'routiq').at(-1).text
  assert.ok(notice.startsWith(DIZZINESS_PULL_OVER_INSTRUCTION))
  assert.match(notice, /When you are safely stopped/i)
  assert.doesNotMatch(notice, /cafe|coffee|petrol|rest stop/i)

  // Finish the notice: backend discovery runs and must not activate navigation.
  transport._pendingOnEnd?.()
  await delay(30)
  assert.equal(chatCalls, 1)
  assert.match(lastRequest.driver_text, /dizzy/i)
  assert.equal(lastRequest.lat, 19.05)
  assert.equal(lastRequest.lon, 72.87)
  assert.equal(lastRequest.gps_status, 'available')
  assert.equal(getState().lastIntent, 'MEDICAL_SAFETY')
  assert.equal(getState().lastAction?.navigation_unlocked, false)
  assert.equal(getState().lastAction?.requires_safe_stop_confirmation, true)
  assert.equal(getState().journey.medical_safety_state, 'awaiting_safe_stop_confirmation')
  assert.equal(getState().journey.safe_stop_confirmed, false)
  assert.equal(getState().journey.temporary_destination, null)
  assert.equal(getState().journey.original_destination, 'Pune Station')
  assert.equal(getState().journeyRoute, null, 'no route may be presented before confirmation')
  const discoveryReply = getState().history.filter((h) => h.role === 'routiq').at(-1).text
  assert.match(discoveryReply, /City Hospital/)
  assert.match(discoveryReply, /not started navigation/i)
  assert.match(discoveryReply, /confirm you are safely stopped/i)

  const saved = JSON.parse(storage.get('roadsafe.activeJourney'))
  assert.equal(saved.state.original_destination, 'Pune Station')
  assert.equal(saved.state.medical_safety_state, 'awaiting_safe_stop_confirmation')
  assert.equal(saved.state.temporary_destination, null)

  transport._pendingOnEnd?.()
  await delay(30)
  assert.equal(getState().phase, 'quiet')
})

test('unrelated turns and place searches are blocked while awaiting confirmation', async () => {
  const { transport } = makeMockTransport()
  const { manager, getState, emergencyCalls } = makeManager(transport)
  await reachAwaiting(transport, manager)
  assert.equal(getState().journey.medical_safety_state, 'awaiting_safe_stop_confirmation')
  assert.equal(getState().phase, 'quiet')

  let chatCalls = 0
  api.fatigueChat = async () => { chatCalls += 1; return awaitingResponse() }
  for (const attempt of [
    'Find a cafe nearby.',
    'Take me to the first hospital.',
    'Navigate to City Hospital.',
    'Tell me something interesting.',
    'Change destination to Goa.',
  ]) {
    transport.emitSpeech({ kind: 'result', finalText: attempt })
    await delay(30)
    assert.equal(chatCalls, 0, `blocked turn must not reach the backend: ${attempt}`)
    assert.equal(getState().lastIntent, 'MEDICAL_SAFETY', attempt)
    assert.equal(getState().lastAction?.type, 'medical_safety', attempt)
    assert.equal(getState().lastAction?.navigation_unlocked, false, attempt)
    assert.equal(getState().lastAction?.requires_safe_stop_confirmation, true, attempt)
    const reply = getState().history.filter((h) => h.role === 'routiq').at(-1).text
    assert.match(reply, /confirm you are safely stopped/i, attempt)
    assert.equal(getState().journey.medical_safety_state, 'awaiting_safe_stop_confirmation', attempt)
    assert.equal(getState().journey.safe_stop_confirmed, false, attempt)
    assert.equal(getState().journey.temporary_destination, null, attempt)
    assert.equal(getState().journey.original_destination, 'Pune Station', attempt)
    assert.equal(getState().journeyRoute, null, attempt)
    transport._pendingOnEnd?.()
    await delay(30)
  }
  assert.equal(emergencyCalls.length, 0)
})

test('fresh GPS coordinates and zero speed alone never unlock hospital navigation', async () => {
  const { transport } = makeMockTransport()
  const roadContext = { lat: 19.05, lon: 72.87, gps_status: 'available' }
  const { manager, getState } = makeManager(transport, roadContext)
  await reachAwaiting(transport, manager)

  // The vehicle is stationary at the same coordinates: still not proof of a safe stop.
  roadContext.speed = 0
  roadContext.speed_kmh = 0
  roadContext.lat = 19.05
  roadContext.lon = 72.87
  await delay(120)
  assert.equal(getState().journey.medical_safety_state, 'awaiting_safe_stop_confirmation')
  assert.equal(getState().journey.safe_stop_confirmed, false)
  assert.equal(getState().journey.temporary_destination, null)

  let chatCalls = 0
  api.fatigueChat = async () => { chatCalls += 1; return awaitingResponse() }
  for (const attempt of ["I'm still driving", "I'm stopped at a red light."]) {
    transport.emitSpeech({ kind: 'result', finalText: attempt })
    await delay(30)
    assert.equal(chatCalls, 0, attempt)
    assert.match(getState().history.filter((h) => h.role === 'routiq').at(-1).text, /confirm you are safely stopped/i)
    assert.equal(getState().journey.medical_safety_state, 'awaiting_safe_stop_confirmation', attempt)
    assert.equal(getState().journey.safe_stop_confirmed, false, attempt)
    assert.equal(getState().journeyRoute, null, attempt)
    transport._pendingOnEnd?.()
    await delay(30)
  }
  assert.equal(chatCalls, 0)
})

test('explicit safe-stop confirmation unlocks route presentation without auto-activating navigation', async () => {
  const { transport } = makeMockTransport()
  const { manager, getState, emergencyCalls } = makeManager(transport)
  await reachAwaiting(transport, manager)

  let chatCalls = 0
  let lastRequest = null
  api.fatigueChat = async (req) => {
    chatCalls += 1
    lastRequest = req
    if (/pulled over|safely parked|car is stopped/i.test(req.driver_text || '')) return readyResponse()
    if (/City Hospital/i.test(req.driver_text || '')) return selectedResponse()
    return { reply: 'All good.', source: 'scripted', intent: 'GENERAL_CONVERSATION', language: 'en-IN', action: null }
  }

  transport.emitSpeech({ kind: 'result', finalText: "I've pulled over." })
  await delay(30)
  assert.equal(chatCalls, 1)
  assert.equal(lastRequest.driver_text, "I've pulled over.")
  assert.equal(lastRequest.journey?.medical_safety_state, 'awaiting_safe_stop_confirmation')
  assert.equal(getState().lastIntent, 'MEDICAL_SAFETY')
  assert.equal(getState().lastAction?.navigation_unlocked, true)
  assert.equal(getState().lastAction?.requires_safe_stop_confirmation, false)
  assert.equal(getState().journey.medical_safety_state, 'hospital_route_ready')
  assert.equal(getState().journey.safe_stop_confirmed, true)
  // Route is ready for selection, NOT installed as active navigation.
  assert.equal(getState().journey.temporary_destination, null)
  assert.equal(getState().journey.original_destination, 'Pune Station')
  assert.equal(getState().journeyRoute?.end[0], 19.06)
  assert.equal(getState().journeyRoute?.start[0], 19.05)
  const reply = getState().history.filter((h) => h.role === 'routiq').at(-1).text
  assert.match(reply, /Thank you for confirming you are safely stopped/i)
  assert.match(reply, /hazard warning lights/i)
  assert.match(reply, /City Hospital/)
  assert.match(reply, /ask a passenger/i)
  const saved = JSON.parse(storage.get('roadsafe.activeJourney'))
  assert.equal(saved.state.original_destination, 'Pune Station')
  assert.equal(saved.state.temporary_destination, null)

  transport._pendingOnEnd?.()
  await delay(30)

  // Driver can now choose the verified hospital route; original destination stays saved.
  transport.emitSpeech({ kind: 'result', finalText: 'Take me to City Hospital.' })
  await delay(30)
  assert.equal(chatCalls, 2)
  assert.equal(getState().journey.temporary_destination.title, 'City Hospital')
  assert.equal(getState().journey.original_destination, 'Pune Station')
  assert.equal(getState().journey.original_destination_coordinates[0], 18.5204)
  assert.equal(getState().journeyRoute?.end[0], 19.06)
  assert.match(getState().history.filter((h) => h.role === 'routiq').at(-1).text, /kept your original destination, Pune Station, saved/i)
  assert.equal(emergencyCalls.length, 0)
  transport._pendingOnEnd?.()
  await delay(30)
})

test('severe medical symptoms trigger Emergency Mode before any hospital discovery or navigation', async () => {
  for (const phrase of ["I'm feeling dizzy and having chest pain", "I'm about to faint"]) {
    const { transport } = makeMockTransport()
    const { manager, getState, emergencyCalls } = makeManager(transport)
    await reachQuiet(transport, manager)
    let chatCalls = 0
    api.fatigueChat = async () => { chatCalls += 1; return awaitingResponse() }

    transport.emitSpeech({ kind: 'result', finalText: phrase })
    await delay(30)
    assert.equal(chatCalls, 0, `emergency must not wait for hospital discovery: ${phrase}`)
    assert.equal(getState().lastIntent, 'EMERGENCY', phrase)
    assert.equal(getState().lastAction?.type, 'emergency', phrase)
    assert.equal(getState().lastAction?.simulated_call, true, phrase)
    assert.equal(getState().lastAction?.emergency_number, '112', phrase)
    const spoken = getState().history.filter((h) => h.role === 'routiq').at(-1).text
    assert.match(spoken, /stop safely/i)
    assert.match(spoken, /Activating emergency assistance/)
    assert.doesNotMatch(spoken, /hospital route|drive to the hospital/i)
    assert.equal(getState().journeyRoute, null)
    transport._pendingOnEnd?.()
    await delay(20)
    assert.equal(emergencyCalls.length, 1, phrase)
    assert.equal(emergencyCalls[0].autoDemoCall, true, phrase)
  }
})

test('emergency help wins even when the dizziness gate is closed and backend chat fails', async () => {
  const { transport } = makeMockTransport()
  const { manager, getState, emergencyCalls } = makeManager(transport)
  await reachAwaiting(transport, manager)

  let chatCalls = 0
  api.fatigueChat = async () => { chatCalls += 1; throw new Error('offline') }
  transport.emitSpeech({ kind: 'result', finalText: "I'm dizzy and can't breathe" })
  await delay(30)
  assert.equal(chatCalls, 0, 'emergency must not depend on a backend or hospital search')
  assert.equal(getState().lastIntent, 'EMERGENCY')
  assert.equal(getState().lastAction?.type, 'emergency')
  assert.equal(getState().lastAction?.simulated_call, true)
  assert.equal(getState().lastAction?.emergency_number, '112')
  transport._pendingOnEnd?.()
  await delay(20)
  assert.equal(emergencyCalls.length, 1)
  assert.equal(emergencyCalls[0].autoDemoCall, true)
  assert.doesNotMatch(getState().history.filter((h) => h.role === 'routiq').at(-1).text, /hospital route|drive to the hospital/i)
})

test('ordinary fatigue, companionship and navigation remain unaffected without dizziness', async () => {
  const { transport } = makeMockTransport()
  const { manager, getState, emergencyCalls } = makeManager(transport)
  await reachQuiet(transport, manager)

  let chatCalls = 0
  api.fatigueChat = async () => {
    chatCalls += 1
    return {
      reply: "Of course! Here's something interesting: an octopus has three hearts.",
      source: 'scripted', intent: 'COMPANIONSHIP', language: 'en-IN', action: null,
    }
  }
  transport.emitSpeech({ kind: 'result', finalText: 'Tell me something interesting.' })
  await delay(30)
  assert.equal(chatCalls, 1)
  assert.equal(getState().lastIntent, 'COMPANIONSHIP')
  assert.equal(getState().lastAction, null)
  assert.match(getState().history.filter((h) => h.role === 'routiq').at(-1).text, /interesting/i)
  transport._pendingOnEnd?.()
  await delay(30)

  // Ordinary sleepiness keeps the existing fatigue flow, not the dizziness gate.
  transport.emitSpeech({ kind: 'result', finalText: "I'm feeling sleepy" })
  await delay(30)
  assert.equal(getState().lastIntent, 'FATIGUE_DISCLOSURE')
  assert.equal(getState().lastAction?.type, 'fatigue_check')
  assert.equal(getState().journey, null)
  transport._pendingOnEnd?.()
  await delay(30)

  // Until they stop, company is brief, on the phone, and ends with stopping.
  transport.emitSpeech({ kind: 'result', finalText: 'Tell me something interesting.' })
  await delay(30)
  assert.equal(chatCalls, 1, 'not handed to the AI while the driver should be stopping')
  assert.equal(getState().lastIntent, 'COMPANIONSHIP')
  assert.equal(getState().lastAction, null)
  assert.match(getState().history.filter((h) => h.role === 'routiq').at(-1).text, /^Of course\. .*stop/i)
  assert.equal(getState().journeyRoute, null)
  assert.equal(emergencyCalls.length, 0)
  transport._pendingOnEnd?.()
  await delay(30)
  assert.equal(getState().phase, 'quiet')
})
