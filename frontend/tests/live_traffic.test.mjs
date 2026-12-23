import test from 'node:test'
import assert from 'node:assert/strict'
import { addReadings, overallLevel, readingFor, routeMinutes } from '../src/lib/traffic.ts'

const route = (minutes) => ({ duration_min: minutes, geometry: [[19, 72], [19.1, 72]] })
const piece = (level, distance_km) => ({ level, distance_km, geometry: [] })
const answer = (...routes) => ({ source: 'google', checked_at: '2026-12-23T03:00:00Z', routes })

test('a live time replaces the estimate only for the road it belongs to', () => {
  const [a, b] = [route(55), route(58)]
  const readings = addReadings(new Map(), [a, b], answer({ duration_min: 28, usual_min: [29, 52], pieces: [] }, null))
  assert.equal(routeMinutes(a, readings), 28)
  assert.equal(routeMinutes({ ...a }, readings), 28)
  assert.equal(routeMinutes(b, readings), 58)
  assert.equal(readingFor(readings, b), null)
  assert.equal(readingFor(readings, null), null)
})

test('a later miss keeps the last reading with its own time', () => {
  const a = route(55)
  const first = addReadings(new Map(), [a], answer({ duration_min: 28, pieces: [] }))
  const second = addReadings(first, [a], answer(null))
  assert.equal(readingFor(second, a).checkedAt, Date.parse('2026-12-23T03:00:00Z'))
})

test('overall traffic needs a real share of the route', () => {
  const level = (...pieces) => overallLevel({ pieces })
  assert.equal(level(piece('light', 9.5), piece('heavy', 0.5)), 'light')
  assert.equal(level(piece('light', 7), piece('moderate', 2), piece('heavy', 1)), 'moderate')
  assert.equal(level(piece('light', 7), piece('heavy', 3)), 'heavy')
  assert.equal(level(), null)
})
