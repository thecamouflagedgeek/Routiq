import assert from 'node:assert/strict'
import test from 'node:test'
import { dangerWarning, riskyRoad, worthSaying } from '../src/lib/dangerTalk.ts'

const spot = (along_m, extra = {}) => ({ id: String(along_m), type: 'dangerous_intersection', severity: 'medium', source: 'dataset', description: '', lat: 0, lon: 0, along_m, ...extra })

test('an accident-prone spot is announced with what to do', () => {
  const { text, until } = dangerWarning(spot(1000), [spot(1000), spot(5000)], 700, false)
  assert.equal(text, 'Careful, accident-prone area in 300 metres. Slow down and watch for people crossing.')
  assert.equal(until, 1000)
})
test('spots close together are one warning', () => {
  const all = [spot(1000), spot(1200), spot(1300, { severity: 'low' }), spot(1450), spot(3000)]
  const { text, until } = dangerWarning(all[0], all, 700, false)
  assert.match(text, /There are 2 more right after it\.$/)
  assert.equal(until, 1450)
})
test('a report from drivers is not stated as a fact', () => {
  const pothole = spot(500, { source: 'user', type: 'pothole' })
  assert.match(dangerWarning(pothole, [pothole], 200, false).text, /^Careful, drivers reported pothole in/)
  assert.match(dangerWarning(pothole, [pothole], 200, true).text, /गड्ढा.*रिपोर्ट/)
})
test('it warns in Hindi, and minor records stay quiet', () => {
  assert.match(dangerWarning(spot(1000), [], 700, true).text, /^सावधान। 300 मीटर आगे दुर्घटना वाला इलाका है। धीरे/)
  assert.match(riskyRoad('SV Road', false), /this part of SV Road is high risk/)
  assert.equal(worthSaying(spot(1, { severity: 'low' })), false)
})
test('it says whether other drivers agree', () => {
  const say = extra => dangerWarning(spot(500, { source: 'user', type: 'pothole', ...extra }), [], 200, false).text
  assert.match(say({ status: 'corroborated', confirmations: 2 }), /2 other drivers confirmed it\. Slow/)
  assert.match(say({ status: 'disputed', disputes: 1 }), /Some drivers disagree\./)
  assert.match(say({ status: 'unverified' }), /not confirmed yet\./)
  assert.doesNotMatch(dangerWarning(spot(500), [], 200, false).text, /confirmed/)
})
test('a slowly filled report is still accepted, without claiming fresh GPS', async () => {
  const { reportLocation } = await import('../src/lib/geolocation.ts')
  const at = { lat: 19, lon: 72, accuracy_m: 10, location_timestamp: 1_000_000 }
  assert.deepEqual(reportLocation(at, 1_010_000), at)
  assert.deepEqual(reportLocation(at, 1_060_000), { lat: 19, lon: 72 })
  assert.deepEqual(reportLocation({ ...at, accuracy_m: 400 }, 1_010_000), { lat: 19, lon: 72 })
})
