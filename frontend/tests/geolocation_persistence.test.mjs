import test from 'node:test'
import assert from 'node:assert/strict'
import {
  GEO_LIMITS,
  GeoAcquirer,
  LOCATION_MESSAGES,
  LOCATION_STORAGE_KEY,
  assessFix,
  bestKnown,
  locationStatusMessage,
} from '../src/lib/geolocation.ts'
import { buildRouteQuery } from '../src/lib/routeQuery.ts'
import { evaluateDriveStart } from '../src/lib/navStart.ts'
import { cumulativeM } from '../src/lib/geo.ts'
import { advance, buildRouteLine } from '../src/lib/navigation.ts'

const NOW = 1_700_000_000_000
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function rawAt(now, { lat = 19.07, lon = 72.87, accuracy = 12, ageMs = 500, timestamp } = {}) {
  return {
    coords: { latitude: lat, longitude: lon, accuracy, speed: 3, heading: 90 },
    timestamp: timestamp ?? now - ageMs,
  }
}

function makeStorage(initial = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)) },
    removeItem: (key) => { data.delete(key) },
  }
}

function makeEnv({ permission = 'granted', supported = true, secure = true, withWatch = true, withPermissions = true } = {}) {
  let now = NOW
  let watcher
  let currentPermission = permission
  let onceBehaviour = null
  const calls = { watch: 0, cleared: [], current: 0 }
  const env = {
    supported,
    secure,
    now: () => now,
  }
  if (withPermissions) env.queryPermission = async () => currentPermission
  if (withWatch) {
    env.watchPosition = (success, error) => {
      calls.watch += 1
      watcher = { success, error }
      return 7 + calls.watch
    }
    env.clearWatch = (id) => calls.cleared.push(id)
  }
  env.getCurrentPosition = (success, error) => {
    calls.current += 1
    if (onceBehaviour) onceBehaviour(success, error)
  }
  return {
    env,
    calls,
    setNow: (value) => { now = value },
    setPermission: (value) => { currentPermission = value },
    now: () => now,
    watcher: () => watcher,
    onOnce: (fn) => { onceBehaviour = fn },
  }
}

test('latest valid fix is persisted once, restored only as cached, and replaced by a fresh live fix', async () => {
  const storage = makeStorage()
  const first = makeEnv({ permission: 'granted' })
  const acq = new GeoAcquirer(first.env, { timeoutMs: 50, storage })
  acq.start()
  await tick()
  first.watcher().success(rawAt(first.now(), { lat: 19.1, lon: 72.9, accuracy: 10 }))
  assert.equal(acq.getSnapshot().liveness, 'live')
  assert.equal(acq.getSnapshot().position.lat, 19.1)
  const saved1 = JSON.parse(storage.getItem(LOCATION_STORAGE_KEY))
  assert.equal(saved1.lat, 19.1)
  assert.equal(saved1.lon, 72.9)
  assert.equal(saved1.accuracy_m, 10)
  assert.equal(saved1.timestamp, first.now() - 500)
  assert.equal(storage.data.size, 1)

  // A newer fix replaces the saved one; no movement history is written.
  first.setNow(NOW + 1000)
  first.watcher().success(rawAt(first.now(), { lat: 19.2, lon: 72.8, accuracy: 8 }))
  assert.equal(storage.data.size, 1)
  const saved2 = JSON.parse(storage.getItem(LOCATION_STORAGE_KEY))
  assert.equal(saved2.lat, 19.2)
  assert.equal(saved2.lon, 72.8)
  acq.stop()

  // A new session restores it as cached, never as the live position.
  const second = makeEnv({ permission: 'granted' })
  second.setNow(NOW + 2000)
  const revived = new GeoAcquirer(second.env, { timeoutMs: 50, storage })
  revived.start()
  await tick()
  const restored = revived.getSnapshot()
  assert.equal(restored.position, null)
  assert.equal(restored.cached.lat, 19.2)
  assert.equal(restored.liveness, 'cached')
  assert.notEqual(restored.liveness, 'live')
  assert.equal(restored.status, 'unknown')
  assert.equal(locationStatusMessage(restored, NOW + 2000), LOCATION_MESSAGES.staleCache)
  assert.equal(revived.acquire.length >= 0, true)

  // A fresh fix becomes live and replaces the cached value.
  second.setNow(NOW + 3000)
  second.watcher().success(rawAt(second.now(), { lat: 19.3, lon: 72.7, accuracy: 9 }))
  const live = revived.getSnapshot()
  assert.equal(live.liveness, 'live')
  assert.equal(live.position.lat, 19.3)
  assert.equal(live.cached.lat, 19.3)
  assert.equal(JSON.parse(storage.getItem(LOCATION_STORAGE_KEY)).lat, 19.3)
  assert.equal(locationStatusMessage(live, NOW + 3000), LOCATION_MESSAGES.restored)
  assert.equal(locationStatusMessage(live, NOW + 10_000), '')
  revived.stop()
})

test('stale cached fix is marked stale and never used for navigation', async () => {
  const storage = makeStorage({
    [LOCATION_STORAGE_KEY]: JSON.stringify({
      lat: 19.1,
      lon: 72.9,
      accuracy_m: 10,
      timestamp: NOW - 10 * 60_000,
    }),
  })
  const m = makeEnv({ permission: 'granted' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 20, storage })
  acq.start()
  await tick()
  const snap = acq.getSnapshot()
  assert.equal(snap.position, null)
  assert.equal(snap.liveness, 'stale')
  const acquired = await acq.acquire()
  assert.equal(acquired.position, null)
  assert.equal(acquired.liveness, 'stale')

  const geometry = []
  for (let i = 0; i <= 10; i++) geometry.push([19 + i * 0.001, 72.8])
  const route = {
    source: 'live', provider: 'osrm', start: geometry[0], end: geometry[10], geometry,
    duration_min: 5, distance_km: 1.1, segments: [], overall_score: 80, overall_risk: 'SAFE',
    overall_color: '#22c55e', hazards: [], traffic_source: 'none', computed_at: new Date().toISOString(),
  }
  const decision = evaluateDriveStart({ acquired, route, cumulative: cumulativeM(geometry), now: NOW })
  assert.equal(decision.action, 'no-fix')
  assert.match(decision.message, /too old/i)
  acq.stop()
})

test('successive fixes update consumers and the newest fix is used for routing', async () => {
  const storage = makeStorage()
  const m = makeEnv({ permission: 'granted' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 50, storage })
  acq.start()
  await tick()
  const seen = []
  const off = acq.subscribe((snap) => { if (snap.position) seen.push(snap.position.lat) })
  m.watcher().success(rawAt(m.now(), { lat: 19.01, lon: 72.87 }))
  m.setNow(NOW + 1000)
  m.watcher().success(rawAt(m.now(), { lat: 19.02, lon: 72.86 }))
  assert.deepEqual(seen.slice(-2), [19.01, 19.02])
  off()

  const acquired = await acq.acquire()
  assert.equal(acquired.position.lat, 19.02)
  assert.equal(acquired.position.lon, 72.86)
  const query = buildRouteQuery([acquired.position.lat, acquired.position.lon], [18.52, 73.85])
  assert.equal(query, 'start_lat=19.02&start_lon=72.86&end_lat=18.52&end_lon=73.85')

  // Active navigation uses each new fix without recalculating anything else.
  const geometry = []
  for (let i = 0; i <= 20; i++) geometry.push([19 + i * 0.001, 72.86])
  const route = {
    source: 'live', provider: 'osrm', start: geometry[0], end: geometry[20], geometry,
    duration_min: 5, distance_km: 2.2, segments: [], overall_score: 80, overall_risk: 'SAFE',
    overall_color: '#22c55e', hazards: [], traffic_source: 'none', computed_at: new Date().toISOString(),
  }
  const cumulative = cumulativeM(geometry)
  const path = buildRouteLine(route, cumulative)
  const first = advance(route, path, { lat: 19.002, lon: 72.86, timestamp: NOW }, null)
  const second = advance(route, path, { lat: 19.009, lon: 72.86, timestamp: NOW + 1000 }, first.track)
  assert.ok(second.progress.along_m > first.progress.along_m)
  acq.stop()
})

test('one watcher survives consumers, recovers on foreground and reflects revocation', async () => {
  const storage = makeStorage()
  const m = makeEnv({ permission: 'prompt' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 50, storage })
  acq.start()
  await tick()
  assert.equal(m.calls.watch, 0, 'no prompt before the driver asks')

  const a = acq.subscribe(() => {})
  const b = acq.subscribe(() => {})
  const first = acq.acquire()
  await tick()
  assert.equal(m.calls.watch, 1)
  m.watcher().success(rawAt(m.now()))
  assert.equal((await first).status, 'available')
  a()
  b()
  // Consumer unsubscription does not stop the owner's watcher.
  assert.equal(acq.getSnapshot().tracking, true)
  assert.equal(m.calls.cleared.length, 0)

  // Returning to the foreground refreshes an ageing fix, still one watcher.
  m.setNow(NOW + 60_000)
  m.onOnce((success) => success(rawAt(m.now())))
  acq.handleForeground()
  await tick()
  assert.equal(m.calls.watch, 1)
  assert.equal(m.calls.current, 1)
  assert.equal(acq.getSnapshot().liveness, 'live')

  // Revocation is reflected and stops the watcher.
  m.setPermission('denied')
  acq.handleForeground()
  await tick()
  assert.equal(acq.getSnapshot().status, 'denied')
  assert.equal(acq.getSnapshot().permission, 'denied')
  assert.equal(acq.getSnapshot().position, null)
  assert.equal(m.calls.cleared.length, 1)

  // Allowing location again restores live tracking without a reload.
  m.setPermission('granted')
  m.setNow(NOW + 61_000)
  acq.handleForeground()
  await tick()
  assert.equal(m.calls.watch, 2)
  m.watcher().success(rawAt(m.now()))
  const recovered = acq.getSnapshot()
  assert.equal(recovered.liveness, 'live')
  assert.equal(recovered.status, 'available')
  assert.ok(recovered.recoveredAt)
  assert.equal(locationStatusMessage(recovered, m.now()), LOCATION_MESSAGES.restored)
  acq.stop()
  assert.equal(acq.getSnapshot().tracking, false)
})

test('temporary GPS failures keep the watcher alive and retain the last fix as cached', async () => {
  const storage = makeStorage()
  const m = makeEnv({ permission: 'granted' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 30, storage })
  acq.start()
  await tick()
  m.watcher().success(rawAt(m.now(), { lat: 19.07, lon: 72.87 }))

  m.watcher().error({ code: 3, message: 'timeout' })
  assert.equal(acq.getSnapshot().position.lat, 19.07)
  assert.equal(m.calls.cleared.length, 0, 'timeout must not clear the watcher')
  m.watcher().error({ code: 2, message: 'unavailable' })
  assert.equal(acq.getSnapshot().position.lat, 19.07)
  assert.equal(m.calls.cleared.length, 0, 'unavailable must not clear the watcher')
  assert.ok(acq.getSnapshot().lastError)

  // When the retained fix becomes old, it stays usable only as cached/stale.
  m.setNow(NOW + 10 * 60_000)
  const acquired = await acq.acquire()
  assert.equal(acquired.position, null, 'an expired fix is not presented as live')
  assert.equal(m.calls.watch, 1, 'still one watcher')

  // A new fix restores live tracking automatically.
  m.setNow(NOW + 10 * 60_000 + 1000)
  m.watcher().success(rawAt(m.now(), { lat: 19.08, lon: 72.88 }))
  assert.equal(acq.getSnapshot().status, 'available')
  assert.equal(acq.getSnapshot().liveness, 'live')
  assert.ok(acq.getSnapshot().recoveredAt)
  acq.stop()
})

test('a poor or invalid reading never overwrites a good live fix', async () => {
  const storage = makeStorage()
  const m = makeEnv({ permission: 'granted' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 30, storage })
  acq.start()
  await tick()
  m.watcher().success(rawAt(m.now(), { lat: 19.07, lon: 72.87, accuracy: 8 }))
  m.setNow(NOW + 1000)
  m.watcher().success(rawAt(m.now(), { lat: 999, lon: 72.87 }))
  assert.equal(acq.getSnapshot().position.lat, 19.07)
  assert.match(acq.getSnapshot().lastError, /invalid location/)
  m.watcher().success(rawAt(m.now(), { lat: 19.5, lon: 72.5, accuracy: 900 }))
  assert.equal(acq.getSnapshot().position.lat, 19.07)
  assert.match(acq.getSnapshot().lastError, /accuracy is too low/)
  acq.stop()
})

test('without the Permissions API the geolocation request decides and explicit retry recovers', async () => {
  const storage = makeStorage({
    [LOCATION_STORAGE_KEY]: JSON.stringify({ lat: 19.07, lon: 72.87, accuracy_m: 12, timestamp: NOW - 1000 }),
  })
  const m = makeEnv({ permission: 'unknown', withPermissions: false })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 25, storage })
  acq.start()
  await tick()
  // A saved fix shows previous use, so the watcher can start without a prompt.
  assert.equal(m.calls.watch, 1)
  m.watcher().error({ code: 1 })
  assert.equal(acq.getSnapshot().status, 'denied')
  assert.equal(acq.getSnapshot().permission, 'denied')

  // One explicit retry re-tests geolocation; denial does not trigger an auto loop.
  const retried = acq.acquire()
  await tick()
  assert.equal(m.calls.watch, 2)
  m.watcher().error({ code: 1 })
  assert.equal((await retried).status, 'denied')
  assert.equal(m.calls.watch, 2)
})

test('fresh permission prompt does not start a watcher on load but acquire does', async () => {
  const m = makeEnv({ permission: 'prompt' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 25, storage: makeStorage() })
  acq.start()
  await tick()
  assert.equal(m.calls.watch, 0)
  const pending = acq.acquire()
  await tick()
  assert.equal(m.calls.watch, 1)
  m.watcher().success(rawAt(m.now()))
  assert.equal((await pending).status, 'available')
  acq.stop()
})

test('dashboard status messages always name cached and blocked states plainly', () => {
  assert.equal(
    locationStatusMessage({ liveness: 'cached', loading: false, error: null, status: 'unknown', permission: 'granted' }),
    LOCATION_MESSAGES.staleCache,
  )
  assert.equal(
    locationStatusMessage({ liveness: 'unavailable', loading: true, error: null, status: 'unknown', permission: 'prompt' }),
    LOCATION_MESSAGES.getting,
  )
  assert.equal(
    locationStatusMessage({ liveness: 'unavailable', loading: false, error: null, status: 'denied', permission: 'denied' }),
    LOCATION_MESSAGES.blocked,
  )
  assert.equal(
    locationStatusMessage({ liveness: 'unavailable', loading: false, error: null, status: 'timeout', permission: 'granted' }),
    LOCATION_MESSAGES.unavailable,
  )
  // The stale threshold is driven by the shared limits, never a local copy.
  assert.equal(assessFix({ lat: 19, lon: 72, accuracy_m: 10, timestamp: NOW - GEO_LIMITS.freshMs }, NOW).fresh, true)
  assert.equal(assessFix({ lat: 19, lon: 72, accuracy_m: 10, timestamp: NOW - GEO_LIMITS.freshMs - 1 }, NOW).fresh, false)
})

test('locate() falls back to the last known place, however old, and says it is not live', async () => {
  const storage = makeStorage({ [LOCATION_STORAGE_KEY]: JSON.stringify({ lat: 19.07, lon: 72.87, accuracy_m: 15, timestamp: NOW - 3 * 3_600_000 }) })
  const m = makeEnv()
  const acq = new GeoAcquirer(m.env, { timeoutMs: 200, storage })
  acq.start()
  const result = await acq.locate(10)
  assert.deepEqual([result.position.lat, result.position.lon], [19.07, 72.87])
  assert.equal(result.lastKnown, true)
  assert.equal(acq.getSnapshot().position, null, 'still not shown as live')
  const route = { geometry: [[19.07, 72.87], [19.08, 72.87]], segments: [] }
  const decision = evaluateDriveStart({ acquired: result, route, cumulative: cumulativeM(route.geometry), now: NOW })
  assert.equal(decision.action, 'confirm-approximate')
  m.watcher().success(rawAt(NOW, { lat: 19.2 }))
  const live = await acq.locate(10)
  assert.equal(live.position.lat, 19.2)
  assert.ok(!live.lastKnown)
  acq.stop()
})

test('a rough reading is better than an old one, and nothing is made up without either', async () => {
  const storage = makeStorage({ [LOCATION_STORAGE_KEY]: JSON.stringify({ lat: 18.5, lon: 73.8, accuracy_m: 15, timestamp: NOW - 86_400_000 }) })
  const m = makeEnv()
  const acq = new GeoAcquirer(m.env, { timeoutMs: 40, storage })
  acq.start()
  await tick()
  m.watcher().success(rawAt(NOW, { accuracy: 1800 }))
  const result = await acq.locate(5)
  assert.equal(result.position.lat, 19.07)
  assert.equal(result.lastKnown, true)
  assert.equal(result.position.heading, null)
  m.watcher().success(rawAt(NOW, { lat: 1, accuracy: 60_000 }))
  assert.equal(bestKnown(acq.getSnapshot(), NOW).lat, 19.07, 'a reading that only says which country is ignored')
  acq.stop()

  const none = new GeoAcquirer(makeEnv().env, { timeoutMs: 20, storage: makeStorage() })
  assert.equal((await none.locate(5)).position, null)
  none.stop()
})
