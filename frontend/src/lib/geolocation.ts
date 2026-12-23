/**
 * Shared geolocation validation, freshness checks and acquisition controller.
 *
 * The browser's Geolocation API can return cached coordinates, low-accuracy
 * coordinates, or silently never call back. This module keeps one watcher as
 * the source of truth, validates every reading, and never reports a position
 * as current when it is stale, out of range, or too inaccurate.
 */
import { locationDiag } from '../services/location/diagnostics.ts'

export interface GeoPosition {
  lat: number
  lon: number
  accuracy_m?: number
  accuracy?: number | null
  speed?: number | null
  heading?: number | null
  timestamp?: number
}

/** Normalized geolocation outcome so the assistant can distinguish a denied
 *  permission from unavailable/timeout hardware. */
export type GeoStatus =
  | 'unknown'
  | 'available'
  | 'denied'
  | 'unavailable'
  | 'timeout'
  | 'unsupported'

export type GeoPermission = 'unknown' | 'granted' | 'prompt' | 'denied' | 'unsupported'

export interface GeoLimits {
  /** A fix this young and accurate is used without asking the driver. */
  freshMs: number
  /** A valid fix this young may be offered as clearly-labelled approximate. */
  recentMs: number
  /** Coordinates with more error than this count as approximate. */
  accurateM: number
  /** Coordinates with more error than this are not usable at all. */
  maxAccuracyM: number
}

export const GEO_LIMITS: GeoLimits = {
  freshMs: 20_000,
  recentMs: 120_000,
  accurateM: 100,
  maxAccuracyM: 500,
}

export type FixQuality = 'fresh' | 'approximate' | 'stale' | 'invalid' | 'none'
export type FixReason =
  | 'ok'
  | 'missing'
  | 'invalid-coordinates'
  | 'invalid-timestamp'
  | 'future-timestamp'
  | 'low-accuracy'
  | 'stale'

export interface FixAssessment {
  /** Coordinates and timestamp are syntactically usable. */
  valid: boolean
  quality: FixQuality
  fresh: boolean
  recent: boolean
  approximate: boolean
  /** Safe to use, possibly after the driver accepts an approximate origin. */
  usable: boolean
  ageMs: number | null
  accuracyM: number | null
  reason: FixReason
}

export interface RawGeolocationPosition {
  coords: {
    latitude: number
    longitude: number
    accuracy?: number | null
    speed?: number | null
    heading?: number | null
  }
  timestamp?: number
}

export type RawPositionInput = RawGeolocationPosition | GeoPosition | null | undefined

export interface GeoAcquireResult {
  position: GeoPosition | null
  status: GeoStatus
  permission: GeoPermission
  error: string | null
  errorCode: number | null
  /** A browser permission prompt has not been answered yet. */
  pending: boolean
  approximate: boolean
  ageMs: number | null
  accuracyM: number | null
  quality: FixQuality
  source: 'watcher' | 'request' | 'none'
}

export interface GeoSnapshot {
  position: GeoPosition | null
  status: GeoStatus
  error: string | null
  permission: GeoPermission
  loading: boolean
}

export interface GeoEnvironment {
  supported: boolean
  secure: boolean
  watchPosition?: (
    success: PositionCallback,
    error?: PositionErrorCallback | null,
    options?: PositionOptions,
  ) => number
  clearWatch?: (id: number) => void
  getCurrentPosition?: (
    success: PositionCallback,
    error?: PositionErrorCallback | null,
    options?: PositionOptions,
  ) => void
  queryPermission?: () => Promise<GeoPermission>
  now?: () => number
}

export interface GeoAcquirerOptions {
  timeoutMs?: number
}

/** A small advance from a clock difference must not invalidate a good fix. */
const FUTURE_SKEW_MS = 60_000

export function validCoordinates(lat: number, lon: number): boolean {
  return (
    typeof lat === 'number'
    && typeof lon === 'number'
    && Number.isFinite(lat)
    && Number.isFinite(lon)
    && lat >= -90
    && lat <= 90
    && lon >= -180
    && lon <= 180
  )
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function accuracyOf(position: GeoPosition): number | null {
  const value = position.accuracy_m ?? position.accuracy
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/** Turn a browser reading into a validated position, or null when unusable. */
export function normalizePosition(raw: RawPositionInput, now = Date.now()): GeoPosition | null {
  if (!raw) return null
  const hasCoords = 'coords' in raw && raw.coords
  const lat = hasCoords ? raw.coords.latitude : (raw as GeoPosition).lat
  const lon = hasCoords ? raw.coords.longitude : (raw as GeoPosition).lon
  if (!validCoordinates(lat, lon)) return null
  const accuracy = hasCoords ? raw.coords.accuracy : (raw as GeoPosition).accuracy_m ?? (raw as GeoPosition).accuracy
  const speed = hasCoords ? raw.coords.speed : (raw as GeoPosition).speed
  const heading = hasCoords ? raw.coords.heading : (raw as GeoPosition).heading
  const rawTimestamp = hasCoords ? raw.timestamp : (raw as GeoPosition).timestamp
  const timestamp = typeof rawTimestamp === 'number' && Number.isFinite(rawTimestamp) && rawTimestamp > 0
    && rawTimestamp <= now + FUTURE_SKEW_MS
    ? rawTimestamp
    : null
  if (timestamp === null) return null
  const acc = typeof accuracy === 'number' && Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null
  return {
    lat,
    lon,
    accuracy_m: acc ?? undefined,
    accuracy: acc,
    speed: finiteOrNull(speed),
    heading: finiteOrNull(heading),
    timestamp,
  }
}

export function assessFix(
  position: GeoPosition | null | undefined,
  now = Date.now(),
  limits: Partial<GeoLimits> = {},
): FixAssessment {
  const cfg = { ...GEO_LIMITS, ...limits }
  const missing: FixAssessment = {
    valid: false,
    quality: 'none',
    fresh: false,
    recent: false,
    approximate: false,
    usable: false,
    ageMs: null,
    accuracyM: null,
    reason: 'missing',
  }
  if (!position) return missing
  if (!validCoordinates(position.lat, position.lon)) {
    return { ...missing, quality: 'invalid', reason: 'invalid-coordinates' }
  }
  const timestamp = position.timestamp
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) {
    return { ...missing, quality: 'invalid', reason: 'invalid-timestamp' }
  }
  if (timestamp > now + FUTURE_SKEW_MS) {
    return { ...missing, quality: 'invalid', reason: 'future-timestamp' }
  }
  const ageMs = Math.max(0, now - timestamp)
  const accuracyM = accuracyOf(position)
  if (ageMs > cfg.recentMs) {
    return {
      valid: true,
      quality: 'stale',
      fresh: false,
      recent: false,
      approximate: true,
      usable: false,
      ageMs,
      accuracyM,
      reason: 'stale',
    }
  }
  if (accuracyM != null && accuracyM > cfg.maxAccuracyM) {
    return {
      valid: true,
      quality: 'approximate',
      fresh: false,
      recent: true,
      approximate: true,
      usable: false,
      ageMs,
      accuracyM,
      reason: 'low-accuracy',
    }
  }
  const fresh = ageMs <= cfg.freshMs
  const accurate = accuracyM != null && accuracyM <= cfg.accurateM
  const approximate = !(fresh && accurate)
  return {
    valid: true,
    quality: fresh && !approximate ? 'fresh' : 'approximate',
    fresh,
    recent: true,
    approximate,
    usable: true,
    ageMs,
    accuracyM,
    reason: 'ok',
  }
}

export function geoStatusFromErrorCode(code: number | null | undefined): GeoStatus {
  if (code === 1) return 'denied'
  if (code === 2) return 'unavailable'
  if (code === 3) return 'timeout'
  return 'unavailable'
}

export function geoFailureMessage(
  status: GeoStatus,
  options: { pending?: boolean; stale?: boolean } = {},
): string {
  if (options.pending) {
    return 'Location permission is still open. Allow location access in the browser, then try again.'
  }
  if (status === 'denied') {
    return 'Location access is blocked for this site. Allow location in the browser settings, then try again.'
  }
  if (status === 'unsupported') {
    return 'Location is not available. Use a secure (HTTPS) connection and a browser with location support.'
  }
  if (options.stale) {
    return 'Your last GPS fix is too old. Wait for a new fix and try again.'
  }
  if (status === 'timeout') {
    return 'GPS did not answer in time. Move to an open area and try again.'
  }
  if (status === 'unavailable') {
    return 'GPS is not available right now. Check that location is on and try again.'
  }
  return 'Could not get your current location. Try again.'
}

export function browserGeoEnvironment(): GeoEnvironment {
  const hasWindow = typeof window !== 'undefined'
  const secure = !hasWindow || window.isSecureContext !== false
  const nav = typeof navigator !== 'undefined' ? navigator : undefined
  const geo = nav && 'geolocation' in nav ? nav.geolocation : undefined
  const perms = nav && 'permissions' in nav ? nav.permissions : undefined
  return {
    supported: Boolean(geo),
    secure,
    watchPosition: geo ? (success, error, options) => geo.watchPosition(success, error, options) : undefined,
    clearWatch: geo ? (id) => geo.clearWatch(id) : undefined,
    getCurrentPosition: geo
      ? (success, error, options) => geo.getCurrentPosition(success, error, options)
      : undefined,
    queryPermission: perms?.query
      ? async () => {
          try {
            const result = await perms.query({ name: 'geolocation' as PermissionName })
            return result.state === 'granted' || result.state === 'denied' || result.state === 'prompt'
              ? result.state
              : 'unknown'
          } catch {
            return 'unknown'
          }
        }
      : undefined,
    now: () => Date.now(),
  }
}

interface Waiter {
  resolve: (result: GeoAcquireResult) => void
  timer: ReturnType<typeof setTimeout>
}

/**
 * Owns one geolocation watcher and shares its fixes. A fresh watcher fix is
 * reused instead of starting another GPS request. The watcher is not started
 * at app load while permission is still "prompt": it starts only when the
 * driver asks for a location.
 */
export class GeoAcquirer {
  private env: GeoEnvironment
  private now: () => number
  private timeoutMs: number
  private snapshot: GeoSnapshot = {
    position: null,
    status: 'unknown',
    error: null,
    permission: 'unknown',
    loading: false,
  }
  private listeners = new Set<(snapshot: GeoSnapshot) => void>()
  private watchId: number | null = null
  private started = false
  private waiter: Waiter | null = null
  private inflight: Promise<GeoAcquireResult> | null = null
  private lastErrorCode: number | null = null
  private lastSource: 'watcher' | 'request' | 'none' = 'none'

  constructor(env: GeoEnvironment, options: GeoAcquirerOptions = {}) {
    this.env = env
    this.now = env.now ?? (() => Date.now())
    this.timeoutMs = options.timeoutMs ?? 12_000
  }

  getSnapshot(): GeoSnapshot {
    return this.snapshot
  }

  subscribe(listener: (snapshot: GeoSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(patch: Partial<GeoSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of this.listeners) listener(this.snapshot)
  }

  start(): void {
    if (this.started) return
    this.started = true
    if (!this.env.secure) {
      this.emit({ status: 'unsupported', permission: 'unsupported', error: geoFailureMessage('unsupported') })
      locationDiag('unsupported', { reason: 'insecure-context' })
      return
    }
    if (!this.env.supported || (!this.env.watchPosition && !this.env.getCurrentPosition)) {
      this.emit({ status: 'unsupported', permission: 'unsupported', error: geoFailureMessage('unsupported') })
      locationDiag('unsupported', { reason: 'missing-api' })
      return
    }
    void this.refreshPermission().then((permission) => {
      if (!this.started) return
      this.emit({ permission })
      locationDiag('permission_state', { state: permission, phase: 'start' })
      if (permission === 'denied') {
        this.emit({ status: 'denied', error: geoFailureMessage('denied') })
        return
      }
      // Do not trigger a permission prompt before the driver asks for a fix.
      if (permission === 'granted' && this.env.watchPosition) this.startWatcher()
    })
  }

  stop(): void {
    this.started = false
    if (this.watchId !== null && this.env.clearWatch) this.env.clearWatch(this.watchId)
    this.watchId = null
    if (this.waiter) {
      const waiter = this.waiter
      this.waiter = null
      clearTimeout(waiter.timer)
      waiter.resolve({
        ...this.resultFromState(),
        position: null,
        status: this.snapshot.status === 'unsupported' ? 'unsupported' : 'timeout',
        error: this.snapshot.error ?? geoFailureMessage('timeout'),
      })
    }
    this.inflight = null
  }

  acquire(): Promise<GeoAcquireResult> {
    if (this.inflight) return this.inflight
    const task = this.runAcquire().finally(() => {
      if (this.inflight === task) this.inflight = null
    })
    this.inflight = task
    return task
  }

  private async refreshPermission(): Promise<GeoPermission> {
    if (!this.env.queryPermission) return this.snapshot.permission
    try {
      return await this.env.queryPermission()
    } catch {
      return this.snapshot.permission
    }
  }

  private startWatcher(): void {
    if (this.watchId !== null || !this.env.watchPosition) return
    locationDiag('watch_started', {})
    try {
      this.watchId = this.env.watchPosition(
        (raw) => this.onRawSuccess(raw, 'watcher'),
        (err) => this.onError(err),
        { enableHighAccuracy: true, maximumAge: 1000, timeout: 15_000 },
      )
    } catch {
      this.watchId = null
      this.emit({ status: 'unavailable', error: geoFailureMessage('unavailable') })
    }
  }

  private onRawSuccess(raw: RawGeolocationPosition, source: 'watcher' | 'request'): void {
    const now = this.now()
    const pos = normalizePosition(raw, now)
    if (!pos) {
      this.lastErrorCode = null
      locationDiag('fix_rejected', { source, reason: 'invalid-coordinates' })
      this.emit({
        position: null,
        status: 'unavailable',
        error: 'This device sent an invalid location. Try again.',
      })
      this.resolveWaiter(this.resultFromState())
      return
    }
    const check = assessFix(pos, now)
    this.lastSource = source
    this.lastErrorCode = null
    if (!check.usable) {
      locationDiag('fix_rejected', {
        source,
        reason: check.reason,
        accuracy_m: check.accuracyM,
        age_ms: check.ageMs,
      })
      if (check.reason === 'low-accuracy') {
        this.emit({
          position: pos,
          status: 'unavailable',
          error: `GPS accuracy is too low (about ${Math.round(check.accuracyM ?? 0)} m). Move to an open area and try again.`,
        })
      } else if (check.reason === 'stale') {
        this.emit({ position: pos, status: 'timeout', error: geoFailureMessage('timeout', { stale: true }) })
      } else {
        this.emit({ position: null, status: 'unavailable', error: geoFailureMessage('unavailable') })
      }
      return
    }
    this.emit({ position: pos, status: 'available', error: null, permission: 'granted' })
    locationDiag('fix', {
      source,
      quality: check.quality,
      accuracy_m: check.accuracyM,
      age_ms: check.ageMs,
    })
    this.resolveWaiter(this.resultFromState())
  }

  private onError(err: { code?: number; message?: string }): void {
    const code = typeof err?.code === 'number' ? err.code : null
    const status = geoStatusFromErrorCode(code)
    this.lastErrorCode = code
    locationDiag('error', { code, status, permission: this.snapshot.permission })
    if (status === 'denied') {
      // Browsers end a watch when access is refused. Drop it, so that trying
      // again after location is allowed starts a new one.
      if (this.watchId !== null) this.env.clearWatch?.(this.watchId)
      this.watchId = null
      this.emit({ status, error: geoFailureMessage('denied'), permission: 'denied' })
      this.resolveWaiter(this.resultFromState({ status: 'denied', position: null, pending: false }))
      return
    }
    const current = this.snapshot.position ? assessFix(this.snapshot.position, this.now()) : null
    if (current?.usable) return
    const stale = code === 3 && Boolean(this.snapshot.position)
    this.emit({ status, error: geoFailureMessage(status, { stale }) })
    if (code === 2) {
      this.resolveWaiter(this.resultFromState({ status, position: null }))
    }
  }

  private resultFromState(overrides: Partial<GeoAcquireResult> = {}): GeoAcquireResult {
    const pos = this.snapshot.position
    const check = pos ? assessFix(pos, this.now()) : null
    const usable = Boolean(pos && check?.usable)
    const baseStatus = this.snapshot.status
    const status: GeoStatus = usable
      ? 'available'
      : baseStatus === 'denied' || baseStatus === 'unsupported'
        ? baseStatus
        : baseStatus === 'available' || baseStatus === 'unknown'
          ? 'timeout'
          : baseStatus
    const permission = this.snapshot.permission
    const error = usable
      ? null
      : this.snapshot.error ?? geoFailureMessage(status, {
          pending: permission === 'prompt',
          stale: check?.reason === 'stale',
        })
    return {
      position: usable ? pos : null,
      status,
      permission,
      error,
      errorCode: this.lastErrorCode,
      pending: permission === 'prompt' && !usable,
      approximate: Boolean(usable && check?.approximate),
      ageMs: check?.ageMs ?? null,
      accuracyM: check?.accuracyM ?? null,
      quality: check?.quality ?? 'none',
      source: usable ? this.lastSource : 'none',
      ...overrides,
    }
  }

  private resolveWaiter(result: GeoAcquireResult): void {
    if (!this.waiter) return
    const waiter = this.waiter
    this.waiter = null
    clearTimeout(waiter.timer)
    waiter.resolve(result)
  }

  private onTimeout(): GeoAcquireResult {
    const result = this.resultFromState()
    if (result.position) return result
    const check = this.snapshot.position ? assessFix(this.snapshot.position, this.now()) : null
    const pending = this.snapshot.permission === 'prompt'
    const lowAccuracy = check?.reason === 'low-accuracy' && this.snapshot.error
    const error = lowAccuracy || geoFailureMessage('timeout', {
      pending,
      stale: check?.reason === 'stale',
    })
    return {
      ...result,
      status: lowAccuracy ? 'unavailable' : result.status === 'denied' || result.status === 'unsupported'
        ? result.status
        : 'timeout',
      error,
      pending,
    }
  }

  private async runAcquire(): Promise<GeoAcquireResult> {
    locationDiag('request_started', {
      permission: this.snapshot.permission,
      status: this.snapshot.status,
    })
    if (!this.env.secure || !this.env.supported || (!this.env.watchPosition && !this.env.getCurrentPosition)) {
      this.emit({ status: 'unsupported', permission: 'unsupported', error: geoFailureMessage('unsupported') })
      return this.logResult(this.resultFromState({ status: 'unsupported', position: null }))
    }
    if (!this.started) this.start()
    if (this.snapshot.permission === 'unknown' || this.snapshot.permission === 'denied') {
      // Re-check on retry: the driver may have allowed location in browser
      // settings without reloading the page.
      const permission = await this.refreshPermission()
      if (permission !== 'unknown') this.emit({ permission })
      locationDiag('permission_state', { state: permission, phase: 'acquire' })
    }
    if (this.snapshot.permission === 'denied') {
      this.emit({ status: 'denied', error: geoFailureMessage('denied') })
      return this.logResult(this.resultFromState({ status: 'denied', position: null, pending: false }))
    }
    // Reuse the shared watcher's latest fix while it is fresh.
    const existing = this.resultFromState()
    if (existing.position && (existing.ageMs ?? Infinity) <= GEO_LIMITS.freshMs) return this.logResult(existing)
    this.emit({ loading: true })
    let result: GeoAcquireResult
    if (this.snapshot.permission === 'prompt') locationDiag('permission_prompt_pending', {})
    if (this.env.watchPosition) {
      const watching = this.watchId !== null
      this.startWatcher()
      const waiting = this.waitForFix()
      // A watcher only reports movement, so standing still its fix grows old.
      // Ask once for the present position; without an answer the older fix is
      // returned with approximate=true so the caller can ask the driver first.
      if (watching) this.refreshOnce()
      result = await waiting
    } else {
      result = await this.requestOnce()
    }
    this.emit({ loading: false })
    return this.logResult(result)
  }

  private logResult(result: GeoAcquireResult): GeoAcquireResult {
    locationDiag('request_result', {
      source: result.source,
      status: result.status,
      error_code: result.errorCode,
      permission: result.permission,
      pending: result.pending,
      approximate: result.approximate,
      accuracy_m: result.accuracyM,
      age_ms: result.ageMs,
    })
    return result
  }

  private waitForFix(): Promise<GeoAcquireResult> {
    return new Promise((resolve) => {
      if (this.waiter) {
        const previous = this.waiter
        this.waiter = null
        clearTimeout(previous.timer)
        previous.resolve(this.resultFromState())
      }
      const timer = setTimeout(() => {
        if (this.waiter?.timer !== timer) return
        this.waiter = null
        resolve(this.onTimeout())
      }, this.timeoutMs)
      this.waiter = { resolve, timer }
    })
  }

  private refreshOnce(): void {
    try {
      this.env.getCurrentPosition?.(
        (raw) => this.onRawSuccess(raw, 'request'),
        (err) => {
          this.onError(err)
          // An older fix that still counts is better than waiting any longer.
          const result = this.resultFromState()
          if (result.position) this.resolveWaiter(result)
        },
        { enableHighAccuracy: true, timeout: this.timeoutMs, maximumAge: 0 },
      )
    } catch {
      /* the watcher may still answer */
    }
  }

  private requestOnce(): Promise<GeoAcquireResult> {
    return new Promise((resolve) => {
      let done = false
      const finish = (result: GeoAcquireResult) => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(result)
      }
      const timer = setTimeout(() => finish(this.onTimeout()), this.timeoutMs)
      locationDiag('request_once_started', {})
      try {
        this.env.getCurrentPosition!(
          (raw) => {
            this.onRawSuccess(raw, 'request')
            const result = this.resultFromState()
            if (result.position || result.status === 'unavailable' || result.status === 'timeout') finish(result)
          },
          (err) => {
            this.onError(err)
            finish(this.resultFromState({ position: null }))
          },
          { enableHighAccuracy: true, timeout: this.timeoutMs, maximumAge: 0 },
        )
      } catch {
        finish(this.resultFromState({
          status: 'unavailable',
          position: null,
          error: geoFailureMessage('unavailable'),
        }))
      }
    })
  }
}
