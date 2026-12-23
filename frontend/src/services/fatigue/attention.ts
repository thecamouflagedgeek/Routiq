/**
 * The Attention score, and when to check in next.
 *
 * Runs on the phone alone, so it works the same without internet. It never
 * speaks: the conversation manager asks `next()` what is due and reports back
 * what it heard. It cannot tell that someone is fit to drive, only that their
 * answers have changed.
 */
import { SLEEP_DRIVE, type SleepDriveSettings } from '../../config/sleepDrive'
import { DriveClock } from './driveClock'
import type { DriverRiskState, DriverState } from '../../types'

export type Level = 'NORMAL' | 'HIGHER_RISK' | 'WARNING' | 'NO_RESPONSE'
export type AskKind = 'learn' | 'routine' | 'recheck' | 'warning'
export type RiskReason = 'night' | 'afternoon' | 'long_drive' | 'monotonous' | 'after_warning' | 'slowing' | 'cannot_tell'
export type WarningReason = 'slow' | 'unclear' | 'missed' | 'sleepy' | 'unwell'
export type Due =
  | { do: 'ask'; why: AskKind }
  | { do: 'say'; what: 'break' | 'cannot_hear' }
export type Miss = 'repeat' | 'alarm' | 'cannot_tell' | 'cannot_tell_stop'

/** An empty name is a stop the map has no name for. */
export interface NearStop { name: string; kind?: 'fuel' | 'parking'; ahead_m: number }
/** null: looked and none known. undefined: not looked up. */
export type StopAhead = NearStop | null | undefined

export interface Answer {
  delayMs: number | null
  /** 'at_most': the words arrived this late, but when the driver began to speak is unknown. */
  timing: 'exact' | 'at_most'
  /** 'lost': the driver spoke, and the network or recognition failed to give the words. */
  words: 'clear' | 'unclear' | 'lost'
}

interface Warning { reason: WarningReason; since: number }

const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b), m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

export class Attention {
  readonly cfg: SleepDriveSettings
  readonly clock: DriveClock
  /** Seconds to the next turn or merge, when known. */
  turnInS: number | null = null
  stop: StopAhead = undefined

  private now = 0
  private random: () => number
  private baseline: number[] = []
  private recent: number[] = []
  private warning: Warning | null = null
  private silent = false
  private resting: { since: number; from: Warning | null } | null = null
  private afterWarningUntil = 0
  private goodInRow = 0
  private missedInRow = 0
  private unsureInRow = 0
  private everHeard = false
  private canHear = true
  private asks = 0
  private missed = 0
  private slow = 0
  private lastDelay: number | null = null
  private askedKind: AskKind | null = null
  private lastAskAt = 0
  private gapMs = 0
  private soonAt: { at: number; why: AskKind } | null = null
  private cannotHearSaidAt = -Infinity
  private heldSince: number | null = null

  constructor(cfg: SleepDriveSettings = SLEEP_DRIVE, clock = new DriveClock(cfg), random: () => number = Math.random) {
    this.cfg = cfg; this.clock = clock; this.random = random
  }

  /** A new Sleep Drive session. Driving time carries on. */
  start(now: number) {
    this.now = now
    this.baseline = []; this.recent = []
    this.warning = null; this.silent = false; this.resting = null
    this.afterWarningUntil = 0
    this.goodInRow = this.missedInRow = this.unsureInRow = this.asks = this.missed = this.slow = 0
    this.everHeard = false; this.canHear = true
    this.lastDelay = null; this.askedKind = null; this.heldSince = null
    this.cannotHearSaidAt = -Infinity
    this.lastAskAt = now
    this.soonAt = { at: now + this.cfg.learnFirstMs, why: 'learn' }
    this.pickGap()
  }

  private pickGap() { this.gapMs = this.cfg.normalMinMs + this.random() * (this.cfg.normalMaxMs - this.cfg.normalMinMs) }

  // ── the state ─────────────────────────────────────────────────────────────
  get learned() { return this.baseline.length >= this.cfg.learnAnswers }
  get usualDelayMs() { return this.learned ? median(this.baseline) : null }
  get stopped() { return this.resting != null }
  get warningReason() { return this.warning?.reason ?? null }
  /** Said by the driver, so only stopping ends it. */
  get disclosed() { return this.warning?.reason === 'sleepy' || this.warning?.reason === 'unwell' }
  get stopNear() { return this.stop != null && this.stop.ahead_m <= this.cfg.stopNearM }

  riskReasons(now = this.now): RiskReason[] {
    const hour = new Date(now).getHours()
    const reasons: RiskReason[] = []
    const window = this.cfg.riskyHours.find(([from, to]) => hour >= from && hour < to)
    if (window) reasons.push(window[0] < 12 ? 'night' : 'afternoon')
    if (this.clock.longDrive) reasons.push('long_drive')
    if (this.clock.monotonous) reasons.push('monotonous')
    if (now < this.afterWarningUntil) reasons.push('after_warning')
    const score = this.average()
    if (score != null && 100 * (1 - score) < this.cfg.slowingScore) reasons.push('slowing')
    if (this.unsureInRow || !this.canHear) reasons.push('cannot_tell')
    return reasons
  }

  level(now = this.now): Level {
    if (this.silent) return 'NO_RESPONSE'
    if (this.warning) return 'WARNING'
    return this.riskReasons(now).length ? 'HIGHER_RISK' : 'NORMAL'
  }

  /** Average concern of the last answers, newer ones counting more. */
  private average(): number | null {
    if (!this.recent.length) return null
    let sum = 0, weights = 0
    this.recent.forEach((concern, i) => {
      const w = this.cfg.olderAnswerWeight ** (this.recent.length - 1 - i)
      sum += concern * w; weights += w
    })
    return sum / weights
  }

  /** 0-100, or null before anything could be scored. Not a measure of being fit to drive. */
  get score(): number | null {
    const average = this.average()
    if (average == null) return null
    const cap = this.silent ? this.cfg.noResponseScoreCap : this.warning ? this.cfg.warningScoreCap : 100
    return Math.min(cap, Math.round(100 * (1 - average)))
  }

  // ── what is due ───────────────────────────────────────────────────────────
  next(now: number): Due | null {
    this.now = now
    this.clock.tick(now)
    if (this.resting) {
      const awhile = now - this.resting.since
      if (this.clock.moving !== true && !(this.clock.moving == null && awhile >= this.cfg.restMs)) return null
      this.moveOn(now, awhile)
    }
    if (this.silent) return null

    if (!this.canHear) {
      if (now - this.cannotHearSaidAt < (this.warning ? this.warningGap() : this.cfg.cannotHearEveryMs)) return null
      return { do: 'say', what: 'cannot_hear' }
    }
    if (this.soonAt && this.soonAt.why === 'recheck' && now >= this.soonAt.at) return { do: 'ask', why: this.warning ? 'warning' : 'recheck' }
    if (this.warning) return now - this.lastAskAt >= this.warningGap() ? { do: 'ask', why: 'warning' } : null

    const due: Due | null = this.clock.breakDue
      ? { do: 'say', what: 'break' }
      : this.routineDue(now) ? { do: 'ask', why: this.learning ? 'learn' : 'routine' } : null
    if (!due) { this.heldSince = null; return null }
    if (this.turnInS != null && this.turnInS <= this.cfg.turnSoonS) {
      this.heldSince ??= now
      if (now - this.heldSince < this.cfg.turnHoldMs) return null
    }
    return due
  }

  private get learning() { return !this.learned && this.asks < this.cfg.learnMaxAsks }
  private warningGap() { return this.stopNear ? this.cfg.warningMs : this.cfg.warningNoStopMs }
  private routineDue(now: number) {
    if (this.soonAt && now >= this.soonAt.at) return true
    const gap = this.riskReasons(now).length ? this.cfg.higherRiskMs : this.gapMs
    return now - this.lastAskAt >= (this.learning ? Math.min(gap, this.cfg.learnEveryMs) : gap)
  }

  private moveOn(now: number, rested: number) {
    const from = this.resting!.from
    this.resting = null
    this.afterWarningUntil = now + this.cfg.afterWarningMs
    this.lastAskAt = now
    // Said they were sleepy or unwell, and drove off again without a proper rest.
    if (from && rested < this.cfg.breakLengthMs) this.warning = { ...from, since: now }
    if (rested >= this.cfg.breakLengthMs) { this.clock.rested(); this.recent = [] }
  }

  // ── what happened ─────────────────────────────────────────────────────────
  asked(why: AskKind, now: number) {
    this.now = now
    this.askedKind = why
    this.lastAskAt = now
    this.soonAt = null
    this.heldSince = null
    this.asks += 1
    this.pickGap()
  }

  said(what: 'break' | 'cannot_hear', now: number) {
    this.now = now
    this.heldSince = null
    if (what === 'break') this.clock.breakSaid()
    else this.cannotHearSaidAt = now
  }

  /** How worrying one delay is, for this driver. */
  concern(delayMs: number): number {
    const { cfg } = this
    if (delayMs > cfg.verySlowMs) return cfg.verySlowConcern
    const usual = this.usualDelayMs
    if (usual != null) {
      const ratio = delayMs / Math.max(usual, cfg.baselineFloorMs)
      if (delayMs - usual >= cfg.slowExtraMs) {
        if (ratio >= cfg.verySlowRatio) return cfg.verySlowConcern
        if (ratio >= cfg.slowRatio) return cfg.slowConcern
      }
    }
    return delayMs > cfg.slowMs ? cfg.slowConcern : 0
  }

  private add(concern: number) { this.recent = [...this.recent, concern].slice(-this.cfg.scoreAnswers) }

  private recheck(now: number, reason: WarningReason) {
    this.goodInRow = 0
    if (this.warning) return
    const average = this.average()!
    // Confirmed by a second look, or part of a pattern: no longer one odd answer.
    if (this.askedKind === 'recheck' || (this.recent.length >= this.cfg.patternAnswers && average >= this.cfg.patternConcern)) this.warn(reason, now)
    else this.soonAt = { at: now + this.cfg.recheckMs, why: 'recheck' }
  }

  private warn(reason: WarningReason, now: number) {
    if (this.disclosed) return
    this.warning = { reason, since: this.warning?.since ?? now }
    this.goodInRow = 0
    this.soonAt = null
  }

  /** The driver answered a check-in. */
  answered(answer: Answer, now: number) {
    this.now = now
    this.heard()
    if (this.silent) { this.alarmAnswered(now); return }
    const { delayMs } = answer
    this.lastDelay = delayMs
    if (answer.words === 'unclear') {
      this.add(this.cfg.unclearConcern)
      this.recheck(now, 'unclear')
      return
    }
    if (delayMs == null) return
    const concern = this.concern(delayMs)
    // Words arrived late, but perhaps only because of the network: no opinion.
    if (concern && answer.timing === 'at_most') return
    if (!this.learned && !concern) this.baseline.push(delayMs)
    this.add(concern)
    if (concern) { this.slow += 1; this.recheck(now, 'slow'); return }
    this.goodInRow += 1
    if (this.warning && !this.disclosed && this.goodInRow >= this.cfg.goodAnswersToRecover) {
      this.warning = null
      this.afterWarningUntil = now + this.cfg.afterWarningMs
    }
  }

  /** No answer in time. `reliable` is false in noise, or when the microphone may not work. */
  unanswered(reliable: boolean, now: number): Miss {
    this.now = now
    // Never heard once: more likely a silent microphone than a silent driver.
    if (!reliable || !this.everHeard) {
      this.unsureInRow += 1
      this.missedInRow = 0
      if (!this.warning) this.soonAt = { at: now + this.cfg.unsureRetryMs, why: 'routine' }
      if (this.unsureInRow < this.cfg.unsureLimit) return 'cannot_tell'
      this.soonAt = null
      return 'cannot_tell_stop'
    }
    this.missedInRow += 1
    this.missed += 1
    this.goodInRow = 0
    this.add(this.cfg.missedConcern)
    if (this.missedInRow < 2) { this.askedKind = 'recheck'; return 'repeat' }
    this.silent = true
    this.warn('missed', now)
    return 'alarm'
  }

  /** Any words from the driver, asked for or not: the microphone works. */
  heard() { this.everHeard = true; this.canHear = true; this.missedInRow = 0; this.unsureInRow = 0 }

  /** The driver spoke or tapped during the alarm. Still a warning. */
  alarmAnswered(now: number) {
    this.now = now
    this.silent = false
    this.missedInRow = 0
    this.lastAskAt = now
    this.warn(this.warning?.reason ?? 'missed', now)
  }

  hearing(ok: boolean) { this.canHear = ok }

  /** Friendly talk went unanswered. Not scored: ask properly instead. */
  chatIgnored(now: number) {
    const at = now + this.cfg.chatMissedMs
    if (!this.warning && (!this.soonAt || this.soonAt.at > at)) this.soonAt = { at, why: 'routine' }
  }

  /** The driver said so. No score outweighs it. */
  disclosedAs(reason: 'sleepy' | 'unwell', now: number) {
    this.now = now
    this.silent = false
    this.resting = null
    this.lastAskAt = now
    this.soonAt = null
    this.warning = { reason: this.warning?.reason === 'unwell' ? 'unwell' : reason, since: now }
  }

  /** The driver said they have stopped somewhere safe. */
  hasStopped(now: number) {
    this.now = now
    this.resting = { since: now, from: this.disclosed ? this.warning : null }
    this.warning = null
    this.silent = false
    this.soonAt = null
    // A reading from before stopping must not count as setting off again.
    if (this.clock.moving) this.clock.moving = null
  }

  // ── for the screens, the route safety score and the server ────────────────
  private get riskState(): DriverRiskState {
    if (this.silent) return 'HIGH_CONCERN'
    if (this.warning) return 'ELEVATED'
    return this.soonAt?.why === 'recheck' || this.riskReasons().includes('slowing') ? 'ATTENTION' : 'NORMAL'
  }

  driverState(base: DriverState): DriverState {
    const { score } = this
    return {
      ...base,
      state: this.riskState,
      attention_level: this.level(),
      attention_score: score,
      attention_reasons: this.warning ? [this.warning.reason] : this.riskReasons(),
      engagement: score == null ? base.engagement : score / 100,
      fatigue_risk: score == null ? base.fatigue_risk : Number((1 - score / 100).toFixed(2)),
      confidence: this.canHear && !this.unsureInRow ? Math.min(0.9, 0.2 + 0.15 * this.recent.length) : 0.1,
      response_latency_ms: this.lastDelay,
      silence_detected: this.missedInRow > 0 || this.silent,
      slow_responses: this.slow,
      missed_responses: this.missed,
      baseline_latency_ms: this.usualDelayMs,
      baseline_samples: this.baseline.length,
      audio_healthy: this.canHear,
      questions_asked: this.asks,
      evidence: [],
    }
  }
}
