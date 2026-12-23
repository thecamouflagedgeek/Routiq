import { useEffect, useRef, useState } from 'react'
import { Mic, MicOff, RefreshCw, X } from 'lucide-react'
import { LngLatBounds, Marker, type Map as MapLibreMap } from 'maplibre-gl'
import { api, request } from '../services/api'
import { AssistMic } from '../services/audio/assistMic'
import { directionsDone, sharesVoice } from '../services/audio/directions'
import { type CivicDraft, AssistSession, snapshot, fix, isLive, type Journey, type Target } from '../services/audio/assistSession'
import { voiceDiag } from '../services/audio/diagnostics'
import type { SttErrorInfo } from '../services/audio/sttErrors'
import type { RouteHazard } from '../lib/geo'
import { hazardsAnswer, isEcho, localCommand, timeAnswer } from '../lib/assistCommands'
import { languageAnswer, languageOf, languageRequest, type TalkLanguage } from '../lib/talkLanguage'
import { savedPlace } from '../lib/savedPlace'
import { withoutName } from '../lib/wakePhrase'
import { parseJourneyCommand } from '../lib/journeyCommand'
import { locationNote, soundsRight, type JourneyAnswer } from '../lib/journeyVoice'
import { detectSleepTrigger, isEmergencyDisclosure, sleepTriggerNotice, type SleepTrigger } from '../lib/voiceVocabulary'
import { emergencyReply, languageEnglishName } from '../services/conversation/phrases'
import type { WakeState } from '../services/audio/wakeWord'
import { preferences, setPreference, usePreferences } from '../services/preferences'
import { speak, stopSpeaking } from '../services/speech'
import type { JourneyState, RouteResponse, TTSResponse } from '../types'

const QUICK = [
  { ask: 'Hazards ahead', hindi: 'आगे के खतरे' },
  { ask: 'Find petrol nearby', hindi: 'पास का पेट्रोल पंप' },
  { ask: 'How much time is left', hindi: 'कितना समय बाकी है' },
]
const WHICH_LANGUAGE = 'Which language should I speak: English, Hindi, or another Indian language?'

const started = (hindi: boolean) => hindi ? 'नेविगेशन शुरू।' : 'Starting navigation.'

interface Props {
  journey: Journey
  civicStale?: boolean
  onCivic: (hazard: import('../types').Hazard) => void
  /** The drive in progress, for answers about time and what is ahead. */
  trip: { remaining_s: number; remaining_m: number; driven_m: number } | null
  hazards: RouteHazard[]
  /** Saves where the driver is and returns what to say about it. */
  onSavePlace: (signal: AbortSignal) => Promise<string>
  /** Start a trip, preview it or run the demo. Null when the words ask for something else. */
  onJourney: (text: string, language: string) => Promise<JourneyAnswer> | null
  /** "Hey Routiq" was heard, with whatever was said after it. */
  wake: { id: number; command: string } | null
  wakeState: WakeState
  map: MapLibreMap | null
  /** Set while driving: screen offsets that keep clear of the navigation panels. */
  driving: { top: number; bottom: number } | null
  /** The open card, so the map controls can keep clear of it. */
  cardRef: (card: HTMLElement | null) => void
  /** Called before the map is moved to show places. */
  onShowPlaces: () => void
  blocked: boolean
  active: boolean
  setActive: (active: boolean) => void
  /** Shows the route; with `begin` it also starts directions, and says whether it did. */
  apply: (route: RouteResponse, target: Target, begin?: boolean) => boolean
  syncJourney: (state: JourneyState, route: RouteResponse | null) => void
  /** While driving, Ask Routiq is Sleep Drive: it starts, or listens at once when already on. */
  onAskWhileDriving: () => void
  /** Start Sleep Drive in the current screen from a spoken sleepiness phrase. */
  onSleepDrive?: (trigger: SleepTrigger, text?: string) => void
  /** Immediately open Emergency Mode with the simulated 112 call experience. */
  onEmergency?: (opts?: { autoDemoCall?: boolean; message?: string }) => void
}

export function RoutiqAssist(props: Props) {
  const latest = useRef(props)
  const sessionId = useRef(crypto.randomUUID())
  const journeyState = useRef(props.journey.journeyState)
  useEffect(() => {
    latest.current = props
    if (props.journey.journeyState) journeyState.current = props.journey.journeyState
  })
  const [status, setStatus] = useState('Disconnected')
  const [heard, setHeard] = useState('')
  const [reply, setReply] = useState('')
  const [open, setOpen] = useState(false)
  const [level, setLevel] = useState(0)
  const [choosing, setChoosing] = useState(false)
  const hindiButtons = usePreferences().language === 'hi-IN'
  const audio = useRef<AudioContext | null>(null)
  const { active, blocked, setActive, wake } = props
  /** What to do first in a new conversation: a request already spoken, or a greeting. */
  const opening = useRef<string | null>(null)
  const ask = useRef<(text: string) => void>(() => {})
  const choose = useRef<(language: TalkLanguage) => void>(() => {})

  function start(command = '') {
    if (blocked) return
    opening.current = command
    setOpen(true)
    setHeard('')
    setReply('')
    if (!window.AudioContext) { setReply('Audio unavailable in this browser.'); return }
    audio.current = new AudioContext()
    void audio.current.resume().catch(() => {})
    setStatus('Connecting')
    setActive(true)
  }

  const woken = useRef(0)
  useEffect(() => {
    if (!wake || wake.id === woken.current) return
    woken.current = wake.id
    start(wake.command)
    // start() only reads the latest props and refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wake])

  useEffect(() => {
    const output = audio.current
    if (!active || !output) return
    let disposed = false
    let finalTranscript = ''
    let turn = new AbortController()
    let source: AudioBufferSourceNode | undefined
    let browserVoice = false
    let ttsSeq = 0
    let settlingTimer = 0
    let ttsTimeout = 0
    let settlingMs = 350
    try {
      const configured = Number(localStorage.getItem('roadsafe.ttsSettlingMs'))
      if (Number.isFinite(configured) && configured >= 0 && configured <= 3000) {
        settlingMs = configured
      }
    } catch {
      /* use default settling delay */
    }
    let spokenUntil = 0
    let civicDraft: CivicDraft | undefined
    let pending: { target: Target; expires: number; route: Journey['route'] } | undefined
    let last = ''
    let leaving = false
    let history: string[] = []
    let previous: Target[] = []
    let previousAt = 0
    let language: TalkLanguage = preferences().language || 'en-IN'
    /** Set while Routiq waits to hear which language to use, with what to answer afterwards. */
    let choice: { held: string; tries: number } | null = null
    let idle = 0
    let markers: Marker[] = []
    const clearMarkers = () => {
      for (const marker of markers) marker.remove()
      markers = []
    }
    const clearTtsTimers = () => {
      window.clearTimeout(settlingTimer)
      window.clearTimeout(ttsTimeout)
      settlingTimer = 0
      ttsTimeout = 0
    }
    const session = new AssistSession()
    const leaveVoice = sharesVoice({
      hold: () => { if (source) void output.suspend().catch(() => {}) },
      release: () => { if (output.state === 'suspended') void output.resume().catch(() => {}) },
    })
    const interrupt = () => {
      ttsSeq += 1
      clearTtsTimers()
      turn.abort()
      turn = new AbortController()
      if (source) { source.onended = null; source.stop(); source = undefined }
      if (browserVoice) { browserVoice = false; stopSpeaking() }
    }
    const disconnect = (reason: string) => {
      if (disposed) return
      interrupt()
      setStatus('Disconnected')
      setReply(reason)
      setActive(false)
    }
    const resetTimer = () => {
      clearTimeout(idle)
      idle = window.setTimeout(() => disconnect('Session timed out.'), 90000)
    }
    const background = () => { if (document.hidden) disconnect('Paused in background.') }
    const offline = () => disconnect('Network unavailable.')
    const mark = (places: Target[]) => {
      const map = latest.current.map
      if (!map) return
      clearMarkers()
      const bounds = new LngLatBounds()
      for (const p of places) {
        const element = document.createElement('div')
        element.className = 'assist-pin'
        const label = document.createElement('span')
        label.textContent = p.name + (p.drive_min != null ? ' · ~' + p.drive_min + ' min' : '')
        // Only the first choice is named, so labels do not pile up.
        if (p === places[0]) element.append(label)
        else element.title = label.textContent
        markers.push(new Marker({ element }).setLngLat([p.lon, p.lat]).addTo(map))
        bounds.extend([p.lon, p.lat])
      }
      if (places.length) {
        latest.current.onShowPlaces()
        map.fitBounds(bounds, {padding: 90, maxZoom: 16})
      }
    }

    const listen = (seq = ttsSeq) => {
      if (disposed || seq !== ttsSeq) return
      clearTtsTimers()
      spokenUntil = Date.now()
      voiceDiag('tts:complete', { settlingMs })
      settlingTimer = window.setTimeout(() => {
        settlingTimer = 0
        if (disposed || seq !== ttsSeq) return
        voiceDiag('tts:settling_complete', { settlingMs })
        // A drive has begun: from here Sleep Drive does the talking and listening.
        if (leaving) { setActive(false); setOpen(false); return }
        mic.resume()
        voiceDiag('mic:reactivated', { language })
        setStatus('Listening')
        resetTimer()
      }, settlingMs)
    }
    /** Say it with Routiq's voice, or the browser's when that one is unavailable.
     *  Strict half-duplex: pause mic capture before playback and resume only
     *  after playback completes + settlingMs. */
    const say = async (text: string, signal: AbortSignal) => {
      const { voiceVolume: volume } = preferences()
      const seq = ++ttsSeq
      clearTtsTimers()
      mic.pause()
      if (volume === 0) return listen(seq)
      voiceDiag('tts:start', { chars: text.length, language })
      ttsTimeout = window.setTimeout(() => {
        if (disposed || signal.aborted || seq !== ttsSeq) return
        voiceDiag('tts:timeout', { chars: text.length })
        if (source) { source.onended = null; try { source.stop() } catch { /* noop */ } source = undefined }
        if (browserVoice) { browserVoice = false; stopSpeaking() }
        listen(seq)
      }, 20000)
      try {
        // The browser can pause sound by itself; wake it instead of changing voice.
        if (output.state !== 'running') {
          await Promise.race([output.resume(), new Promise(resolve => { setTimeout(resolve, 1500) })])
          if ((output.state as AudioContextState) !== 'running') throw new Error('audio locked')
        }
        const data = await request<TTSResponse>('/assist/tts', { method: 'POST', body: JSON.stringify({ text, language }), signal }, 25000)
        if (signal.aborted || disposed || seq !== ttsSeq) return
        if (!data.audio_base64) throw new Error('no audio')
        const bytes = Uint8Array.from(atob(data.audio_base64), c => c.charCodeAt(0))
        const buffer = await output.decodeAudioData(bytes.buffer)
        await directionsDone()
        if (signal.aborted || disposed || seq !== ttsSeq) return
        source = output.createBufferSource()
        source.buffer = buffer
        const gain = output.createGain()
        gain.gain.value = volume
        source.connect(gain).connect(output.destination)
        source.onended = () => {
          if (!signal.aborted && !disposed && seq === ttsSeq) {
            source = undefined
            listen(seq)
          }
        }
        setStatus('Speaking')
        source.start()
      } catch {
        if (signal.aborted || disposed || seq !== ttsSeq) return
        browserVoice = true
        setStatus('Speaking')
        speak(text, { volume, lang: language, onEnd: () => {
          if (signal.aborted || disposed || seq !== ttsSeq) return
          browserVoice = false
          listen(seq)
        } })
      }
    }

    const tell = (text: string) => {
      last = text
      setReply(text)
      void say(text, turn.signal)
    }
    const askLanguage = (held: string) => {
      choice = { held, tries: 0 }
      setChoosing(true)
      mic.setLanguage('auto')
      tell(WHICH_LANGUAGE)
    }
    const talkIn = (next: TalkLanguage) => {
      const held = choice?.held
      choice = null
      setChoosing(false)
      language = next
      setPreference('language', next)
      mic.setLanguage(next)
      if (held) void respond(held)
      else tell(next === 'hi-IN' ? 'ठीक है, हिंदी में बात करते हैं। बताइए, क्या मदद चाहिए?' : `Okay, ${languageEnglishName(next)} it is. What do you need?`)
    }

    async function respond(said: string) {
      const signal = turn.signal
      const text = withoutName(said)
      finalTranscript = said
      const command = text.toLowerCase().replace(/[.,!?।]/g, '').replace(/\s+/g, ' ').trim()
      // Emergency requests interrupt ordinary conversation before anything else.
      const witnessed = /^(?:please )?(?:report|confirm|dispute|i see|there(?:'s| is)) (?:an? |the |this )?(?:road )?(?:accident|crash|collision)(?: here| nearby)?[.!]?$/i.test(text)
      if (isEmergencyDisclosure(text) && !witnessed) {
        setHeard(said)
        const message = emergencyReply(language)
        setReply(message)
        setActive(false)
        setOpen(false)
        latest.current.onEmergency?.({ autoDemoCall: true, message })
        return
      }
      const sleepTrigger = detectSleepTrigger(text)
      if (sleepTrigger) {
        setHeard(said)
        const notice = sleepTriggerNotice(sleepTrigger, language)
        if (latest.current.onSleepDrive) {
          latest.current.onSleepDrive(sleepTrigger, text)
          setActive(false)
          setOpen(false)
        } else {
          setReply(notice)
          void say(notice, turn.signal)
        }
        return
      }
      const observation = /\b(report|confirm|dispute|there's|there is|i see|still there|fixed|cleared|huge|deep|big|small)\b|गड्ढ|रिपोर्ट/i.test(text)
      const local = localCommand(text)
      if (choice && local?.kind !== 'end') {
        setHeard(said)
        resetTimer()
        const picked = languageAnswer(text)
        if (picked) return talkIn(picked)
        if (choice.tries++ === 0) return tell('Sorry, I missed that. Which language should I speak?')
        // Never hold a driver up: answer in what they are speaking and ask again next time.
        language = languageOf(text)
        mic.setLanguage(language)
        choice = null
        setChoosing(false)
      }
      if (local?.kind === 'end' || /^(please )?(stop listening|stop routiq|सुनना बंद करो|सुनना बंद कर दो|बंद करो)$/.test(command)) {
        setActive(false)
        setOpen(false)
        return
      }
      setHeard(said)
      if (!text) return tell(language === 'hi-IN' ? 'जी, बताइए।' : 'Yes? I’m listening.')
      const change = languageRequest(text)
      if (change === 'ask') return askLanguage('')
      if (change) return talkIn(change)
      setStatus('Thinking')
      resetTimer()
      // A "yes" to this conversation's own question is not for the journey.
      const wish = parseJourneyCommand(text)
      // Picks from the places just listed, and hospitals found after a safe stop, are the server's.
      const listed = wish?.destination && wish.action === 'START_NAVIGATION'
        && previous.some(p => soundsRight(wish.destination!, { label: p.name, sublabel: '', lat: p.lat, lon: p.lon, city: '' }))
      const hospital = journeyState.current?.safe_stop_confirmed && journeyState.current.medical_safety_hospitals?.length
      const planned = ((pending || civicDraft) && !wish) || (wish && (listed || hospital)) ? null : latest.current.onJourney(text, language)
      const carryOut = async (doing: Promise<JourneyAnswer>) => {
        previous = []
        history = []
        clearMarkers()
        const done = await doing.catch(() => null)
        if (signal.aborted) return
        leaving = done?.started ?? false
        tell(done?.reply ?? (language === 'hi-IN' ? 'यह नहीं हो पाया। फिर से कोशिश कीजिए।' : 'That did not work. Please try again.'))
      }
      if (planned) return carryOut(planned)
      const repeat = /^(repeat( that)?|say that again|दोहराओ|फिर से बोलो)$/.test(command)
      const hindi = language === 'hi-IN'
      const journey = latest.current.journey
      const confirm = /^(yes( please| go ahead| take me there)?|confirm|go ahead|हाँ|हां|हाँ चलो|जी हाँ|haan)$/.test(command)
      const cancel = /^(no|cancel|no thanks|नहीं|रद्द करो)$/.test(command)
      const civic = civicDraft
      if (!repeat) civicDraft = undefined
      const offer = pending
      const kept = local?.kind === 'go' ? savedPlace(local.name) : null
      if (!repeat) pending = undefined
      let proposal: Target | null = null
      let answer = ''
      try {
        if (repeat) answer = last || (hindi ? 'अभी कोई जवाब नहीं है।' : 'Nothing to repeat yet.')
        else if (civic && cancel) answer = hindi ? 'रिपोर्ट रद्द कर दी।' : 'Cancelled. Nothing was submitted.'
        else if (civic && confirm) {
          if (Date.now() - civic.location_timestamp > 45000) {
            answer = hindi ? 'GPS पुराना है। फिर से रिपोर्ट करें।' : 'That GPS fix expired. Please report again.'
          } else {
            try {
              const result = await api.civicSubmit(civic, signal)
              if (signal.aborted) return
              latest.current.onCivic(result)
              answer = hindi ? 'सामुदायिक रिपोर्ट दर्ज है।' : 'Community report on file. Status is ' + result.status +
                ', with ' + (result.confirmations ?? 0) + (result.confirmations === 1 ? ' independent confirmation.' : ' independent confirmations.')
            } catch {
              if (signal.aborted) return
              answer = hindi ? 'रिपोर्ट की पुष्टि नहीं हुई।' : 'I couldn’t confirm the submission. Please try again later.'
            }
          }
        }
        else if (cancel && offer) answer = hindi ? 'रास्ता नहीं बदला।' : 'Route unchanged.'
        else if (confirm && offer) {
          const gps = fix(journey.position)
          if (!gps || offer.route?.geometry !== journey.route?.geometry || Date.now() > offer.expires) {
            answer = hindi ? 'रास्ता नहीं बदला। फिर से पूछें।' : 'That offer has expired, so your route is unchanged. Please ask again.'
          } else {
            const target = offer.target
            const query = new URLSearchParams({start_lat: String(gps[0]), start_lon: String(gps[1]),
              end_lat: String(target.lat), end_lon: String(target.lon)})
            const route = target.route ?? await request<RouteResponse>('/route?' + query, {signal})
            if (signal.aborted) return
            if (route.source !== 'live' || latest.current.journey.route?.geometry !== journey.route?.geometry || latest.current.blocked)
              throw new Error()
            // Another road for the same trip is only shown; a new place is somewhere to go.
            leaving = latest.current.apply(route, target, !target.route)
            clearMarkers()
            previous = []
            history = []
            answer = leaving ? started(hindi) : hindi ? 'रास्ता अपडेट हो गया।' : 'Route updated.'
          }
        } else if (local?.kind === 'time') {
          answer = timeAnswer(latest.current.trip, journey.destination.split(',')[0], hindi)
        } else if (!observation && (local?.kind === 'hazards' || /\bcivic pulse\b|why.*(risk|danger)/i.test(text) &&
          latest.current.hazards.some(h => h.source === 'user' && h.along_m > (latest.current.trip?.driven_m ?? 0)))) {
          const rows = local?.kind === 'hazards' && !/civic pulse/i.test(text)
            ? latest.current.hazards : latest.current.hazards.filter(h => h.source === 'user')
          answer = latest.current.civicStale
            ? (hindi ? 'सामुदायिक जानकारी पुरानी हो सकती है।' : 'Community data may be outdated. I can’t confirm current conditions.')
            : hazardsAnswer(rows, latest.current.trip?.driven_m ?? 0, hindi)
        } else if (local?.kind === 'save') {
          answer = await latest.current.onSavePlace(signal)
          if (signal.aborted) return
        } else if (kept === 'unset') {
          answer = hindi ? 'आपने यह जगह अभी सेट नहीं की है। इसे सेटिंग्स में जोड़ सकते हैं।' : 'You have not set that place yet. You can add it in Settings.'
        } else if (kept) {
          proposal = kept
          answer = hindi ? `${kept.name} का रास्ता लगाऊँ? हाँ या नहीं बोलें।` : `Change your route to ${kept.name}? Say yes or no.`
        } else {
          if (Date.now() - previousAt > 120000 && previous.length) {
            previous = []
            history = []
            clearMarkers()
          }
          // Being tired is about stopping, so look for somewhere to do that.
          const question = local?.kind === 'tired' ? 'Find a rest stop for a break nearby'
            : listed && wish.explicit ? `Take me to ${wish.destination}` : text
          let context = { ...latest.current.journey, journeyState: journeyState.current }
          if (!isLive(context.position)) {
            const refreshed = await latest.current.journey.refreshLocation()
            if (refreshed) context = { ...context, position: refreshed }
          }
          const result = await session.ask({
            text: question,
            language,
            history,
            previous,
            ...snapshot(context),
            session_id: context.journeyState?.session_id ?? sessionId.current,
            journey_state: context.journeyState,
          }, signal)
          if (signal.aborted || latest.current.journey.route?.geometry !== journey.route?.geometry) {
            if (!signal.aborted) setStatus('Listening')
            return
          }
          // Asked in words this phone did not know; the server did.
          const say = result.action?.type === 'journey_command' ? result.action.say : null
          const asked = say ? latest.current.onJourney(say, language) : null
          if (asked) return await carryOut(asked)
          civicDraft = result.civic ?? undefined
          if (result.action?.type === 'emergency') {
            const message = result.reply || emergencyReply(language)
            setReply(message)
            setActive(false)
            setOpen(false)
            latest.current.onEmergency?.({ autoDemoCall: true, message })
            return
          }
          answer = local?.kind === 'tired' ? `${hindi ? 'पहले सुरक्षित जगह पर रुकें।' : 'Please stop somewhere safe before you drive on.'} ${result.reply}` : result.reply
          if (context.position && !isLive(context.position) && (result.journey_route || result.places.length))
            answer = `${locationNote(context.position, hindi)} ${answer}`
          if (result.journey) {
            journeyState.current = result.journey
            latest.current.syncJourney(result.journey, result.journey_route ?? null)
          }
          if (result.journey_route) {
            const selected = result.journey?.temporary_destination
            const original = result.journey?.original_destination_coordinates
            const target: Target = selected?.lat != null && selected.lon != null
              ? { name: selected.title, lat: selected.lat, lon: selected.lon }
              : {
                  name: result.journey?.original_destination ?? journey.destination,
                  lat: original?.[0] ?? result.journey_route.end[0],
                  lon: original?.[1] ?? result.journey_route.end[1],
                }
            // After a medical stop the driver decides when to move again.
            leaving = latest.current.apply(result.journey_route, target,
              Boolean(result.journey_action) && !result.journey?.safe_stop_confirmed)
            if (leaving) answer = `${answer} ${started(hindi)}`
            previous = []
            clearMarkers()
          }
          if (result.tools.includes('nearby') && !result.places.length) {
            previous = []
            clearMarkers()
          }
          if (result.places.length) {
            if (!previous.length || previous[0].name !== result.places[0].name) previousAt = Date.now()
            previous = result.places
            mark(previous)
          }
          proposal = result.proposal
          history = [...history, text, answer].slice(-6)
        }
        last = answer
        setReply(answer)
        if (proposal) pending = {target: proposal, route: journey.route, expires: Date.now() + 45000}
        await say(answer, signal)
      } catch {
        if (!signal.aborted) disconnect('That did not work. Your route is unchanged.')
      }
    }

    const mic = new AssistMic({
      onLevel: rms => setLevel(Math.min(1, rms * 14)),
      onPartial: setHeard,
      onFinal: text => {
        if (disposed) return
        const speaking = source !== undefined || browserVoice || Date.now() - spokenUntil < 1500
        voiceDiag('turn:transcript_received', {
          chars: text.length,
          ttsActive: speaking,
        })
        if (!text) {
          voiceDiag('turn:transcript_rejected', { reason: 'empty_transcript' })
          setHeard(finalTranscript)
          return
        }
        const answered = choice && text.split(/\s+/).length <= 4 && !/^or\b/i.test(text) && languageAnswer(text)
        if (speaking && !answered && isEcho(text, last)) {
          voiceDiag('turn:transcript_rejected', { reason: 'tts_echo', chars: text.length })
          setHeard(finalTranscript)
          return
        }
        voiceDiag('turn:transcript_accepted', { chars: text.length })
        void respond(text)
      },
      onSwitch: () => {
        if (disposed) return
        setHeard(language === 'hi-IN' ? 'सुनाई नहीं दिया। कृपया फिर से बोलिए।' : 'I missed that. Please say it again.')
        setStatus('Listening')
        resetTimer()
      },
      onTranscriptionError: (info?: SttErrorInfo) => {
        if (disposed) return
        voiceDiag('turn:transcript_rejected', {
          reason: info?.category ?? 'provider_error',
          httpStatus: info?.httpStatus ?? 0,
        })
        setHeard(info?.userMessage ?? 'Speech transcription failed. Please try again.')
        if (source === undefined && !browserVoice) {
          mic.resume()
          setStatus('Listening')
          resetTimer()
        }
      },
      onEvent(event) {
        if (disposed) return
        if (event.kind === 'speechstart') {
          voiceDiag('turn:speech_start', { ttsActive: source !== undefined || browserVoice })
          setHeard('…')
        }
        if (event.kind === 'error') disconnect(event.error === 'not-allowed'
          ? 'Allow microphone access to talk to Routiq.' : event.error || 'Microphone unavailable.')
      },
    })
    voiceDiag('assist:session_activated', { language, hasCommand: Boolean(opening.current) })
    resetTimer()
    void mic.start().then(ok => {
      if (disposed) return
      if (!ok) { disconnect('Allow microphone access to talk to Routiq.'); return }
      void session.connect()
      ask.current = text => {
        interrupt()
        mic.resume()
        void respond(text)
      }
      choose.current = next => {
        interrupt()
        mic.resume()
        talkIn(next)
      }
      const first = opening.current
      opening.current = null
      if (!preferences().language) askLanguage(first ?? '')
      else {
        mic.setLanguage(language)
        if (first) void respond(first)
        else tell(language === 'hi-IN' ? 'जी, बताइए। क्या मदद चाहिए?' : 'I’m listening. What’s up?')
      }
    }).catch(() => disconnect('Microphone unavailable.'))
    document.addEventListener('visibilitychange', background)
    window.addEventListener('offline', offline)
    window.addEventListener('pagehide', offline)
    return () => {
      disposed = true
      leaveVoice()
      ask.current = () => {}
      choose.current = () => {}
      setChoosing(false)
      clearTtsTimers()
      clearTimeout(idle)
      interrupt()
      mic.stop()
      session.close()
      clearMarkers()
      void output.close()
      document.removeEventListener('visibilitychange', background)
      window.removeEventListener('offline', offline)
      window.removeEventListener('pagehide', offline)
    }
  }, [active, setActive])

  useEffect(() => {
    if (blocked && active) {
      setActive(false)
      setStatus('Disconnected')
      setReply('Paused for navigation or a safety alert.')
    }
  }, [blocked, active, setActive])

  const { driving, wakeState } = props
  const waiting = wakeState === 'listening' || wakeState === 'heard'
  const round = 'flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-white/10'
  return <aside aria-label="Routiq Assist"
    className={driving ? 'absolute right-3 z-[1070] lg:right-8' : 'absolute right-3 top-[max(12px,env(safe-area-inset-top))] z-[1210] md:top-4 lg:right-8 lg:top-8'}
    style={driving ? (open ? { top: driving.top } : { bottom: driving.bottom }) : undefined}>
    {!open ? driving ? (
      <button onClick={props.onAskWhileDriving} aria-label={waiting ? 'Ask Routiq. Listening for Hey Routiq' : 'Ask Routiq'} title="Ask Routiq"
        className="nav-btn relative" style={{ background: 'var(--blue)', color: 'var(--on-accent)' }}>
        <Mic size={22}/>
        {waiting && <span className={`wake-dot ${wakeState === 'heard' ? 'wake-heard' : ''}`} />}
      </button>
    ) : (
      <div className="flex items-center overflow-hidden rounded-full bg-[var(--blue)] text-[var(--on-accent)] shadow-lg">
        <button disabled={blocked} onClick={() => start()}
          className="flex min-h-[44px] cursor-pointer items-center gap-2 pl-4 pr-4 text-sm font-semibold active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50">
          <span className="relative"><Mic size={17}/>{waiting && <span className={`wake-dot ${wakeState === 'heard' ? 'wake-heard' : ''}`} />}</span>
          {wakeState === 'heard' ? 'Yes?' : waiting ? 'Say “Hey Routiq”' : 'Ask Routiq'}
        </button>
        {waiting && (
          <button aria-label="Stop listening for Hey Routiq" title="Stop listening for Hey Routiq" onClick={() => setPreference('voiceMode', 'manual')}
            className="flex h-11 w-11 cursor-pointer items-center justify-center border-l border-current/25"><MicOff size={16}/></button>
        )}
      </div>
    ) : (
      <section ref={props.cardRef} className="w-[min(19rem,92vw)] rounded-2xl border border-white/10 bg-slate-950 p-3 text-sm text-white shadow-xl" aria-label="Talking to Routiq">
        <div className="flex items-center gap-2">
          <div className="flex h-7 items-center gap-0.5 text-blue-400" aria-hidden>
            {[.3, .6, .9, .5, 1, .7, .4].map((h, i) => <i key={i}
              className={`w-1 rounded-full bg-current transition-all ${active ? 'animate-pulse' : ''}`}
              style={{ height: 4 + h * (status === 'Speaking' ? 20 : active ? 5 + 18 * level : 0), animationDelay: `${i * 90}ms` }} />)}
          </div>
          <strong className="flex-1" role="status">{LABEL[status] ?? status}</strong>
          {active ? <button aria-label="Mute microphone" title="Mute microphone" className={round} onClick={() => {setActive(false); setStatus('Muted')}}><MicOff size={18}/></button>
            : <button disabled={blocked} aria-label={status === 'Muted' ? 'Unmute microphone' : 'Reconnect'} className={round} onClick={() => start()}>
              {status === 'Muted' ? <Mic size={18}/> : <RefreshCw size={18}/>}</button>}
          <button aria-label="End conversation" title="End conversation" className={round} onClick={() => {setOpen(false); setActive(false)}}><X size={18}/></button>
        </div>
        {heard && <p className="mt-1 line-clamp-2 text-blue-200">{heard}</p>}
        {reply && <p className="mt-1 max-h-24 overflow-auto" aria-live="polite">{reply}</p>}
        {active && choosing && (
          <div className="mt-2 grid grid-cols-2 gap-2">
            {([['en-IN', 'English'], ['hi-IN', 'हिंदी']] as const).map(([code, label]) => (
              <button key={code} lang={code} onClick={() => choose.current(code)} className="min-h-[48px] cursor-pointer rounded-xl bg-white/10 px-3 font-semibold hover:bg-white/20">{label}</button>
            ))}
          </div>
        )}
        {active && !choosing && status !== 'Connecting' && !heard && (
          <div className="scrollbar-hide -mx-3 mt-2 flex gap-2 overflow-x-auto px-3">
            {QUICK.map(item => <button key={item.ask} onClick={() => ask.current(item.ask)} className="min-h-[44px] shrink-0 cursor-pointer rounded-xl bg-white/10 px-3 font-medium hover:bg-white/20">{hindiButtons ? item.hindi : item.ask}</button>)}
          </div>
        )}
        {!fix(props.journey.position) && <p className="mt-1 text-xs text-amber-300">No GPS. Answers use your planned route.</p>}
      </section>
    )}
  </aside>
}

const LABEL: Record<string, string> = { Connecting: 'Opening the microphone', Thinking: 'One moment', Disconnected: 'Stopped' }
