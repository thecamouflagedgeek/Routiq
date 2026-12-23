import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^\.\.?\//.test(specifier) && !path.extname(specifier) && context.parentURL) {
      const file = path.resolve(path.dirname(fileURLToPath(context.parentURL)), `${specifier}.ts`)
      if (fs.existsSync(file)) return nextResolve(pathToFileURL(file).href, context)
    }
    return nextResolve(specifier, context)
  },
})
const { Attention } = await import('../src/services/fatigue/attention.ts')
const { DriveClock } = await import('../src/services/fatigue/driveClock.ts')
const { SLEEP_DRIVE: C } = await import('../src/config/sleepDrive.ts')
const talk = await import('../src/lib/checkInTalk.ts')

const MIN = 60_000
const at = (h, m = 0) => new Date(2026, 5, 10, h, m).getTime()

/**
 * Drive a whole trip in simulated time, answering as `driver` does.
 * driver({ min, why, ask }) gives seconds taken, null for silence, or an answer object.
 */
function trip({ start = at(10), minutes, driver, road = () => ({ moving: true, speed: 12 }), stop = () => ({ name: 'Petrol pump', ahead_m: 900 }), reliable = () => true, turn = () => null, prepare }) {
  const a = new Attention(C, new DriveClock(C), () => 0.5)
  a.start(start)
  prepare?.(a, start)
  const log = []
  let now = start
  const mins = () => (now - start) / MIN
  const note = (what, more = {}) => log.push({ min: mins(), what, level: a.level(now), score: a.score, stop: a.stop, ...more })
  while (now < start + minutes * MIN) {
    now += 1000
    const min = mins()
    a.clock.update(now, road(min)); a.stop = stop(min); a.turnInS = turn(min)
    const due = a.next(now)
    if (!due) continue
    if (due.do === 'say') { a.said(due.what, now); note(due.what); continue }
    a.asked(due.why, now); note('ask', { why: due.why })
    for (;;) {
      const reply = driver({ min: mins(), why: due.why, a })
      if (reply === null) {
        now += C.answerWaitMs
        const miss = a.unanswered(reliable(min), now)
        note(miss)
        if (miss === 'repeat') continue
        if (miss === 'alarm') {
          // Rings until something is said.
          for (let i = 0; i < 20 && a.level() === 'NO_RESPONSE'; i++) {
            now += C.alarmListenMs
            if (driver({ min: mins(), why: 'alarm', a }) !== null) { a.alarmAnswered(now); note('woke') } else note('alarm again')
          }
          if (a.level() === 'NO_RESPONSE') return { a, log, now }
        }
        break
      }
      const answer = typeof reply === 'number' ? { delayMs: reply * 1000, timing: 'exact', words: 'clear' } : reply
      now += answer.delayMs ?? 1000
      a.answered(answer, now); note('answer', { delay: answer.delayMs })
      break
    }
  }
  return { a, log, now }
}
const asks = log => log.filter(e => e.what === 'ask')
const gaps = list => list.slice(1).map((e, i) => e.min - list[i].min)
const has = (log, what) => log.some(e => e.what === what)

test('alert driver: learns the usual delay, then asks every 10-15 minutes and never warns', () => {
  let i = 0
  const { a, log } = trip({ minutes: 95, driver: () => [1.2, 1.5, 1.1, 1.4, 1.3][i++ % 5] })
  assert.ok(Math.abs(a.usualDelayMs - 1300) < 150)
  const routine = asks(log).filter(e => e.why === 'routine')
  assert.ok(routine.length >= 5)
  for (const g of gaps(routine)) assert.ok(g >= 10 && g <= 15.1, `gap ${g}`)
  assert.ok(log.every(e => e.level === 'NORMAL'))
  assert.ok(!has(log, 'alarm'))
  assert.equal(a.score, 100)
})

test('gradually drowsy driver: caught by a re-check, told to stop, asked every 1-2 minutes', () => {
  const { log } = trip({ minutes: 80, driver: ({ min }) => 1.2 + Math.max(0, min - 20) * 0.04 })
  const warned = log.find(e => e.level === 'WARNING')
  const firstSlow = 20 + 0.7 / 0.04 // minutes until answers are 0.7 s slower than usual
  assert.ok(warned.min >= firstSlow && warned.min <= firstSlow + 16, `one check-in after answers slow down, was ${warned.min}`)
  const recheck = asks(log).findLast(e => e.why === 'recheck' && e.min <= warned.min)
  assert.ok((warned.min - recheck.min) * 60 < 10, 'the second look decides')
  const during = asks(log).filter(e => e.why === 'warning')
  assert.ok(during.length > 5)
  for (const g of gaps(during)) assert.ok(g >= 1 && g <= 2.2, `gap ${g}`)
  assert.ok(log.at(-1).score <= C.warningScoreCap)
})

test('silent driver: asked again within seconds, then an alarm until they speak, and still a warning after', () => {
  let asleep = false, rings = 0
  const { a, log } = trip({
    minutes: 60,
    driver: ({ min, why }) => {
      if (why === 'alarm') { rings += 1; if (rings > 3) { asleep = false; return 1 } return null }
      if (min > 30 && rings === 0) asleep = true
      return asleep ? null : 1.2
    },
  })
  const repeat = log.find(e => e.what === 'repeat'), alarm = log.find(e => e.what === 'alarm')
  assert.ok((alarm.min - repeat.min) * 60 <= 15, 'alarm follows within seconds')
  assert.equal(log.filter(e => e.what === 'alarm again').length, 3)
  assert.equal(log.find(e => e.what === 'woke').level, 'WARNING', 'waking up is not the end of it')
  assert.equal(a.level(), 'HIGHER_RISK', 'good answers later lead to higher risk, not straight to normal')
})

test('silent driver who never wakes keeps the alarm going', () => {
  const { a, log } = trip({ minutes: 60, driver: ({ min }) => min > 30 ? null : 1.2 })
  assert.equal(a.level(), 'NO_RESPONSE')
  assert.ok(log.filter(e => e.what === 'alarm again').length >= 20)
  assert.equal(a.next(at(23)), null, 'no ordinary question in the middle of an alarm')
})

test('noisy cabin: not called drowsy, not ignored either', () => {
  const noisy = min => min > 25
  const { a, log } = trip({ minutes: 60, driver: ({ min }) => noisy(min) ? null : 1.2, reliable: min => !noisy(min) })
  assert.ok(!has(log, 'alarm') && !log.some(e => e.level === 'WARNING'))
  assert.equal(a.score, 100, 'the score is not touched by noise')
  assert.ok(has(log, 'cannot_tell') && has(log, 'cannot_tell_stop'), 'says so, then asks the driver to stop and check')
  const after = asks(log).filter(e => e.min > 26)
  for (const g of gaps(after)) assert.ok(g <= 5.5, 'asks more often than normal')
  assert.equal(a.level(), 'HIGHER_RISK')
})

test('no safe stop for 10 km: asks every minute, gives the distance, never says to carry on', () => {
  const stop = min => ({ name: 'Highway dhaba', ahead_m: Math.max(300, 10_000 - min * 800) })
  const { log } = trip({ minutes: 12, driver: () => 1.2, stop, prepare: (a, now) => a.disclosedAs('sleepy', now) })
  const far = asks(log).filter(e => e.stop.ahead_m > C.stopNearM)
  assert.ok(far.length >= 7)
  for (const g of gaps(far)) assert.ok(g <= 1.2, `gap ${g}`)
  assert.ok(log.every(e => e.level === 'WARNING'), 'quick answers do not outweigh "I am sleepy"')
  for (const e of far) {
    const line = talk.warningLine('en-IN', 'sleepy', e.stop, C.stopNearM)
    assert.match(line, /Highway dhaba, [\d.]+ kilometres ahead/)
    assert.equal(talk.clearsToDrive(line), false)
  }
  assert.match(talk.warningLine('en-IN', 'sleepy', far[0].stop, C.stopNearM), /9(\.\d)? kilometres/)
  assert.match(talk.stopLine('en-IN', null, C.stopNearM), /no stop on record/)
  assert.match(talk.stopLine('en-IN', { name: 'HP', kind: 'fuel', ahead_m: 600 }, C.stopNearM), /^HP petrol pump is 600 metres ahead/)
  assert.match(talk.stopLine('en-IN', { name: '', kind: 'parking', ahead_m: 600 }, C.stopNearM), /^A car park is/)
})

test('one slow answer gets a quick second question, not a verdict', () => {
  let slowOnce = true
  const { log } = trip({ minutes: 40, driver: ({ min }) => { if (min > 20 && slowOnce) { slowOnce = false; return 11 } return 1.2 } })
  const slow = log.findIndex(e => e.delay === 11000)
  assert.notEqual(log[slow].level, 'WARNING')
  const again = log.slice(slow).find(e => e.what === 'ask')
  assert.equal(again.why, 'recheck')
  assert.ok((again.min - log[slow].min) * 60 <= 21)
  assert.ok(!log.some(e => e.level === 'WARNING'))
})

test('a slow network is not a slow driver', () => {
  const { a, log } = trip({ minutes: 60, driver: ({ min }) => min > 20 ? { delayMs: 9000, timing: 'at_most', words: 'clear' } : 1.2 })
  assert.ok(!log.some(e => e.level === 'WARNING'))
  assert.equal(a.score, 100)
})

test('mumbled answers twice in a row are a warning', () => {
  const { log } = trip({ minutes: 40, driver: ({ min }) => min > 20 ? { delayMs: 1200, timing: 'exact', words: 'unclear' } : 1.2 })
  assert.equal(log.find(e => e.level === 'WARNING').what, 'answer')
})

test('someone already slow at the start is not learned as normal', () => {
  const { a, log } = trip({ minutes: 20, driver: () => 4.5 })
  assert.equal(a.usualDelayMs, null)
  assert.ok(log.some(e => e.level === 'WARNING'))
})

test('a microphone that never heard anyone is not a sleeping driver', () => {
  const { log } = trip({ minutes: 20, driver: () => null })
  assert.ok(!has(log, 'alarm') && has(log, 'cannot_tell_stop'))
})

test('a broken microphone is said out loud, and nobody is quizzed', () => {
  const { a, log } = trip({ minutes: 30, driver: () => 1.2, prepare: a => a.hearing(false) })
  assert.equal(asks(log).length, 0)
  assert.ok(log.filter(e => e.what === 'cannot_hear').length >= 5)
  assert.equal(a.level(), 'HIGHER_RISK')
})

test('higher risk: night, early afternoon, a long drive and a monotonous road mean every 5 minutes', () => {
  for (const [name, options, reason] of [
    ['night', { start: at(1) }, 'night'],
    ['afternoon', { start: at(14, 5) }, 'afternoon'],
    ['monotonous', { road: () => ({ moving: true, speed: 25, heading: 90 }) }, 'monotonous'],
  ]) {
    const { a, log, now } = trip({ minutes: 50, driver: () => 1.2, ...options })
    assert.ok(a.riskReasons(now).includes(reason), name)
    const late = asks(log).filter(e => e.min > 20)
    for (const g of gaps(late)) assert.ok(g >= 4.9 && g <= 5.1, `${name} ${g}`)
  }
  const bends = trip({ minutes: 50, driver: () => 1.2, road: min => ({ moving: true, speed: 25, heading: Math.floor(min / 5) % 2 ? 90 : 180 }) })
  assert.ok(!bends.a.riskReasons(bends.now).includes('monotonous'))
  const long = trip({ minutes: 118, driver: () => 1.2 })
  assert.ok(long.a.riskReasons(long.now).includes('long_drive'))
})

test('a break is suggested every 2 hours even with a perfect score, and stopping resets it', () => {
  const { log } = trip({ start: at(6, 30), minutes: 250, driver: () => 1.2 })
  const breaks = log.filter(e => e.what === 'break')
  assert.equal(breaks.length, 2)
  assert.ok(Math.abs(breaks[0].min - 120) < 1 && Math.abs(breaks[1].min - 240) < 1)
  assert.equal(breaks[0].score, 100)
  const rested = trip({ start: at(6, 30), minutes: 200, driver: () => 1.2, road: min => min > 90 && min < 108 ? { moving: false, speed: 0 } : { moving: true, speed: 12 } })
  assert.ok(!has(rested.log, 'break'))
})

test('routine questions wait for a turn, but not for long; warnings do not wait', () => {
  const always = trip({ minutes: 5, driver: () => 1.2, turn: () => 5 })
  const free = trip({ minutes: 5, driver: () => 1.2 })
  const wait = (asks(always.log)[0].min - asks(free.log)[0].min) * 60
  assert.ok(wait > 5 && wait <= C.turnHoldMs / 1000 + 1, `${wait}`)
  const warned = opts => asks(trip({ minutes: 6, driver: () => 1.2, prepare: (a, now) => a.disclosedAs('unwell', now), ...opts }).log)[0].min
  assert.equal(warned({ turn: () => 3 }), warned({}))
})

test('"I am sleepy" ends only by stopping, and driving off again too soon brings it back', () => {
  const now = at(10)
  const a = new Attention(C, new DriveClock(C)); a.start(now)
  a.disclosedAs('sleepy', now)
  for (let i = 1; i < 9; i++) a.answered({ delayMs: 900, timing: 'exact', words: 'clear' }, now + i * MIN)
  assert.equal(a.level(), 'WARNING')
  a.hasStopped(now + 10 * MIN)
  assert.equal(a.next(now + 12 * MIN), null, 'quiet while resting')
  a.clock.update(now + 15 * MIN, { moving: true, speed: 10 })
  a.next(now + 15 * MIN)
  assert.equal(a.level(), 'WARNING')
  a.hasStopped(now + 16 * MIN)
  a.clock.update(now + 40 * MIN, { moving: true, speed: 10 }); a.next(now + 40 * MIN)
  assert.equal(a.level(), 'HIGHER_RISK')
})

test('driving time survives a reload, and a long gap counts as a break', () => {
  const a = new DriveClock(C); a.update(0, { moving: true })
  for (let t = 0; t <= 100 * MIN; t += 10_000) a.update(t, { moving: true })
  const b = new DriveClock(C); b.restore(JSON.parse(JSON.stringify(a.save()))); b.update(101 * MIN, { moving: true })
  assert.ok(b.drivenMs >= 100 * MIN)
  const c = new DriveClock(C); c.restore(a.save()); c.update(130 * MIN, { moving: true })
  assert.equal(c.drivenMs, 0)
  const d = new DriveClock(C); d.restore({ drivenMs: 'x' }); assert.equal(d.drivenMs, 0)
})

test('nothing Routiq says itself clears anyone to drive, and AI replies that do are caught', () => {
  const stop = { name: 'Pump', ahead_m: 10_000 }
  for (const lang of ['en-IN', 'hi-IN']) {
    for (const line of [talk.restLine(lang), talk.breakLine(lang, 120 * MIN, stop, 2000), talk.cannotHearLine(lang), talk.offlineLine(lang), talk.alarmLine(lang, stop, 2000), ...['slow', 'unclear', 'missed', 'sleepy', 'unwell'].map(r => talk.warningLine(lang, r, null, 2000))]) assert.equal(talk.clearsToDrive(line), false, line)
  }
  for (const s of ['You’re safe to drive.', 'Sounds like you are fine to carry on!', "It's okay to keep driving.", 'You are good to continue.', 'You’re perfectly safe.']) assert.equal(talk.clearsToDrive(s), true, s)
  for (const s of ['It is not safe to drive like this.', "It isn't safe to continue.", 'Are you okay to keep driving?', 'Tell me if you feel fine to continue.', 'I had fine food on the road once.', 'Pull over where it is safe.']) assert.equal(talk.clearsToDrive(s), false, s)
  assert.match(talk.restLine('en-IN'), /15 to 20 minute nap.*doesn’t replace sleep/)
})
