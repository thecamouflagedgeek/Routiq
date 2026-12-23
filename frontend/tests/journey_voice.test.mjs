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
globalThis.window = globalThis

const { parseJourneyCommand, spokenPlace } = await import('../src/lib/journeyCommand.ts')
const { createJourneyVoice } = await import('../src/lib/journeyVoice.ts')
const { classifyIntentClient } = await import('../src/services/conversation/phrases.ts')
const { afterWakePhrase } = await import('../src/lib/wakePhrase.ts')

const HERE = { lat: 19.119, lon: 72.846 }
const place = (name, lat, lon) => ({ name, label: name, formattedAddress: `${name}, Mumbai`, sublabel: '', lat, lon, city: '' })
const BANDRA = place('Bandra West', 19.06, 72.829)
const ANDHERI = place('Andheri', 19.12, 72.85)
const POWAI = place('Powai', 19.117, 72.906)
const SAMPLE = [place('Sample start', 19.1, 72.8), place('Sample end', 19.2, 72.9)]
const routeOf = (from, to, source = 'live') => ({ source, start: [from.lat, from.lon], end: [to.lat, to.lon], distance_km: 9.4, duration_min: 31 })

/** The app's own actions, mocked: each call is written down. */
function app({ gps = 'good', chosen = false, mode = null, source = 'live', off = 0 } = {}) {
  const calls = []
  const now = { mode, start: SAMPLE[0], end: SAMPLE[1], route: routeOf(...SAMPLE), chosen }
  const fix = { ...HERE, accuracy_m: gps === 'rough' ? 250 : 12, timestamp: Date.now() }
  const voice = createJourneyVoice({
    now: () => now,
    locate: async () => {
      calls.push('locate')
      if (gps === 'last') return { position: { ...fix, timestamp: Date.now() - 300_000 }, lastKnown: true, status: 'timeout', error: null, pending: false }
      return gps === 'none'
        ? { position: null, status: 'denied', error: null, pending: false }
        : { position: fix, status: 'available', error: null, pending: false }
    },
    findPlace: async (name) => {
      calls.push(`find ${name}`)
      if (gps === 'offline') throw new Error('offline')
      return { 'bandra west': BANDRA, andheri: ANDHERI, powai: POWAI, home: 'unset', dholakpur: place('Kolkata Airport', 22.6, 88.4) }[name.toLowerCase()] ?? null
    },
    show: async (from, to) => {
      calls.push(`show ${from.name} > ${to.name}`)
      Object.assign(now, { start: from, end: to, route: routeOf(from, to, source), chosen: true })
      return { ok: true, error: null, route: now.route }
    },
    offRoute: () => off,
    startLive: (at) => { calls.push(`live ${at.lat}`); now.mode = 'live' },
    startDemo: () => { calls.push('demo'); now.mode = 'demo' },
    preview: () => calls.push('preview'),
    askOrigin: (to) => calls.push(`ask origin for ${to?.name}`),
    change: async (to) => { calls.push(`change ${to.name}`); return true },
  })
  const ask = async (text, language = 'en-IN') => {
    calls.length = 0
    const answer = await voice(text, language)
    return answer && { ...answer, calls: [...calls] }
  }
  return { ask, now }
}

test('the three journey actions are told apart, with their destination and origin', () => {
  const cases = {
    'Begin my journey from my location to Bandra West': ['START_NAVIGATION', 'Bandra West', null, true],
    'Take me to Bandra West.': ['START_NAVIGATION', 'Bandra West', null, false],
    'Start navigation to Bandra West.': ['START_NAVIGATION', 'Bandra West', null, false],
    "Let's begin the journey.": ['START_NAVIGATION', null, null, false],
    'Navigate from here to Bandra West.': ['START_NAVIGATION', 'Bandra West', null, true],
    'Navigate to Bandra West.': ['START_NAVIGATION', 'Bandra West', null, false],
    'I want to go to Bandra West.': ['START_NAVIGATION', 'Bandra West', null, false],
    'I want to go to Bandra West from Andheri': ['START_NAVIGATION', 'Bandra West', 'Andheri', false],
    'Start my trip.': ['START_NAVIGATION', null, null, false],
    'मुझे बांद्रा जाना है': ['START_NAVIGATION', 'बांद्रा', null, false],
    'Show me a route preview.': ['ROUTE_PREVIEW', null, null, false],
    'Show me a preview of the route': ['ROUTE_PREVIEW', null, null, false],
    'I would like to see the route preview': ['ROUTE_PREVIEW', null, null, false],
    'Can you show me how the journey looks?': ['ROUTE_PREVIEW', null, null, false],
    'Can I see the route before starting?': ['ROUTE_PREVIEW', null, null, false],
    'Preview my journey to Bandra West': ['ROUTE_PREVIEW', 'Bandra West', null, false],
    'What does the route look like?': ['ROUTE_PREVIEW', null, null, false],
    'Show me the available routes': ['ROUTE_PREVIEW', null, null, false],
    'Demo drive to Bandra West': ['DEMO_DRIVE', 'Bandra West', null, false],
    'Start a demo drive.': ['DEMO_DRIVE', null, null, false],
    'Let me see how the navigation works': ['DEMO_DRIVE', null, null, false],
    'Show me a simulated drive': ['DEMO_DRIVE', null, null, false],
    'Start demo navigation': ['DEMO_DRIVE', null, null, false],
  }
  for (const [text, [action, destination, origin, fromHere]] of Object.entries(cases)) {
    const got = parseJourneyCommand(text)
    assert.deepEqual(got && [got.action, got.destination, got.origin, got.fromHere], [action, destination, origin, fromHere], text)
  }
})

test('searches, picks, stops and ordinary talk are not journey commands', () => {
  for (const text of ['Take me to a cafe', 'Take me to the second one', 'go to the nearest hospital', 'take me there', 'I want to go to sleep',
    'Show me a safer route', 'show me hazards on my route', "what's the traffic on my route", 'stop navigation', "don't start navigation",
    'resume my journey', 'Change destination to Goa', 'when can I start my trip', 'show my journey history', 'Tell me a fun fact',
    'Keep talking while I find somewhere to stop', 'simulate an emergency', "I'm feeling sleepy", '']) {
    assert.equal(parseJourneyCommand(text), null, text)
  }
  assert.equal(classifyIntentClient('Show me a preview of the route'), 'ROUTE_PREVIEW')
  assert.equal(classifyIntentClient('Start a demo drive'), 'DEMO_DRIVE')
  assert.equal(classifyIntentClient('Begin my journey'), 'START_NAVIGATION')
  assert.equal(classifyIntentClient('Change destination to Goa'), 'DESTINATION_CHANGE')
  assert.equal(classifyIntentClient("Let's continue the journey"), 'RESUME_JOURNEY')
  assert.equal(classifyIntentClient('Take me to the second one'), 'PLACE_SELECTION')
  assert.equal(spokenPlace('to Bandra West please'), 'Bandra West')
  assert.equal(spokenPlace('find petrol nearby'), null)
})

test('"begin my journey from my location to Bandra West" routes from the GPS fix and starts', async () => {
  for (const text of ['Hey Routiq, begin my journey from my location to Bandra West.', 'Hey Rhetoric, start navigation to Bandra West']) {
    const { ask, now } = app()
    const said = await ask(afterWakePhrase(text))
    assert.deepEqual(said.calls, ['locate', 'find Bandra West', 'show Current location > Bandra West', `live ${HERE.lat}`], text)
    assert.equal(said.started, true)
    assert.match(said.reply, /Starting navigation to Bandra West/)
    assert.deepEqual(now.route.start, [HERE.lat, HERE.lon])
  }
})

test('a preview shows the route and never starts; "start navigation" then does', async () => {
  const { ask, now } = app()
  const seen = await ask('Preview my journey to Bandra West')
  assert.deepEqual(seen.calls, ['locate', 'find Bandra West', 'show Current location > Bandra West', 'preview'])
  assert.equal(seen.started, false)
  assert.equal(now.mode, null)
  assert.match(seen.reply, /9\.4 km, about 31 min/)
  const again = await ask('Show me a preview of the route')
  assert.deepEqual(again.calls, ['preview'], 'the route on screen is not loaded twice')
  const go = await ask('Start navigation')
  assert.deepEqual(go.calls, ['locate', `live ${HERE.lat}`], 'the route chosen in the preview is kept')
  assert.equal(go.started, true)
})

test('a demo runs the simulation, never live navigation', async () => {
  const { ask } = app()
  const said = await ask('Demo drive to Bandra West')
  assert.deepEqual(said.calls, ['locate', 'find Bandra West', 'show Current location > Bandra West', 'demo'])
  assert.match(said.reply, /simulation, not real navigation/)
  assert.deepEqual((await app().ask('Start a demo drive')).calls, ['demo'])
  const noGps = await app({ gps: 'none' }).ask('Demo drive to Bandra West')
  assert.deepEqual(noGps.calls, ['locate', 'find Bandra West', 'show Sample start > Bandra West', 'demo'])
  assert.match(noGps.reply, /from Sample start/, 'the start is named, not passed off as here')
})

test('"start navigation" with no destination asks for one and uses the answer', async () => {
  const { ask } = app()
  const asked = await ask('Start navigation')
  assert.match(asked.reply, /Where would you like to go/)
  assert.deepEqual(asked.calls, [])
  assert.equal((await ask('Bandra West')).started, true)
  const other = app()
  await other.ask('Start navigation')
  assert.equal(await other.ask('find petrol nearby'), null, 'another request is not taken as a place')
})

test('never located, nothing is made up: the driver picks the starting point', async () => {
  for (const text of ['Begin my journey from my location to Bandra West', 'Take me to Bandra West', 'Preview the route from here to Bandra West', 'Demo drive from here to Bandra West']) {
    const said = await app({ gps: 'none' }).ask(text)
    assert.equal(said.started, false, text)
    assert.deepEqual(said.calls, ['locate', 'find Bandra West', 'ask origin for Bandra West'], text)
    assert.match(said.reply, /choose a starting point/, text)
  }
})

test('a doubtful place and a made-up route are not started silently', async () => {
  const doubt = app()
  assert.match((await doubt.ask('Take me to Dholakpur')).reply, /Kolkata Airport\. Is that the place/)
  assert.match((await doubt.ask('no')).reply, /say the place again/)

  const fake = await app({ source: 'demo' }).ask('Take me to Bandra West')
  assert.equal(fake.started, false)
  assert.ok(!fake.calls.some(c => c.startsWith('live')))

  assert.match((await app().ask('Take me to Xyzzy')).reply, /couldn’t find Xyzzy/)
  assert.match((await app({ gps: 'offline' }).ask('Take me to Powai')).reply, /couldn’t search/)
  assert.match((await app().ask('Take me home')).reply, /not set that place/)
})

test('a named origin is shown, and live navigation still begins at the driver', async () => {
  const { ask } = app()
  const said = await ask('Navigate from Andheri to Bandra West')
  assert.deepEqual(said.calls, ['locate', 'find Bandra West', 'find Andheri', 'show Andheri > Bandra West', 'preview'])
  assert.equal(said.started, false)
  assert.deepEqual((await ask('yes')).calls, ['show Current location > Bandra West', `live ${HERE.lat}`])
  assert.match((await app({ chosen: true, off: 5200 }).ask("Let's begin the journey")).reply, /5\.2 km from this route/)
})

test('during a drive nothing is replaced without a yes, and stops stay with the server', async () => {
  const { ask } = app({ mode: 'live', chosen: true })
  assert.equal(await ask('Take me to Bandra West'), null, 'may be a stop: the server asks')
  assert.match((await ask('Start navigation')).reply, /already on the way to Sample end/)
  assert.deepEqual((await ask('Show me the route')).calls, ['preview'])
  assert.deepEqual((await ask('Start a demo drive')).calls, [])
  const asked = await ask('Start navigation to Powai')
  assert.deepEqual(asked.calls, ['find Powai'])
  assert.deepEqual((await ask('yes')).calls, ['change Powai'])
  await ask('Start navigation to Powai')
  assert.deepEqual((await ask('no')).calls, [])
  assert.equal(await ask('yes'), null, 'an old question is not answered twice')
})

test('an old or rough location starts the journey at once, and says so', async () => {
  const said = await app({ gps: 'last', chosen: true }).ask('Begin from my location please.')
  assert.deepEqual(said.calls, ['locate', 'show Current location > Sample end', `live ${HERE.lat}`])
  assert.equal(said.started, true)
  assert.match(said.reply, /^Using your last known location, from 5 minutes ago\. Starting navigation/)
  assert.equal((await app({ gps: 'rough' }).ask('Take me to Bandra West')).started, true, 'no question first')
  const demo = await app({ gps: 'last' }).ask('Demo drive to Bandra West')
  assert.deepEqual(demo.calls, ['locate', 'find Bandra West', 'show Current location > Bandra West', 'demo'])
  assert.match(demo.reply, /last known location/)
})

test('with no location at all, the start chosen on screen is used and named', async () => {
  const said = await app({ gps: 'none', chosen: true }).ask('Start navigation')
  assert.equal(said.started, true)
  assert.match(said.reply, /can’t see your location, so this starts from Sample start/)
})

test('looser and misheard wordings are understood', () => {
  for (const text of ['Begin from my location please.', 'Start', "Let's start", 'okay begin now', 'Start from here', 'go from my location', 'start directions', 'शुरू करो']) {
    assert.equal(parseJourneyCommand(text)?.action, 'START_NAVIGATION', text)
  }
  assert.equal(parseJourneyCommand('Begin from my location to Bandra West')?.destination, 'Bandra West')
  for (const text of ['Demo drive', 'demo mode', 'Dimo drive', 'them o drive', 'memo drive', 'demo dry', 'test drive please', 'डेमो ड्राइव']) {
    assert.equal(parseJourneyCommand(text)?.action, 'DEMO_DRIVE', text)
  }
  for (const text of ['Start music', 'go', 'begin the story', 'start talking to me', 'the more I drive the more tired I get', 'my drive', 'option A', 'start navigation to option A']) {
    assert.equal(parseJourneyCommand(text), null, text)
  }
})
