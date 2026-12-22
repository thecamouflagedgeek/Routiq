import test from 'node:test'
import assert from 'node:assert/strict'
import { cumulativeM } from '../src/lib/geo.ts'
import { geoFailureMessage } from '../src/lib/geolocation.ts'
import { evaluateDriveStart, savedJourneyStart } from '../src/lib/navStart.ts'
import { buildRouteQuery, normalizeLatLng } from '../src/lib/routeQuery.ts'
import { api, friendlyError } from '../src/services/api.ts'

const NOW = 1_700_000_000_000
const geometry = []
for (let i = 0; i <= 10; i++) geometry.push([19 + i * 0.001, 72.8])
const route = {
  source: 'live',
  provider: 'osrm',
  start: geometry[0],
  end: geometry[10],
  geometry,
  duration_min: 5,
  distance_km: 1.1,
  segments: [],
  overall_score: 80,
  overall_risk: 'SAFE',
  overall_color: '#22c55e',
  hazards: [],
  traffic_source: 'none',
  computed_at: new Date().toISOString(),
}
const cumulative = cumulativeM(geometry)

function acquired(position, extra = {}) {
  return {
    position,
    status: position ? 'available' : 'unavailable',
    permission: 'granted',
    error: null,
    errorCode: null,
    pending: false,
    approximate: false,
    ageMs: position?.timestamp != null ? Math.max(0, NOW - position.timestamp) : null,
    accuracyM: position?.accuracy_m ?? null,
    quality: position ? 'fresh' : 'none',
    source: position ? 'watcher' : 'none',
    ...extra,
  }
}

function fixAt(lat, lon, extra = {}) {
  return { lat, lon, accuracy_m: 8, timestamp: NOW - 1000, ...extra }
}

test('fresh accurate fix near the route starts live navigation', () => {
  const decision = evaluateDriveStart({
    acquired: acquired(fixAt(19.0005, 72.8)),
    route,
    cumulative,
    now: NOW,
  })
  assert.equal(decision.action, 'start')
  assert.equal(decision.fix.lat, 19.0005)
  assert.equal(decision.fix.lon, 72.8)
  assert.equal(decision.approximate, false)
})

test('low-accuracy or recent fix asks for explicit confirmation as approximate', () => {
  const coarse = evaluateDriveStart({
    acquired: acquired(fixAt(19.0005, 72.8, { accuracy_m: 180 })),
    route,
    cumulative,
    now: NOW,
  })
  assert.equal(coarse.action, 'confirm-approximate')
  assert.equal(coarse.accuracyM, 180)
  assert.equal(coarse.ageMs, 1000)

  const old = evaluateDriveStart({
    acquired: acquired(fixAt(19.0005, 72.8, { accuracy_m: 10, timestamp: NOW - 60_000 })),
    route,
    cumulative,
    now: NOW,
  })
  assert.equal(old.action, 'confirm-approximate')
  assert.equal(old.ageMs, 60_000)
})

test('a fix far from the route is reported with distance', () => {
  const decision = evaluateDriveStart({
    acquired: acquired(fixAt(19.0, 72.77)),
    route,
    cumulative,
    now: NOW,
  })
  assert.equal(decision.action, 'far')
  assert.ok(decision.distanceM > 150)
  assert.equal(decision.fix.lat, 19.0)
  assert.equal(decision.approximate, false)
})

test('permission denial and pending prompt return actionable no-fix results', () => {
  const denied = evaluateDriveStart({
    acquired: acquired(null, {
      status: 'denied',
      permission: 'denied',
      error: geoFailureMessage('denied'),
    }),
    route,
    cumulative,
    now: NOW,
  })
  assert.equal(denied.action, 'no-fix')
  assert.equal(denied.status, 'denied')
  assert.equal(denied.pending, false)
  assert.equal(denied.permission, 'denied')
  assert.match(denied.message, /blocked/)

  const pending = evaluateDriveStart({
    acquired: acquired(null, {
      status: 'timeout',
      permission: 'prompt',
      pending: true,
      error: geoFailureMessage('timeout', { pending: true }),
    }),
    route,
    cumulative,
    now: NOW,
  })
  assert.equal(pending.action, 'no-fix')
  assert.equal(pending.pending, true)
  assert.match(pending.message, /still open/)
})

test('stale, invalid and too-coarse fixes are never accepted as current', () => {
  const stale = evaluateDriveStart({
    acquired: acquired(fixAt(19.0, 72.8, { timestamp: NOW - 10 * 60_000 }), { status: 'available', error: null }),
    route,
    cumulative,
    now: NOW,
  })
  assert.equal(stale.action, 'no-fix')
  assert.equal(stale.stale, true)
  assert.match(stale.message, /too old/)

  const invalid = evaluateDriveStart({
    acquired: acquired({ lat: 999, lon: 72.8, accuracy_m: 8, timestamp: NOW }),
    route,
    cumulative,
    now: NOW,
  })
  assert.equal(invalid.action, 'no-fix')
  assert.equal(invalid.status, 'unavailable')
  assert.match(invalid.message, /invalid location/)

  const coarse = evaluateDriveStart({
    acquired: acquired(fixAt(19.0, 72.8, { accuracy_m: 900 })),
    route,
    cumulative,
    now: NOW,
  })
  assert.equal(coarse.action, 'no-fix')
  assert.equal(coarse.status, 'unavailable')
  assert.match(coarse.message, /accuracy is too low/)
})

test('saved journey start is used only when the context is genuinely valid', () => {
  const end = { lat: 18.52, lon: 73.85 }
  assert.deepEqual(
    savedJourneyStart({ routeStart: [19.07, 72.87], state: null }, end),
    { lat: 19.07, lon: 72.87, label: 'Saved journey start' },
  )
  assert.deepEqual(
    savedJourneyStart({ state: { active_route: { start: [19.1, 72.9] } } }, end),
    { lat: 19.1, lon: 72.9, label: 'Saved journey start' },
  )
  assert.equal(savedJourneyStart({ routeStart: [999, 72.87] }, end), null)
  assert.equal(savedJourneyStart({ routeStart: [] }, end), null)
  assert.equal(savedJourneyStart({ routeStart: [18.52, 73.85] }, end), null)
  assert.equal(savedJourneyStart(null, end), null)
})

test('GPS failure does not corrupt or replace the stored journey state', () => {
  const state = Object.freeze({
    active_route: Object.freeze({ start: Object.freeze([19.07, 72.87]) }),
  })
  const journey = Object.freeze({ routeStart: undefined, state })
  const decision = evaluateDriveStart({
    acquired: acquired(null, { status: 'unavailable', permission: 'prompt', error: 'GPS unavailable' }),
    route,
    cumulative,
    now: NOW,
  })
  assert.equal(decision.action, 'no-fix')
  const fallback = savedJourneyStart(journey, { lat: 18.52, lon: 73.85 })
  assert.deepEqual(fallback, { lat: 19.07, lon: 72.87, label: 'Saved journey start' })
  assert.deepEqual(state.active_route.start, [19.07, 72.87])
})

test('route query keeps origin and destination in the right order and validates them', () => {
  assert.equal(
    buildRouteQuery([19.07, 72.87], [18.52, 73.85]),
    'start_lat=19.07&start_lon=72.87&end_lat=18.52&end_lon=73.85',
  )
  assert.equal(
    buildRouteQuery([19.07, 72.87], [18.52, 73.85], [19.01, 72.9]),
    'start_lat=19.07&start_lon=72.87&end_lat=18.52&end_lon=73.85&via_lat=19.01&via_lon=72.9',
  )
  assert.equal(normalizeLatLng(['19.07', '72.87'])?.[0], 19.07)
  assert.throws(() => buildRouteQuery([999, 72.87], [18.52, 73.85]), /Invalid route origin/)
  assert.throws(() => buildRouteQuery([19.07, 72.87], [18.52, 999]), /Invalid route destination/)
  assert.throws(() => buildRouteQuery([19.07, 72.87], [18.52, 73.85], [95, 72.9]), /Invalid route stop/)
  assert.equal(normalizeLatLng([19.07, 200]), null)
  assert.equal(normalizeLatLng('not coordinates'), null)
})

function withMockFetch(handler, fn) {
  const originalFetch = globalThis.fetch
  const originalWindow = globalThis.window
  globalThis.window = globalThis
  globalThis.fetch = handler
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = originalFetch
      globalThis.window = originalWindow
    })
}

test('route request sends the manual/current origin coordinates to the backend', async () => {
  await withMockFetch(async (url) => {
    if (String(url).includes('/route/options')) return { ok: true, status: 200, json: async () => [] }
    return {
      ok: true,
      status: 200,
      json: async () => ({ ...route, start: [19.07, 72.87], end: [18.52, 73.85] }),
    }
  }, async () => {
    const calls = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = async (url, init) => {
      calls.push(String(url))
      return originalFetch(url, init)
    }
    try {
      const manual = await api.getRoute([19.07, 72.87], [18.52, 73.85])
      assert.equal(calls.length, 1)
      assert.match(calls[0], /\/api\/route\?start_lat=19\.07&start_lon=72\.87&end_lat=18\.52&end_lon=73\.85$/)
      assert.deepEqual(manual.start, [19.07, 72.87])
      assert.deepEqual(manual.end, [18.52, 73.85])

      await api.getRouteOptions([19.07, 72.87], [18.52, 73.85])
      assert.equal(calls.length, 2)
      assert.match(calls[1], /\/api\/route\/options\?start_lat=19\.07&start_lon=72\.87&end_lat=18\.52&end_lon=73\.85$/)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

test('invalid coordinates never reach the route endpoint', async () => {
  let calls = 0
  await withMockFetch(async () => {
    calls++
    return { ok: true, status: 200, json: async () => route }
  }, async () => {
    await assert.rejects(() => api.getRoute([999, 72.87], [18.52, 73.85]), /Invalid route origin/)
    await assert.rejects(() => api.getRouteOptions([19.07, 72.87], [Number.NaN, 73.85]), /Invalid route destination/)
  })
  assert.equal(calls, 0)
})

test('backend route failure is surfaced as a handled error', async () => {
  await withMockFetch(async () => ({
    ok: false,
    status: 502,
    text: async () => '{"detail":"Could not calculate a route"}',
  }), async () => {
    await assert.rejects(() => api.getRoute([19.07, 72.87], [18.52, 73.85]), /API 502/)
  })
  assert.equal(
    friendlyError(new Error('API 502: Could not calculate a route'), 'Could not find a route between these places. Please try again.'),
    'Could not find a route between these places. Please try again.',
  )

  await withMockFetch(async () => {
    throw new TypeError('Failed to fetch')
  }, async () => {
    try {
      await api.getRoute([19.07, 72.87], [18.52, 73.85])
      assert.fail('expected request to reject')
    } catch (error) {
      assert.equal(
        friendlyError(error, 'fallback'),
        'Can’t reach the Routiq server. Check your connection and try again.',
      )
    }
  })
})
