/**
 * ConversationManager — the conversational brain of Sleep Drive.
 *
 * It owns:
 *   - turn-taking: proactive prompts (AI -> driver) AND driver-initiated
 *     turns (driver -> AI) are both first-class paths
 *   - barge-in: if Routiq is speaking and the driver starts speaking, the
 *     TTS is interrupted and the driver is prioritized
 *   - the music permission state machine (music NEVER auto-starts)
 *   - language preference + mid-session switching (no session restart)
 *   - cooldowns / prompt pacing (quiet monitoring by default)
 *   - the bounded rolling conversation history
 *
 * It deliberately does NOT touch the fatigue engine: the engine consumes
 * events and decides driver STATE; the manager decides WHEN/WHETHER Routiq
 * speaks. The LLM proposes WHAT to say and an intent; the policy layer here
 * decides whether any ACTION (music, emergency, route) is permitted.
 *
 * The hook (useFatigue.ts) is a thin React adapter: it wires the transport,
 * api + engine, then mirrors this manager's state into React.
 *
 * ---------------------------------------------------------------------
 * FIX LOG (audio pipeline reliability pass)
 * ---------------------------------------------------------------------
 * 1. driverInitiatedFlow() previously called setPhase('analyzing') and had
 *    NO path back to 'quiet' on the driver-initiated branch (only the
 *    prompt/response branch in onDriverSpeech() closed the loop). Every
 *    exit of driverInitiatedFlow (success reply, catch fallback, and the
 *    two early-return actions) left `phase` stuck at 'analyzing' forever.
 *    Because onDriverSpeech() guards on `this.phase === 'analyzing'`, the
 *    mic kept capturing audio just fine but every subsequent transcript
 *    was silently discarded — this was the "mic dies after ~2 turns" bug.
 *    Fix: speakText() now takes an onComplete callback and every reply
 *    path in driverInitiatedFlow explicitly returns to 'quiet' (via
 *    setPhase, which also re-arms t.ask() in live mode) once Routiq
 *    actually finishes speaking. Only the music/emergency action paths
 *    are exempt, since they hand control to a different explicit
 *    transition (issuePrompt -> 'waiting', or onEmergency()).
 *
 * 2. speakText() plays provider-generated audio (ElevenLabs/Sarvam,
 *    with server-side failover) and uses browser speechSynthesis only as
 *    an EXPLICIT fallback. Every fallback is surfaced via `tts_failed`
 *    and guarded by a monotonically increasing ttsSeq so interrupted or
 *    stale TTS callbacks can never complete a newer turn. Playback
 *    failures also fall back once, and a safety timer prevents a missing
 *    `onend` event from wedging the conversation loop.
 *
 * 3. start() fired the FIRST question on a fixed 800ms timer after calling
 *    speakText(INTRO) — not after the intro TTS completed. The intro and
 *    first-question TTS requests were therefore in flight concurrently and
 *    could resolve out of order; when the question's audio enqueued and
 *    finished first, the response countdown (questionStartRef) began while
 *    the driver was still hearing the intro (the first Sarvam response).
 *    Fix: the first question is now issued from speakText(INTRO)'s
 *    onComplete, so the countdown can never begin until the first Sarvam
 *    response has finished speaking.
 *
 * 4. MULTILINGUAL ONBOARDING: start() now opens with a language-selection
 *    step (askLanguage -> issuePrompt). The driver's reply is matched with
 *    detectLanguage (English name or native script), confirmed in the NEW
 *    language, and only then does the localized intro + first check-in
 *    begin. Silence on the language step is NOT a fatigue signal (it falls
 *    back after max_wait), and unrecognized replies re-ask at most 3 times
 *    before falling back — the session can never wedge on onboarding.
 */
import { languageRequest } from '../../lib/talkLanguage'
import { directionsDone } from '../audio/directions'
import { api } from '../api'
import { voiceDiag } from '../audio/diagnostics'
import { classifyRecognitionError, type AudioTransport } from '../audio/transport'
import { Attention, type AskKind } from '../fatigue/attention'
import { DEMO_SILENCE_PROMPT } from '../fatigue/demoScript'
import type { DemoStep } from '../fatigue/demoScript'
import { DEMO_SCRIPT } from '../fatigue/demoScript'
import {
  classifyIntentClient,
  classifyMusicIntent,
  classifyTtsEcho,
  destinationReplyFromContext,
  detectLanguage,
  detectSleepDisclosure,
  emergencyReply,
  sleepDisclosureReply,
  fatigueReply,
  fatigueSeverityClient,
  introFor,
  isMusicOffer,
  languageConfirm,
  languageEnglishName,
  languagePrompt,
  MUSIC_OFFER,
  openingPrompt,
  scriptedForIntent,
  scriptedReply,
} from './phrases'
import {
  awaitingSafeStopReminder,
  dizzinessSafetyNotice,
  isEmergencyDisclosure,
  isSafeStopConfirmation,
  safeStopConfirmedFallback,
  type SleepTrigger,
} from '../../lib/voiceVocabulary.ts'
import {
  companionshipFallback,
  companionshipSafetyReminder,
  recentUnresolvedFatigue,
  type CompanionHistoryItem,
} from '../../lib/companionship.ts'
import {
  alarmLine, breakLine, cannotHearLine, cannotTellLine, cannotTellStopLine, checkInQuestion, clearsToDrive,
  heardLine, offlineLine, repeatLine, restLine, stopLine, unclearLine, warningLine, warningQuestion,
} from '../../lib/checkInTalk'
import { listeningReply, offReply, wantsSleepDriveOff } from '../../lib/driveTalk.ts'
import { parseJourneyCommand } from '../../lib/journeyCommand.ts'
import { supportReply, supportRequest, supportWhileAwaitingStop, withYou, type SupportRequest } from '../../lib/supportTalk.ts'
import { withoutName } from '../../lib/wakePhrase.ts'
import type { LatencyResult, ManagerState, MusicConsent, QuestionSource, SleepPhase } from './types'
import type {
  DriverState,
  ExpectedResponseState,
  FatigueEventType,
  JourneyState,
  RoadContext,
  RouteResponse,
} from '../../types'

export interface EventInput {
  event_type: FatigueEventType
  latency_ms?: number | null
  response_duration_ms?: number | null
  speech_confidence?: number | null
  speech_rate_wpm?: number | null
  transcript?: string | null
  prompt_id?: string | null
  error_code?: string | null
  language?: string | null
  intent?: string | null
  simulated?: boolean
}

export interface ManagerDeps {
  emitEvent: (ev: EventInput) => Promise<DriverState>
  /** The Attention score and check-in timing. Decides when to ask and what the answers mean. */
  attention?: Attention
  getDriver: () => DriverState
  applyDriver: (d: DriverState) => void
  /** Gets the language and what Routiq has said lately, so nothing is asked twice. */
  scriptedNextPrompt: (language: string, asked: string[]) => string
  /** An answer the app has itself, or null to ask the backend. */
  localAnswer?: (text: string, language: string) => Promise<string> | null
  /** The driver asked for Sleep Drive to be switched off. */
  onSwitchOff?: () => void
  mode: () => 'live' | 'demo'
  setMode: (m: 'live' | 'demo') => void
  sessionId: () => string
  setSessionId: (id: string) => void
  sessionStart: () => number | null
  setSessionStart: (t: number | null) => void
  isActive: () => boolean
  setActive: (a: boolean) => void
  transport: () => AudioTransport | null
  onState: (s: ManagerState) => void
  roadContext: () => RoadContext | null
  onEmergency: (opts?: { autoDemoCall?: boolean; message?: string }) => void
}

const MAX_HISTORY = 12
/** An unanswered "which place?" may hold up conversation this long, not for the whole drive. */
const CHOICE_WAIT_MS = 90_000
/** Longer than any single recording, so a sound without words cannot count as speech forever. */
const SPEECH_MAX_MS = 25_000
/** Which open question is waiting: a scored check-in, friendly talk, or something else (language, music). */
type PromptKind = AskKind | 'chat' | 'other'

/** A warned driver saying one of these wants something done, such as finding a stop. */
const ASKS_FOR = new Set<string>(['ROUTE_REQUEST', 'DESTINATION_QUERY', 'SAFETY_QUERY', 'EMERGENCY', 'MEDICAL_SAFETY'])
/** The alarm sound plays by itself before the voice joins in. */
const ALARM_MS = 2500

export class ConversationManager {
  private pushTurn(role: 'driver' | 'routiq', text: string, intent?: string) {
    this.history = [
      ...this.history.slice(-(MAX_HISTORY - 1)),
      { role, text, at: performance.now(), intent },
    ]
    this.turnCount += 1
  }
  private deps: ManagerDeps

  // --- runtime state -----------------------------------------------------
  private phase: SleepPhase = 'idle'
  private question = ''
  private transcript = ''
  private elapsed = 0
  private lastLatency: LatencyResult | null = null
  private questionSource: QuestionSource = 'scripted'
  private musicConsent: MusicConsent = 'idle'
  language: string
  private history: ManagerState['history'] = []
  private aiAvailable: boolean | null = null
  private speaking = false
  private lastIntent = ''
  private lastAction: ManagerState['lastAction'] = null
  /** Original vs temporary journey state (backend source of truth). */
  private journey: JourneyState | null = null
  /** Last full scored route (for the map); snapshots live in the state. */
  private storedRoute: RouteResponse | null = null
  /** Route to the latest temporary stop (e.g. a verified hospital). */
  private lastJourneyRoute: RouteResponse | null = null
  /** emergency hand-off happens once even if several phrases are repeated */
  private emergencyTriggered = false
  private emergencyHandedOff = false
  /** Dizziness disclosure waiting for the backend hospital search after start. */
  private pendingMedicalText: string | null = null
  /** Mandatory dizziness gate: open only after an EXPLICIT safe-stop confirmation. */
  /** Replies given to a driver who still had to stop. */
  private supportSaid = 0
  /** Said they can hardly stay awake: from then on, only stopping. */
  private fightingSleep = false
  private medicalSafetyAwaiting = false
  private pendingLanguagePrompt = false
  private arrivalPollInterval: number | null = null
  /** dev diagnostics: total turns pushed into history this session */
  private turnCount = 0
  /** the opening language-selection step is active (start of each session) */
  private languagePromptActive = false
  /** That question was asked for in the middle of a drive. */
  private changingLanguage = false
  /** failed language-detection attempts on that step (fallback after 3) */
  private languageAttempts = 0

  // --- refs --------------------------------------------------------------
  private questionStartRef = 0
  private promptIdRef = ''
  private nextPromptAt: number | null = null
  private ttsEnabled = true
  private aiEnabled = true
  private timers: number[] = []
  private demoTimers: number[] = []
  private waitingInterval: number | null = null
  private cooldownInterval: number | null = null
  private checkInInterval: number | null = null
  /** guards against overlapping turns (double ASR results, rapid fire) */
  private handlingTurn = false
  /** Safety notice spoken before the usual opening when activated by voice. */
  private initialNotice: string | null = null
  /** rotates through the short acknowledgement phrases */
  private ackSeed = 0
  /** text currently being spoken — used to filter the TTS echo out of barge-in */
  private currentTtsText = ''
  /** when the last TTS utterance finished — the echo lingers in the room and
   *  the mic keeps hearing it, so the echo filter stays armed briefly after */
  private lastTtsEndAt = 0
  /** true when the VAD/recognizer observed speech onset while TTS was active;
   *  lets a genuine answer mixed with acoustic echo through (text overlap
   *  alone is never treated as proof of echo). */
  private speechStartDuringTts = false
  /** monotonically increasing TTS generation; stale callbacks are ignored so
   *  interrupted audio can never invoke a previous turn's onComplete. */
  private ttsSeq = 0
  /** timers owned by the currently active TTS utterance (cleared on barge-in) */
  private ttsTimers: number[] = []
  /** session & turn generation counters to drop stale async callbacks */
  private sessionSeq = 0
  private turnSeq = 0
  private lastTranscriptNorm = ''
  private lastTranscriptAt = 0
  private lastSttRecoveryAt = 0
  private lastActivityAt = Date.now()
  private driverSpeaking = false
  private driverSpeakingAt = 0
  private openingCommand: string | null = null
  private askedTopics: string[] = []
  private micListening = false
  private micBlocked = false
  private micMissedChecks = 0
  private micRecoveryAt = 0
  private micWatchdog: number | null = null
  private attention: Attention
  private promptKind: PromptKind = 'other'
  private retrying = false
  /** When the driver began to answer the open question. */
  private onsetAt = 0
  /** Something was heard in answer, but no words came of it. */
  private soundHeard = false
  /** While waiting for this answer: how often the microphone was seen on, and off. */
  private micSeen = { on: 0, off: 0 }
  /** Sounds that turned out to hold no words. Several in a short time mean a noisy cabin. */
  private noises: number[] = []
  private offlineSaid = false
  private micWorks = true

  constructor(deps: ManagerDeps) {
    this.deps = deps
    this.attention = deps.attention ?? new Attention()
    this.language = this.savedLanguage()
  }

  private savedLanguage(): string {
    try {
      return localStorage.getItem('roadsafe.language') || 'auto'
    } catch {
      return 'auto'
    }
  }

  // ----------------------------------------------------------- attention
  private get cfg() { return this.attention.cfg }
  private get scoring() { return this.promptKind !== 'chat' && this.promptKind !== 'other' }

  /** Show the new score and state. */
  private judged() { this.deps.applyDriver(this.attention.driverState(this.deps.getDriver())) }

  private warningText() {
    return warningLine(this.language, this.attention.warningReason ?? 'missed', this.attention.stop, this.cfg.stopNearM)
  }

  /** Nobody can know that a driver is fit to drive, the AI included. */
  private vetted(reply: string) {
    if (!clearsToDrive(reply)) return reply
    return this.attention.level() === 'WARNING' ? this.warningText() : listeningReply(this.language)
  }

  private noisy(now = Date.now()) {
    this.noises = this.noises.filter((at) => now - at < this.cfg.noiseWindowMs)
    return this.noises.length >= this.cfg.noisySounds
  }

  /** Time from the end of the question to the first sound of the answer. */
  private answerDelay(): { delayMs: number | null; timing: 'exact' | 'at_most' } {
    if (!this.questionStartRef) return { delayMs: null, timing: 'at_most' }
    if (this.onsetAt) return { delayMs: Math.max(0, this.onsetAt - this.questionStartRef), timing: 'exact' }
    return { delayMs: Math.max(0, performance.now() - this.questionStartRef), timing: 'at_most' }
  }

  /** The driver answered, but the words were lost to the network. When they began still counts. */
  private answeredWithoutWords(): boolean {
    if (!this.onsetAt || this.noisy()) return false
    if (this.phase === 'alert') {
      this.quietAlarm('(spoke)')
      return true
    }
    if (this.phase !== 'waiting' || !this.scoring) return false
    const delay = this.answerDelay()
    this.clearTimers()
    this.handlingTurn = false
    this.deps.transport()?.stopListening()
    this.attention.answered({ ...delay, words: 'lost' }, Date.now())
    this.judged()
    this.pushTurn('driver', '(answered)')
    this.deps.emitEvent({ event_type: 'response_received', latency_ms: delay.delayMs }).catch(() => {})
    this.sayThenListen(this.attention.level() === 'WARNING' ? this.warningText() : heardLine(this.language))
    return true
  }

  /** Say one thing, warnings even with "Speak out loud" off, then go back to listening. */
  private sayThenListen(text: string, force = false) {
    this.pushTurn('routiq', text)
    this.setPhase('analyzing')
    this.speakText(text, { force, onComplete: () => { if (this.deps.isActive() && this.phase === 'analyzing') this.setPhase('quiet') } })
  }

  /** The driver said, here or elsewhere in the app, that they are sleepy or unwell. */
  disclosed(reason: 'sleepy' | 'unwell', severe = false) {
    if (severe) this.fightingSleep = true
    this.attention.disclosedAs(reason, Date.now())
    // More important than the opening question about language, which would hold up every warning.
    this.languagePromptActive = false
    this.judged()
  }

  private driverIsSpeaking() {
    if (this.driverSpeaking && Date.now() - this.driverSpeakingAt > SPEECH_MAX_MS) this.driverSpeaking = false
    return this.driverSpeaking
  }

  // ------------------------------------------------------------ snapshot
  private snapshot(): ManagerState {
    return {
      phase: this.phase,
      conversationState: this.conversationState(),
      expectedResponse: this.expectedResponse(),
      question: this.question,
      transcript: this.transcript,
      elapsed: this.elapsed,
      listening: false,
      micBlocked: false,
      musicConsent: this.musicConsent,
      cooldownRemaining: this.cooldownRemaining(),
      questionSource: this.questionSource,
      lastLatency: this.lastLatency,
      language: this.language,
      awaitingLanguage: this.languagePromptActive,
      history: [...this.history],
      aiAvailable: this.aiAvailable,
      speaking: this.speaking,
      lastIntent: this.lastIntent,
      lastAction: this.lastAction,
      journey: this.journey,
      journeyRoute: this.lastJourneyRoute,
    }
  }

  private companionHistory(): CompanionHistoryItem[] {
    return this.history.map((h) => ({
      role: h.role === 'driver' ? 'user' : 'assistant',
      text: h.text,
    }))
  }

  private emit() {
    this.deps.onState(this.snapshot())
  }

  // ------------------------------------------------------- journey / stops
  /** Mirror the backend's journey state (and the full active route for the
   * map) into the manager and persist it for reloads/new sessions. */
  private syncJourney(
    next: JourneyState | null | undefined,
    routeResponse?: RouteResponse | null,
  ) {
    if (!next) return
    this.journey = next
    const awaitingSafeStop =
      next.medical_safety_state === 'awaiting_safe_stop_confirmation' &&
      !next.safe_stop_confirmed
    if (routeResponse && !awaitingSafeStop) {
      this.storedRoute = routeResponse
      this.lastJourneyRoute = routeResponse
    } else if (awaitingSafeStop) {
      // Never present or remember a hospital route while the gate is closed.
      this.lastJourneyRoute = null
    } else if (
      !next.temporary_destination &&
      !(next.medical_safety_state === 'hospital_route_ready' && next.safe_stop_confirmed)
    ) {
      this.lastJourneyRoute = null
    }
    if (next.medical_safety_state !== undefined) {
      this.medicalSafetyAwaiting = awaitingSafeStop
    }
    try {
      localStorage.setItem(
        'roadsafe.activeJourney',
        JSON.stringify({ state: next, route: this.storedRoute }),
      )
    } catch {
      /* storage unavailable — in-memory journey still works */
    }
    this.emit()
    this.syncArrivalPolling()
  }

  private loadPersistedJourney() {
    try {
      const raw = localStorage.getItem('roadsafe.activeJourney')
      if (!raw) return
      const parsed = JSON.parse(raw) as
        | { state?: JourneyState; route?: RouteResponse | null }
        | JourneyState
      const state = (parsed as { state?: JourneyState }).state ?? (parsed as JourneyState)
      if (state && typeof state.session_id === 'string') {
        this.journey = state
        this.storedRoute =
          (parsed as { route?: RouteResponse | null }).route ?? null
        if (state.medical_safety_state !== undefined) {
          this.medicalSafetyAwaiting =
            state.medical_safety_state === 'awaiting_safe_stop_confirmation' &&
            !state.safe_stop_confirmed
        }
        this.emit()
        this.syncArrivalPolling()
      }
    } catch {
      /* noop */
    }
  }

  private syncArrivalPolling() {
    const j = this.journey
    const active =
      Boolean(j?.temporary_destination) &&
      j?.journey_status === 'visiting_stop' &&
      j?.stop_status !== 'arrived' &&
      this.deps.mode() === 'live'
    if (active && this.arrivalPollInterval == null) {
      this.arrivalPollInterval = window.setInterval(
        () => void this.checkArrival(),
        15000,
      )
    } else if (!active && this.arrivalPollInterval != null) {
      window.clearInterval(this.arrivalPollInterval)
      this.arrivalPollInterval = null
    }
  }

  private stopArrivalPolling() {
    if (this.arrivalPollInterval != null) {
      window.clearInterval(this.arrivalPollInterval)
      this.arrivalPollInterval = null
    }
  }

  /** Poll live GPS for arrival at the temporary stop. Best-effort and
   * silent unless the driver has actually arrived; arrival is transition-based
   * on the backend so the announcement is not repeated. */
  private async checkArrival() {
    const j = this.journey
    if (!this.deps.isActive() || this.deps.mode() === 'demo') return
    if (!j?.temporary_destination) return
    if (j.journey_status !== 'visiting_stop' || j.stop_status === 'arrived') return
    if (this.handlingTurn || this.speaking || this.phase !== 'quiet') return
    const ctx = this.deps.roadContext()
    const lat = ctx?.lat
    const lon = ctx?.lon
    if (typeof lat !== 'number' || typeof lon !== 'number') return
    if (ctx?.gps_status && ctx.gps_status !== 'available') return
    try {
      const res = await api.journeyArrival({
        session_id: this.deps.sessionId(),
        lat,
        lon,
        gps_status: ctx?.gps_status,
      })
      if (!res?.state) return
      this.syncJourney(res.state, res.route_response ?? null)
      if (res.arrived && res.reply) {
        this.pushTurn('routiq', res.reply)
        this.emit()
        this.speakText(res.reply, {
          onComplete: () => {
            if (this.phase === 'quiet') this.setPhase('quiet')
          },
        })
      }
    } catch {
      /* polling failures never interrupt the drive */
    }
  }

  /** Driver-initiated text from a UI control (e.g. the journey banner). */
  driverSays(text: string) {
    const t = text.trim()
    if (!t || !this.deps.isActive()) return
    if (this.urgent(t)) {
      this.hearNow(t)
      return
    }
    if (this.handlingTurn) return
    if (this.phase === 'waiting' || this.phase === 'analyzing' || this.phase === 'alert') return
    void this.handleDriverInitiated(t)
  }

  private urgent(text: string): boolean {
    return isEmergencyDisclosure(text) || Boolean(detectSleepDisclosure(text)) || isSafeStopConfirmation(text)
      || ['FATIGUE_DISCLOSURE', 'MEDICAL_SAFETY'].includes(classifyIntentClient(text))
  }

  /** Tired, unwell, stopped, or in need of help: whatever Routiq was doing gives way. */
  private hearNow(text: string) {
    this.turnSeq += 1
    this.ttsSeq += 1
    this.clearTimers()
    this.deps.transport()?.stopSpeaking()
    this.speaking = false
    this.handlingTurn = false
    if (this.phase !== 'alert' && this.phase !== 'waiting') this.phase = 'quiet'
    this.onDriverSpeech(text, 0.9)
  }

  /** Speak an urgent safety notice without restarting the active session. */
  announceSafety(text: string) {
    if (!this.deps.isActive() || !text) return
    this.pushTurn('routiq', text)
    this.emit()
    this.speakText(text, { force: true })
  }

  /**
   * Activate the existing Emergency Mode immediately, without waiting for an
   * LLM or a UI button. The actual call is a frontend demo simulation; no
   * dialing URL, SMS or external communication is triggered here.
   * Repeated emergency phrases are ignored once hand-off has started.
   */
  private triggerEmergency(reply?: string) {
    if (this.emergencyTriggered) return
    const message = reply?.trim() || emergencyReply(this.language)
    this.emergencyTriggered = true
    this.emergencyHandedOff = false
    this.medicalSafetyAwaiting = false
    this.handlingTurn = true
    this.driverSpeaking = false
    this.transcript = ''
    this.lastIntent = 'EMERGENCY'
    this.lastAction = { type: 'emergency', simulated_call: true, emergency_number: '112' }
    voiceDiag('emergency:activate', { simulated: true })
    this.pushTurn('routiq', message)
    this.emit()
    this.deps.emitEvent({ event_type: 'intent_detected', intent: 'EMERGENCY', language: this.language }).catch(() => {})
    const t = this.deps.transport()
    t?.stopListening()
    this.clearTimers()
    const handoff = () => {
      if (this.emergencyHandedOff) return
      this.emergencyHandedOff = true
      this.deps.onEmergency({ autoDemoCall: true, message })
    }
    if (this.ttsEnabled && t) {
      this.setPhase('analyzing')
      this.speakText(message, { onComplete: handoff })
      // Hand over promptly even when TTS stalls or never fires onend.
      this.ttsLater(handoff, 900)
    } else {
      handoff()
    }
  }

  /**
   * Sleepiness and dizziness are handled locally, without waiting for an LLM.
   * The mode stays on (never restarted) and the journey is left untouched.
   * For dizziness, the backend is then asked for verified nearby hospitals.
   */
  private handleLocalSleepDisclosure(text: string, trigger: SleepTrigger) {
    this.disclosed(trigger.kind === 'dizzy' ? 'unwell' : 'sleepy', trigger.kind === 'sleepy' && trigger.severity === 'severe')
    const notice = sleepDisclosureReply(trigger, this.language)
    // Asked for company in the same breath: say yes, then the advice.
    const company = trigger.kind === 'sleepy' && supportRequest(text) ? `${withYou(this.language)} ` : ''
    const reply = `${company}${this.attention.stop ? `${notice} ${stopLine(this.language, this.attention.stop, this.cfg.stopNearM)}` : notice}`
    const isDizzy = trigger.kind === 'dizzy'
    const severity = isDizzy ? 'severe' : trigger.severity
    this.lastIntent = isDizzy ? 'MEDICAL_SAFETY' : 'FATIGUE_DISCLOSURE'
    if (isDizzy) {
      this.medicalSafetyAwaiting = true
      this.lastAction = {
        type: 'medical_safety',
        severity: 'dizzy',
        state: 'awaiting_safe_stop_confirmation',
        medical_safety_state: 'awaiting_safe_stop_confirmation',
        safe_stop_confirmed: false,
        navigation_unlocked: false,
        requires_safe_stop_confirmation: true,
      }
    } else {
      this.lastAction = { type: 'fatigue_check', severity }
    }
    this.transcript = text
    voiceDiag('sleep_drive:local_trigger', { kind: trigger.kind, severity })
    this.pushTurn('driver', text, this.lastIntent)
    this.pushTurn('routiq', reply)
    this.emit()
    this.deps
      .emitEvent({ event_type: 'response_received', transcript: text, language: this.language, intent: this.lastIntent })
      .catch(() => {})
    const after = () => {
      if (!this.deps.isActive()) return
      if (isDizzy) {
        this.pendingMedicalText = null
        void this.medicalSafetyFollowUp(text)
      } else {
        this.setPhase('quiet')
      }
    }
    this.setPhase('analyzing')
    this.speakText(reply, { force: true, onComplete: after })
  }

  /** Ask the backend for verified nearby hospitals after a dizziness
   *  disclosure. Hospital discovery NEVER activates navigation: the driver
   *  must explicitly confirm they are safely stopped first. */
  private async medicalSafetyFollowUp(text: string) {
    if (!this.deps.isActive() || this.emergencyTriggered) return
    const sess = this.sessionSeq
    const ctx = this.deps.roadContext()
    const finish = () => {
      if (!this.deps.isActive()) return
      if (this.pendingLanguagePrompt) {
        this.pendingLanguagePrompt = false
        this.openConversation()
      } else {
        this.setPhase('quiet')
      }
    }
    try {
      const res = await api.fatigueChat({
        intent: 'driver_initiated',
        session_id: this.deps.sessionId() || undefined,
        messages: this.history.map((h) => ({
          role: h.role === 'driver' ? 'user' : 'assistant',
          content: h.text,
        })),
        driver_text: text,
        language: this.language,
        road_context: ctx,
        journey: this.journey ?? undefined,
        lat: typeof ctx?.lat === 'number' ? ctx.lat : undefined,
        lon: typeof ctx?.lon === 'number' ? ctx.lon : undefined,
        gps_status: ctx?.gps_status,
        location_accuracy_m: ctx?.location_accuracy_m,
        location_timestamp: ctx?.location_timestamp,
        route_start: ctx?.route_start,
        route_end: ctx?.route_end,
        route_geometry: ctx?.route_geometry,
        destination: ctx?.destination,
      })
      if (sess !== this.sessionSeq || !this.deps.isActive()) return
      if (res?.action?.type === 'emergency') {
        this.triggerEmergency(res.reply || emergencyReply(this.language))
        return
      }
      const awaiting =
        res?.journey?.medical_safety_state === 'awaiting_safe_stop_confirmation' &&
        !res?.journey?.safe_stop_confirmed
      if (res?.journey) this.syncJourney(res.journey, awaiting ? null : res.journey_route ?? null)
      if (res) {
        this.lastIntent = res.intent || 'MEDICAL_SAFETY'
        this.lastAction = res.action ?? this.lastAction
        this.questionSource = res.source === 'scripted' ? 'scripted' : 'ai'
        if (
          res.action?.medical_safety_state === 'awaiting_safe_stop_confirmation' ||
          res.action?.requires_safe_stop_confirmation === true
        ) {
          this.medicalSafetyAwaiting = true
        }
        this.emit()
      }
      let reply = res?.reply?.trim() || ''
      // The immediate local notice was already spoken; say only what follows it.
      const spokenNotice = dizzinessSafetyNotice(this.language)
      if (reply.startsWith(spokenNotice)) reply = reply.slice(spokenNotice.length).trim()
      if (reply) {
        this.pushTurn('routiq', reply)
        this.emit()
        if (this.ttsEnabled) {
          this.setPhase('analyzing')
          this.speakText(reply, { onComplete: finish })
        } else {
          finish()
        }
        return
      }
    } catch {
      /* offline — the local pull-over advice was already spoken */
    }
    if (sess !== this.sessionSeq) return
    finish()
  }

  /** True while a dizziness disclosure waits for EXPLICIT safe-stop confirmation. */
  private medicalSafetyGateActive(): boolean {
    return (
      this.medicalSafetyAwaiting ||
      (this.journey?.medical_safety_state === 'awaiting_safe_stop_confirmation' &&
        !this.journey?.safe_stop_confirmed)
    )
  }

  /** Warned, sleepy or unwell, and not stopped yet. */
  private mustStop(): boolean {
    return !this.attention.stopped && (this.medicalSafetyGateActive() || this.attention.level() === 'WARNING')
  }

  /** Brief company on the way to a stop. Changes no state: the warning, the gate and the route stay. */
  private keepCompany(text: string, ask: SupportRequest) {
    const gate = this.medicalSafetyGateActive()
    const situation = {
      language: this.language,
      stop: this.attention.stop,
      nearM: this.cfg.stopNearM,
      severe: this.fightingSleep,
      history: this.companionHistory(),
      said: this.supportSaid++,
    }
    const reply = gate ? supportWhileAwaitingStop(ask, situation) : supportReply(ask, situation)
    this.handlingTurn = false
    this.languagePromptActive = false
    this.transcript = text
    if (!gate) {
      this.lastIntent = ask === 'stop' ? 'PLACE_SEARCH' : 'COMPANIONSHIP'
      this.lastAction = null
    }
    this.pushTurn('driver', text, this.lastIntent)
    this.deps
      .emitEvent({ event_type: 'response_received', transcript: text, language: this.language, intent: this.lastIntent })
      .catch(() => {})
    this.sayThenListen(reply, true)
  }

  /** Block an unrelated turn while the dizziness safety gate is closed. */
  private respondMedicalSafetyGate(text: string) {
    if (!this.deps.isActive()) return
    this.medicalSafetyAwaiting = true
    const ask = supportRequest(text)
    const reply = awaitingSafeStopReminder(this.language)
    this.transcript = text
    this.lastIntent = 'MEDICAL_SAFETY'
    this.lastAction = {
      type: 'medical_safety',
      severity: 'dizzy',
      state: 'awaiting_safe_stop_confirmation',
      medical_safety_state: 'awaiting_safe_stop_confirmation',
      safe_stop_confirmed: false,
      navigation_unlocked: false,
      requires_safe_stop_confirmation: true,
    }
    if (ask) {
      this.keepCompany(text, ask)
      return
    }
    this.pushTurn('driver', text, 'MEDICAL_SAFETY')
    this.pushTurn('routiq', reply)
    this.emit()
    this.deps
      .emitEvent({ event_type: 'response_received', transcript: text, language: this.language, intent: 'MEDICAL_SAFETY' })
      .catch(() => {})
    this.setPhase('analyzing')
    this.speakText(reply, { force: true, onComplete: () => { if (this.deps.isActive()) this.setPhase('quiet') } })
  }

  /** Explicit safe-stop confirmation unlocks hospital route presentation only;
   *  navigation still requires the driver to choose a verified hospital. */
  private async handleSafeStopConfirmation(text: string) {
    if (!this.deps.isActive()) return
    this.attention.hasStopped(Date.now())
    this.fightingSleep = false
    this.judged()
    this.transcript = text
    this.lastIntent = 'MEDICAL_SAFETY'
    this.pushTurn('driver', text, 'MEDICAL_SAFETY')
    this.emit()
    this.deps
      .emitEvent({ event_type: 'response_received', transcript: text, language: this.language, intent: 'MEDICAL_SAFETY' })
      .catch(() => {})
    const sess = this.sessionSeq
    const ctx = this.deps.roadContext()
    let reply = ''
    try {
      const res = await api.fatigueChat({
        intent: 'driver_initiated',
        session_id: this.deps.sessionId() || undefined,
        messages: this.history.map((h) => ({
          role: h.role === 'driver' ? 'user' : 'assistant',
          content: h.text,
        })),
        driver_text: text,
        language: this.language,
        road_context: ctx,
        journey: this.journey ?? undefined,
        lat: typeof ctx?.lat === 'number' ? ctx.lat : undefined,
        lon: typeof ctx?.lon === 'number' ? ctx.lon : undefined,
        gps_status: ctx?.gps_status,
        location_accuracy_m: ctx?.location_accuracy_m,
        location_timestamp: ctx?.location_timestamp,
        route_start: ctx?.route_start,
        route_end: ctx?.route_end,
        route_geometry: ctx?.route_geometry,
        destination: ctx?.destination,
      })
      if (sess !== this.sessionSeq || !this.deps.isActive()) return
      if (res?.action?.type === 'emergency') {
        this.triggerEmergency(res.reply || emergencyReply(this.language))
        return
      }
      if (res?.journey) this.syncJourney(res.journey, res.journey_route ?? null)
      if (res) {
        this.lastIntent = res.intent || 'MEDICAL_SAFETY'
        this.lastAction = res.action ?? null
        this.questionSource = res.source === 'scripted' ? 'scripted' : 'ai'
        const nextState = res.journey?.medical_safety_state ?? res.action?.medical_safety_state
        this.medicalSafetyAwaiting =
          nextState === 'awaiting_safe_stop_confirmation' && !res.journey?.safe_stop_confirmed
        this.emit()
        reply = res.reply?.trim() || ''
      }
    } catch {
      reply = ''
    }
    if (sess !== this.sessionSeq || !this.deps.isActive()) return
    if (!reply) {
      this.medicalSafetyAwaiting = false
      this.lastAction = {
        type: 'medical_safety',
        severity: 'dizzy',
        state: 'safely_stopped',
        medical_safety_state: 'safely_stopped',
        safe_stop_confirmed: true,
        navigation_unlocked: false,
        requires_safe_stop_confirmation: false,
      }
      reply = safeStopConfirmedFallback(this.language)
      this.emit()
    }
    this.pushTurn('routiq', reply)
    this.emit()
    const done = () => {
      if (!this.deps.isActive()) return
      if (this.pendingLanguagePrompt) {
        this.pendingLanguagePrompt = false
        this.openConversation()
      } else {
        this.setPhase('quiet')
      }
    }
    if (this.ttsEnabled) {
      this.setPhase('analyzing')
      this.speakText(reply, { onComplete: done })
    } else {
      this.setPhase('analyzing')
      done()
    }
  }

  private setPhase(p: SleepPhase) {
    this.phase = p
    if (p === 'quiet') {
      // clearTimers() (timeout / response) kills the pacing loops — restart
      // them on every re-entry into quiet monitoring so the closed loop
      // keeps running: respond -> quiet -> interval -> gentle check-in.
      this.startCooldownLoop()
      this.startCheckInScheduler()
      // Re-arm the mic: stopListening() during the turn left it dead, and a
      // driver must be able to initiate a conversation at ANY moment. (Live
      // only — the demo is fully scripted and must stay deterministic.)
      if (this.deps.mode() === 'live') this.deps.transport()?.ask()
    }
    this.emit()
  }

  /** Explicit expected-response state so follow-ups ("one", "yes", "that cafe")
   *  are interpreted in context rather than as standalone utterances. */
  private expectedResponse(): ExpectedResponseState {
    if (this.phase === 'idle' || this.phase === 'paused') return 'idle'
    if (this.languagePromptActive) return 'language_selection'
    if (this.medicalSafetyGateActive()) return 'safe_stop_confirmation'
    if (this.journey?.pending_permanent_change || this.journey?.pending_stop_candidate) {
      return 'destination_confirmation'
    }
    if (this.journey?.stop_status === 'arrived' && this.journey?.journey_status === 'visiting_stop') {
      return 'journey_resume_confirmation'
    }
    if (this.journey?.expected_response && this.journey.expected_response !== 'idle') {
      return this.journey.expected_response
    }
    if (this.journey?.search_context && this.journey.search_context.length > 0 && this.journey.journey_status !== 'visiting_stop') {
      return 'place_selection'
    }
    if (this.phase === 'waiting' || this.phase === 'quiet') {
      return 'ordinary_conversation'
    }
    return 'idle'
  }

  private touchActivity() {
    this.lastActivityAt = Date.now()
    this.nextPromptAt = this.lastActivityAt + this.cfg.chatEveryMs
  }

  /** Nobody is talking and nothing is waiting for an answer. */
  private free(): boolean {
    return this.deps.isActive() && this.deps.mode() === 'live' && this.phase === 'quiet'
      && !this.speaking && !this.driverIsSpeaking() && !this.handlingTurn
      && this.musicConsent !== 'pending' && !this.languagePromptActive
  }

  /** The driver was just asked to pick a place, and gets a while to answer. */
  private choosing(now: number): boolean {
    const exp = this.expectedResponse()
    return (exp === 'place_search' || exp === 'place_selection' || exp === 'destination_confirmation'
      || exp === 'journey_resume_confirmation' || this.journey?.journey_status === 'resuming')
      && now - this.lastActivityAt < CHOICE_WAIT_MS
  }

  /** Friendly talk, on top of the check-ins. Never scored, and only with AI conversation on. */
  private canChat(now = Date.now()): boolean {
    if (!this.free() || !this.aiEnabled || !this.ttsEnabled) return false
    if (this.medicalSafetyGateActive() || this.attention.level(now) === 'WARNING' || this.attention.stopped) return false
    if (this.choosing(now)) return false
    // One failed transcript must not end the conversation while the microphone works.
    if (!this.micListening || this.micBlocked) return false
    return now - this.lastActivityAt >= this.cfg.chatEveryMs
  }

  /** Rich conversation state for the UI label (Listening / speaking / quiet…). */
  private conversationState(): ManagerState['conversationState'] {
    if (this.phase === 'idle') return 'IDLE'
    if (this.phase === 'paused') return 'IDLE' // paused — monitoring on hold
    if (this.phase === 'alert') return 'ESCALATION'
    if (this.phase === 'starting' || this.phase === 'intro') return 'CHECK_IN'
    if (this.phase === 'waiting') return this.musicConsent === 'pending' ? 'MUSIC_PERMISSION' : 'WAITING_FOR_RESPONSE'
    if (this.phase === 'analyzing') return 'PROCESSING'
    if (this.speaking) return 'AI_SPEAKING'
    if (this.phase === 'quiet') return 'QUIET_MONITORING'
    return 'LISTENING'
  }

  private cooldownRemaining(): number {
    if (this.nextPromptAt == null) return 0
    return Math.max(0, (this.nextPromptAt - Date.now()) / 1000)
  }

  // ------------------------------------------------------------- timers
  private later(fn: () => void, ms: number) {
    const id = window.setTimeout(fn, ms)
    this.timers.push(id)
  }

  private demoLater(fn: () => void, ms: number) {
    const id = window.setTimeout(fn, ms)
    this.demoTimers.push(id)
  }

  private clearTtsTimers() {
    this.ttsTimers.forEach((id) => window.clearTimeout(id))
    this.ttsTimers = []
  }

  private ttsLater(fn: () => void, ms: number) {
    const id = window.setTimeout(fn, ms)
    this.ttsTimers.push(id)
    return id
  }

  private clearTimers() {
    this.clearTtsTimers()
    this.timers.forEach((id) => window.clearTimeout(id))
    this.timers = []
    if (this.waitingInterval != null) {
      window.clearInterval(this.waitingInterval)
      this.waitingInterval = null
    }
    if (this.cooldownInterval != null) {
      window.clearInterval(this.cooldownInterval)
      this.cooldownInterval = null
    }
    if (this.checkInInterval != null) {
      window.clearInterval(this.checkInInterval)
      this.checkInInterval = null
    }
  }

  private clearDemoTimers() {
    this.demoTimers.forEach((id) => window.clearTimeout(id))
    this.demoTimers = []
  }

  // ------------------------------------------------------------- speech

  /**
   * TTS output path. Server-side preferred + failover provider audio is played
   * as base64 audio; if every server provider fails (or the request itself
   * fails), fall back explicitly to the browser's speech synthesis so safety
   * instructions are still audible. A failure is always surfaced as a
   * `tts_failed` event and never blocks the mic / turn loop.
   */
  private speakText(text: string, opts?: { rate?: number; force?: boolean; onComplete?: () => void }) {
    if (!this.ttsEnabled && !opts?.force) {
      opts?.onComplete?.()
      return
    }
    const t = this.deps.transport()
    if (!t) {
      opts?.onComplete?.()
      return
    }
    const seq = ++this.ttsSeq
    // Half-duplex: suspend microphone capture before any playback request.
    // The transport alone owns re-arming after real playback completion.
    t.stopListening()
    this.currentTtsText = text
    this.speechStartDuringTts = false
    voiceDiag('tts:start', { chars: text.length, language: this.language })
    const language = this.language === 'auto' ? 'en-IN' : this.language
    let done = false
    const complete = () => {
      if (done) return
      done = true
      if (seq !== this.ttsSeq) return
      this.clearTtsTimers()
      this.speaking = false
      this.lastTtsEndAt = performance.now()
      voiceDiag('tts:end', { chars: text.length })
      this.touchActivity()
      this.emit()
      opts?.onComplete?.()
    }
    // Interrupt any previous utterance; its callback is now stale (seq bump).
    this.clearTtsTimers()
    t.stopSpeaking()
    this.speaking = true
    this.emit()

    const fallbackToBrowser = (reason: string) => {
      if (done || seq !== this.ttsSeq) return
      if (!this.deps.isActive()) {
        complete()
        return
      }
      this.deps
        .emitEvent({ event_type: 'tts_failed', error_code: reason, transcript: text, language })
        .catch(() => {})
      const canBrowser =
        typeof window !== 'undefined' && typeof window.speechSynthesis !== 'undefined'
      if (!canBrowser) {
        this.lastAction = { type: 'tts_error' }
        this.emit()
        complete()
        return
      }
      voiceDiag('tts:fallback', { reason })
      this.lastAction = { type: 'tts_browser_fallback' }
      this.emit()
      t.speak(text, { rate: opts?.rate ?? 1.0, lang: language, onEnd: complete })
      // Never let a browser voice that fails to fire `onend` wedge the loop.
      this.ttsLater(() => complete(), 20000)
    }

    let settled = false
    this.ttsLater(() => {
      if (settled || seq !== this.ttsSeq) return
      settled = true
      fallbackToBrowser('request-timeout')
    }, 12000)
    api
      .fatigueTTS(text, language)
      // Never talk over a turn direction.
      .then(async (res) => {
        await directionsDone()
        return res
      })
      .then((res) => {
        if (settled) return
        settled = true
        if (seq !== this.ttsSeq || done) return
        if (!this.deps.isActive()) {
          complete()
          return
        }
        if (
          res.audio_base64 &&
          (res.source === 'sarvam' || res.source === 'elevenlabs')
        ) {
          this.deps
            .emitEvent({ event_type: 'tts_started', transcript: text, language })
            .catch(() => {})
          t.playRemoteAudio(
            res.audio_base64,
            res.format,
            complete,
            () => fallbackToBrowser('playback-failed'),
          )
          return
        }
        fallbackToBrowser(res.source ? `unexpected-provider:${res.source}` : 'no-audio')
      })
      .catch(() => {
        if (settled) return
        settled = true
        fallbackToBrowser('request-failed')
      })
  }

  /** Driver began speaking while we were talking — interrupt TTS.
   *  Only called after a confirmed (non-echo) driver result or non-echo interim. */
  // ------------------------------------------------------------ prompts
  private async pickQuestion(): Promise<{ text: string; source: QuestionSource }> {
    const scripted = this.deps.scriptedNextPrompt(this.language, this.askedTopics)
    if (this.aiEnabled && this.aiAvailable && this.deps.mode() === 'live') {
      const ai = await Promise.race([
        api
          .fatigueChat({
            intent: 'question',
            companion: true,
            session_id: this.deps.sessionId() || undefined,
            messages: this.history.map((h) => ({ role: h.role === 'driver' ? 'user' : 'assistant', content: h.text })),
            language: this.language,
            road_context: this.deps.roadContext(),
          })
          .then((r) => (r.source !== 'scripted' ? r.reply : null)),
        new Promise<string | null>((res) => this.later(() => res(null), 6000)),
      ])
      if (ai && !clearsToDrive(ai)) return { text: ai, source: 'ai' }
    }
    return { text: scripted, source: 'scripted' }
  }

  // @ts-ignore
  private issuePrompt(q: string, source: QuestionSource, kind: PromptKind = 'other', force = false) {
    this.promptKind = kind
    this.retrying = false
    this.onsetAt = 0
    this.soundHeard = false
    this.micSeen = { on: 0, off: 0 }
    this.questionSource = source
    this.question = q
    this.transcript = ''
    this.lastLatency = null
    this.elapsed = 0
    // The response-latency clock starts only once TTS has FINISHED
    // speaking — synthesis + playback time must never count against the
    // driver. Until then the timer is 0 (no timeout can fire early either).
    this.questionStartRef = 0
    this.promptIdRef = Math.random().toString(36).slice(2, 10)
    this.setPhase('waiting')
    this.pushTurn('routiq', q)
    this.deps
      .emitEvent({ event_type: 'prompt_issued', transcript: q, prompt_id: this.promptIdRef })
      .catch(() => {})
    this.speakText(q, {
      rate: 1.02,
      force,
      onComplete: () => {
        if (!this.deps.isActive()) return
        // The voice finished — the driver's response window starts now.
        this.questionStartRef = performance.now()
        if (this.phase === 'waiting') this.startWaitingTimer()
      },
    })
    // Safety net: if TTS somehow never completes (synthesis hangs AND browser
    // speech fails), the response clock must still start — never wedge the
    // session in a perpetual "waiting" state. Only fires when we are NOT
    // speaking, so a long utterance can never have its clock started early.
    this.later(() => {
      if (!this.questionStartRef && !this.speaking && this.phase === 'waiting') {
        this.questionStartRef = performance.now()
        this.startWaitingTimer()
      }
    }, 8000)
    if (isMusicOffer(q)) {
      this.musicConsent = 'pending'
      this.deps.emitEvent({ event_type: 'music_permission_requested' }).catch(() => {})
    }
    this.emit()
    this.startWaitingTimer()
  }

  /** Ask once more after silence. The next silence sounds the alarm. */
  private issueRetryPrompt(q: string) {
    if (!this.deps.isActive()) return
    this.questionSource = 'scripted'
    this.question = q
    this.transcript = ''
    this.elapsed = 0
    this.onsetAt = 0
    this.soundHeard = false
    this.micSeen = { on: 0, off: 0 }
    this.retrying = true
    this.questionStartRef = 0
    this.promptIdRef = Math.random().toString(36).slice(2, 10)
    this.setPhase('waiting')
    this.pushTurn('routiq', q)
    this.emit()
    this.speakText(q, {
      force: true,
      rate: 1.0,
      onComplete: () => {
        if (!this.deps.isActive()) return
        this.questionStartRef = performance.now()
        if (this.phase === 'waiting') this.startWaitingTimer()
      },
    })
    this.startWaitingTimer()
  }

  private startWaitingTimer() {
    if (this.waitingInterval != null) window.clearInterval(this.waitingInterval)
    this.waitingInterval = window.setInterval(() => {
      // questionStartRef is 0 until TTS finishes — show 0 and never time out
      // early while the question is still being spoken.
      const e = this.questionStartRef ? (performance.now() - this.questionStartRef) / 1000 : 0
      this.elapsed = e
      if (this.questionStartRef) this.micSeen[this.micListening ? 'on' : 'off'] += 1
      this.emit()
      const wait = this.retrying ? this.cfg.repeatWaitMs : this.cfg.answerWaitMs
      // Someone who has begun to answer gets to finish.
      const limit = this.onsetAt && this.driverIsSpeaking() ? Math.max(wait, this.cfg.replyMaxMs) : wait
      if (e * 1000 >= limit && this.phase === 'waiting') {
        if (this.waitingInterval) window.clearInterval(this.waitingInterval)
        this.waitingInterval = null
        this.handleTimeout()
      }
    }, 100)
  }

  /**
   * Proactive check-in path (live mode). Quiet monitoring is the default:
   * a prompt is only issued when the risk-adaptive cooldown has elapsed AND
   * the audio path is healthy AND no turn is in flight. If none of those
   * hold, staying silent IS the correct action.
   */
  // ------------------------------------------------------ language onboarding
  /**
   * Opening step of every session: Routiq asks which language the driver
   * wants to talk in, the driver answers, and only THEN does the real
   * conversation (intro + first check-in) begin — in the chosen language.
   */
  private askLanguage() {
    if (!this.deps.isActive()) return
    this.languagePromptActive = true
    this.languageAttempts = 0
    // First turn proactively introduces Routiq, then asks the language.
    this.issuePrompt(
      this.languageAttempts === 0 ? openingPrompt(this.language) : languagePrompt(this.language),
      'scripted',
    )
    if (this.deps.mode() === 'demo') {
      // Deterministic demo: the simulated driver always picks the current
      // language, so the scripted arc proceeds on schedule.
      this.demoLater(() => {
        if (!this.deps.isActive() || !this.languagePromptActive) return
        this.onDriverSpeech(languageEnglishName(this.language), 0.9)
      }, 2500)
    }
  }

  /** The driver's answer to the language question — detect, confirm, continue. */
  private async handleLanguageReply(text: string) {
    if (!this.deps.isActive()) return
    this.clearTimers()
    const code = detectLanguage(text)
    if (!code) {
      // Not a language name — ask again (bounded), then fall back so the
      // session never wedges on an unanswered onboarding step.
      this.languageAttempts += 1
      this.pushTurn('driver', text || '(no reply)')
      this.emit()
      if (this.languageAttempts >= 3) {
        this.languagePromptActive = false
        this.proceedToOpening()
        return
      }
      this.issuePrompt(languagePrompt(this.language), 'scripted')
      if (this.deps.mode() === 'demo') {
        this.demoLater(() => {
          if (!this.deps.isActive() || !this.languagePromptActive) return
          this.onDriverSpeech(languageEnglishName(this.language), 0.9)
        }, 2500)
      }
      return
    }
    this.languagePromptActive = false
    this.setLanguage(code)
    this.pushTurn('driver', text || '(no reply)')
    this.pushTurn('routiq', languageConfirm(code))
    // Analyzing = the confirmation is being processed/spoken; a driver
    // utterance here is dropped (not misrouted as a check-in response).
    this.setPhase('analyzing')
    this.emit()
    this.deps
      .emitEvent({ event_type: 'language_changed', language: code, transcript: text })
      .catch(() => {})
    // The confirmation speaks in the NEW language; only then does the intro
    // + first check-in begin (also in that language).
    this.speakText(languageConfirm(code), {
      onComplete: () => this.proceedToOpening(),
    })
  }

  /**
   * Every drive opens with "which language?". Not when the driver already asked for
   * something, or is unwell or sleepy: they are answered in the language used last.
   */
  private openConversation(urgent = false) {
    if (this.language === 'auto' || (!urgent && !this.openingCommand)) this.askLanguage()
    else {
      this.deps.transport()?.setLanguage(this.language)
      this.proceedToOpening()
    }
  }

  /** "Speak in Tamil": the only way the language changes once the drive has begun. */
  private changeLanguage(text: string, wanted: string) {
    this.handlingTurn = false
    this.pushTurn('driver', text)
    if (wanted === 'ask') {
      this.changingLanguage = true
      this.languagePromptActive = true
      this.languageAttempts = 0
      this.issuePrompt(languagePrompt(this.language), 'scripted')
      return
    }
    this.setLanguage(wanted)
    this.deps.emitEvent({ event_type: 'language_changed', language: wanted, transcript: text }).catch(() => {})
    this.sayThenListen(languageConfirm(wanted))
  }

  /** After the language step: intro (localized), then the first check-in. */
  private proceedToOpening() {
    if (!this.deps.isActive()) return
    if (this.changingLanguage) {
      // Asked in the middle of a drive, so there is nothing to introduce.
      this.changingLanguage = false
      this.setPhase('quiet')
      return
    }
    const command = this.openingCommand
    this.openingCommand = null
    if (command) {
      // The driver already said what they want; answer that instead of an introduction.
      this.phase = 'quiet'
      this.onDriverSpeech(command)
      return
    }
    this.setPhase('intro')
    this.speakText(introFor(this.language), {
      onComplete: () => {
        if (!this.deps.isActive()) return
        if (this.deps.mode() === 'demo') {
          this.startDemo()
        } else {
          // Enter quiet monitoring; ordinary check-ins wait for genuine inactivity.
          this.touchActivity()
          this.setPhase('quiet')
        }
      },
    })
  }

  /** Friendly talk. */
  private async askQuestion() {
    if (!this.canChat()) return
    const sess = this.sessionSeq
    const { text, source } = await this.pickQuestion()
    if (sess !== this.sessionSeq || !this.canChat()) return
    this.askedTopics = [...this.askedTopics, text].slice(-12)
    this.issuePrompt(text, source, 'chat')
  }

  /** Whatever the attention logic says is due now, else friendly talk. */
  private startCheckInScheduler() {
    if (this.checkInInterval != null) return
    this.checkInInterval = window.setInterval(() => this.checkIn(), 2000)
  }

  private checkIn(now = Date.now()) {
    if (!this.free()) return
    const { attention, language } = this
    attention.hearing(!this.micBlocked && this.micWorks)
    const due = attention.next(now)
    this.judged()
    if (!due) {
      if (this.canChat(now)) void this.askQuestion()
      return
    }
    if (due.do === 'say') {
      attention.said(due.what, now)
      const text = due.what === 'break'
        ? breakLine(language, attention.clock.drivenMs, attention.stop, this.cfg.stopNearM)
        : attention.level() === 'WARNING' ? `${this.warningText()} ${cannotHearLine(language)}` : cannotHearLine(language)
      this.sayThenListen(text, true)
      return
    }
    if (due.why === 'warning') {
      attention.asked('warning', now)
      const line = this.medicalSafetyGateActive()
        ? `${this.warningText()} ${awaitingSafeStopReminder(language)}`
        : `${this.warningText()} ${warningQuestion(language, attention.clock.moving)}`
      this.issuePrompt(line, 'scripted', 'warning', true)
      return
    }
    // Voice off means no questions: silence would then say nothing about the driver.
    if (!this.ttsEnabled || this.medicalSafetyGateActive() || this.choosing(now)) return
    if (!this.offlineSaid && typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.offlineSaid = true
      this.sayThenListen(offlineLine(language))
      return
    }
    const text = checkInQuestion(language, this.askedTopics)
    this.askedTopics = [...this.askedTopics, text].slice(-12)
    attention.asked(due.why, now)
    this.issuePrompt(text, 'scripted', due.why)
  }

  // ------------------------------------------------------------- alert
  /** No answer twice: alarm and "stop", over and over, until the driver speaks or taps. */
  private enterAlert() {
    if (!this.deps.isActive()) return
    const t = this.deps.transport()
    this.ttsSeq += 1
    t?.stopListening()
    t?.stopSpeaking()
    this.clearTimers()
    this.clearDemoTimers()
    this.speaking = false
    this.driverSpeaking = false
    this.handlingTurn = false
    this.setPhase('alert')
    this.pushTurn('routiq', alarmLine(this.language, this.attention.stop, this.cfg.stopNearM))
    this.soundAlarm()
  }

  private soundAlarm() {
    if (!this.deps.isActive() || this.phase !== 'alert') return
    const t = this.deps.transport()
    t?.stopListening()
    t?.alert()
    this.onsetAt = 0
    this.later(() => {
      if (this.phase !== 'alert') return
      this.speakText(alarmLine(this.language, this.attention.stop, this.cfg.stopNearM), {
        force: true,
        onComplete: () => {
          if (!this.deps.isActive() || this.phase !== 'alert') return
          this.questionStartRef = performance.now()
          this.deps.transport()?.ask(true)
          this.listenForWaking()
        },
      })
    }, ALARM_MS)
  }

  private listenForWaking() {
    this.later(() => {
      if (this.phase !== 'alert') return
      if (this.driverIsSpeaking() && performance.now() - this.questionStartRef < this.cfg.replyMaxMs) this.listenForWaking()
      else this.soundAlarm()
    }, this.cfg.alarmListenMs)
  }

  /** The driver is there again. That ends the alarm, not the warning. */
  private quietAlarm(text: string) {
    this.attention.heard()
    this.attention.alarmAnswered(Date.now())
    this.judged()
    this.clearTimers()
    this.deps.transport()?.stopListening()
    this.pushTurn('driver', text)
    this.deps.emitEvent({ event_type: 'response_received', transcript: text, language: this.language }).catch(() => {})
    const trigger = detectSleepDisclosure(text)
    if (trigger) this.handleLocalSleepDisclosure(text, trigger)
    else this.sayThenListen(this.warningText(), true)
  }

  // ------------------------------------------------------------- respond
  /**
   * A driver utterance arrived. If we asked a question this is the response
   * (latency measured prompt -> speech start). If we were quiet, it is a
   * DRIVER-INITIATED turn — a first-class path, handled via the chat API.
   */
  private onDriverSpeech(text: string, confidence?: number, latencySecondsOverride?: number) {
    if (!this.deps.isActive() || this.handlingTurn) return
    if (
      this.phase === 'analyzing' ||
      this.phase === 'starting' ||
      this.phase === 'idle' ||
      this.phase === 'paused'
    ) {
      return
    }
    this.handlingTurn = true
    this.driverSpeaking = false
    this.touchActivity()
    const t = this.deps.transport()
    t?.stopListening()
    this.clearTimers()

    const delay = latencySecondsOverride != null
      ? { delayMs: latencySecondsOverride * 1000, timing: 'exact' as const }
      : this.answerDelay()
    const latency = (delay.delayMs ?? 100) / 1000
    const scored = this.phase === 'waiting' && this.scoring && !this.languagePromptActive
    const unclear = confidence != null && confidence > 0 && confidence < this.cfg.unclearConfidence

    voiceDiag('turn:processing_start', {
      phase: this.phase,
      chars: text.length,
      latencySeconds: Number(latency.toFixed(2)),
    })

    // ── emergency requests interrupt ordinary processing immediately ──────
    if (isEmergencyDisclosure(text)) {
      this.handlingTurn = false
      this.triggerEmergency(emergencyReply(this.language))
      return
    }

    if (this.phase === 'alert') {
      this.handlingTurn = false
      this.quietAlarm(text)
      return
    }
    // Whatever the words are, an answer to a check-in tells how quick the driver is.
    if (scored) this.attention.answered({ ...delay, words: unclear ? 'unclear' : 'clear' }, Date.now())
    else this.attention.heard()
    this.micWorks = true
    this.judged()

    // ── only the driver switches Sleep Drive off ───────────────────────────
    if (this.deps.onSwitchOff && wantsSleepDriveOff(text)) {
      this.pushTurn('driver', text)
      this.setPhase('analyzing')
      this.speakText(offReply(this.language), { onComplete: () => this.deps.onSwitchOff?.() })
      return
    }

    // ── mandatory dizziness safety gate ────────────────────────────────────
    // Until the driver EXPLICITLY confirms they are safely stopped, no other
    // turn may start navigation, search for places or bypass the gate.
    if (this.medicalSafetyGateActive()) {
      const gateTrigger = detectSleepDisclosure(text)
      if (gateTrigger?.kind === 'dizzy') {
        this.handlingTurn = false
        this.handleLocalSleepDisclosure(text, gateTrigger)
        return
      }
      if (isSafeStopConfirmation(text)) {
        this.handlingTurn = false
        void this.handleSafeStopConfirmation(text)
        return
      }
      this.handlingTurn = false
      this.respondMedicalSafetyGate(text)
      return
    }

    // ── local sleepiness/dizziness: never wait for an LLM ────────────────
    const sleepTrigger = detectSleepDisclosure(text)
    if (sleepTrigger) {
      this.handlingTurn = false
      this.handleLocalSleepDisclosure(text, sleepTrigger)
      return
    }

    // ── a warned driver has stopped ────────────────────────────────────────
    if (this.attention.level() === 'WARNING' && isSafeStopConfirmation(text)) {
      this.handlingTurn = false
      this.attention.hasStopped(Date.now())
      this.fightingSleep = false
      this.judged()
      this.pushTurn('driver', text)
      this.deps.emitEvent({ event_type: 'response_received', transcript: text, language: this.language }).catch(() => {})
      this.sayThenListen(restLine(this.language), true)
      return
    }

    // ── tired or unwell in other words: the score no longer matters ────────
    const said = classifyIntentClient(text)
    if (said === 'FATIGUE_DISCLOSURE') this.disclosed('sleepy')
    else if (said === 'MEDICAL_SAFETY') this.disclosed('unwell')

    // ── company, or where to stop, for a driver who still has to stop ──────
    // With no stops on record the server can still search around the driver.
    const support = supportRequest(text)
    if (support && (support === 'stop' ? this.attention.stop !== undefined : this.mustStop())) {
      this.keepCompany(text, support)
      return
    }

    // ── a request to be answered in another language ────────────────────────
    const wanted = this.languagePromptActive ? null : languageRequest(text)
    if (wanted) {
      this.changeLanguage(text, wanted)
      return
    }

    // ── what the app knows itself: time left, warnings ahead, saved places ─
    // Once safely stopped, "start navigation" may mean the hospital just found.
    const forHospital = this.journey?.safe_stop_confirmed && this.journey.medical_safety_hospitals?.length && parseJourneyCommand(text)
    const known = this.languagePromptActive || forHospital ? null : this.deps.localAnswer?.(text, this.language)
    if (known) {
      void this.answerLocally(text, known)
      return
    }

    // ── driver initiated while we were quiet ──────────────────────────────
    if (this.phase !== 'waiting') {
      this.handlingTurn = false // let handleDriverInitiated take ownership
      void this.handleDriverInitiated(text)
      return
    }

    // ── reply to the opening language question ────────────────────────────
    if (this.languagePromptActive) {
      this.handlingTurn = false
      void this.handleLanguageReply(text)
      return
    }

    // ── response to our prompt ────────────────────────────────────────────
    const safeLatency = Math.round(latency * 10) / 10
    this.lastLatency = scored ? { latency: safeLatency, transcript: text || '(no audio transcript)' } : null
    this.setPhase('analyzing')
    this.pushTurn('driver', text || '(response)')

    const durationMs = Math.max(0, performance.now() - (this.questionStartRef + safeLatency * 1000))
    const words = text ? text.trim().split(/\s+/).filter(Boolean).length : 0
    const wpm = durationMs > 800 && words > 2 ? words / (durationMs / 60000) : undefined
    const sess = this.sessionSeq
    const turn = ++this.turnSeq

    this.deps
      .emitEvent({
        event_type: 'response_received',
        latency_ms: scored && delay.timing === 'exact' ? safeLatency * 1000 : undefined,
        response_duration_ms: durationMs > 0 ? durationMs : undefined,
        speech_confidence: confidence,
        speech_rate_wpm: wpm,
        transcript: text,
        prompt_id: this.promptIdRef,
        simulated: !text,
      })
      .then(() => {
        if (sess !== this.sessionSeq || turn !== this.turnSeq) return
        this.handlingTurn = false
        if (!this.deps.isActive()) return

        // music consent: only an explicit YES starts music
        const wasMusicOffer = this.musicConsent === 'pending'
        if (wasMusicOffer) {
          const musicIntent = classifyMusicIntent(text || '')
          if (musicIntent === 'yes') {
            this.musicConsent = 'accepted'
            this.deps.emitEvent({ event_type: 'music_permission_granted' }).catch(() => {})
            this.deps.emitEvent({ event_type: 'music_started' }).catch(() => {})
            this.deps.transport()?.playMusic()
            this.deps.transport()?.setMusicVolume(0.05)
          } else {
            this.musicConsent = 'declined'
            this.deps.emitEvent({ event_type: 'music_permission_denied' }).catch(() => {})
          }
        }
        this.emit()

        // A warned driver hears where to stop, unless they are asking for something.
        if (this.attention.level() === 'WARNING' && !wasMusicOffer && !ASKS_FOR.has(classifyIntentClient(text))) {
          this.sayThenListen(this.warningText(), true)
          return
        }
        if (scored && unclear) {
          this.sayThenListen(unclearLine(this.language))
          return
        }
        // healthy reply -> acknowledge -> quiet monitoring (scheduler owns pacing)
        // Re-enter 'quiet' FIRST so the acknowledgement (AI round-trip or
        // scripted fallback) speaks while the mic is re-armed and pacing runs.
        this.setPhase('quiet')
        // The passenger responds to the reply, then goes quiet. Music
        // consent replies need no spoken ack (the music itself is the reply).
        // A real acknowledgement references what the driver SAID rather than
        // a canned line — AI-first, scripted pool as fallback.
        if (!wasMusicOffer) {
          void this.acknowledgeResponse(text, this.ackSeed++)
        }
      })
      .catch(() => {
        if (sess !== this.sessionSeq || turn !== this.turnSeq) return
        this.handlingTurn = false
        if (this.deps.isActive()) this.setPhase('quiet')
      })
  }

  private async answerLocally(text: string, answer: Promise<string>) {
    const sess = this.sessionSeq
    this.setPhase('analyzing')
    this.transcript = text
    this.lastAction = null
    this.pushTurn('driver', text)
    this.emit()
    this.deps
      .emitEvent({ event_type: 'driver_initiated', transcript: text, language: this.language })
      .catch(() => {})
    const reply = await answer.catch(() => '')
    if (sess !== this.sessionSeq || !this.deps.isActive()) return
    this.handlingTurn = false
    if (!reply) {
      this.setPhase('quiet')
      return
    }
    this.pushTurn('routiq', reply)
    this.emit()
    this.speakText(reply, { onComplete: () => { if (this.deps.isActive()) this.setPhase('quiet') } })
  }

  /** Ask Routiq was tapped, or its name was said alone, while already on. */
  listenNow() {
    if (!this.deps.isActive() || this.speaking || this.handlingTurn) return
    if (this.phase !== 'quiet' && this.phase !== 'waiting') return
    // A question is open: hearing its answer matters more than another sentence.
    if (this.phase === 'waiting') {
      this.deps.transport()?.ask(true)
      return
    }
    const reply = listeningReply(this.language)
    this.pushTurn('routiq', reply)
    this.setPhase('analyzing')
    this.speakText(reply, { onComplete: () => { if (this.deps.isActive()) this.setPhase('quiet') } })
  }

  // --------------------------------------------- response acknowledgements
  /**
   * Reply to a driver's check-in response. The backend classifies the reply
   * (fatigue disclosure / place / destination / emergency / ...) and returns
   * a deterministic or AI reply plus an action proposal. Generic healthy
   * replies keep the warm scripted acknowledgement pool when AI is absent;
   * safety / place / destination intents ALWAYS speak the server reply even
   * when its source is "scripted" (the deterministic safety wording).
   * The caller already re-entered 'quiet' — this only speaks.
   */
  private async acknowledgeResponse(text: string, seed: number) {
    if (!this.deps.isActive()) return
    const localIntent = classifyIntentClient(text)
    const scripted = scriptedReply('NORMAL', seed)
    let reply: string | null = null
    let handledAction = false

    // Always give the backend the driver's reply when AI voice is enabled:
    // deterministic safety rules, destination answers and live place/rest
    // search must work even when Groq itself is unavailable (aiAvailable
    // only gates proactive AI-generated prompts, not backend rules).
    if (this.aiEnabled && this.deps.mode() === 'live') {
      const res = await Promise.race([
        api
          .fatigueChat({
            intent: 'reply',
            companion: true,
            session_id: this.deps.sessionId() || undefined,
            messages: this.history.map((h) => ({
              role: h.role === 'driver' ? 'user' : 'assistant',
              content: h.text,
            })),
            driver_text: text || undefined,
            language: this.language,
            road_context: this.deps.roadContext(),
            journey: this.journey ?? undefined,
          })
          .catch(() => null),
        new Promise<null>((res) => this.later(() => res(null), 7000)),
      ])
      // A new driver-initiated turn may have started while the reply request
      // was in flight — only the still-quiet turn may consume its result.
      if (res && this.deps.isActive() && this.phase === 'quiet') {
        this.lastIntent = res.intent || localIntent
        this.lastAction = res.action ?? null
        this.syncJourney(res.journey, res.journey_route ?? null)
        this.questionSource = res.source === 'scripted' ? 'scripted' : 'ai'
        this.emit()
        if (res.action?.type === 'emergency') {
          this.triggerEmergency(res.reply || emergencyReply(this.language))
          return
        }
        if (res.action?.type === 'music_request') {
          this.later(() => this.offerMusic(), 300)
          return
        }
        const meaningful =
          Boolean(res.action) ||
          (res.intent !== 'RESPONSE' &&
            res.intent !== 'GENERAL_CONVERSATION' &&
            res.intent !== 'PROACTIVE_CHECKIN')
        if (meaningful) {
          reply = res.reply || scriptedForIntent(res.intent, '')
          handledAction = true
        } else if (res.source !== 'scripted' && res.reply) {
          reply = res.reply
        }
      }
    }

    if (!reply && !handledAction) {
      this.lastIntent = localIntent
      this.lastAction = null
      this.emit()
      if (localIntent === 'EMERGENCY') {
        this.triggerEmergency(emergencyReply(this.language))
        return
      }
      if (localIntent === 'MUSIC_REQUEST') {
        this.later(() => this.offerMusic(), 300)
        return
      }
      const companionHistory = this.companionHistory()
      const fatigueUnresolved = recentUnresolvedFatigue(companionHistory)
      if (localIntent === 'FATIGUE_DISCLOSURE') {
        reply = fatigueReply(fatigueSeverityClient(text))
        this.lastAction = {
          type: 'fatigue_check',
          severity: fatigueSeverityClient(text) ?? 'tired',
        }
        this.emit()
      } else if (localIntent === 'MEDICAL_SAFETY') {
        reply = scriptedForIntent(localIntent, '')
      } else if (localIntent === 'COMPANIONSHIP') {
        reply = fatigueUnresolved
          ? companionshipSafetyReminder(this.language)
          : companionshipFallback(text, companionHistory, this.language)
      } else if (localIntent === 'DESTINATION_QUERY') {
        reply =
          destinationReplyFromContext(this.deps.roadContext()) ??
          scriptedForIntent(localIntent, '')
      } else if (localIntent !== 'GENERAL_CONVERSATION' && localIntent !== 'RESPONSE') {
        reply = scriptedForIntent(localIntent, '')
      } else {
        reply = fatigueUnresolved
          ? companionshipSafetyReminder(this.language)
          : scripted
      }
    }
    // Safety backstop: even if the backend/LLM answered, unresolved drowsiness
    // must never be overridden by a fun fact or ordinary chat.
    if (
      reply &&
      recentUnresolvedFatigue(this.companionHistory()) &&
      (localIntent === 'COMPANIONSHIP' || localIntent === 'GENERAL_CONVERSATION')
    ) {
      reply = companionshipSafetyReminder(this.language)
    }

    if (reply && this.deps.isActive() && this.phase === 'quiet' && !this.speaking) {
      reply = this.vetted(reply)
      this.pushTurn('routiq', reply)
      this.emit()
      this.speakText(reply)
    }
  }

  // --------------------------------------------- driver-initiated turns
  private async handleDriverInitiated(text: string) {
    if (!text || !text.trim() || this.handlingTurn) return
    if (isEmergencyDisclosure(text)) {
      this.triggerEmergency(emergencyReply(this.language))
      return
    }
    if (this.medicalSafetyGateActive()) {
      const gateTrigger = detectSleepDisclosure(text)
      if (gateTrigger?.kind === 'dizzy') {
        this.handleLocalSleepDisclosure(text.trim(), gateTrigger)
        return
      }
      if (isSafeStopConfirmation(text)) {
        void this.handleSafeStopConfirmation(text.trim())
        return
      }
      this.respondMedicalSafetyGate(text.trim())
      return
    }
    const trigger = detectSleepDisclosure(text)
    if (trigger) {
      this.handleLocalSleepDisclosure(text.trim(), trigger)
      return
    }
    this.handlingTurn = true
    try {
      await this.driverInitiatedFlow(text.trim())
    } finally {
      this.handlingTurn = false
    }
  }

  /**
   * Groq answers driver-initiated turns; deterministic policy gates actions.
   *
   * IMPORTANT: every branch of this method must end in one of:
   *   - a call to speakText(..., { onComplete: returnToListening }), which
   *     puts the manager back into 'quiet' (and re-arms the mic) once Routiq
   *     actually finishes speaking, or
   *   - a hand-off to another explicit state transition (issuePrompt ->
   *     'waiting' for the music offer, onEmergency() for emergencies).
   * Leaving `phase` sitting at 'analyzing' with no path out is what caused
   * the microphone to appear "dead" after a driver-initiated turn: every
   * later transcript was silently dropped by the `phase === 'analyzing'`
   * guard in onDriverSpeech(), even though the mic itself was still live.
   */
  private async driverInitiatedFlow(transcript: string) {
    this.setPhase('analyzing')
    this.lastLatency = null
    this.transcript = transcript

    // client-side intent (fast)
    const intent = classifyIntentClient(transcript)
    this.lastIntent = intent
    this.pushTurn('driver', transcript, intent)
    this.emit()

    this.deps
      .emitEvent({ event_type: 'driver_initiated', transcript, language: this.language })
      .catch(() => {})
    this.deps.emitEvent({ event_type: 'intent_detected', intent, transcript, language: this.language }).catch(() => {})

    const returnToListening = () => {
      if (!this.deps.isActive()) return
      // setPhase('quiet') also calls transport().ask() in live mode, which
      // is what actually re-arms the microphone for the next turn.
      this.setPhase('quiet')
    }

    const sess = this.sessionSeq
    const turn = ++this.turnSeq

    try {
      const res = await api.fatigueChat({
        intent: 'driver_initiated',
        companion: true,
        session_id: this.deps.sessionId() || undefined,
        messages: this.history.map((h) => ({ role: h.role === 'driver' ? 'user' : 'assistant', content: h.text })),
        driver_text: transcript,
        language: this.language,
        road_context: this.deps.roadContext(),
        journey: this.journey ?? undefined,
      })
      if (sess !== this.sessionSeq || turn !== this.turnSeq || !this.deps.isActive()) return

      this.lastIntent = res.intent || intent
      this.lastAction = res.action ?? null
      this.syncJourney(res.journey, res.journey_route ?? null)
      this.questionSource = res.source === 'scripted' ? 'scripted' : 'ai'
      this.emit()

      // policy layer — the LLM proposes, the app decides
      const action = res.action?.type
      if (action === 'music_request') {
        // never auto-play: ask permission. offerMusic() -> issuePrompt()
        // owns the next transition ('waiting'), so we do NOT also call
        // returnToListening here.
        this.later(() => this.offerMusic(), 500)
        return
      }
      if (action === 'emergency') {
        this.triggerEmergency(res.reply || emergencyReply(this.language))
        return
      }
      // The server recognised a journey request in words this phone did not.
      const say = action === 'journey_command' ? res.action?.say : null
      const carried = typeof say === 'string' ? this.deps.localAnswer?.(say, this.language) : null
      let reply = carried ? await carried.catch(() => res.reply) : res.reply
      if (!carried && this.deps.roadContext()?.gps_status === 'last_known' && reply && (res.journey_route || res.action?.type === 'place_search'))
        reply = `${this.language.startsWith('hi') ? 'आपकी पिछली लोकेशन से।' : 'Using your last known location.'} ${reply}`
      if (carried && (sess !== this.sessionSeq || turn !== this.turnSeq || !this.deps.isActive())) return
      if (!reply) {
        const companionHistory = this.companionHistory()
        if (res.intent === 'COMPANIONSHIP') {
          reply = recentUnresolvedFatigue(companionHistory)
            ? companionshipSafetyReminder(this.language)
            : companionshipFallback(transcript, companionHistory, this.language)
        } else {
          reply = scriptedForIntent(res.intent, 'I’m here.')
        }
      }
      reply = this.vetted(reply)
      this.pushTurn('routiq', reply)
      this.emit()
      this.speakText(reply, { onComplete: returnToListening })
    } catch {
      if (sess !== this.sessionSeq || turn !== this.turnSeq || !this.deps.isActive()) return
      if (intent === 'EMERGENCY') {
        this.triggerEmergency(emergencyReply(this.language))
        return
      }
      const companionHistory = this.companionHistory()
      let reply =
        intent === 'DESTINATION_QUERY'
          ? destinationReplyFromContext(this.deps.roadContext())
          : null
      if (!reply && intent === 'COMPANIONSHIP') {
        reply = recentUnresolvedFatigue(companionHistory)
          ? companionshipSafetyReminder(this.language)
          : companionshipFallback(transcript, companionHistory, this.language)
      }
      reply =
        reply ?? scriptedForIntent(intent, "I'm here. Ask me about the road ahead whenever you need.")
      this.pushTurn('routiq', reply)
      this.emit()
      this.speakText(reply, { onComplete: returnToListening })
    }
  }

  // ------------------------------------------------------------- timeout
  /**
   * No response within the wait window. Silence is NEVER treated as alertness:
   *   1st miss -> one audible retry, then listen again;
   *   2nd miss -> audible pull-over warning (and escalation overlay when the
   *                engine reaches HIGH_CONCERN).
   * A microphone/audio failure is handled separately by the engine and never
   * escalates as fatigue.
   */
  private handleTimeout() {
    if (!this.deps.isActive() || this.phase !== 'waiting') return
    if (this.languagePromptActive) {
      // The driver never answered the language question. That silence is NOT
      // a fatigue signal — fall back to the current/saved language and start
      // the real conversation anyway.
      this.languagePromptActive = false
      this.clearTimers()
      this.proceedToOpening()
      return
    }
    this.deps.transport()?.stopListening()
    this.clearTimers()
    this.setPhase('analyzing')
    const now = Date.now()
    if (this.musicConsent === 'pending') {
      // silence on a music offer means NO music
      this.musicConsent = 'declined'
      this.deps.emitEvent({ event_type: 'music_permission_denied' }).catch(() => {})
    }
    if (!this.scoring) {
      // Not answering small talk proves nothing. A proper check-in follows.
      if (this.promptKind === 'chat') this.attention.chatIgnored(now)
      this.setPhase('quiet')
      return
    }
    const spoke = this.onsetAt > 0 || this.soundHeard
    const noisy = this.noisy(now)
    // Recognisers pause now and then; what counts is whether it listened most of the time.
    const hears = this.micSeen.on > this.micSeen.off && !this.micBlocked && this.micWorks
    this.driverSpeaking = false
    if (spoke && hears && !noisy) {
      // A voice, but nothing that could be understood.
      this.attention.answered({ ...this.answerDelay(), words: 'unclear' }, now)
      this.judged()
      this.pushTurn('driver', '(unclear)')
      this.deps.emitEvent({ event_type: 'response_received' }).catch(() => {})
      const warned = this.attention.level() === 'WARNING'
      this.sayThenListen(warned ? this.warningText() : unclearLine(this.language), warned)
      return
    }
    const miss = this.attention.unanswered(hears && !noisy, now)
    this.judged()
    this.deps.emitEvent({ event_type: 'silence_timeout', prompt_id: this.promptIdRef }).catch(() => {})
    if (miss === 'repeat') {
      this.issueRetryPrompt(repeatLine(this.language))
      return
    }
    if (miss === 'alarm') {
      this.deps.emitEvent({ event_type: 'intervention_triggered', transcript: 'No answer twice: alarm.' }).catch(() => {})
      this.enterAlert()
      return
    }
    // A broken microphone or a loud cabin is not evidence of fatigue, and is not kept quiet either.
    if (!hears) this.lastAction = { type: 'mic_unavailable' }
    if (miss === 'cannot_tell_stop') {
      this.deps.transport()?.alert()
      this.setPhase('analyzing')
      const line = cannotTellStopLine(this.language, this.attention.stop, this.cfg.stopNearM)
      this.later(() => this.sayThenListen(line, true), ALARM_MS)
      return
    }
    this.sayThenListen(cannotTellLine(this.language, noisy))
  }

  // --------------------------------------------------------------- demo
  private demoTurn(step: DemoStep) {
    if (!this.deps.isActive() || this.deps.mode() !== 'demo') return

    // ── driver-initiated step: the driver speaks first ────────────────────
    if (step.kind === 'driver' && step.transcript) {
      this.setPhase('analyzing')
      this.deps.emitEvent({ event_type: 'driver_initiated', transcript: step.transcript, simulated: true }).catch(() => {})
      const intent = step.intent || classifyIntentClient(step.transcript)
      this.lastIntent = intent
      this.pushTurn('driver', step.transcript, intent)
      const reply = step.reply || scriptedForIntent(intent, "I'm here.")
      this.pushTurn('routiq', reply)
      this.emit()
      this.speakText(reply)
      return
    }

    const q = step.kind === 'silence' ? DEMO_SILENCE_PROMPT : step.prompt ?? this.deps.scriptedNextPrompt(this.language, this.askedTopics)
    this.issuePrompt(q, 'scripted', 'routine')
    if (step.kind === 'response') {
      const latencySec = (step.latency_ms ?? 1500) / 1000
      this.demoLater(
        () => this.onDriverSpeech(step.transcript || 'Yeah.', 0.9, latencySec),
        (step.latency_ms ?? 1500) + 250,
      )
    }
    // silence steps: the elapsed-timer interval fires the timeout at max_wait
  }

  private startDemo() {
    if (!this.deps.isActive() || this.deps.mode() !== 'demo') return
    const startAt = this.deps.sessionStart() ?? performance.now()
    DEMO_SCRIPT.forEach((step) => {
      this.demoLater(() => {
        this.demoTurn(step)
      }, Math.max(0, startAt + step.at * 1000 - performance.now()))
    })
  }

  // ----------------------------------------------------------- lifecycle
  start(mode: 'live' | 'demo', notice?: string, pendingText?: string, command?: string) {
    if (this.deps.isActive()) return
    // It may have been changed since, here or in Settings.
    this.language = this.savedLanguage()
    this.openingCommand = command?.trim() || null
    this.changingLanguage = false
    this.askedTopics = []
    this.initialNotice = notice?.trim() || null
    this.pendingMedicalText = pendingText?.trim() || null
    this.pendingLanguagePrompt = Boolean(this.pendingMedicalText)
    this.medicalSafetyAwaiting = Boolean(
      this.pendingMedicalText && detectSleepDisclosure(this.pendingMedicalText)?.kind === 'dizzy',
    )
    this.emergencyTriggered = false
    this.emergencyHandedOff = false
    this.lastJourneyRoute = null
    this.sessionSeq += 1
    this.turnSeq += 1
    this.lastTranscriptNorm = ''
    this.lastTranscriptAt = 0
    this.driverSpeaking = false
    this.attention.start(Date.now())
    this.noises = []
    this.offlineSaid = false
    this.micWorks = true
    if (notice || pendingText) this.disclosed(this.medicalSafetyAwaiting ? 'unwell' : 'sleepy')
    this.touchActivity()
    this.clearTimers()
    this.clearDemoTimers()
    this.handlingTurn = false
    this.ttsSeq += 1
    this.speaking = false
    this.deps.setMode(mode)
    this.deps.setActive(true)
    this.deps.setSessionStart(performance.now())
    this.nextPromptAt = Date.now()
    this.aiAvailable = null
    this.deps.transport()?.start()
    this.musicConsent = 'idle'
    this.history = []
    this.turnCount = 0
    // Restore a temporary stop / original journey from a previous page view
    // or backend restart before the first turn.
    this.loadPersistedJourney()
    this.lastLatency = null
    this.lastIntent = ''
    this.lastAction = null
    this.languagePromptActive = false
    this.languageAttempts = 0
    this.supportSaid = 0
    this.fightingSleep = false
    this.setPhase('starting')
    this.startCooldownLoop()
    this.startCheckInScheduler()
    this.ensureMicWatchdog()

    if (this.aiEnabled && this.aiAvailable === null) {
      api
        .fatigueChat({ intent: 'question', messages: [] })
        .then((r) => {
          this.aiAvailable = r.source !== 'scripted'
          this.emit()
        })
        .catch(() => {
          this.aiAvailable = false
          this.emit()
        })
    }

    // create the backend session (the local engine shadow is already fresh)
    api
      .createFatigueSession({
        mode,
        language: this.language === 'auto' ? 'en-IN' : this.language,
      })
      .then((s) => {
        this.deps.setSessionId(s.session_id)
        this.deps.applyDriver(this.attention.driverState(s))
      })
      .catch(() => {
        /* offline — the local shadow keeps the session fully functional */
      })

    this.later(() => {
      if (!this.deps.isActive()) return
      const stop = this.pendingMedicalText ? null : this.attention.stop
      const noticeText = this.initialNotice && stop
        ? `${this.initialNotice} ${stopLine(this.language, stop, this.cfg.stopNearM)}` : this.initialNotice
      this.initialNotice = null
      if (noticeText) {
        // Voice activation: tell the driver to pull over first, then continue
        // with the normal language question and check-ins.
        this.pushTurn('routiq', noticeText)
        this.emit()
        this.speakText(noticeText, {
          onComplete: () => {
            if (!this.deps.isActive()) return
            const pending = this.pendingMedicalText
            this.pendingMedicalText = null
            if (pending) {
              void this.medicalSafetyFollowUp(pending)
            } else {
              this.openConversation(true)
            }
          },
        })
        return
      }
      // The session opens with the LANGUAGE question: Routiq asks which
      // language the driver wants, and only after the driver chooses (and
      // hears a confirmation) does the intro + first check-in begin — in
      // that language. The intro is still sequenced via speakText's
      // onComplete so the response countdown can never start while an
      // earlier TTS utterance is still playing.
      this.openConversation()
    }, 500)
  }

  private startCooldownLoop() {
    if (this.cooldownInterval != null) window.clearInterval(this.cooldownInterval)
    this.cooldownInterval = window.setInterval(() => {
      this.emit()
    }, 250)
  }

  private ensureMicWatchdog() {
    if (this.micWatchdog != null) return
    this.micWatchdog = window.setInterval(() => this.checkMicWatchdog(), 3000)
  }

  private stopMicWatchdog() {
    if (this.micWatchdog == null) return
    window.clearInterval(this.micWatchdog)
    this.micWatchdog = null
  }

  /** If the transport claims it is not listening while a turn is expected,
   * re-arm it after two consecutive bad checks (6s). This recovers from a
   * recognizer that died without onend and from a capture that stopped
   * without the manager noticing; it never re-arms during TTS/processing. */
  private checkMicWatchdog() {
    if (!this.deps.isActive() || this.deps.mode() === 'demo') return
    if (this.micBlocked || this.speaking || this.handlingTurn || this.driverIsSpeaking()) return
    if (this.phase !== 'waiting' && this.phase !== 'quiet' && this.phase !== 'alert') return
    if (this.micListening) {
      this.micMissedChecks = 0
      return
    }
    if (performance.now() - this.micRecoveryAt < 5000) return
    this.micMissedChecks += 1
    if (this.micMissedChecks < 2) return
    this.micMissedChecks = 0
    this.micRecoveryAt = performance.now()
    voiceDiag('mic:recovered', { phase: this.phase, note: 're-arming capture' })
    this.deps.transport()?.ask(true)
  }

  stop() {
    this.sessionSeq += 1
    this.turnSeq += 1
    this.stopMicWatchdog()
    this.deps.setActive(false)
    this.ttsSeq += 1
    this.speaking = false
    this.driverSpeaking = false
    this.handlingTurn = false
    this.deps.transport()?.stopListening()
    this.deps.transport()?.stopSpeaking()
    this.deps.transport()?.stop()
    this.clearTimers()
    this.clearDemoTimers()
    this.stopArrivalPolling()
    this.currentTtsText = ''
    this.lastTtsEndAt = 0
    this.setPhase('idle')
    this.deps.setSessionId('')
    this.deps.setSessionStart(null)
    this.nextPromptAt = null
    this.musicConsent = 'idle'
    this.history = []
    this.lastLatency = null
    this.lastIntent = ''
    this.lastAction = null
    this.languagePromptActive = false
    this.languageAttempts = 0
    this.initialNotice = null
    this.pendingMedicalText = null
    this.pendingLanguagePrompt = false
    this.medicalSafetyAwaiting = false
    this.emergencyTriggered = false
    this.emergencyHandedOff = false
    this.lastJourneyRoute = null
    this.emit()
  }

  pause() {
    this.sessionSeq += 1
    this.turnSeq += 1
    this.stopMicWatchdog()
    this.deps.setActive(false)
    this.ttsSeq += 1
    this.speaking = false
    this.driverSpeaking = false
    this.handlingTurn = false
    this.deps.transport()?.stopListening()
    this.deps.transport()?.stopSpeaking()
    this.clearTimers()
    this.clearDemoTimers()
    this.currentTtsText = ''
    this.lastTtsEndAt = 0
    this.setPhase('paused')
  }

  resume() {
    if (this.deps.isActive()) return
    this.sessionSeq += 1
    this.turnSeq += 1
    this.clearTimers()
    this.clearDemoTimers()
    this.handlingTurn = false
    this.deps.setActive(true)
    this.ensureMicWatchdog()
    if (this.deps.mode() === 'demo') {
      this.deps.setSessionStart(performance.now())
      this.nextPromptAt = Date.now()
      this.deps.emitEvent({ event_type: 'reset' }).catch(() => {})
      this.setPhase('intro')
      this.startDemo()
      return
    }
    this.touchActivity()
    this.driverSpeaking = false
    this.deps.transport()?.start()
    this.setPhase('quiet')
    this.startCheckInScheduler()
  }

  recover() {
    this.sessionSeq += 1
    this.turnSeq += 1
    this.clearTimers()
    this.clearDemoTimers()
    this.ttsSeq += 1
    this.speaking = false
    this.driverSpeaking = false
    this.handlingTurn = false
    this.currentTtsText = ''
    this.lastTtsEndAt = 0
    this.lastLatency = null
    this.lastIntent = ''
    this.lastAction = null
    this.emergencyTriggered = false
    this.emergencyHandedOff = false
    this.pendingMedicalText = null
    this.pendingLanguagePrompt = false
    this.musicConsent = 'idle'
    this.touchActivity()
    this.driverSpeaking = false
    this.deps.setActive(true)
    this.ensureMicWatchdog()
    this.deps.emitEvent({ event_type: 'reset' }).catch(() => {})
    if (this.deps.mode() === 'demo') {
      this.deps.setSessionStart(performance.now())
      this.setPhase('intro')
      this.startDemo()
      return
    }
    this.deps.transport()?.start()
    this.attention.alarmAnswered(Date.now())
    this.judged()
    this.sayThenListen(this.warningText(), true)
  }

  // ------------------------------------------------------------ controls
  offerMusic() {
    if (!this.deps.isActive()) return
    if (this.musicConsent === 'pending' || this.musicConsent === 'accepted') return
    if (this.phase === 'waiting' || this.phase === 'starting') return
    this.clearTimers()
    this.musicConsent = 'pending'
    this.issuePrompt(MUSIC_OFFER, 'scripted')
  }

  stopMusic() {
    this.deps.transport()?.stopMusic()
    this.deps.emitEvent({ event_type: 'music_stopped' }).catch(() => {})
    this.musicConsent = 'idle'
    this.emit()
  }

  setLanguage(code: string) {
    this.language = code
    try {
      localStorage.setItem('roadsafe.language', code)
    } catch {
      /* noop */
    }
    // Only the browser's own recognition needs this; Sarvam hears every language.
    this.deps.transport()?.setLanguage(code)
    this.emit()
  }

  setTts(on: boolean) {
    this.ttsEnabled = on
    if (!on) {
      this.ttsSeq += 1
      this.speaking = false
      this.deps.transport()?.stopSpeaking()
      this.emit()
    }
  }

  setAi(on: boolean) {
    this.aiEnabled = on
    try {
      localStorage.setItem('roadsafe.ai', on ? 'on' : 'off')
    } catch {
      /* noop */
    }
  }

  setMusicVolume(v: number) {
    this.deps.transport()?.setMusicVolume(v)
  }

  /** Simulate a driver reply to the current prompt (demo / mic-blocked). */
  demoReply(text?: string) {
    if (!this.deps.isActive()) return
    if (text && this.urgent(text)) this.hearNow(text)
    else this.onDriverSpeech(text || 'I am here, all good.', 0.9)
  }

  simulateDelayedReply(text: string, delayMs: number) {
    if (this.phase !== 'waiting') return
    this.later(() => this.demoReply(text), delayMs)
  }

  forceTimeout() {
    if (this.phase === 'waiting') this.handleTimeout()
  }

  /** Push-to-talk: explicitly ask the transport to start/restart capture. */
  pushToTalk() {
    if (
      !this.deps.isActive() ||
      this.phase === 'analyzing' ||
      this.phase === 'alert' ||
      this.phase === 'idle' ||
      this.phase === 'paused'
    ) {
      return
    }
    this.deps.transport()?.ask()
  }

  getConversationState(): ManagerState['conversationState'] {
    return this.conversationState()
  }

  sessionSeconds(): number | undefined {
    const start = this.deps.sessionStart()
    if (start == null) return undefined
    return (performance.now() - start) / 1000
  }

  /** Dev diagnostics: total conversation turns (driver + routiq) pushed
   *  into history this session. Pairs with `phase` to answer "why did the
   *  Nth turn die" without reading code. */
  getTurnCount(): number {
    return this.turnCount
  }

  /** Dev diagnostics: raw internal phase, distinct from the user-facing
   *  conversationState() label — this is what onDriverSpeech()'s guard
   *  actually checks, so it is the single most useful diagnostic value. */
  getPhase(): SleepPhase {
    return this.phase
  }

  // ------------------------------------------------------ transport feed
  onTransportStatus(s: { listening: boolean; micBlocked: boolean; capturePhase?: string }) {
    this.micListening = s.listening
    this.micBlocked = s.micBlocked
    if (s.listening) {
      this.micMissedChecks = 0
      this.micWorks = true
    }
    voiceDiag('mic:status', {
      listening: s.listening,
      micBlocked: s.micBlocked,
      phase: s.capturePhase ?? 'unknown',
    })
    this.emit()
    return s
  }

  onSpeechEvent(e: {
    kind: string
    finalText?: string
    interimText?: string
    confidence?: number
    error?: string
  }) {
    if (e.kind === 'speechstart') {
      this.driverSpeaking = true
      this.driverSpeakingAt = Date.now()
      if (this.speaking) this.speechStartDuringTts = true
      else if ((this.phase === 'waiting' && this.questionStartRef) || this.phase === 'alert') this.onsetAt ||= performance.now()
      voiceDiag('turn:speech_start', { ttsActive: this.speaking, language: this.language })
      // Not touchActivity(): road noise also triggers this, and must not count as talking.
      if (!this.speaking && this.deps.isActive()) {
        // genuine driver speech while we were quiet — start the response
        // timing window
        this.deps.emitEvent({ event_type: 'speech_started' }).catch(() => {})
      }
    } else if (e.kind === 'result') {
      const interim = e.interimText?.trim()
      if (interim) {
        this.touchActivity()
        // Some recognisers never announce speech, only the words.
        if (!this.speaking && this.phase === 'waiting' && this.questionStartRef) this.onsetAt ||= performance.now()
      }
      // Capture per-utterance speech-onset evidence before clearing it, then
      // use it so a real answer mixed with TTS echo is not discarded.
      const speechEvidence = this.speechStartDuringTts
      this.speechStartDuringTts = false
      if (interim && !e.finalText && this.speaking && interim.length >= 2) {
        const verdict = classifyTtsEcho(interim, this.currentTtsText, {
          speechStartDuringTts: speechEvidence,
        })
        voiceDiag('turn:interim', {
          chars: interim.length,
          verdict,
          ttsActive: this.speaking,
          speechEvidence,
        })
        // Strict turn-taking is deliberately half-duplex: no barge-in.
        if (verdict === 'genuine') voiceDiag('turn:interim_ignored_playback', { chars: interim.length })
        return
      }
      const text = e.finalText?.trim()
      if (!text) {
        // A sound without words: a horn, a bump, the radio.
        if (!interim && this.driverSpeaking && !this.speaking) {
          this.noises.push(Date.now())
          this.onsetAt = 0
          this.soundHeard = true
        }
        if (!interim) this.driverSpeaking = false
        return
      }
      this.driverSpeaking = false
      const norm = text.toLowerCase().replace(/\s+/g, ' ')
      const now = performance.now()
      if (norm && norm === this.lastTranscriptNorm && now - this.lastTranscriptAt < 1500) {
        return
      }
      this.lastTranscriptNorm = norm
      this.lastTranscriptAt = now
      voiceDiag('turn:transcript_received', {
        chars: text.length,
        ttsActive: this.speaking,
        speechEvidence,
        phase: this.phase,
      })
      if (this.speaking) {
        // Capture should already be suspended. Ignore any stale/late result
        // instead of interrupting or extending the assistant turn.
        voiceDiag('turn:transcript_rejected', {
          reason: 'playback_active',
          chars: text.length,
          ttsActive: true,
        })
        return
      }
      // The assistant's voice echoes back through the mic even AFTER it
      // finished speaking — a transcribed echo must never become a fake
      // driver turn (that was the "heard twice" bug). Filter it for a short
      // window after the last TTS utterance, but only when the transcript
      // is actually contained in the prompt; a real answer with any
      // non-prompt words survives.
      const echoWindowMs = 6000
      if (
        this.currentTtsText &&
        performance.now() - this.lastTtsEndAt < echoWindowMs &&
        classifyTtsEcho(text, this.currentTtsText, { speechStartDuringTts: speechEvidence }) === 'echo'
      ) {
        voiceDiag('turn:transcript_rejected', {
          reason: 'tts_echo',
          chars: text.length,
          ttsActive: false,
          speechEvidence,
          phase: this.phase,
        })
        return
      }
      voiceDiag('turn:transcript_accepted', {
        chars: text.length,
        speechEvidence,
        ttsActive: false,
        phase: this.phase,
      })
      // "Hey Routiq, how long is left" is the same question without the name.
      const words = withoutName(text)
      if (words) this.onDriverSpeech(words, e.confidence)
      else this.listenNow()
    } else if (e.kind === 'error' && e.error && this.deps.isActive()) {
      this.driverSpeaking = false
      const kind = classifyRecognitionError(e.error)
      if (!kind) return
      this.handlingTurn = false
      if (kind === 'asr_error' && this.answeredWithoutWords()) return
      if (kind === 'microphone_error') {
        this.micWorks = false
        this.lastAction = { type: 'mic_unavailable' }
        if (this.phase === 'analyzing') this.setPhase('quiet')
        else this.emit()
        return
      }
      // ASR error: recover cleanly so we never get stuck in speaking/analyzing.
      const wasAnalyzing = this.phase === 'analyzing'
      if (wasAnalyzing) this.setPhase('quiet')
      const now = performance.now()
      if (!this.speaking && now - this.lastSttRecoveryAt > 10000) {
        this.lastSttRecoveryAt = now
        const recovery = "Sorry, I didn't catch that. Please say that again."
        this.speakText(recovery, {
          onComplete: () => {
            if (this.deps.isActive() && this.deps.mode() === 'live') {
              this.deps.transport()?.ask()
            }
          },
        })
      } else if (this.deps.mode() === 'live') {
        this.deps.transport()?.ask()
      }
    }
  }
}