/**
 * Every number behind Sleep Drive's check-ins and Attention score.
 *
 * All of them are starting values chosen by judgement. None has been tested on
 * real drivers yet: see docs/sleep-drive.md for what needs checking.
 */
const SECOND = 1000
const MINUTE = 60 * SECOND

export const SLEEP_DRIVE = {
  // ── how often to check in ────────────────────────────────────────────────
  /** Normal: a random gap between these, so it never feels like a timer. */
  normalMinMs: 10 * MINUTE,
  normalMaxMs: 15 * MINUTE,
  higherRiskMs: 5 * MINUTE,
  warningMs: 2 * MINUTE,
  /** Warning, with no safe stop close by. */
  warningNoStopMs: 1 * MINUTE,

  // ── when the risk is higher ──────────────────────────────────────────────
  /** Local hours, start included and end not: 12-6 am and 2-4 pm. */
  riskyHours: [[0, 6], [14, 16]] as [number, number][],
  nearLongDriveMs: 105 * MINUTE,
  /** Kept at higher risk this long after a warning ends. */
  afterWarningMs: 30 * MINUTE,
  /** Below this score, check-ins come sooner. */
  slowingScore: 80,

  // ── monotonous road: steady speed, no real turns ─────────────────────────
  monotonousMs: 15 * MINUTE,
  monotonousMinSpeed: 50 / 3.6,
  monotonousSpeedChange: 15 / 3.6,
  /** A bend sharper than this between two readings counts as a turn. */
  turnDegrees: 30,

  // ── breaks ───────────────────────────────────────────────────────────────
  breakEveryMs: 120 * MINUTE,
  /** Standing still this long counts as a break. */
  breakLengthMs: 15 * MINUTE,
  /** Without GPS, check-ins start again this long after the driver says they stopped. */
  restMs: 20 * MINUTE,

  // ── waiting for an answer ────────────────────────────────────────────────
  answerWaitMs: 8 * SECOND,
  /** After "are you still with me?". */
  repeatWaitMs: 5 * SECOND,
  /** An answer that has begun is given this long to finish and be understood. */
  replyMaxMs: 15 * SECOND,
  recheckMs: 20 * SECOND,
  /** Pause for listening between two alarms. */
  alarmListenMs: 5 * SECOND,

  // ── learning how fast this driver normally answers ───────────────────────
  learnAnswers: 4,
  learnFirstMs: 1 * MINUTE,
  learnEveryMs: 2.5 * MINUTE,
  /** Stop asking early questions after this many, learned or not. */
  learnMaxAsks: 6,

  // ── scoring one answer: 0 is no concern, 1 is no answer at all ───────────
  slowRatio: 1.5,
  verySlowRatio: 2.5,
  /** Slower by less than this is never "slow", whatever the ratio. */
  slowExtraMs: 0.7 * SECOND,
  baselineFloorMs: 0.8 * SECOND,
  /** Limits for everyone, in case the driver was already tired at the start. */
  slowMs: 3 * SECOND,
  verySlowMs: 6 * SECOND,
  slowConcern: 0.55,
  verySlowConcern: 0.85,
  unclearConcern: 0.4,
  missedConcern: 1,
  /** Speech recognition less sure than this gives an unclear reply. */
  unclearConfidence: 0.4,

  // ── putting answers together ─────────────────────────────────────────────
  scoreAnswers: 5,
  /** Each older answer counts this much of the one after it. */
  olderAnswerWeight: 0.8,
  /** Average concern that is a warning by itself, once there are enough answers. */
  patternConcern: 0.4,
  patternAnswers: 3,
  goodAnswersToRecover: 3,
  /** The score shown never goes above these while the state lasts. */
  warningScoreCap: 50,
  noResponseScoreCap: 20,

  // ── when Routiq cannot tell ──────────────────────────────────────────────
  /** This many sounds without words in the window means a noisy cabin. */
  noisySounds: 3,
  noiseWindowMs: 2 * MINUTE,
  unsureRetryMs: 1 * MINUTE,
  /** After this many in a row, ask the driver to stop and check. */
  unsureLimit: 3,
  cannotHearEveryMs: 5 * MINUTE,

  // ── turns and conversation ───────────────────────────────────────────────
  /** A routine check-in waits when a turn is this close... */
  turnSoonS: 12,
  /** ...but never longer than this. Warnings never wait. */
  turnHoldMs: 45 * SECOND,
  /** Friendly talk, never scored. Only with AI conversation on. */
  chatEveryMs: 3 * MINUTE,
  /** Friendly talk left unanswered brings the next check-in forward to this. */
  chatMissedMs: 10 * SECOND,

  // ── safe stops ───────────────────────────────────────────────────────────
  /** Farther than this is not "a safe stop close by". */
  stopNearM: 2000,
  /** Closer than this is too late to pull in calmly. */
  stopMinAheadM: 300,
}

export type SleepDriveSettings = typeof SLEEP_DRIVE
