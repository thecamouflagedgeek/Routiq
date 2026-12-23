/**
 * Carries out spoken journey requests with the actions the app already has:
 * its GPS, place search, route loading, navigation start and demo drive. It
 * decides what may start and what to say. Without a live fix it uses the last
 * known position, or the start on screen, and says that it did.
 */
import type { Place, RouteResponse } from '../types.ts'
import { formatDistance, formatMinutes } from './geo.ts'
import type { GeoAcquireResult, GeoPosition } from './geolocation.ts'
import { assessFix, geoFailureMessage, LAST_KNOWN_LIMITS } from './geolocation.ts'
import { parseJourneyCommand, spokenPlace, type JourneyCommand } from './journeyCommand.ts'
import { sound } from './soundsLike.ts'

export interface JourneyNow {
  mode: 'live' | 'demo' | null
  start: Place | null
  end: Place | null
  route: RouteResponse | null
  /** False while the map still shows the sample trip nobody asked for. */
  chosen: boolean
}

export interface JourneyActions {
  now: () => JourneyNow
  locate: () => Promise<GeoAcquireResult>
  /** Saved places first, then place search. 'unset': a home or work never set. */
  findPlace: (name: string, near: [number, number] | null) => Promise<Place | 'unset' | null>
  /** Load the route and show it on the map, without starting anything. */
  show: (from: Place, to: Place) => Promise<{ ok: boolean; error: string | null; route?: RouteResponse }>
  /** Metres between the fix and the route on screen; 0 when on it. */
  offRoute: (acquired: GeoAcquireResult) => number
  startLive: (fix: GeoPosition) => void
  startDemo: () => void
  /** Bring the route on screen into full view. */
  preview: () => void
  /** Open the planner on its starting point, with the destination filled in. */
  askOrigin: (to: Place | null) => void
  /** Change the destination of the drive in progress. */
  change: (to: Place) => Promise<boolean>
}

export interface JourneyAnswer { reply: string; started: boolean }
type Waiting =
  | { kind: 'where'; command: JourneyCommand; until: number }
  | { kind: 'confirm'; yes: () => Promise<JourneyAnswer>; no: string; until: number }

const WAIT_MS = 45_000
const YES = /^(?:yes|yeah|yep|sure|ok|okay|confirm|correct|go ahead|haan|हाँ|हां|जी हाँ|जी)(?: please| go ahead| start| do it)*$/iu
const NO = /^(?:no|nope|cancel|no thanks|never ?mind|नहीं|रहने दो|nahi)$/iu

const nameOf = (place: Place | null) => (place?.name || place?.label || '').split(',')[0]
const say = (reply: string, started = false): JourneyAnswer => ({ reply, started })

/** "Using your last known location, from 5 minutes ago." */
export function locationNote(position: GeoPosition, hi: boolean, now = Date.now()): string {
  const minutes = Math.round((now - (position.timestamp ?? now)) / 60_000)
  if (minutes < 2) return hi ? 'आपकी अनुमानित लोकेशन से।' : 'Using your approximate location.'
  const [n, en, hindi] = minutes < 60 ? [minutes, 'minute', 'मिनट'] : minutes < 2880
    ? [Math.round(minutes / 60), 'hour', 'घंटे'] : [Math.round(minutes / 1440), 'day', 'दिन']
  return hi ? `${n} ${hindi} पहले की लोकेशन से।` : `Using your last known location, from ${n} ${en}${n === 1 ? '' : 's'} ago.`
}

/** Whether the place found plausibly is the one that was said. */
export function soundsRight(said: string, place: Place): boolean {
  const words = said.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  const found = `${place.name ?? ''} ${place.formattedAddress ?? place.sublabel ?? place.label}`.toLowerCase()
  const known = new Set((found.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).map(sound))
  // Another script cannot be compared fairly; the reply still names the place.
  if (/[^\p{Script=Latin}\p{N}\p{P}\s]/u.test(said)) return true
  return words.some(word => word.length > 2 && (found.includes(word) || (sound(word).length > 1 && known.has(sound(word)))))
}

function describe(route: RouteResponse, hi: boolean): string {
  const far = formatDistance(route.distance_km * 1000)
  const time = formatMinutes(Math.max(1, Math.round(route.duration_min)))
  return hi ? `${far}, लगभग ${time}` : `${far}, about ${time}`
}

export function createJourneyVoice(actions: JourneyActions, clock: () => number = Date.now) {
  let waiting: Waiting | null = null

  const confirm = (question: string, yes: () => Promise<JourneyAnswer>, no: string) => {
    waiting = { kind: 'confirm', yes, no, until: clock() + WAIT_MS }
    return say(question)
  }
  const askWhere = (command: JourneyCommand, hi: boolean) => {
    waiting = { kind: 'where', command, until: clock() + WAIT_MS }
    return say(hi ? 'आप कहाँ जाना चाहते हैं?' : 'Where would you like to go?')
  }
  const usable = (acquired: GeoAcquireResult) => acquired.position
    && assessFix(acquired.position, clock(), acquired.lastKnown ? LAST_KNOWN_LIMITS : {}).usable ? acquired.position : null
  /** Says so when the position is not a live one. */
  const note = (acquired: GeoAcquireResult | null, hi: boolean) => acquired?.position && acquired.lastKnown
    ? `${locationNote(acquired.position, hi, clock())} ` : ''
  const hereOf = (fix: GeoPosition, hi: boolean): Place => {
    const name = hi ? 'आपकी लोकेशन' : 'Current location'
    return { label: name, name, sublabel: '', lat: fix.lat, lon: fix.lon, city: '' }
  }
  const noLocation = (acquired: GeoAcquireResult, to: Place | null, hi: boolean) => {
    actions.askOrigin(to)
    const why = acquired.error ?? geoFailureMessage(acquired.status, { pending: acquired.pending, stale: false })
    return say(hi
      ? 'मुझे आपकी लोकेशन नहीं मिली, इसलिए वहाँ से रास्ता नहीं बना सकता। स्क्रीन पर शुरू करने की जगह चुनिए।'
      : `${why} I can’t use your location, so please choose a starting point on the screen.`)
  }

  /** A named place, or what to say when there is none or it may be the wrong one. */
  async function find(name: string, near: [number, number] | null, hi: boolean): Promise<{ place?: Place; doubt?: boolean; problem?: string }> {
    let place: Place | 'unset' | null
    try {
      place = await actions.findPlace(name, near)
    } catch {
      return { problem: hi ? 'अभी जगह नहीं खोज पाया। थोड़ी देर में फिर कहिए।' : 'I couldn’t search for places right now. Please try again in a moment.' }
    }
    if (place === 'unset') return { problem: hi ? 'आपने यह जगह अभी सेट नहीं की है।' : 'You have not set that place yet. You can add it in Settings.' }
    if (!place) return { problem: hi ? `${name} नहीं मिला। कृपया जगह का नाम फिर से बताइए।` : `I couldn’t find ${name}. Please say the name again, or add the area.` }
    return { place, doubt: !soundsRight(name, place) }
  }

  async function goLive(fix: GeoPosition, to: Place, hi: boolean, before = '', from = hereOf(fix, hi)): Promise<JourneyAnswer> {
    const shown = await actions.show(from, to)
    if (!shown.ok || !shown.route) return say(shown.error ?? (hi ? 'रास्ता नहीं मिला। फिर से कोशिश कीजिए।' : 'I could not find a route there. Please try again.'))
    // A made-up line is fine for a demo, never for a real driver.
    if (shown.route.source !== 'live') return say(hi
      ? 'अभी असली रास्ता नहीं मिल रहा, इसलिए नेविगेशन शुरू नहीं किया।'
      : 'I can’t get a real route right now, so I haven’t started navigation. Please try again in a moment.')
    actions.startLive(fix)
    return started(to, shown.route, hi, before)
  }
  const started = (to: Place | null, route: RouteResponse, hi: boolean, before = '') => say(before + (hi
    ? `${nameOf(to)} के लिए नेविगेशन शुरू। ${describe(route, true)}।`
    : `Starting navigation to ${nameOf(to)}. ${describe(route, false)}.`), true)

  async function start(command: JourneyCommand, hi: boolean, checked?: Place): Promise<JourneyAnswer> {
    const { end, route, chosen, start: from } = actions.now()
    if (!command.destination && !checked && !(chosen && end)) return askWhere(command, hi)
    const acquired = await actions.locate()
    const fix = usable(acquired)
    let to = checked ?? end!
    if (command.destination && !checked) {
      const found = await find(command.destination, fix ? [fix.lat, fix.lon] : from && [from.lat, from.lon], hi)
      if (!found.place) return say(found.problem!)
      to = found.place
      if (found.doubt) return didYouMean(to, () => start(command, hi, to), hi)
    }
    if (command.origin) {
      const origin = await find(command.origin, [to.lat, to.lon], hi)
      if (!origin.place) return say(origin.problem!)
      const shown = await actions.show(origin.place, to)
      if (!shown.ok || !shown.route) return say(shown.error ?? 'I could not find a route between those places.')
      actions.preview()
      const text = hi
        ? `${nameOf(origin.place)} से ${nameOf(to)} का रास्ता: ${describe(shown.route, true)}।`
        : `Here is the route from ${nameOf(origin.place)} to ${nameOf(to)}: ${describe(shown.route, false)}.`
      if (!fix) return say(text)
      return confirm(
        `${text} ${hi ? 'नेविगेशन वहीं से चलता है जहाँ आप हैं। आपकी लोकेशन से शुरू करूँ?' : 'Navigation has to begin where you are. Start from your location instead?'}`,
        () => goLive(fix, to, hi), hi ? 'ठीक है, रास्ता स्क्रीन पर है।' : 'Okay, the route stays on the screen.')
    }
    if (!fix) {
      // Never located on this device: the start the driver chose is the next best thing.
      if (!from || !chosen || command.fromHere) return noLocation(acquired, to, hi)
      return goLive({ lat: from.lat, lon: from.lon, accuracy: null, speed: null, heading: null, timestamp: clock() }, to, hi, hi
        ? `आपकी लोकेशन नहीं मिली, इसलिए ${nameOf(from)} से शुरू कर रहा हूँ। `
        : `I can’t see your location, so this starts from ${nameOf(from)}. `, from)
    }
    // The route already chosen on screen is kept when the driver is standing on it.
    if (!command.destination && !command.fromHere && route?.source === 'live' && !assessFix(fix, clock()).approximate) {
      const off = actions.offRoute(acquired)
      if (off === 0) {
        actions.startLive(fix)
        return started(to, route, hi)
      }
      return confirm(
        hi ? `आप इस रास्ते से ${formatDistance(off)} दूर हैं। जहाँ आप हैं वहीं से शुरू करूँ?` : `You are ${formatDistance(off)} from this route. Shall I start from where you are now?`,
        () => goLive(fix, to, hi), hi ? 'ठीक है, शुरू नहीं किया।' : 'Okay, I haven’t started.')
    }
    return goLive(fix, to, hi, note(acquired, hi))
  }

  const didYouMean = (place: Place, yes: () => Promise<JourneyAnswer>, hi: boolean) => confirm(
    hi ? `मुझे ${nameOf(place)} मिला। क्या यही जगह है?` : `I found ${nameOf(place)}. Is that the place you mean?`,
    yes, hi ? 'ठीक है। जगह का नाम फिर से बताइए।' : 'Okay. Please say the place again.')

  /** Load what was asked for onto the map. Null when the route on screen is already the one. */
  async function lookAt(command: JourneyCommand, hi: boolean, checked?: Place): Promise<{ answer: JourneyAnswer } | { from: Place | null; to: Place | null; route: RouteResponse; before?: string }> {
    const { start: planned, end, route, chosen } = actions.now()
    const named = command.destination || command.origin || command.fromHere
    if (!named && !checked) return route ? { from: planned, to: end, route } : { answer: askWhere(command, hi) }
    if (!command.destination && !checked && !(chosen && end)) return { answer: askWhere(command, hi) }
    const acquired = command.origin ? null : await actions.locate()
    const fix = acquired && usable(acquired)
    let to = checked ?? end!
    if (command.destination && !checked) {
      const found = await find(command.destination, fix ? [fix.lat, fix.lon] : planned && [planned.lat, planned.lon], hi)
      if (!found.place) return { answer: say(found.problem!) }
      to = found.place
      if (found.doubt) {
        const run = command.action === 'DEMO_DRIVE' ? demo : preview
        return { answer: didYouMean(to, () => run(command, hi, to), hi) }
      }
    }
    let from: Place
    if (command.origin) {
      const origin = await find(command.origin, [to.lat, to.lon], hi)
      if (!origin.place) return { answer: say(origin.problem!) }
      from = origin.place
    } else if (fix) from = hereOf(fix, hi)
    // A demo may set off from the planned start; it is named, never passed off as the driver's own position.
    else if (planned && !command.fromHere && (chosen || command.action === 'DEMO_DRIVE')) from = planned
    else return { answer: noLocation(acquired!, to, hi) }
    const shown = await actions.show(from, to)
    if (!shown.ok || !shown.route) return { answer: say(shown.error ?? (hi ? 'रास्ता नहीं मिला। फिर से कोशिश कीजिए।' : 'I could not find a route there. Please try again.')) }
    return { from, to, route: shown.route, before: command.origin || !fix ? '' : note(acquired, hi) }
  }

  async function preview(command: JourneyCommand, hi: boolean, checked?: Place): Promise<JourneyAnswer> {
    const seen = await lookAt(command, hi, checked)
    if ('answer' in seen) return seen.answer
    actions.preview()
    const { from, to, route, before = '' } = seen
    return say(before + (hi
      ? `${nameOf(from)} से ${nameOf(to)} का रास्ता: ${describe(route, true)}। तैयार हों तो कहिए, नेविगेशन शुरू करो।`
      : `Here is the route from ${nameOf(from)} to ${nameOf(to)}: ${describe(route, false)}. Say “start navigation” when you are ready.`))
  }

  async function demo(command: JourneyCommand, hi: boolean, checked?: Place): Promise<JourneyAnswer> {
    const seen = await lookAt(command, hi, checked)
    if ('answer' in seen) return seen.answer
    actions.startDemo()
    return say((seen.before ?? '') + (hi
      ? `${nameOf(seen.from)} से ${nameOf(seen.to)} की डेमो ड्राइव शुरू। यह असली नेविगेशन नहीं है।`
      : `Starting a demo drive from ${nameOf(seen.from)} to ${nameOf(seen.to)}. This is a simulation, not real navigation.`), true)
  }

  /** Requests made while a drive is running. Null: the server knows stops and changes of destination. */
  function whileDriving(command: JourneyCommand, hi: boolean): Promise<JourneyAnswer> | null {
    const { mode, end } = actions.now()
    const tell = (en: string, hindi: string) => Promise.resolve(say(hi ? hindi : en))
    if (command.action === 'DEMO_DRIVE') return mode === 'demo'
      ? tell('The demo drive is already running.', 'डेमो ड्राइव पहले से चल रही है।')
      : tell('You are on a real drive now. End it before starting a demo.', 'अभी असली ड्राइव चल रही है। डेमो के लिए पहले इसे खत्म कीजिए।')
    if (command.action === 'START_NAVIGATION' && !command.explicit) return null
    if (!command.destination) {
      if (command.action === 'ROUTE_PREVIEW') {
        actions.preview()
        return tell(`Here is the whole route to ${nameOf(end)}.`, `यह ${nameOf(end)} का पूरा रास्ता है।`)
      }
      return mode === 'demo'
        ? tell('This is a demo drive. End it first, then ask me to start navigation.', 'यह डेमो ड्राइव है। पहले इसे खत्म कीजिए, फिर नेविगेशन शुरू करने को कहिए।')
        : tell(`You are already on the way to ${nameOf(end)}.`, `आप पहले से ${nameOf(end)} के रास्ते पर हैं।`)
    }
    return (async () => {
      const found = await find(command.destination!, end && [end.lat, end.lon], hi)
      if (!found.place) return say(found.problem!)
      const to = found.place
      return confirm(
        hi ? `अभी आप ${nameOf(end)} जा रहे हैं। मंज़िल बदलकर ${nameOf(to)} कर दूँ?` : `You are on the way to ${nameOf(end)}. Change your destination to ${nameOf(to)}?`,
        async () => say(await actions.change(to)
          ? (hi ? `अब ${nameOf(to)} जा रहे हैं।` : `Okay, now going to ${nameOf(to)}.`)
          : (hi ? 'नया रास्ता नहीं मिला। पुराना रास्ता चालू है।' : 'I could not find a new route. Yours is unchanged.')),
        hi ? 'ठीक है, रास्ता वही है।' : 'Okay, route unchanged.')
    })()
  }

  /** What to do about these words, or null when they are not about starting or seeing a journey. */
  return function handle(text: string, language: string): Promise<JourneyAnswer> | null {
    const hi = language.startsWith('hi')
    const asked = waiting && clock() < waiting.until ? waiting : null
    // Asking to hear the question again leaves it open.
    if (/^(?:please )?(?:repeat|say that again|दोहराओ|फिर से बोलो)/iu.test(text.trim())) return null
    waiting = null
    const plain = text.toLowerCase().replace(/[.,!?।]/g, ' ').replace(/\s+/g, ' ').trim()
    let command = parseJourneyCommand(text)
    if (asked && NO.test(plain)) return Promise.resolve(say(asked.kind === 'confirm' ? asked.no : hi ? 'ठीक है।' : 'Okay.'))
    if (asked?.kind === 'confirm' && (YES.test(plain) || (command?.action === 'START_NAVIGATION' && !command.destination))) return asked.yes()
    if (asked?.kind === 'where' && !command) {
      const place = spokenPlace(text)
      if (place) command = { ...asked.command, destination: place }
    }
    if (!command) return null
    if (actions.now().mode) return whileDriving(command, hi)
    if (command.action === 'START_NAVIGATION') return start(command, hi)
    return command.action === 'ROUTE_PREVIEW' ? preview(command, hi) : demo(command, hi)
  }
}
