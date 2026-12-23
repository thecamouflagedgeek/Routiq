import test from 'node:test'
import assert from 'node:assert/strict'
import { hazardsAnswer, isEcho, localCommand, timeAnswer } from '../src/lib/assistCommands.ts'
import { readGps } from '../src/lib/exif.ts'
import { findAt, matches, parseTags, thinTrack } from '../src/lib/memories.ts'
import { nearbyPlace, nextStay } from '../src/lib/visits.ts'
import { afterWakePhrase, withoutName } from '../src/lib/wakePhrase.ts'
import { languageAnswer, languageRequest } from '../src/lib/talkLanguage.ts'
import { closest } from '../src/lib/soundsLike.ts'
import { groupWarnings, warningDetail, warningKind, warningLabel } from '../src/lib/warnings.ts'

const MIN = 60000
const at = (minute, lat = 19.1, extra = {}) => ({ lat, lon: 72.85, accuracy: 15, speed: 0, timestamp: 1e12 + minute * MIN, ...extra })
const run = readings => readings.reduce((s, r) => {
  const step = nextStay(s.stay, r)
  return { stay: step.stay, visits: s.visits + (step.visited ? 1 : 0) }
}, { stay: null, visits: 0 }).visits

test('a long stop is one visit, however long it lasts', () => {
  assert.equal(run([0, 2, 4, 6, 8, 10, 30].slice(0, 6).map(m => at(m))), 1)
  assert.equal(run(Array.from({ length: 60 }, (_, m) => at(m))), 1)
})
test('driving past, a red light, or a vague position is never a visit', () => {
  assert.equal(run([0, 1, 2, 3].map(m => at(m))), 0)
  assert.equal(run(Array.from({ length: 20 }, (_, m) => at(m, 19.1 + m * 0.002, { speed: 9 }))), 0)
  assert.equal(run(Array.from({ length: 20 }, (_, m) => at(m, 19.1 + m * 0.002, { speed: null }))), 0)
  assert.equal(run(Array.from({ length: 20 }, (_, m) => at(m, 19.1, { accuracy: 200 }))), 0)
})
test('time while the app was closed does not count', () => {
  assert.equal(run([0, 1, 2, 60, 61, 62].map(m => at(m))), 0)
  // The same stop after a gap is not a second visit.
  assert.equal(run([...Array.from({ length: 10 }, (_, m) => at(m)), ...Array.from({ length: 10 }, (_, m) => at(40 + m))]), 1)
})
test('nearby places respect distance, cooldown, age, and leave home alone', () => {
  const now = at(0)
  const place = { id: 'a', name: 'Cafe', category: 'cafe', lat: 19.1005, lon: 72.85, savedAt: 0 }
  assert.equal(nearbyPlace([place], now, {})?.id, 'a')
  assert.equal(nearbyPlace([place], now, { a: now.timestamp - 1000 }), null)
  assert.equal(nearbyPlace([{ ...place, category: 'home' }], now, {}), null)
  assert.equal(nearbyPlace([{ ...place, savedAt: now.timestamp - MIN }], now, {}), null)
  assert.equal(nearbyPlace([{ ...place, lat: 19.11 }], now, {}), null)
})

test('the wake phrase is found in the spellings engines use, with the request after it', () => {
  for (const s of ['Hey Routiq', 'hey routique', 'Hey, Rootic', 'hey rutik', 'hey Ritik', 'ok routine', 'so hey routing']) assert.equal(afterWakePhrase(s), '', s)
  assert.equal(afterWakePhrase('Hey Routiq, find petrol nearby'), 'find petrol nearby')
  assert.equal(afterWakePhrase('हे रूटिक'), '')
  for (const s of ['my routine is good', 'the routing is wrong', 'hey there', 'hey what a route', 'they routinely', '']) assert.equal(afterWakePhrase(s), null, s)
})

test('the name is found by its sound, whatever the engine writes', () => {
  for (const s of ['hey retx', 'Hey Retox', 'hey retex.', 'Hey root ick', 'hey route iq', 'hey ro tik', 'heyretox', 'Routiq', 'Retox', 'rootik', 'रूटीक', 'हे रेटॉक्स', 'okay rotic', 'हे Hrithik', 'Hey Ruth Teek', 'Hey Rutteegh', 'Hey rude teak', 'Hey Rupeek', 'Rudike', 'Rudig']) assert.equal(afterWakePhrase(s), '', s)
  assert.equal(afterWakePhrase('retox find petrol nearby'), 'find petrol nearby')
  assert.equal(afterWakePhrase('Hey root ick, hazards ahead'), 'hazards ahead')
  for (const s of ['okay right', 'ok ready go', 'okay ready okay', 'hey look', 'ok let go', 'hey Rita', 'hey Ritika', 'Ritik is here', 'hey route', 'okay route to Powai', 'hey Rohit', 'okay reduce the volume', 'hey Radhika', 'I like retox', 'right okay', 'hello doctor', 'okay read it', 'okay red car', 'retake that', 'okay the ticket', 'hey Rakesh', 'okay turn it off', 'okay hazards ahead'])
    assert.equal(afterWakePhrase(s), null, s)
  assert.equal(withoutName('thank you Retox.'), 'thank you')
  assert.equal(withoutName('find petrol'), 'find petrol')
})
test('misheard commands are read as the closest one', () => {
  const kind = s => localCommand(s)?.kind ?? null
  assert.equal(kind('any hazzards ahead'), 'hazards')
  assert.equal(kind('potholse on my rout'), 'hazards')
  assert.equal(kind('I am feeling tried'), 'tired')
  assert.equal(kind('find a hotel'), null)
  assert.equal(closest('phoenix mal', ['phoenix mall', 'powai']), 'phoenix mall')
  assert.equal(closest('hotel', ['hazards', 'route']), null)
})
test('the language is asked for, answered and changed', () => {
  for (const s of ['English', 'english please', 'Inglish', 'अंग्रेज़ी में', 'angrezi']) assert.equal(languageAnswer(s), 'en-IN', s)
  for (const s of ['Hindi', 'hindhi', 'हिंदी में बात करो', 'हिन्दी']) assert.equal(languageAnswer(s), 'hi-IN', s)
  for (const s of ['English or Hindi', 'find petrol', '']) assert.equal(languageAnswer(s), null, s)
  assert.equal(languageRequest('switch to Hindi'), 'hi-IN')
  assert.equal(languageRequest('अंग्रेजी में बोलो'), 'en-IN')
  assert.equal(languageRequest('change the language'), 'ask')
  assert.equal(languageRequest('converse in Tamil'), 'ta-IN')
  assert.equal(languageRequest('मराठी में बात करो'), 'mr-IN')
  assert.equal(languageRequest('स्विच टू इंग्लिश।'), 'en-IN')
  assert.equal(localCommand('एनी हैज\u093cार्ड्स अहेड?')?.kind, 'hazards')
  for (const s of ['find an English medium school', 'switch to the other route', 'change my destination', 'play Hindi songs please', 'talk about my Hindi exam', 'don’t speak in Hindi']) assert.equal(languageRequest(s), null, s)
})

test('requests are told apart', () => {
  const kind = s => localCommand(s)?.kind ?? null
  for (const s of ['How much time is left?', 'How much time is remaining', 'when will we reach', 'what is my ETA', 'how long until I arrive']) assert.equal(kind(s), 'time', s)
  for (const s of ['Hazards ahead', 'are there any hazards ahead', 'any potholes on my route', 'what’s ahead'.replace('’', "'")]) assert.equal(kind(s), 'hazards', s)
  for (const s of ['Save this place', 'save my location']) assert.equal(kind(s), 'save', s)
  for (const s of ["I'm feeling tired", 'I am sleepy']) assert.equal(kind(s), 'tired', s)
  for (const s of ["that's all", 'never mind', 'thanks bye']) assert.equal(kind(s), 'end', s)
  for (const s of ['Find a nearby petrol pump', 'find somewhere to eat', 'is it raining', 'yes']) assert.equal(kind(s), null, s)
  assert.deepEqual(localCommand('Take me home.'), { kind: 'go', name: 'home' })
  assert.deepEqual(localCommand('navigate to Blue Tokai'), { kind: 'go', name: 'blue tokai' })
})
test('answers hold only what is known', () => {
  const hazards = [{ type: 'pothole', source: 'user', description: '', along_m: 500 }, { type: 'accident', source: 'dataset', description: '', along_m: 2400 }]
  assert.match(hazardsAnswer(hazards, 100, false), /^Pothole in 400 m\. There is 1 more warning/)
  assert.match(hazardsAnswer(hazards, 3000, false), /know of no warnings/)
  assert.match(timeAnswer({ remaining_s: 700, remaining_m: 5400 }, 'Powai', false), /12 min and 5\.4 km left to Powai/)
  assert.match(timeAnswer(null, '', false), /not navigating/)
})
test('its own voice is not taken as an answer', () => {
  assert.equal(isEcho('listening what’s up', 'I’m listening. What’s up?'), true)
  assert.equal(isEcho("I am listening, what's up?", 'I’m listening. What’s up?'), true)
  assert.equal(isEcho('I am hungry', 'I’m listening. What’s up?'), false)
  assert.equal(isEcho('find petrol', 'I’m listening. What’s up?'), false)
  assert.equal(isEcho('yes', 'Change your route to Home? Say yes or no.'), false)
})

test('warnings at one spot share a sign, the worst first', () => {
  const h = (id, severity, lat = 19.1) => ({ id, severity, lat, lon: 72.85, type: 'pothole', source: 'user', description: 'Pothole' })
  const groups = groupWarnings([h('a', 'low'), h('b', 'critical'), h('c', 'high', 19.2)])
  assert.deepEqual(groups.map(g => g.map(x => x.id)), [['b', 'a'], ['c']])
})
test('an accident record is an accident-prone area, not an accident that just happened', () => {
  const record = { type: 'accident', source: 'dataset', description: 'S V Road', detail: '12 Fatal (2019)' }
  assert.equal(warningKind(record), 'accident_prone')
  assert.equal(warningDetail(record), 'Recorded here: 12 Fatal (2019).')
  assert.equal(warningLabel({ type: 'accident', source: 'user' }), 'Accident reported')
  assert.equal(warningDetail({ type: 'poor_lighting', source: 'user', description: 'Poor lighting' }), null)
})

test('places, tags, search and tracks', () => {
  assert.equal(findAt([{ id: 1, lat: 19.1, lon: 72.85 }], 19.1002, 72.85)?.id, 1)
  assert.equal(findAt([{ id: 1, lat: 19.1, lon: 72.85 }], 19.101, 72.85), null)
  assert.deepEqual(parseTags(' beach, #Friends,beach ,, '), ['beach', 'Friends'])
  assert.equal(matches('sea friends', 'Sea view', ['Friends']), true)
  assert.equal(matches('sea hills', 'Sea view', ['Friends']), false)
  const track = Array.from({ length: 5000 }, (_, i) => [i, i])
  const thin = thinTrack(track)
  assert.equal(thin.length, 600)
  assert.deepEqual([thin[0], thin.at(-1)], [track[0], track.at(-1)])
})

test('photo location is read from EXIF, and damaged files are harmless', () => {
  const v = new DataView(new ArrayBuffer(200))
  const T = 12
  v.setUint16(0, 0xffd8); v.setUint16(2, 0xffe1); v.setUint16(4, 180); v.setUint32(6, 0x45786966)
  v.setUint16(T, 0x4d4d); v.setUint16(T + 2, 42); v.setUint32(T + 4, 8)
  v.setUint16(T + 8, 1); v.setUint16(T + 10, 0x8825); v.setUint16(T + 12, 4); v.setUint32(T + 14, 1); v.setUint32(T + 18, 26)
  v.setUint16(T + 26, 4)
  const entry = (i, tag, value) => { v.setUint16(T + 28 + i * 12, tag); value(T + 28 + i * 12 + 8) }
  entry(0, 1, o => v.setUint8(o, 'N'.charCodeAt(0))); entry(1, 2, o => v.setUint32(o, 80))
  entry(2, 3, o => v.setUint8(o, 'E'.charCodeAt(0))); entry(3, 4, o => v.setUint32(o, 104))
  ;[19, 1, 6, 1, 0, 1, 72, 1, 51, 1, 0, 1].forEach((n, i) => v.setUint32(T + 80 + i * 4, n))
  const gps = readGps(v.buffer)
  assert.ok(Math.abs(gps.lat - 19.1) < 1e-6 && Math.abs(gps.lon - 72.85) < 1e-6)
  assert.equal(readGps(new ArrayBuffer(3)), null)
  assert.equal(readGps(v.buffer.slice(0, 60)), null)
})
