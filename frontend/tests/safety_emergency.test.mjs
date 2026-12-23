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

const { classifyIntentClient, isCompanionshipRequestClient } = await import('../src/services/conversation/phrases.ts')
const { dizzinessSafetyNotice, isEmergencyDisclosure, isMedicalSafetyDisclosure, detectSleepTrigger } = await import('../src/lib/voiceVocabulary.ts')
const {
  DEMO_CALL_WARNING,
  DEMO_EMERGENCY_NUMBER,
  SIM_CALL_CONNECTED_MS,
  SIM_CALL_RINGING_MS,
  isSimulatedCall,
  simCallPhaseAt,
  simCallStatusLabel,
} = await import('../src/lib/emergencyDemo.ts')
const { ConversationManager } = await import('../src/services/conversation/manager.ts')
const { api } = await import('../src/services/api.ts')
const { DEFAULT_THRESHOLDS } = await import('../src/config.ts')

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
let sessionCreatesCount = 0

function baseDriver() {
  return {
    session_id: 'sess-1', mode: 'live', state: 'NORMAL', fatigue_risk: 0.1, engagement: 1,
    confidence: 1, recent_delayed_responses: 0, silence_detected: false, baseline_latency_ms: 1200,
    evidence: [], conversation_state: 'QUIET_MONITORING', last_question: '', language: 'auto',
    last_intent: '', driver_initiated_count: 0, message: '', audio_healthy: true,
    cooldown_remaining_s: 0, interventions_triggered: 0, questions_asked: 0, recent_log: [], simulated: false,
    sessions: undefined,
  }
}

function makeManager(transport, roadContext = { lat: 19.05, lon: 72.87, gps_status: 'available' }) {
  let active = false
  let driver = baseDriver()
  let lastState = null
  const emergencyCalls = []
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
  sessionCreatesCount = 0
  api.createFatigueSession = async () => { sessionCreatesCount += 1; return baseDriver() }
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
// Intent priority and guards
// ---------------------------------------------------------------------------

test('intent priority: dizziness, severe medical, fatigue, companionship and emergency', () => {
  assert.equal(classifyIntentClient("Hey Routiq, I'm feeling dizzy right now."), 'MEDICAL_SAFETY')
  assert.equal(classifyIntentClient("I'm dizzy and need a hospital."), 'MEDICAL_SAFETY')
  assert.equal(classifyIntentClient("I'm feeling sleepy. Can you tell me something interesting?"), 'FATIGUE_DISCLOSURE')
  assert.equal(classifyIntentClient("I'm a little tired. Can you suggest a break?"), 'FATIGUE_DISCLOSURE')
  assert.equal(classifyIntentClient("I'm dizzy and having chest pain"), 'EMERGENCY')
  assert.equal(classifyIntentClient('Tell me something interesting.'), 'COMPANIONSHIP')
  assert.equal(classifyIntentClient('Can you talk to me a bit more?'), 'COMPANIONSHIP')
  assert.equal(classifyIntentClient('Tell me another one.'), 'COMPANIONSHIP')
  assert.equal(classifyIntentClient('Please contact somebody immediately.'), 'EMERGENCY')
  assert.equal(classifyIntentClient('Call 112.'), 'EMERGENCY')
  assert.equal(classifyIntentClient('I need emergency help.'), 'EMERGENCY')
  assert.equal(classifyIntentClient("I'm having a medical emergency."), 'EMERGENCY')
  assert.equal(classifyIntentClient('I need immediate assistance.'), 'EMERGENCY')
  // Negated/hypothetical sentences are not disclosures.
  assert.equal(classifyIntentClient("I'm not dizzy"), 'GENERAL_CONVERSATION')
  assert.equal(classifyIntentClient('What if I felt dizzy?'), 'GENERAL_CONVERSATION')
  assert.equal(classifyIntentClient("I'm not sleepy"), 'GENERAL_CONVERSATION')
  assert.equal(classifyIntentClient("I'm not having an emergency"), 'GENERAL_CONVERSATION')
  assert.equal(classifyIntentClient('What if I called 112?'), 'GENERAL_CONVERSATION')
  // Companionship requests never become safety or emergency.
  for (const text of ['Tell me something interesting.', 'Tell me a short story.', "Let's talk about technology.", 'Ask me something interesting.']) {
    assert.equal(classifyIntentClient(text), 'COMPANIONSHIP', text)
  }
  assert.ok(isEmergencyDisclosure('Call 112.'))
  assert.ok(isMedicalSafetyDisclosure("I'm feeling dizzy"))
  assert.equal(detectSleepTrigger("I'm feeling dizzy")?.kind, 'dizzy')
  assert.ok(isCompanionshipRequestClient('Tell me another one'))
})

// ---------------------------------------------------------------------------
// Dizziness -> local safety + backend hospital follow-up
// ---------------------------------------------------------------------------

test('dizziness speaks pull-over advice immediately, then shows verified hospital info without activating navigation', async () => {
  const { transport } = makeMockTransport()
  const { manager, getState, emergencyCalls } = makeManager(transport)
  await reachQuiet(transport, manager)
  assert.equal(getState().phase, 'quiet')

  const hospital = {
    title: 'City Hospital', address: '1 Hospital Road', lat: 19.06, lon: 72.88,
    distance_km: 1.4, rating: 4.4, eta_min: 5, emergency_confirmed: true,
  }
  const medicalJourney = {
    session_id: 'sess-1',
    original_destination: 'Pune Station',
    original_destination_coordinates: [18.5204, 73.8567],
    temporary_destination: null,
    stop_status: 'not_active',
    journey_status: 'original',
    search_context: [],
    medical_safety_state: 'awaiting_safe_stop_confirmation',
    medical_safety_results_status: 'available',
    safe_stop_confirmed: false,
    medical_safety_hospitals: [hospital],
    active_route: { start: [19.05, 72.87], end: [18.5204, 73.8567], distance_km: 148, duration_min: 210 },
  }
  let chatCalls = 0
  let lastRequest = null
  api.fatigueChat = async (req) => {
    chatCalls += 1
    lastRequest = req
    return {
      reply: `${dizzinessSafetyNotice('en-IN')} These are the verified hospitals I found: First: City Hospital, 1 Hospital Road, 1.4 km away, rated 4.4, about 5 minutes by road, provider lists emergency services. I have not started navigation and will not start it while you are still driving and feeling dizzy. Confirm you are safely stopped first.`,
      source: 'scripted', intent: 'MEDICAL_SAFETY', language: 'en-IN',
      action: {
        type: 'medical_safety', severity: 'dizzy',
        state: 'awaiting_safe_stop_confirmation',
        medical_safety_state: 'awaiting_safe_stop_confirmation',
        safe_stop_confirmed: false, navigation_unlocked: false,
        requires_safe_stop_confirmation: true, route_preview: false,
        hospitals: [hospital],
      },
      journey: medicalJourney,
      journey_action: 'none',
      journey_route: null,
    }
  }

  transport.emitSpeech({ kind: 'result', finalText: "Hey Routiq, I'm feeling dizzy right now." })
  await delay(30)
  // Immediate local safety response; no generic cafe search or LLM wait.
  assert.equal(chatCalls, 0, 'pull-over notice does not wait for the backend')
  assert.equal(getState().lastIntent, 'MEDICAL_SAFETY')
  assert.equal(getState().lastAction?.type, 'medical_safety')
  assert.equal(getState().lastAction?.state, 'awaiting_safe_stop_confirmation')
  assert.equal(getState().lastAction?.navigation_unlocked, false)
  const notice = getState().history.filter((h) => h.role === 'routiq').at(-1).text
  assert.match(notice, /pull over somewhere safe and legal/i)
  assert.match(notice, /slow down carefully/i)
  assert.match(notice, /When you are safely stopped/i)
  assert.doesNotMatch(notice, /hazard warning lights/i)
  assert.doesNotMatch(notice, /cafe|coffee|restaurant|petrol|rest stop/i)
  assert.equal(emergencyCalls.length, 0)

  // After the notice finishes, the backend asks for verified hospitals from GPS.
  transport._pendingOnEnd?.()
  await delay(30)
  assert.equal(chatCalls, 1)
  assert.match(lastRequest.driver_text, /dizzy/i)
  assert.equal(lastRequest.lat, 19.05)
  assert.equal(lastRequest.lon, 72.87)
  assert.equal(lastRequest.gps_status, 'available')
  assert.equal(getState().lastAction?.type, 'medical_safety')
  assert.equal(getState().lastAction?.navigation_unlocked, false)
  assert.equal(getState().lastAction?.requires_safe_stop_confirmation, true)
  assert.equal(getState().journey.original_destination, 'Pune Station')
  assert.equal(getState().journey.medical_safety_state, 'awaiting_safe_stop_confirmation')
  assert.equal(getState().journey.safe_stop_confirmed, false)
  assert.equal(getState().journey.temporary_destination, null)
  assert.equal(getState().journeyRoute, null, 'no route before safe-stop confirmation')
  const discovery = getState().history.filter((h) => h.role === 'routiq').at(-1).text
  assert.match(discovery, /City Hospital/)
  assert.match(discovery, /not started navigation/i)
  const saved = JSON.parse(storage.get('roadsafe.activeJourney'))
  assert.equal(saved.state.original_destination, 'Pune Station')
  assert.equal(saved.state.temporary_destination, null)
  assert.equal(saved.state.medical_safety_state, 'awaiting_safe_stop_confirmation')
  transport._pendingOnEnd?.()
  await delay(30)
  assert.equal(getState().phase, 'quiet')
})

test('emergency request interrupts conversation, hands off once, and never places a real call', async () => {
  const { transport } = makeMockTransport()
  const { manager, getState, emergencyCalls } = makeManager(transport)
  await reachQuiet(transport, manager)
  let chatCalls = 0
  api.fatigueChat = async () => { chatCalls += 1; return { reply: 'All good.', source: 'scripted', intent: 'GENERAL_CONVERSATION', language: 'en-IN', action: null } }

  transport.emitSpeech({ kind: 'result', finalText: 'Please contact somebody immediately.' })
  await delay(30)
  assert.equal(chatCalls, 0, 'emergency does not wait for ordinary chat processing')
  assert.equal(getState().lastIntent, 'EMERGENCY')
  assert.equal(getState().lastAction?.type, 'emergency')
  assert.equal(getState().lastAction?.simulated_call, true)
  assert.equal(getState().lastAction?.emergency_number, '112')
  const spoken = getState().history.filter((h) => h.role === 'routiq').at(-1).text
  assert.match(spoken, /Activating emergency assistance/)
  // Finish the spoken acknowledgement; Emergency Mode opens with auto demo.
  transport._pendingOnEnd?.()
  await delay(20)
  assert.equal(emergencyCalls.length, 1)
  assert.equal(emergencyCalls[0].autoDemoCall, true)
  assert.match(emergencyCalls[0].message, /Activating emergency assistance/)
  // Repeated phrases never create a second call state.
  transport.emitSpeech({ kind: 'result', finalText: 'Call 112.' })
  transport.emitSpeech({ kind: 'result', finalText: 'I need emergency help.' })
  transport._pendingOnEnd?.()
  await delay(30)
  assert.equal(emergencyCalls.length, 1)
  assert.equal(getState().lastAction?.type, 'emergency')
})

test('backend emergency action remains authoritative even for a non-emergency local phrase', async () => {
  const { transport } = makeMockTransport()
  const { manager, emergencyCalls } = makeManager(transport)
  await reachQuiet(transport, manager)
  api.fatigueChat = async () => ({
    reply: 'I understand. Activating emergency assistance.',
    source: 'scripted', intent: 'EMERGENCY', language: 'en-IN',
    action: { type: 'emergency', simulated_call: true, emergency_number: '112' },
  })
  manager.driverSays('Tell me a story')
  await delay(40)
  transport._pendingOnEnd?.()
  await delay(20)
  assert.equal(emergencyCalls.length, 1)
  assert.equal(emergencyCalls[0].autoDemoCall, true)
})

test('repeated direct emergency phrases do not duplicate the manager hand-off', async () => {
  const { transport } = makeMockTransport()
  const { manager, emergencyCalls } = makeManager(transport)
  await reachQuiet(transport, manager)
  api.fatigueChat = async () => { throw new Error('chat must not be called for an emergency') }
  manager.driverSays('Call 112.')
  await delay(20)
  transport._pendingOnEnd?.()
  await delay(20)
  manager.driverSays('Call 112.')
  manager.driverSays('I need immediate assistance.')
  await delay(20)
  transport._pendingOnEnd?.()
  await delay(20)
  assert.equal(emergencyCalls.length, 1)
})

// ---------------------------------------------------------------------------
// Simulated Emergency Mode presentation contract
// ---------------------------------------------------------------------------

test('simulated call state starts at calling, moves to ringing and connected, and is labelled demo only', () => {
  assert.equal(DEMO_EMERGENCY_NUMBER, '112')
  assert.match(DEMO_CALL_WARNING, /DEMO SIMULATION — NO EMERGENCY CALL HAS BEEN PLACED\./)
  assert.equal(simCallPhaseAt(0), 'calling')
  assert.equal(simCallPhaseAt(SIM_CALL_RINGING_MS - 1), 'calling')
  assert.equal(simCallPhaseAt(SIM_CALL_RINGING_MS), 'ringing')
  assert.equal(simCallPhaseAt(SIM_CALL_CONNECTED_MS), 'connected')
  assert.match(simCallStatusLabel('calling'), /Calling/)
  assert.match(simCallStatusLabel('connected'), /demo simulation only/i)
  assert.equal(isSimulatedCall({ phase: 'calling', startedAt: 1 }), true)
  assert.equal(isSimulatedCall(null), false)
})

test('Emergency page auto-starts the demo call without a button and contains no tel: dialing URL', () => {
  const file = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/pages/Emergency.tsx'), 'utf8')
  assert.match(file, /autoDemo/)
  assert.match(file, /if \(!autoDemo \|\| autoStartedRef\.current\) return/)
  assert.match(file, /startSimulatedCall\(\)/)
  assert.match(file, /void activate\(false\)/)
  assert.match(file, /DEMO_CALL_WARNING/)
  assert.match(file, /Calling \{number\}\.\.\./)
  assert.match(file, /Emergency assistance activated\./)
  assert.match(file, /Simulated call status/)
  assert.match(file, /Location sharing:/)
  assert.doesNotMatch(file, /tel:/, 'no real telephone dialing URL may exist')
  assert.doesNotMatch(file, /window\.open\(/, 'no automatic external window may be opened')
  const app = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/App.tsx'), 'utf8')
  assert.match(app, /auto=demo/)
  assert.match(app, /opts\?\.autoDemoCall/)
  const assist = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/components/RoutiqAssist.tsx'), 'utf8')
  assert.ok(
    assist.indexOf('isEmergencyDisclosure(text)') < assist.indexOf('detectSleepTrigger(text)'),
    'emergency detection must precede sleepiness/dizziness handling',
  )
  assert.match(assist, /autoDemoCall: true/)
  const dashboard = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/pages/Dashboard.tsx'), 'utf8')
  assert.ok(
    dashboard.indexOf('isEmergencyDisclosure(command)') < dashboard.indexOf('detectSleepTrigger(command)'),
    'wake-word emergency must precede sleepiness/dizziness handling',
  )
})
