import test from 'node:test'
import assert from 'node:assert/strict'
import { cumulativeM } from '../src/lib/geo.ts'
import {
  advance, buildRouteLine, duePrompt, formatTurnDistance, hasArrived, headingAlong, pointAlong,
} from '../src/lib/navigation.ts'

// North for about 1.1 km, then east for about 1 km.
const geometry = []
for (let i = 0; i <= 10; i++) geometry.push([19 + i * 0.001, 72.8])
for (let i = 1; i <= 10; i++) geometry.push([19.01, 72.8 + i * 0.001])
const step = (maneuver, index, duration_s, name = '') =>
  ({ maneuver, index, duration_s, name, distance_m: 0, instruction: `${maneuver} onto ${name}.` })
const route = {
  geometry, duration_min: 5, segments: [
    { id: 1, distance_km: 1.1 }, { id: 2, distance_km: 1.05 },
  ],
  steps: [step('depart', 0, 120), step('right', 10, 180, 'East Road'), step('arrive', 20, 0)],
}
const path = buildRouteLine(route, cumulativeM(geometry))
const fix = (lat, lon, extra = {}) => ({ lat, lon, timestamp: 0, speed: 10, ...extra })

test('distance to the turn shrinks with the real position, then the next one appears', () => {
  const a = advance(route, path, fix(19.002, 72.8), null)
  const b = advance(route, path, fix(19.008, 72.8), a.track)
  assert.equal(a.progress.next.name, 'East Road')
  assert.equal(a.progress.then.maneuver, 'arrive')
  assert.ok(a.progress.next_m > 880 && a.progress.next_m < 900)
  assert.ok(b.progress.next_m > 215 && b.progress.next_m < 230)
  const c = advance(route, path, fix(19.01, 72.803), b.track)
  assert.equal(c.progress.next.maneuver, 'arrive')
  assert.equal(c.progress.segment.id, 2)
})

test('remaining time uses the time of each stretch, not just distance', () => {
  const start = advance(route, path, fix(19, 72.8), null).progress
  assert.ok(Math.abs(start.remaining_s - 300) < 1)
  const half = advance(route, path, fix(19.005, 72.8), null).progress
  assert.ok(Math.abs(half.remaining_s - 240) < 2)
})

test('the vehicle faces along the road and keeps its heading when still', () => {
  assert.ok(headingAlong(path, 500) < 1 || headingAlong(path, 500) > 359)
  const east = advance(route, path, fix(19.01, 72.805), null)
  assert.ok(Math.abs(east.progress.heading - 90) < 1)
  const still = advance(route, path, { ...fix(19.0103, 72.805), speed: 0, heading: 200 }, east.track)
  assert.equal(still.progress.heading, east.progress.heading)
})

test('readings off the road are drawn where they are, not on the route', () => {
  const on = advance(route, path, fix(19.005, 72.8001), null)
  assert.ok(on.progress.snapped)
  assert.equal(on.progress.position[1], 72.8)
  const off = advance(route, path, fix(19.005, 72.803, { heading: 45 }), on.track)
  assert.ok(!off.progress.snapped && off.off_m > 290)
  assert.deepEqual(off.progress.position, [19.005, 72.803])
  assert.equal(off.progress.heading, 45)
})

test('small backward wobble does not move the vehicle back', () => {
  const a = advance(route, path, fix(19.005, 72.8), null)
  const b = advance(route, path, fix(19.0049, 72.8), a.track)
  assert.equal(b.progress.along_m, a.progress.along_m)
})

test('arrival needs the end of the route', () => {
  assert.ok(!hasArrived(advance(route, path, fix(19.01, 72.808), null).progress))
  assert.ok(hasArrived(advance(route, path, fix(19.01, 72.8099), null).progress))
})

test('each prompt is spoken once and routes without turns stay silent', () => {
  const said = new Set()
  const far = advance(route, path, fix(19.007, 72.8), null).progress
  const first = duePrompt(far, said, 10)
  assert.match(first.text, /^In 350 metres, right onto East Road\.$/)
  said.add(first.key)
  assert.equal(duePrompt(far, said, 10), null)
  const near = duePrompt(advance(route, path, fix(19.0097, 72.8), null).progress, said, 10)
  assert.ok(near.urgent)
  const plain = { ...route, steps: [] }
  const bare = buildRouteLine(plain, path.cumulative)
  const progress = advance(plain, bare, fix(19.005, 72.8), null).progress
  assert.equal(progress.next, null)
  assert.equal(duePrompt(progress, new Set(), 10), null)
  assert.ok(progress.remaining_s > 215 && progress.remaining_s < 230)
})

test('helpers', () => {
  assert.deepEqual(pointAlong(path, 0), [19, 72.8])
  assert.equal(formatTurnDistance(172), '170 m')
  assert.equal(formatTurnDistance(1240), '1.2 km')
  assert.equal(formatTurnDistance(4), 'Now')
})
