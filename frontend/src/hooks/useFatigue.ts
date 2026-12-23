/**
 * useFatigue — thin React adapter around the ConversationManager.
 *
 * All conversational logic (turn-taking, barge-in, music consent, language,
 * pacing, history) lives in services/conversation/manager.ts. This hook only
 * wires the transport + engine + api into the manager and mirrors its state
 * into React for the UI. The fatigue engine itself is untouched.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../services/api'
import { classifyRecognitionError, createAudioTransport } from '../services/audio/transport'
import type { AudioTransport } from '../services/audio/transport'
import { ConversationManager } from '../services/conversation/manager'
import type { LatencyResult, ManagerState, SleepPhase } from '../services/conversation/types'
import { nextTopic } from '../lib/driveTalk'
import type { TalkLanguage } from '../lib/talkLanguage'
import { preferences, setPreference, usePreferences } from '../services/preferences'
import { checkInQuestion } from '../lib/checkInTalk'
import { Attention, type StopAhead } from '../services/fatigue/attention'
import { DriveClock, type DriveReading } from '../services/fatigue/driveClock'
import { SLEEP_DRIVE } from '../config/sleepDrive'
import type {
  DriverState,
  FatigueEventType,
  RoadContext,
} from '../types'

export type SleepMode = 'live' | 'demo'
export type { LatencyResult, SleepPhase }

const EMPTY_DRIVER: DriverState = {
  session_id: '',
  mode: 'live',
  state: 'NORMAL',
  fatigue_risk: 0.06,
  engagement: 0.94,
  confidence: 0,
  response_latency_ms: null,
  silence_detected: false,
  recent_delayed_responses: 0,
  slow_responses: 0,
  missed_responses: 0,
  baseline_latency_ms: null,
  baseline_samples: 0,
  last_interaction_at: null,
  evidence: [],
  conversation_state: 'IDLE',
  last_question: '',
  language: 'auto',
  last_intent: '',
  driver_initiated_count: 0,
  message: 'Session ready. Sleep Drive is monitoring.',
  audio_healthy: true,
  cooldown_remaining_s: 0,
  interventions_triggered: 0,
  questions_asked: 0,
  recent_log: [],
  simulated: false,
}

const INITIAL_MANAGER_STATE: ManagerState = {
  phase: 'idle',
  conversationState: 'IDLE',
  expectedResponse: 'idle',
  question: '',
  transcript: '',
  elapsed: 0,
  listening: false,
  micBlocked: false,
  musicConsent: 'idle',
  cooldownRemaining: 0,
  questionSource: 'scripted',
  lastLatency: null,
  language: 'auto',
  awaitingLanguage: false,
  history: [],
  aiAvailable: null,
  speaking: false,
  lastIntent: '',
  lastAction: null,
  journey: null,
  journeyRoute: null,
}

export type LocalAnswer = (text: string, language: string) => Promise<string> | null

const CLOCK_KEY = 'routiq.driveClock'

/** Driving time so far, so that a reload does not hide a long drive. */
function savedClock(): DriveClock {
  const clock = new DriveClock(SLEEP_DRIVE)
  try {
    clock.restore(JSON.parse(localStorage.getItem(CLOCK_KEY) ?? 'null'))
  } catch {
    /* start from zero */
  }
  return clock
}

export interface DriveSituation extends DriveReading {
  /** Seconds to the next turn or merge. */
  turnInS?: number | null
  stop?: StopAhead
}

export interface EmergencyActivationOptions {
  /** Automatically open the clearly-labelled simulated 112 calling screen. */
  autoDemoCall?: boolean
  /** Spoken acknowledgement already given by Routiq. */
  message?: string
}

export function useFatigue(
  onGoEmergency?: (opts?: EmergencyActivationOptions) => void,
  /** The driver asked, out loud, for Sleep Drive to be switched off. */
  onSwitchOff?: () => void,
) {
  const [mode, setMode] = useState<SleepMode>('live')
  const [driver, setDriver] = useState<DriverState>(EMPTY_DRIVER)
  const [listening, setListening] = useState(false)
  const [micBlocked, setMicBlocked] = useState(false)
  const [sttSource, setSttSource] = useState<'browser' | 'sarvam' | 'none'>('none')
  const [audioError, setAudioError] = useState<string | null>(null)
  const [audioSupported, setAudioSupported] = useState(true)
  const [ttsEnabled, setTtsEnabled] = useState(true)
  const [aiEnabled, setAiEnabled] = useState(() => {
    try {
      return localStorage.getItem('roadsafe.ai') !== 'off'
    } catch {
      return true
    }
  })
  const [managerState, setManagerState] = useState<ManagerState>(INITIAL_MANAGER_STATE)

  // ------------------------------------------------------------------ refs
  const activeRef = useRef(false)
  const sessionIdRef = useRef('')
  const sessionStartRef = useRef<number | null>(null)
  const transportRef = useRef<AudioTransport | null>(null)
  const attentionRef = useRef<Attention | null>(null)
  if (!attentionRef.current) attentionRef.current = new Attention(SLEEP_DRIVE, savedClock())
  const attention = attentionRef.current
  const driverRef = useRef<DriverState>(EMPTY_DRIVER)
  const roadContextRef = useRef<RoadContext | null>(null)
  const managerRef = useRef<ConversationManager | null>(null)
  const modeRef = useRef<'live' | 'demo'>('live')
  const deafUntilRef = useRef(0)
  const localAnswerRef = useRef<LocalAnswer | null>(null)
  const onOffRef = useRef(onSwitchOff)
  useEffect(() => { onOffRef.current = onSwitchOff })
  const onEmergencyRef = useRef(onGoEmergency)
  onEmergencyRef.current = onGoEmergency

  const micSupported = useMemo(
    () =>
      typeof window !== 'undefined' &&
      (Boolean(
        (window as unknown as {
          SpeechRecognition?: unknown
          webkitSpeechRecognition?: unknown
        }).SpeechRecognition ||
          (window as unknown as {
            SpeechRecognition?: unknown
            webkitSpeechRecognition?: unknown
          }).webkitSpeechRecognition,
      ) ||
        Boolean(navigator.mediaDevices?.getUserMedia)),
    [],
  )

  // ------------------------------------------------------------ emit event
  const emitEvent = useCallback(
    async (ev: {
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
    }): Promise<DriverState> => {
      // The phone judges; the server only keeps a record and is never waited for.
      const sid = sessionIdRef.current
      const now = driverRef.current
      if (sid && modeRef.current === 'live') {
        void api.fatigueEvent({
          session_id: sid,
          ...ev,
          assessed: {
            state: now.state,
            fatigue_risk: now.fatigue_risk,
            engagement: now.engagement,
            confidence: now.confidence,
          },
        }).catch(() => {})
      }
      return now
    },
    [],
  )

  // --------------------------------------------------------------- manager
  // The manager is created once; its deps read through refs so the instance
  // survives re-renders without stale closures.
  if (!managerRef.current) {
    managerRef.current = new ConversationManager({
      emitEvent,
      attention,
      getDriver: () => driverRef.current,
      applyDriver: (d) => {
        driverRef.current = d
        setDriver(d)
      },
      // Friendly talk between check-ins; a tiring driver is asked how they are instead.
      scriptedNextPrompt: (language, asked) =>
        (driverRef.current.state === 'NORMAL' ? nextTopic(language, asked) : null) ?? checkInQuestion(language, asked),
      localAnswer: (text, language) => localAnswerRef.current?.(text, language) ?? null,
      onSwitchOff: () => { if (onOffRef.current) onOffRef.current(); else managerRef.current?.stop() },
      mode: () => modeRef.current,
      setMode: (m) => {
        modeRef.current = m
      },
      sessionId: () => sessionIdRef.current,
      setSessionId: (id) => {
        sessionIdRef.current = id
      },
      sessionStart: () => sessionStartRef.current,
      setSessionStart: (t) => {
        sessionStartRef.current = t
      },
      isActive: () => activeRef.current,
      setActive: (a) => {
        activeRef.current = a
      },
      transport: () => transportRef.current,
      onState: (s) => setManagerState(s),
      roadContext: () => roadContextRef.current,
      onEmergency: (opts) => onEmergencyRef.current?.(opts),
    })
  }
  const manager = managerRef.current

  // ------------------------------------------------------------- transport
  useEffect(() => {
    // Default to the browser transport (SpeechRecognition with a Sarvam VAD
    // fallback). The LiveKit room transport is NOT safe as a default: it
    // needs a running LiveKit server AND an agent worker to transcribe the
    // driver — without them the mic never reports listening and no speech
    // results ever arrive. Opt into it explicitly with VITE_TRANSPORT=livekit.
    const t = createAudioTransport('browser')
    transportRef.current = t
    const offStatus = t.onStatus((s) => {
      // Feed the manager so its watchdog can detect a dead recognizer/capture
      // and re-arm without waiting for a user-visible timeout.
      manager.onTransportStatus(s)
      setListening(s.listening)
      setMicBlocked(s.micBlocked)
      setSttSource(s.sttSource)
      setAudioError(s.lastError)
      setAudioSupported(s.supported)
    })
    const offSpeech = t.onSpeech((e) => {
      if (performance.now() < deafUntilRef.current && (e.finalText || e.interimText)) {
        manager.onSpeechEvent({ kind: 'result', finalText: '' })
        return
      }
      manager.onSpeechEvent({
        kind: e.kind,
        finalText: e.finalText,
        interimText: e.interimText,
        confidence: e.confidence,
        error: e.error,
      })
      if (e.kind === 'error' && e.error) {
        const kind = classifyRecognitionError(e.error)
        if (kind && activeRef.current) {
          emitEvent({ event_type: kind, error_code: e.error }).catch(() => {})
        }
      }
    })
    return () => {
      offStatus()
      offSpeech()
      // Never leave scheduler timers / STT capture running after the page
      // unmounts (e.g. navigating from Sleep Drive to Emergency).
      manager.stop()
      t.stop()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ------------------------------------------------------- public surface
  const start = useCallback(
    (m?: SleepMode, notice?: string, pendingText?: string, command?: string) => {
      // PillButton's onClick is typed `() => void`, but React passes the
      // MouseEvent through at runtime — so `onClick={f.start}` delivers the
      // event as the first argument. Treating that object as the mode sent
      // it straight into createFatigueSession's JSON.stringify, which threw
      // "Converting circular structure to JSON" synchronously inside
      // ConversationManager.start(), aborting the whole session before the
      // intro, the first question, or the mic ever came up.
      const useMode = (typeof m === 'string' ? m : modeRef.current) as SleepMode
      modeRef.current = useMode
      setMode(useMode)
      manager.start(useMode, notice, pendingText, command)
    },
    [manager],
  )

  const disclosed = useCallback((reason: 'sleepy' | 'unwell', severe = false) => manager.disclosed(reason, severe), [manager])
  const announceSafety = useCallback((text: string) => manager.announceSafety(text), [manager])

  const stop = useCallback(() => {
    activeRef.current = false
    manager.stop()
    setDriver(EMPTY_DRIVER)
    setListening(false)
    setManagerState(INITIAL_MANAGER_STATE)
  }, [manager])

  const yieldMicrophone = useCallback(() => {
    manager.pause()
    transportRef.current?.stop()
  }, [manager])

  /** Ignore what the microphone hears while navigation is speaking. */
  const ignoreSpeech = useCallback((forMs: number) => {
    deafUntilRef.current = performance.now() + forMs
  }, [])

  /** Questions the app can answer by itself: time left, warnings ahead, saved places. */
  const setLocalAnswer = useCallback((answer: LocalAnswer | null) => {
    localAnswerRef.current = answer
  }, [])
  const listenNow = useCallback(() => manager.listenNow(), [manager])

  const pause = useCallback(() => manager.pause(), [manager])
  const resume = useCallback(() => manager.resume(), [manager])
  const recover = useCallback(() => manager.recover(), [manager])
  const offerMusic = useCallback(() => manager.offerMusic(), [manager])
  const stopMusic = useCallback(() => manager.stopMusic(), [manager])
  const demoReply = useCallback((text?: string) => manager.demoReply(text), [manager])
  const driverSays = useCallback((text: string) => manager.driverSays(text), [manager])
  const simulateDelayedReply = useCallback(
    (text: string, delayMs: number) => manager.simulateDelayedReply(text, delayMs),
    [manager],
  )
  const forceTimeout = useCallback(() => manager.forceTimeout(), [manager])
  const pushToTalk = useCallback(() => manager.pushToTalk(), [manager])
  const setTts = useCallback(
    (on: boolean) => {
      manager.setTts(on)
      setTtsEnabled(on)
      if (!on) transportRef.current?.stopSpeaking()
    },
    [manager],
  )
  const setAi = useCallback(
    (on: boolean) => {
      manager.setAi(on)
      setAiEnabled(on)
    },
    [manager],
  )
  const setMusicVolume = useCallback((v: number) => manager.setMusicVolume(v), [manager])
  const setLanguage = useCallback((code: string) => {
    manager.setLanguage(code)
    transportRef.current?.setLanguage(code)
  }, [manager])
  // One choice for the whole app: made by voice it reaches Settings and the turn directions,
  // and made in Settings it reaches a drive that is under way.
  const spokenLanguage = managerState.language
  const chosenLanguage = usePreferences().language
  useEffect(() => {
    if (spokenLanguage !== 'auto' && spokenLanguage !== preferences().language) setPreference('language', spokenLanguage as TalkLanguage)
  }, [spokenLanguage])
  useEffect(() => {
    if (activeRef.current && chosenLanguage && chosenLanguage !== manager.language) setLanguage(chosenLanguage)
  }, [chosenLanguage, manager, setLanguage])
  const setRoadContext = useCallback((ctx: RoadContext | null) => {
    roadContextRef.current = ctx
  }, [])
  const sessionSeconds = useCallback(() => manager.sessionSeconds(), [manager])

  /** What the car is doing. Fed on every position, whether or not Sleep Drive is on yet. */
  const savedAt = useRef(0)
  /** The real driving time, set aside while a demo drive plays. */
  const realClock = useRef<ReturnType<DriveClock['save']> | null>(null)
  const setDemoDrive = useCallback((on: boolean) => {
    if (on && !realClock.current) {
      realClock.current = attention.clock.save()
      attention.clock.rested()
    } else if (!on && realClock.current) {
      attention.clock.restore(realClock.current)
      realClock.current = null
    }
  }, [attention])
  const setSituation = useCallback(({ turnInS, stop, ...reading }: DriveSituation) => {
    const now = Date.now()
    attention.clock.update(now, reading)
    attention.turnInS = turnInS ?? null
    attention.stop = stop
    if (realClock.current || now - savedAt.current < 15_000) return
    savedAt.current = now
    try {
      localStorage.setItem(CLOCK_KEY, JSON.stringify(attention.clock.save()))
    } catch {
      /* noop */
    }
  }, [attention])

  const changeMode = useCallback(
    (m: SleepMode) => {
      modeRef.current = m
      setMode(m)
    },
    [],
  )

  const cooldownRemaining = useMemo(
    () => managerState.cooldownRemaining,
    [managerState.cooldownRemaining],
  )

  return {
    // UI phase (kept compatible with the earlier hook API)
    phase: managerState.phase,
    mode,
    setMode: changeMode,
    driver,
    question: managerState.question,
    elapsed: managerState.elapsed,
    listening,
    micBlocked,
    sttSource,
    audioError,
    audioSupported,
    transcript: managerState.transcript,
    lastLatency: managerState.lastLatency,
    micSupported,
    ttsEnabled,
    aiEnabled,
    aiAvailable: managerState.aiAvailable,
    questionSource: managerState.questionSource,
    cooldownRemaining,
    musicConsent: managerState.musicConsent,
    isActive: activeRef.current,
    // NEW — bidirectional / multilingual surface
    language: managerState.language,
    awaitingLanguage: managerState.awaitingLanguage,
    setLanguage,
    conversationState: managerState.conversationState,
    history: managerState.history,
    speaking: managerState.speaking,
    lastIntent: managerState.lastIntent,
    lastAction: managerState.lastAction,
    journey: managerState.journey,
    journeyRoute: managerState.journeyRoute,
    setRoadContext,
    driverSays,
    announceSafety,
    pushToTalk,
    // controls
    start,
    stop,
    pause,
    ignoreSpeech,
    setLocalAnswer,
    listenNow,
    yieldMicrophone,
    resume,
    recover,
    offerMusic,
    stopMusic,
    demoReply,
    simulateDelayedReply,
    forceTimeout,
    setSituation,
    setDemoDrive,
    disclosed,
    setTts,
    setMusicVolume,
    setAi,
    sessionSeconds,
  }
}

export type UseFatigue = ReturnType<typeof useFatigue>
