import test from 'node:test'
import assert from 'node:assert/strict'
import {
  GEO_LIMITS,
  GeoAcquirer,
  assessFix,
  geoFailureMessage,
  geoStatusFromErrorCode,
  normalizePosition,
  validCoordinates,
} from '../src/lib/geolocation.ts'

const NOW = 1_700_000_000_000
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function rawAt(now, { lat = 19.07, lon = 72.87, accuracy = 12, ageMs = 500, timestamp } = {}) {
  return {
    coords: { latitude: lat, longitude: lon, accuracy, speed: 3, heading: 90 },
    timestamp: timestamp ?? now - ageMs,
  }
}

function makeEnv({ permission = 'granted', supported = true, secure = true, withWatch = true } = {}) {
  let now = NOW
  let watcher
  let onceBehaviour = null
  let currentPermission = permission
  const calls = { watch: 0, cleared: [], watchOptions: [], currentOptions: [], current: 0 }
  const env = {
    supported,
    secure,
    now: () => now,
    queryPermission: async () => currentPermission,
  }
  if (withWatch) {
    env.watchPosition = (success, error, options) => {
      calls.watch++
      calls.watchOptions.push(options)
      watcher = { success, error }
      return 7
    }
    env.clearWatch = (id) => calls.cleared.push(id)
  }
  env.getCurrentPosition = (success, error, options) => {
    calls.current++
    calls.currentOptions.push(options)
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

test('coordinates, timestamps and freshness are validated', () => {
  assert.equal(validCoordinates(19.07, 72.87), true)
  assert.equal(validCoordinates(999, 72.87), false)
  assert.equal(validCoordinates(19.07, Number.NaN), false)
  assert.equal(normalizePosition(rawAt(NOW), NOW)?.lat, 19.07)
  assert.equal(normalizePosition(rawAt(NOW, { lat: 999 }), NOW), null)
  assert.equal(normalizePosition(rawAt(NOW, { lon: Number.NaN }), NOW), null)
  assert.equal(normalizePosition({ coords: { latitude: 19, longitude: 72 }, timestamp: undefined }, NOW), null)
  assert.equal(normalizePosition({ lat: 19, lon: 72, timestamp: NOW + 10 * 60_000 }, NOW), null)

  const fresh = assessFix({ lat: 19, lon: 72, accuracy_m: 10, timestamp: NOW - 1000 }, NOW)
  assert.equal(fresh.usable, true)
  assert.equal(fresh.quality, 'fresh')
  assert.equal(fresh.approximate, false)
  assert.equal(fresh.ageMs, 1000)

  const lowAccuracy = assessFix({ lat: 19, lon: 72, accuracy_m: 180, timestamp: NOW - 1000 }, NOW)
  assert.equal(lowAccuracy.usable, true)
  assert.equal(lowAccuracy.approximate, true)
  assert.equal(lowAccuracy.quality, 'approximate')

  const recent = assessFix({ lat: 19, lon: 72, accuracy_m: 20, timestamp: NOW - 60_000 }, NOW)
  assert.equal(recent.usable, true)
  assert.equal(recent.approximate, true)

  const stale = assessFix({ lat: 19, lon: 72, accuracy_m: 20, timestamp: NOW - 10 * 60_000 }, NOW)
  assert.equal(stale.usable, false)
  assert.equal(stale.quality, 'stale')
  assert.equal(stale.reason, 'stale')

  const tooCoarse = assessFix({ lat: 19, lon: 72, accuracy_m: 900, timestamp: NOW }, NOW)
  assert.equal(tooCoarse.usable, false)
  assert.equal(tooCoarse.reason, 'low-accuracy')
  assert.equal(tooCoarse.quality, 'approximate')

  assert.equal(geoStatusFromErrorCode(1), 'denied')
  assert.equal(geoStatusFromErrorCode(2), 'unavailable')
  assert.equal(geoStatusFromErrorCode(3), 'timeout')
  assert.match(geoFailureMessage('denied'), /blocked/)
  assert.match(geoFailureMessage('timeout', { pending: true }), /still open/)
  assert.match(geoFailureMessage('timeout', { stale: true }), /too old/)
  assert.equal(GEO_LIMITS.maxAccuracyM, 500)
})

test('fresh watcher fix is acquired without a competing GPS request', async () => {
  const m = makeEnv({ permission: 'granted' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 50 })
  acq.start()
  await tick()
  assert.equal(m.calls.watch, 1)
  assert.deepEqual(m.calls.watchOptions[0], { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 })
  m.watcher().success(rawAt(m.now()))
  const result = await acq.acquire()
  assert.equal(result.status, 'available')
  assert.equal(result.source, 'watcher')
  assert.equal(result.approximate, false)
  assert.equal(result.error, null)
  assert.equal(result.position.lat, 19.07)
  assert.equal(result.position.lon, 72.87)
  assert.equal(result.position.timestamp, m.now() - 500)
  assert.equal(m.calls.current, 0)
  assert.equal(m.calls.watch, 1)
  acq.stop()
  assert.deepEqual(m.calls.cleared, [7])
})

test('no permission prompt on load; concurrent requests share one watcher and fix', async () => {
  const m = makeEnv({ permission: 'prompt' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 50 })
  acq.start()
  await tick()
  assert.equal(m.calls.watch, 0)

  const first = acq.acquire()
  const second = acq.acquire()
  assert.equal(first, second)
  await tick()
  assert.equal(m.calls.watch, 1)
  m.watcher().success(rawAt(m.now()))
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.position.lat, 19.07)
  assert.equal(b.position.lat, 19.07)

  const reused = await acq.acquire()
  assert.equal(reused.position.lat, 19.07)
  assert.equal(m.calls.current, 0)
  assert.equal(m.calls.watch, 1)
  acq.stop()
})

test('permission denied is reported without prompting or waiting', async () => {
  const m = makeEnv({ permission: 'denied' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 30 })
  acq.start()
  await tick()
  assert.equal(m.calls.watch, 0)
  const result = await acq.acquire()
  assert.equal(result.position, null)
  assert.equal(result.status, 'denied')
  assert.equal(result.permission, 'denied')
  assert.match(result.error, /blocked/)
  assert.equal(m.calls.current, 0)
})

test('watcher permission denial resolves a pending acquisition', async () => {
  const m = makeEnv({ permission: 'prompt' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 100 })
  acq.start()
  await tick()
  const pending = acq.acquire()
  await tick()
  m.watcher().error({ code: 1, message: 'denied' })
  const result = await pending
  assert.equal(result.position, null)
  assert.equal(result.status, 'denied')
  assert.equal(result.errorCode, 1)
  assert.match(result.error, /blocked/)
})

test('a permission prompt still pending times out with clear guidance', async () => {
  const m = makeEnv({ permission: 'prompt' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 20 })
  acq.start()
  await tick()
  const result = await acq.acquire()
  assert.equal(result.position, null)
  assert.equal(result.status, 'timeout')
  assert.equal(result.pending, true)
  assert.match(result.error, /still open/)
})

test('geolocation timeout is reported as a timeout', async () => {
  const m = makeEnv({ permission: 'granted' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 20 })
  acq.start()
  await tick()
  const result = await acq.acquire()
  assert.equal(result.position, null)
  assert.equal(result.status, 'timeout')
  assert.equal(result.pending, false)
  assert.match(result.error, /did not answer in time/)
})

test('position unavailable resolves immediately with the error code', async () => {
  const m = makeEnv({ permission: 'prompt' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 100 })
  acq.start()
  await tick()
  const pending = acq.acquire()
  await tick()
  m.watcher().error({ code: 2 })
  const result = await pending
  assert.equal(result.position, null)
  assert.equal(result.status, 'unavailable')
  assert.equal(result.errorCode, 2)
  assert.match(result.error, /not available/)
})

test('invalid coordinates from the device are rejected', async () => {
  const m = makeEnv({ permission: 'granted' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 100 })
  acq.start()
  await tick()
  const pending = acq.acquire()
  await tick()
  m.watcher().success(rawAt(m.now(), { lat: 999 }))
  const result = await pending
  assert.equal(result.position, null)
  assert.equal(result.status, 'unavailable')
  assert.match(result.error, /invalid location/)
  assert.equal(acq.getSnapshot().position, null)
})

test('stale location is not reported as current', async () => {
  const m = makeEnv({ permission: 'granted' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 20 })
  acq.start()
  await tick()
  m.watcher().success(rawAt(m.now(), { ageMs: 10 * 60_000 }))
  const result = await acq.acquire()
  assert.equal(result.position, null)
  assert.equal(result.status, 'timeout')
  assert.match(result.error, /too old/)
  assert.equal(acq.getSnapshot().status, 'timeout')
})

test('low-accuracy location is rejected; usable approximation is flagged', async () => {
  const coarse = makeEnv({ permission: 'granted' })
  const acqCoarse = new GeoAcquirer(coarse.env, { timeoutMs: 25 })
  acqCoarse.start()
  await tick()
  coarse.watcher().success(rawAt(coarse.now(), { accuracy: 800 }))
  assert.match(acqCoarse.getSnapshot().error, /accuracy is too low/)
  const failed = await acqCoarse.acquire()
  assert.equal(failed.position, null)
  assert.equal(failed.status, 'unavailable')
  assert.match(failed.error, /accuracy is too low/)

  const approximate = makeEnv({ permission: 'granted' })
  const acqApprox = new GeoAcquirer(approximate.env, { timeoutMs: 25 })
  acqApprox.start()
  await tick()
  approximate.watcher().success(rawAt(approximate.now(), { accuracy: 180 }))
  const result = await acqApprox.acquire()
  assert.equal(result.status, 'available')
  assert.equal(result.approximate, true)
  assert.equal(result.quality, 'approximate')
})

test('a recent valid fix is returned as approximate, not as fresh', async () => {
  const m = makeEnv({ permission: 'granted' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 25 })
  acq.start()
  await tick()
  m.watcher().success(rawAt(NOW, { timestamp: NOW, ageMs: 0 }))
  m.setNow(NOW + 60_000)
  const result = await acq.acquire()
  assert.equal(result.status, 'available')
  assert.equal(result.approximate, true)
  assert.equal(result.ageMs, 60_000)
  assert.equal(result.position.lat, 19.07)
})

test('unsupported API and insecure context are reported clearly', async () => {
  const noGeo = makeEnv({ supported: false, withWatch: false })
  const acq1 = new GeoAcquirer(noGeo.env, { timeoutMs: 10 })
  acq1.start()
  await tick()
  assert.equal(acq1.getSnapshot().status, 'unsupported')
  const r1 = await acq1.acquire()
  assert.equal(r1.position, null)
  assert.equal(r1.status, 'unsupported')
  assert.equal(r1.permission, 'unsupported')
  assert.match(r1.error, /secure|not available/)

  const insecure = makeEnv({ secure: false })
  const acq2 = new GeoAcquirer(insecure.env, { timeoutMs: 10 })
  acq2.start()
  await tick()
  const r2 = await acq2.acquire()
  assert.equal(r2.status, 'unsupported')
  assert.equal(insecure.calls.watch, 0)
})

test('one-shot fallback asks for a fresh fix (maximumAge 0) when no watcher exists', async () => {
  const m = makeEnv({ permission: 'granted', withWatch: false })
  m.onOnce((success) => success(rawAt(m.now())))
  const acq = new GeoAcquirer(m.env, { timeoutMs: 50 })
  acq.start()
  await tick()
  const result = await acq.acquire()
  assert.equal(m.calls.current, 1)
  assert.equal(m.calls.currentOptions[0].maximumAge, 0)
  assert.equal(m.calls.currentOptions[0].enableHighAccuracy, true)
  assert.equal(result.status, 'available')
  assert.equal(result.source, 'request')
  assert.equal(result.position.lat, 19.07)
})

test('retry re-checks permission after location is allowed in browser settings', async () => {
  const m = makeEnv({ permission: 'denied' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 50 })
  acq.start()
  await tick()
  const denied = await acq.acquire()
  assert.equal(denied.status, 'denied')
  assert.equal(m.calls.watch, 0)

  m.setPermission('granted')
  const pending = acq.acquire()
  await tick()
  assert.equal(m.calls.watch, 1)
  m.watcher().success(rawAt(m.now()))
  const result = await pending
  assert.equal(result.status, 'available')
  assert.equal(result.position.lat, 19.07)
  acq.stop()
})

test('retry after a GPS failure succeeds when a new fix arrives', async () => {
  const m = makeEnv({ permission: 'granted' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 15 })
  acq.start()
  await tick()
  const first = await acq.acquire()
  assert.equal(first.position, null)
  m.watcher().success(rawAt(m.now()))
  m.setNow(m.now() + 1000)
  const second = await acq.acquire()
  assert.equal(second.status, 'available')
  assert.equal(second.position.lat, 19.07)
})

test('blocked while asked, then allowed: trying again starts a new watcher', async () => {
  const m = makeEnv({ permission: 'prompt' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 50 })
  acq.start()
  await tick()
  const first = acq.acquire()
  await tick()
  m.watcher().error({ code: 1, message: 'denied' })
  assert.equal((await first).status, 'denied')
  assert.deepEqual(m.calls.cleared, [7])

  m.setPermission('granted')
  const second = acq.acquire()
  await tick()
  assert.equal(m.calls.watch, 2)
  m.watcher().success(rawAt(m.now()))
  assert.equal((await second).status, 'available')
})

test('standing still: an ageing fix is refreshed without waiting for movement', async () => {
  const m = makeEnv({ permission: 'granted' })
  const acq = new GeoAcquirer(m.env, { timeoutMs: 1000 })
  acq.start()
  await tick()
  m.watcher().success(rawAt(m.now()))
  for (const later of [35_000, 300_000]) {
    m.setNow(NOW + later)
    m.onOnce((success) => success(rawAt(m.now())))
    const result = await acq.acquire()
    assert.equal(result.status, 'available')
    assert.equal(result.approximate, false)
    assert.equal(result.ageMs, 500)
  }
  assert.equal(m.calls.current, 2)
  assert.equal(m.calls.watch, 1)
})
