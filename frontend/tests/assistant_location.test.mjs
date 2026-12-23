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

globalThis.window = globalThis

const { fix, snapshot } = await import('../src/services/audio/assistSession.ts')

const geometry = [[19, 72.8], [19.005, 72.8], [19.01, 72.8]]
const segment = {
  id: 1,
  name: 'Stretch 1',
  geometry,
  start: geometry[0],
  end: geometry[2],
  distance_km: 1.1,
  safety_score: 80,
  risk_level: 'SAFE',
  risk_color: '#22c55e',
  factors: {},
  explanation: [],
  recommendation: '',
  hazards: [],
  risk_locations: [],
}
const route = {
  source: 'live',
  provider: 'osrm',
  start: geometry[0],
  end: geometry[2],
  geometry,
  duration_min: 5,
  distance_km: 1.1,
  segments: [segment],
  overall_score: 80,
  overall_risk: 'SAFE',
  overall_color: '#22c55e',
  hazards: [],
  traffic_source: 'live',
  computed_at: new Date().toISOString(),
}

function journey(overrides = {}) {
  return {
    route,
    position: null,
    geoStatus: 'unknown',
    journeyState: null,
    refreshLocation: async () => null,
    destination: 'Office',
    hazards: [],
    driver: null,
    simulation: null,
    selected: null,
    ...overrides,
  }
}

test('Ask Routiq receives fresh validated location context', () => {
  const timestamp = Date.now() - 2000
  const result = snapshot(journey({
    position: { lat: 19.001, lon: 72.8, accuracy_m: 12, timestamp },
  }))
  assert.deepEqual(result.gps, [19.001, 72.8])
  assert.equal(result.gps_status, 'available')
  assert.equal(result.location_accuracy_m, 12)
  assert.equal(result.location_timestamp, timestamp)
  assert.equal(result.road_context.lat, 19.001)
  assert.equal(result.road_context.lon, 72.8)
  assert.equal(result.road_context.location_accuracy_m, 12)
  assert.equal(result.road_context.gps_status, 'available')
  assert.deepEqual(result.road_context.route_start, [19, 72.8])
  assert.deepEqual(result.road_context.route_end, [19.01, 72.8])
  assert.equal(result.destination_name, 'Office')
  assert.equal(result.journey.destinationName, 'Office')
})

test('an old position is sent as last known, never as current, and an invalid one not at all', () => {
  const stale = snapshot(journey({
    position: { lat: 19.001, lon: 72.8, accuracy_m: 12, timestamp: Date.now() - 600_000 },
  }))
  assert.deepEqual(stale.gps, [19.001, 72.8])
  assert.equal(stale.gps_status, 'last_known')
  assert.equal(stale.road_context.gps_status, 'last_known')
  assert.equal(stale.journey.onRoute, false, 'where they were is not where they are')
  assert.deepEqual(stale.road_context.route_start, [19, 72.8])

  const invalid = snapshot(journey({
    position: { lat: 999, lon: 72.8, accuracy_m: 12, timestamp: Date.now() - 1000 },
  }))
  assert.equal(invalid.gps, null)
  assert.equal('lat' in invalid.road_context, false)
})

test('route start is never substituted for a missing GPS position', () => {
  const denied = snapshot(journey({ geoStatus: 'denied' }))
  assert.equal(denied.gps, null)
  assert.equal(denied.gps_status, 'denied')
  assert.equal('lat' in denied.road_context, false)
  assert.equal('lon' in denied.road_context, false)
  assert.deepEqual(denied.route_start, [19, 72.8])
  assert.deepEqual(denied.road_context.route_start, [19, 72.8])
})

test('journey and destination state stay intact in the assistant snapshot', () => {
  const state = {
    session_id: 's1',
    original_destination: 'Office',
    temporary_destination: { title: 'Cafe', lat: 19.005, lon: 72.81 },
    stop_status: 'en_route',
    journey_status: 'visiting_stop',
  }
  const result = snapshot(journey({ journeyState: state, position: null, geoStatus: 'denied' }))
  assert.equal(result.session_id, 's1')
  assert.equal(result.journey_state, state)
  assert.equal(result.journey_state.original_destination, 'Office')
  assert.equal(result.journey_state.temporary_destination.title, 'Cafe')
  assert.equal(result.destination_name, 'Office')
})

test('assistant location helper accepts old and rough fixes, never impossible ones', () => {
  const fresh = { lat: 19, lon: 72.8, timestamp: Date.now() - 5000 }
  assert.deepEqual(fix(fresh), [19, 72.8])
  assert.deepEqual(fix({ ...fresh, timestamp: Date.now() - 3_600_000 }), [19, 72.8])
  assert.deepEqual(fix({ ...fresh, accuracy_m: 3000 }), [19, 72.8])
  assert.equal(fix({ lat: 999, lon: 72.8, timestamp: Date.now() - 1000 }), null)
  assert.equal(fix({ lat: 19, lon: 72.8, timestamp: Date.now() + 10 * 60_000 }), null)
  assert.equal(fix(null), null)
})
