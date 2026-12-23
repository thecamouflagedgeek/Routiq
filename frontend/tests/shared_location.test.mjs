import test from 'node:test'
import assert from 'node:assert/strict'

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

const store = new Map()
globalThis.window = globalThis
Object.defineProperty(globalThis, 'isSecureContext', { configurable: true, value: true })
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  },
})

let watcher = null
let watchCalls = 0
const cleared = []
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    geolocation: {
      watchPosition(success, _error) {
        watchCalls += 1
        watcher = success
        return 50 + watchCalls
      },
      clearWatch(id) { cleared.push(id) },
      getCurrentPosition() {},
    },
    permissions: {
      query: async () => ({ state: 'granted' }),
    },
  },
})

const { retainSharedLocation, sharedGeoAcquirer, resetSharedLocation } = await import('../src/services/location/sharedLocation.ts')

test('two consumers share one watcher and it stops only when the last owner releases', async () => {
  resetSharedLocation()
  store.clear()
  watchCalls = 0
  cleared.length = 0
  const releaseA = retainSharedLocation()
  const releaseB = retainSharedLocation()
  await tick()
  assert.equal(watchCalls, 1)
  const service = sharedGeoAcquirer()
  const seenA = []
  const seenB = []
  const offA = service.subscribe((snap) => { if (snap.position) seenA.push(snap.position.lat) })
  const offB = service.subscribe((snap) => { if (snap.position) seenB.push(snap.position.lat) })
  watcher({ coords: { latitude: 19.07, longitude: 72.87, accuracy: 10 }, timestamp: Date.now() })
  watcher({ coords: { latitude: 19.08, longitude: 72.86, accuracy: 8 }, timestamp: Date.now() })
  assert.equal(watchCalls, 1, 'fixes must not create extra watchers')
  assert.deepEqual(seenA, [19.07, 19.08])
  assert.deepEqual(seenB, [19.07, 19.08])
  assert.equal(service.getSnapshot().liveness, 'live')

  // Mounting this screen unmounts another: the watcher is untouched.
  offA()
  releaseA()
  await tick()
  assert.equal(cleared.length, 0)
  assert.equal(service.getSnapshot().tracking, true)

  releaseB()
  assert.deepEqual(cleared, [51])
  assert.equal(service.getSnapshot().tracking, false)
  offB()
  resetSharedLocation()
})
