/** How long and how steadily the driver has been driving. Kept apart from Sleep Drive, which may start later. */
import { SLEEP_DRIVE, type SleepDriveSettings } from '../../config/sleepDrive'

export interface DriveReading {
  /** null: no idea, which counts as driving. */
  moving: boolean | null
  speed?: number | null
  heading?: number | null
}

export interface ClockState { drivenMs: number; stoppedMs: number; breaksSaid: number; at: number }

const apart = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180)
/** Longer without a reading is a closed app, not driving. */
const GAP_MS = 60_000

export class DriveClock {
  drivenMs = 0
  stoppedMs = 0
  steadyMs = 0
  /** Breaks already suggested on this stretch. */
  breaksSaid = 0
  moving: boolean | null = null
  private at: number | null = null
  private steadySpeed: number | null = null
  private lastHeading: number | null = null
  private cfg: SleepDriveSettings

  constructor(cfg: SleepDriveSettings = SLEEP_DRIVE) { this.cfg = cfg }

  update(now: number, reading: DriveReading) {
    this.tick(now)
    this.moving = reading.moving
    const { speed, heading } = reading
    const turned = heading != null && this.lastHeading != null && apart(heading, this.lastHeading) > this.cfg.turnDegrees
    if (heading != null) this.lastHeading = heading
    if (speed == null || speed < this.cfg.monotonousMinSpeed || turned
      || (this.steadySpeed != null && Math.abs(speed - this.steadySpeed) > this.cfg.monotonousSpeedChange)) {
      this.steadyMs = 0
      this.steadySpeed = speed != null && speed >= this.cfg.monotonousMinSpeed ? speed : null
    } else this.steadySpeed ??= speed
  }

  /** Count the time since the last call. */
  tick(now: number) {
    const passed = this.at == null ? 0 : Math.max(0, now - this.at)
    this.at = now
    if (this.moving === false || passed > GAP_MS) {
      this.stoppedMs += passed
      this.steadyMs = 0
      if (this.stoppedMs >= this.cfg.breakLengthMs) this.rested()
    } else {
      this.drivenMs += passed
      if (this.steadySpeed != null) this.steadyMs += passed
      if (this.moving) this.stoppedMs = 0
    }
  }

  rested() { this.drivenMs = 0; this.breaksSaid = 0; this.steadyMs = 0 }
  get monotonous() { return this.steadyMs >= this.cfg.monotonousMs }
  get longDrive() { return this.drivenMs >= this.cfg.nearLongDriveMs }
  get breakDue() { return Math.floor(this.drivenMs / this.cfg.breakEveryMs) > this.breaksSaid }
  breakSaid() { this.breaksSaid = Math.floor(this.drivenMs / this.cfg.breakEveryMs) }

  save(): ClockState { return { drivenMs: this.drivenMs, stoppedMs: this.stoppedMs, breaksSaid: this.breaksSaid, at: this.at ?? 0 } }
  restore(saved: unknown) {
    const s = saved as Partial<ClockState> | null
    if (!s || ![s.drivenMs, s.stoppedMs, s.breaksSaid, s.at].every(v => typeof v === 'number' && Number.isFinite(v))) return
    this.drivenMs = s.drivenMs!; this.stoppedMs = s.stoppedMs!; this.breaksSaid = s.breaksSaid!; this.at = s.at!
  }
}
