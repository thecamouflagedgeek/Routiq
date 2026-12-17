import { useEffect, useRef, useState } from 'react'
import { Mic, MicOff, RefreshCw, X } from 'lucide-react'
import L from 'leaflet'
import { request } from '../services/api'
import { SarvamVadCapture } from '../services/audio/sarvamCapture'
import { AssistSession, snapshot, fix, type Journey, type Target } from '../services/audio/assistSession'
import type { JourneyState, RouteResponse, TTSResponse } from '../types'

interface Props {
  journey: Journey
  map: L.Map | null
  blocked: boolean
  active: boolean
  setActive: (active: boolean) => void
  apply: (route: RouteResponse, target: Target) => void
  syncJourney: (state: JourneyState, route: RouteResponse | null) => void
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
  const audio = useRef<AudioContext | null>(null)
  const { active, blocked, setActive } = props

  function start() {
    if (blocked) return
    if (!fix(latest.current.journey.position)) {
      void latest.current.journey.refreshLocation()
    }
    setOpen(true)
    setHeard('')
    setReply('')
    if (!window.AudioContext) { setReply('Audio unavailable in this browser.'); return }
    audio.current = new AudioContext()
    void audio.current.resume().catch(() => {})
    setStatus('Connecting')
    setActive(true)
  }

  useEffect(() => {
    const output = audio.current
    if (!active || !output) return
    let disposed = false
    let finalTranscript = ''
    // Only playback is suspended. VAD runs on its own capture context.
    let speechCheck: Promise<void> | undefined
    let resumePlayback: (() => void) | undefined
    const releasePlayback = () => {
      resumePlayback?.()
      resumePlayback = undefined
      speechCheck = undefined
      if (output.state !== 'closed') void output.resume().catch(() => {})
    }
    let turn = new AbortController()
    let source: AudioBufferSourceNode | undefined
    let pending: { target: Target; expires: number; route: Journey['route'] } | undefined
    let last = ''
    let history: string[] = []
    let previous: Target[] = []
    let previousAt = 0
    let language = 'en-IN'
    let idle = 0
    const markers = L.layerGroup()
    const session = new AssistSession()
    const interrupt = () => {
      turn.abort()
      turn = new AbortController()
      if (source) { source.onended = null; source.stop(); source = undefined }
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
      markers.clearLayers().addTo(map)
      for (const p of places) {
        const label = document.createElement('span')
        label.textContent = p.name + (p.drive_min != null ? ' · ~' + p.drive_min + ' min' : '')
        L.circleMarker([p.lat, p.lon], {radius: 9, color: '#fff', fillColor: '#2563eb', fillOpacity: 1})
          .bindTooltip(label, {permanent: p === places[0]}).addTo(markers)
      }
      if (places.length) map.fitBounds(places.map(p => [p.lat, p.lon]), {padding: [70, 90], maxZoom: 16})
    }

    async function respond(text: string, detected: string | null) {
      const signal = turn.signal
      finalTranscript = text
      const command = text.toLowerCase().replace(/[.,!?।]/g, '').trim()
      if (/^(please )?(stop listening|stop routiq|सुनना बंद करो|सुनना बंद कर दो|बंद करो)$/.test(command)) {
        setActive(false)
        setOpen(false)
        return
      }
      setHeard(text)
      setStatus('Thinking')
      resetTimer()
      const repeat = /^(repeat( that)?|say that again|दोहराओ|फिर से बोलो)$/.test(command)
      if (!repeat && detected) language = detected.startsWith('hi') ? 'hi-IN' : 'en-IN'
      if (detected && detected !== 'auto') mic.setLanguage(language)
      const hindi = language === 'hi-IN'
      const journey = latest.current.journey
      const confirm = /^(yes( please| go ahead| take me there)?|confirm|go ahead|हाँ|हां|हाँ चलो|जी हाँ|haan)$/.test(command)
      const cancel = /^(no|cancel|no thanks|नहीं|रद्द करो)$/.test(command)
      const choice = pending
      if (!repeat && choice) pending = undefined
      let proposal: Target | null = null
      let answer = ''
      try {
        if (repeat) answer = last || (hindi ? 'अभी कोई जवाब नहीं है।' : 'Nothing to repeat yet.')
        else if (cancel && choice) answer = hindi ? 'रास्ता नहीं बदला।' : 'Route unchanged.'
        else if (confirm && choice) {
          const gps = fix(journey.position)
          if (!gps || choice.route !== journey.route || Date.now() > choice.expires) {
            answer = hindi ? 'रास्ता नहीं बदला। फिर से पूछें।' : 'No current confirmation or GPS fix. Route unchanged.'
          } else {
            const target = choice.target
            const query = new URLSearchParams({start_lat: String(gps[0]), start_lon: String(gps[1]),
              end_lat: String(target.lat), end_lon: String(target.lon)})
            const route = target.route ?? await request<RouteResponse>('/route?' + query, {signal})
            if (signal.aborted) return
            if (route.source !== 'live' || latest.current.journey.route !== journey.route || latest.current.blocked)
              throw new Error()
            latest.current.apply(route, target)
            markers.clearLayers()
            previous = []
            history = []
            answer = hindi ? 'रास्ता अपडेट हो गया।' : 'Route updated.'
          }
        } else {
          if (Date.now() - previousAt > 120000 && previous.length) {
            previous = []
            history = []
            markers.clearLayers()
          }
          let context = { ...latest.current.journey, journeyState: journeyState.current }
          if (!fix(context.position)) {
            const refreshed = await latest.current.journey.refreshLocation()
            if (refreshed) context = { ...context, position: refreshed }
          }
          const result = await session.ask({
            text,
            language,
            history,
            previous,
            ...snapshot(context),
            session_id: context.journeyState?.session_id ?? sessionId.current,
            journey_state: context.journeyState,
          }, signal)
          if (signal.aborted || latest.current.journey.route !== journey.route) {
            if (!signal.aborted) setStatus('Listening')
            return
          }
          answer = result.reply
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
            latest.current.apply(result.journey_route, target)
            previous = []
            markers.clearLayers()
          }
          if (result.tools.includes('nearby') && !result.places.length) {
            previous = []
            markers.clearLayers()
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
        const data = await request<TTSResponse>('/assist/tts', { method: 'POST',
          body: JSON.stringify({ text: answer, language }), signal }, 25000)
        if (signal.aborted) return
        if (!data.audio_base64) throw new Error()
        const bytes = Uint8Array.from(atob(data.audio_base64), c => c.charCodeAt(0))
        const buffer = await output!.decodeAudioData(bytes.buffer)
        if (signal.aborted) return
        if (speechCheck) await speechCheck
        if (signal.aborted) return
        if (output!.state !== 'running') throw new Error()
        source = output!.createBufferSource()
        source.buffer = buffer
        source.connect(output!.destination)
        source.onended = () => {
          if (!signal.aborted) { source = undefined; setStatus('Listening'); resetTimer() }
        }
        setStatus('Speaking')
        source.start()
        if (proposal) pending = {target: proposal, route: journey.route, expires: Date.now() + 45000}
      } catch {
        if (!signal.aborted) disconnect(answer ? answer + ' · Audio unavailable.' : 'Request failed. Route unchanged.')
      }
    }

    const mic = new SarvamVadCapture({
      onLevel: rms => setLevel(Math.min(1, rms * 14)),
      onPartial: setHeard,
      onFinal: (text, lang) => {
        if (disposed) return
        if (text) interrupt()
        releasePlayback()
        if (text) void respond(text, lang)
        else setHeard(finalTranscript)
      },
      onTranscriptionError: () => {
        if (disposed) return
        releasePlayback()
        setHeard('Couldn’t transcribe that. Please try again.')
      },
      onEvent(event) {
        if (disposed) return
        if (event.kind === 'speechstart') {
          // VAD can trigger on road noise. Pause audible output immediately,
          // but keep in-flight searches until STT confirms an interruption.
          speechCheck = new Promise<void>(resolve => { resumePlayback = resolve })
          if (source) void output.suspend().catch(() => {})
          setHeard('…')
        }
        if (event.kind === 'error') disconnect(event.error === 'not-allowed'
          ? 'Allow microphone access on HTTPS or localhost.' : event.error || 'Microphone unavailable.')
      },
    })
    resetTimer()
    void mic.start().then(ok => {
      if (disposed) return
      if (!ok) { disconnect('Allow microphone access on HTTPS or localhost.'); return }
      setStatus('Listening')
      void session.connect()
    }).catch(() => disconnect('Microphone unavailable.'))
    document.addEventListener('visibilitychange', background)
    window.addEventListener('offline', offline)
    window.addEventListener('pagehide', offline)
    return () => {
      disposed = true
      resumePlayback?.()
      clearTimeout(idle)
      interrupt()
      mic.stop()
      session.close()
      markers.remove()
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

  return <aside aria-label="Routiq Assist" className="absolute right-3 top-20 z-[1070] md:right-16 md:top-auto md:bottom-24">
    {!open ? <button disabled={blocked} onClick={start}
      className="flex items-center gap-2 rounded-full bg-blue-600 px-4 py-3 text-sm font-semibold text-white shadow-lg disabled:opacity-50">
      <Mic size={17}/> Ask Routiq
    </button> : <div className="w-[min(19rem,92vw)] rounded-2xl bg-slate-950/95 p-3 text-sm text-white shadow-xl">
      <div className="flex items-center gap-2">
        <div className="flex h-7 items-center gap-0.5 text-blue-400" aria-hidden>
          {[.3,.6,.9,.5,1,.7,.4].map((h,i) => <i key={i}
            className={'w-1 rounded-full bg-current transition-all ' + (active ? 'animate-pulse' : '')}
            style={{height: 4 + h * (status === 'Speaking' ? 20 : active ? 5 + 18 * level : 0), animationDelay: i * 90 + 'ms'}}/>)}
        </div>
        <strong className="flex-1" role="status">{status}</strong>
        {active ? <button aria-label="Mute" className="p-2" onClick={() => {setActive(false); setStatus('Muted')}}><MicOff size={18}/></button>
          : <button disabled={blocked} aria-label={status === 'Muted' ? 'Unmute' : 'Reconnect'} className="p-2" onClick={start}>
            {status === 'Muted' ? <Mic size={18}/> : <RefreshCw size={18}/>}</button>}
        <button aria-label="Close Routiq Assist" className="p-2" onClick={() => {setOpen(false); setActive(false)}}><X size={18}/></button>
      </div>
      {heard && <p className="mt-1 line-clamp-2 text-blue-200">{heard}</p>}
      {reply && <p className="mt-1 max-h-24 overflow-auto">{reply}</p>}
      {!fix(props.journey.position) && <small className="text-amber-300">
        {props.journey.geoStatus === 'denied' ? 'Location permission denied · name an area instead.'
          : props.journey.geoStatus === 'timeout' ? 'GPS timed out · name an area instead.'
          : props.journey.position ? 'GPS fix is stale · name an area instead.'
          : props.journey.geoStatus === 'unknown' ? 'Waiting for GPS · name an area instead.'
          : 'Location unavailable · name an area instead.'}
      </small>}
    </div>}
  </aside>
}
