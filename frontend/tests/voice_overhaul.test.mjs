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
const { isInterimTtsEcho, isTtsEcho } = await import('../src/services/conversation/phrases.ts')
const { trimSilence } = await import('../src/services/audio/sarvamCapture.ts')
const { api } = await import('../src/services/api.ts')
const { DEFAULT_THRESHOLDS } = await import('../src/config.ts')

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

function makeManager({ transport, inactivityCheckInMs = 120_000, checkInCooldownMs = 60_000, thresholds = DEFAULT_THRESHOLDS } = {}) {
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
  const manager = new ConversationManager({
    emitEvent: async (ev) => {
      events.push(ev)
      return driver
    },
    thresholds: () => thresholds,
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
    inactivityCheckInMs,
    checkInCooldownMs,
  })
liveManagers.push(manager)
  // Simulate a healthy transport status so the watchdog stays quiet in tests.
  manager.onTransportStatus({ listening: true, micBlocked: false })
  return {
    manager,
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

test('barge-in: saying "English" during TTS cancels once and selects language without repeating prompt', async () => {
  const { transport, calls } = makeMockTransport()
  const { manager, events, getState } = makeManager({ transport })
  const off = transport.onSpeech((e) => manager.onSpeechEvent(e))

  manager.start('live')
  // Wait for 500ms askLanguage timer + fatigueTTS promise
  await new Promise((r) => setTimeout(r, 600))
  assert.equal(getState().awaitingLanguage, true)
  assert.equal(getState().expectedResponse, 'language_selection')
  assert.equal(getState().speaking, true)

  const stopSpeakingBefore = calls.stopSpeaking
  // Simulate driver saying "English" > 700ms after speechstart while TTS is still playing
  transport.emitSpeech({ kind: 'speechstart' })
  await new Promise((r) => setTimeout(r, 800))
  transport.emitSpeech({ kind: 'result', finalText: 'English', confidence: 0.95 })
  await new Promise((r) => setTimeout(r, 30))

  assert.equal(calls.stopSpeaking - stopSpeakingBefore, 2) // 1 from bargeIn, 1 from speakText(languageConfirm)
  assert.equal(events.filter((e) => e.event_type === 'tts_interrupted').length, 1)
  assert.equal(getState().language, 'en-IN')
  assert.equal(getState().awaitingLanguage, false)
  // Language prompt was not repeated
  const routiqTurns = getState().history.filter((h) => h.role === 'routiq').map((h) => h.text)
  assert.equal(routiqTurns.filter((t) => t.includes('Which language')).length, 0)

  off()
  manager.stop()
})

test('TTS echo is ignored both during and shortly after playback', async () => {
  const prompt = 'First, which language would you like me to speak in? You can say English, Hindi, Tamil.'
  assert.equal(isTtsEcho(prompt, prompt), true)
  assert.equal(isInterimTtsEcho('which language', prompt), true)
  assert.equal(isTtsEcho('English', prompt), false)

  const { transport } = makeMockTransport()
  const { manager, getState } = makeManager({ transport })
  const off = transport.onSpeech((e) => manager.onSpeechEvent(e))
  manager.start('live')
  await new Promise((r) => setTimeout(r, 600))

  transport.emitSpeech({ kind: 'speechstart' })
  transport.emitSpeech({ kind: 'result', finalText: 'First, which language would you like me to speak in?' })
  await new Promise((r) => setTimeout(r, 20))

  // Still awaiting language; echo did not trigger barge-in or turn
  assert.equal(getState().awaitingLanguage, true)
  assert.equal(getState().speaking, true)

  off()
  manager.stop()
})

test('duplicate and stale transcripts are ignored and STT errors recover cleanly', async () => {
  const { transport, calls } = makeMockTransport()
  let chatCalls = 0
  let resolveSlowChat
  api.fatigueChat = async (req) => {
    if (req.intent === 'question') {
      return { reply: 'How is the road?', source: 'scripted', intent: 'PROACTIVE_CHECKIN', language: 'en-IN' }
    }
    chatCalls += 1
    if (chatCalls === 1) {
      return new Promise((res) => { resolveSlowChat = res })
    }
    return { reply: 'Got it.', source: 'scripted', intent: 'GENERAL_CONVERSATION', language: 'en-IN' }
  }

  const { manager, getState } = makeManager({ transport })
  const off = transport.onSpeech((e) => manager.onSpeechEvent(e))
  manager.start('live')
  await new Promise((r) => setTimeout(r, 600))
  // Answer language selection
  transport.emitSpeech({ kind: 'result', finalText: 'English' })
  await new Promise((r) => setTimeout(r, 30))
  // Finish confirm + intro
  transport._pendingOnEnd?.()
  await new Promise((r) => setTimeout(r, 20))
  transport._pendingOnEnd?.()
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(getState().phase, 'quiet')

  // Duplicate transcript within 1500ms is ignored
  transport.emitSpeech({ kind: 'result', finalText: 'Check cafes' })
  transport.emitSpeech({ kind: 'result', finalText: 'Check cafes' })
  assert.equal(chatCalls, 1)

  // Pause & resume invalidates the in-flight slow chat response (stale turn dropped)
  manager.pause()
  resolveSlowChat?.({ reply: 'Stale reply', source: 'scripted', intent: 'GENERAL_CONVERSATION', language: 'en-IN' })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(getState().phase, 'paused')

  manager.resume()
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(getState().phase, 'quiet')

  // STT error recovers and re-arms listening without getting stuck in analyzing
  const askBefore = calls.ask
  transport.emitSpeech({ kind: 'error', error: 'asr_error' })
  await new Promise((r) => setTimeout(r, 30))
  assert.notEqual(getState().phase, 'analyzing')
  assert.ok(calls.ask > askBefore)

  off()
  manager.stop()
})

test('fatigue check-in: suppressed during active states, fires after inactivity, resets on speech, and escalates on unanswered safety check', async () => {
  const { transport } = makeMockTransport()
  const { manager, events, getState } = makeManager({
    transport,
    inactivityCheckInMs: 120,
    checkInCooldownMs: 120,
    thresholds: { ...DEFAULT_THRESHOLDS, max_wait_seconds: 0.15 },
  })
  const off = transport.onSpeech((e) => manager.onSpeechEvent(e))

  manager.start('live')
  await new Promise((r) => setTimeout(r, 600))
  transport.emitSpeech({ kind: 'result', finalText: 'English' })
  await new Promise((r) => setTimeout(r, 20))
  transport._pendingOnEnd?.() // finish confirm
  await new Promise((r) => setTimeout(r, 20))
  transport._pendingOnEnd?.() // finish intro
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(getState().phase, 'quiet')

  // Driver speaking suppresses check-in and resets inactivity timer
  transport.emitSpeech({ kind: 'speechstart' })
  await new Promise((r) => setTimeout(r, 150))
  assert.equal(events.filter((e) => e.event_type === 'prompt_issued').length, 1) // only opening language prompt so far

  // End driver speech; wait past inactivity (scheduler ticks every 2000ms, or call force check via timer)
  transport.emitSpeech({ kind: 'result', finalText: 'All good' })
  await new Promise((r) => setTimeout(r, 30))
  transport._pendingOnEnd?.()

  // Wait for 2s scheduler tick after inactivityMs (120ms)
  await new Promise((r) => setTimeout(r, 2200))
  const prompts = events.filter((e) => e.event_type === 'prompt_issued')
  assert.ok(prompts.length >= 2, 'expected ordinary check-in after genuine inactivity')

  // Unanswered explicit safety check must still retry and escalate
  transport._pendingOnEnd?.() // finish check-in TTS so response timer starts
  await new Promise((r) => setTimeout(r, 250))
  // First timeout -> retry prompt; finish retry TTS and let second timeout escalate
  transport._pendingOnEnd?.()
  await new Promise((r) => setTimeout(r, 250))
  const timeouts = events.filter((e) => e.event_type === 'silence_timeout')
  const escalations = events.filter((e) => e.event_type === 'intervention_triggered')
  assert.ok(timeouts.length >= 2)
  assert.ok(escalations.length >= 1)

  off()
  manager.stop()
})

test('short interim language answer barges in during TTS and is not echo', async () => {
  const { transport, calls } = makeMockTransport()
  const { manager, getState } = makeManager({ transport })
  const off = transport.onSpeech((e) => manager.onSpeechEvent(e))

  manager.start('live')
  await new Promise((r) => setTimeout(r, 600))
  assert.equal(getState().awaitingLanguage, true)
  assert.equal(getState().speaking, true)

  const before = calls.stopSpeaking
  transport.emitSpeech({ kind: 'speechstart' })
  transport.emitSpeech({ kind: 'result', interimText: 'English', finalText: '' })
  await new Promise((r) => setTimeout(r, 40))
  assert.ok(
    calls.stopSpeaking > before,
    'short language answer on interim must barge in, not be filtered as echo',
  )

  transport.emitSpeech({ kind: 'result', finalText: 'English' })
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(getState().language, 'en-IN')
  assert.equal(getState().awaitingLanguage, false)

  off()
  manager.stop()
})

test('mixed TTS echo + answer final is accepted after driver onset', async () => {
  const { transport } = makeMockTransport()
  const { manager, getState } = makeManager({ transport })
  const off = transport.onSpeech((e) => manager.onSpeechEvent(e))

  manager.start('live')
  await new Promise((r) => setTimeout(r, 600))
  const prompt = getState().question
  assert.ok(prompt.includes('Which language') || prompt.includes('which language'))

  transport.emitSpeech({ kind: 'speechstart' })
  // Recognizer heard its own prompt plus the driver's answer.
  transport.emitSpeech({ kind: 'result', finalText: `${prompt} English` })
  await new Promise((r) => setTimeout(r, 40))

  assert.equal(getState().language, 'en-IN')
  assert.equal(getState().awaitingLanguage, false)
  assert.equal(getState().history.filter((h) => h.role === 'driver').length, 1)

  off()
  manager.stop()
})

test('pure TTS echo without driver onset is still ignored', async () => {
  const { transport } = makeMockTransport()
  const { manager, getState } = makeManager({ transport })
  const off = transport.onSpeech((e) => manager.onSpeechEvent(e))

  manager.start('live')
  await new Promise((r) => setTimeout(r, 600))
  const prompt = getState().question

  // No speechstart: this is only the assistant's voice coming back.
  transport.emitSpeech({ kind: 'result', finalText: prompt })
  await new Promise((r) => setTimeout(r, 40))

  assert.equal(getState().awaitingLanguage, true)
  assert.equal(getState().speaking, true)
  assert.equal(getState().history.filter((h) => h.role === 'driver').length, 0)

  off()
  manager.stop()
})

test('short answer cues are never treated as TTS echo', async () => {
  const prompt = 'First, which language would you like me to speak in? You can say English, Hindi, Tamil.'
  for (const text of [
    'English',
    'Malayalam',
    'Hindi',
    'Yes',
    'No',
    'One',
    'Option one',
    'Second one',
    'Resume',
  ]) {
    assert.equal(
      isInterimTtsEcho(text, prompt),
      false,
      `interim must not be echo: ${text}`,
    )
    assert.equal(isTtsEcho(text, prompt), false, `final must not be echo: ${text}`)
  }
  // Prompt fragments/verbatim echoes remain echo.
  assert.equal(isInterimTtsEcho('which language', prompt), true)
  assert.equal(isTtsEcho(prompt, prompt), true)
  assert.equal(isTtsEcho(`${prompt} English`, prompt), false)
})

test('trimSilence preserves speech and pad while removing long leading/trailing silence', () => {
  const sr = 16000
  const samples = new Int16Array(sr * 2) // 2s total
  // Put speech from 0.5s to 0.9s
  for (let i = sr * 0.5; i < sr * 0.9; i++) {
    samples[i] = 5000
  }
  const trimmed = trimSilence(samples, sr, 0.015)
  // 0.4s speech + up to 0.15s pad on each side = ~0.7s (11200 samples), much less than 2s (32000)
  assert.ok(trimmed.length >= sr * 0.4)
  assert.ok(trimmed.length < sr * 0.8)
})
