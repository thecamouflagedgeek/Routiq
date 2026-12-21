import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canCompareRoutes,
  fetchRouteOptions,
  mergeRouteOptions,
  routeOptionTag,
  shouldRequestOptions,
  summarizeRouteOptions,
  trafficSource,
} from '../src/lib/routeOptions.ts'

const FROM = { lat: 19.07, lon: 72.87 }
const TO = { lat: 18.52, lon: 73.85 }
const GEOMETRY = [[19.07, 72.87], [18.8, 73.3], [18.52, 73.85]]

function route(overrides = {}) {
  return {
    source: 'live',
    provider: 'osrm',
    start: [FROM.lat, FROM.lon],
    end: [TO.lat, TO.lon],
    geometry: GEOMETRY,
    duration_min: 10,
    distance_km: 12,
    segments: [],
    overall_score: 80,
    overall_risk: 'SAFE',
    overall_color: '#22c55e',
    hazards: [],
    traffic_source: 'live',
    computed_at: new Date().toISOString(),
    ...overrides,
  }
}

test('route comparison needs valid, different endpoints', () => {
  assert.equal(canCompareRoutes(FROM, TO), true)
  assert.equal(canCompareRoutes(FROM, FROM), false)
  assert.equal(canCompareRoutes(null, TO), false)
  assert.equal(canCompareRoutes({ lat: 999, lon: 72.87 }, TO), false)
  assert.equal(canCompareRoutes(FROM, { lat: 18.52, lon: Number.NaN }), false)
  assert.equal(shouldRequestOptions(route(), FROM, TO), true)
  assert.equal(shouldRequestOptions(route({ source: 'demo' }), FROM, TO), false)
  assert.equal(shouldRequestOptions(route(), null, TO), false)
  assert.equal(shouldRequestOptions(route(), FROM, FROM), false)
})

test('traffic comparison is not attempted without valid route information', async () => {
  let calls = 0
  const load = async () => {
    calls++
    return []
  }
  const cases = [
    { shown: route(), from: null, to: TO },
    { shown: route(), from: FROM, to: null },
    { shown: route(), from: FROM, to: FROM },
    { shown: route(), from: { lat: 999, lon: 72.87 }, to: TO },
    { shown: route({ source: 'demo' }), from: FROM, to: TO },
    { shown: null, from: FROM, to: TO },
  ]
  for (const input of cases) {
    const result = await fetchRouteOptions({ ...input, load })
    assert.deepEqual(result, { ok: false, options: [] })
  }
  assert.equal(calls, 0)
})

test('valid live route context requests alternatives and keeps the shown route first', async () => {
  const shown = route({ traffic_source: 'live' })
  const alternative = route({ duration_min: 12, overall_score: 88, geometry: [[19.07, 72.87], [18.7, 73.1], [18.52, 73.85]] })
  const demo = route({ source: 'demo', provider: 'demo' })
  const calls = []
  const load = async (start, end) => {
    calls.push({ start, end })
    return [route(), alternative, demo]
  }
  const result = await fetchRouteOptions({ shown, from: FROM, to: TO, load })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], { start: [FROM.lat, FROM.lon], end: [TO.lat, TO.lon] })
  assert.equal(result.ok, true)
  assert.equal(result.options.length, 2)
  assert.equal(result.options[0], shown)
  assert.equal(result.options[1], alternative)
})

test('provider failures and unusable options fall back without throwing', async () => {
  const shown = route()
  const failed = await fetchRouteOptions({
    shown,
    from: FROM,
    to: TO,
    load: async () => {
      throw new Error('provider down')
    },
  })
  assert.deepEqual(failed, { ok: false, options: [] })

  const merged = mergeRouteOptions(shown, [route(), route({ source: 'demo' })])
  assert.equal(merged.length, 1)
  assert.equal(merged[0], shown)
})

test('live traffic, estimated traffic and missing traffic are labelled differently', () => {
  const live = [route({ traffic_source: 'live', duration_min: 10 }), route({ traffic_source: 'live', duration_min: 14, overall_score: 90 })]
  const liveSummary = summarizeRouteOptions(live)
  assert.equal(liveSummary.comparable, true)
  assert.equal(liveSummary.trafficAware, true)
  assert.match(liveSummary.note, /live traffic/)
  assert.equal(routeOptionTag(live[0], live), 'Fastest')
  assert.equal(routeOptionTag(live[1], live), 'Safest')

  const approx = [route({ traffic_source: 'approximated', duration_min: 10 }), route({ traffic_source: 'approximated', duration_min: 14 })]
  const approxSummary = summarizeRouteOptions(approx)
  assert.equal(approxSummary.comparable, true)
  assert.equal(approxSummary.trafficAware, false)
  assert.match(approxSummary.note, /not live traffic/)
  assert.equal(routeOptionTag(approx[0], approx), 'Shortest time')

  const plain = [
    route({ traffic_source: 'none', duration_min: 10 }),
    route({ traffic_source: undefined, duration_min: 14 }),
  ]
  const plainSummary = summarizeRouteOptions(plain)
  assert.equal(plainSummary.comparable, true)
  assert.equal(plainSummary.trafficAware, false)
  assert.match(plainSummary.note, /No live traffic/)
  assert.equal(trafficSource(plain[1]), 'none')
  assert.equal(routeOptionTag(plain[0], plain), 'Shortest time')
})

test('mixed traffic sources are not directly comparable and never claim "Fastest"', () => {
  const mixed = [
    route({ traffic_source: 'live', duration_min: 10 }),
    route({ traffic_source: 'none', duration_min: 14, distance_km: 15 }),
  ]
  const summary = summarizeRouteOptions(mixed)
  assert.equal(summary.comparable, false)
  assert.equal(summary.trafficAware, false)
  assert.match(summary.note, /not directly comparable/)
  assert.notEqual(routeOptionTag(mixed[0], mixed), 'Fastest')
  assert.notEqual(routeOptionTag(mixed[1], mixed), 'Fastest')
})
