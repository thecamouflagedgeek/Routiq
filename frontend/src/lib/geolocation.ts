/**
 * Shared geolocation validation, freshness checks and acquisition controller.
 *
 * The browser's Geolocation API can return cached coordinates, low-accuracy
 * coordinates, or silently never call back. This module keeps one watcher as
 * the source of truth, validates every reading, persists only the latest valid
 * fix as a clearly-labelled cached value, and never reports a position as live
 * when it is stale, out of range, or too inaccurate.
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

/** Plain-language state shown to drivers. A cached fix is never "live". */
export type LocationLiveness = 'live' | 'cached' | 'stale' | 'unavailable'

export const LOCATION_MESSAGES = {
  getting: 'Getting your current location...',
  blocked: 'Location permission is blocked. Enable location access in your browser settings.',
  unavailable: 'Your location is temporarily unavailable. Trying again...',
  staleCache: 'Using a recently saved location. Waiting for a fresh update.',
  restored: 'Live location restored.',
} as const

export const LOCATION_STORAGE_KEY = 'routiq.lastKnownLocation'

export interface GeoStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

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

/** For a position the driver has agreed to: old or rough, but the best there is. */
export const LAST_KNOWN_LIMITS: Partial<GeoLimits> = {
  recentMs: Number.POSITIVE_INFINITY,
  maxAccuracyM: Number.POSITIVE_INFINITY,
}
/** A reading vaguer than this says which city, not which road. */
const ROUGHEST_M = 10_000
/** How long to wait for a new fix when an earlier one can be used instead. */
const LAST_KNOWN_WAIT_MS = 4_000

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
  /** The latest saved fix, offered only as clearly-labelled cached context. */
  cached: GeoPosition | null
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
  liveness: LocationLiveness
  tracking: boolean
  source: 'watcher' | 'request' | 'none'
  /** `position` is an earlier or rough one, because no good fix came in time. */
  lastKnown?: boolean
}

export interface GeoSnapshot {
  /** Current live fix only. A restored saved fix never appears here. */
  position: GeoPosition | null
  /** Latest saved valid fix, restored on startup as cached (never live). */
  cached: GeoPosition | null
  /** Latest reading too vague to be a live fix, such as a laptop's Wi-Fi position. */
  rough?: GeoPosition | null
  status: GeoStatus
  error: string | null
  lastError: string | null
  permission: GeoPermission
  loading: boolean
  liveness: LocationLiveness
  /** True while the shared position watcher is active. */
  tracking: boolean
  accuracyM: number | null
  timestamp: number | null
  /** Timestamp of the last recovery from cached/stale/error to live. */
  recoveredAt: number | null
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
  storage?: GeoStorage | null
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

/** The best idea of where the driver is: a live fix, else a rough reading from now, else the last saved one. */
export function bestKnown(
  snapshot: Pick<GeoSnapshot, 'position' | 'cached' | 'rough'>,
  now = Date.now(),
): GeoPosition | null {
  const { position, cached, rough } = snapshot
  if (position && assessFix(position, now).usable) return position
  const saved = position && (!cached || (position.timestamp ?? 0) >= (cached.timestamp ?? 0)) ? position : cached
  if (saved && assessFix(saved, now).usable) return saved
  // Speed and heading describe a moment that has passed.
  const still = (p: GeoPosition): GeoPosition => ({ ...p, speed: null, heading: null })
  if (rough && assessFix(rough, now).recent) return still(rough)
  if (saved && assessFix(saved, now, LAST_KNOWN_LIMITS).usable) return still(saved)
  return rough ? still(rough) : null
}

/**
 * Plain message for the dashboard status line. Never shows a trace or a
 * permanent error while a fix is still being acquired. Cached is never live.
 */
export function locationStatusMessage(
  state: {
    liveness: LocationLiveness
    loading: boolean
    error: string | null
    status: GeoStatus
    permission: GeoPermission
    recoveredAt?: number | null
  },
  now = Date.now(),
): string {
  if (state.liveness === 'live') {
    if (state.recoveredAt != null && now - state.recoveredAt >= 0 && now - state.recoveredAt < 6000) {
      return LOCATION_MESSAGES.restored
    }
    return ''
  }
  if (state.permission === 'denied' || /blocked/i.test(state.error ?? '')) return LOCATION_MESSAGES.blocked
  if (state.permission === 'unsupported' || state.status === 'unsupported') {
    return state.error ?? geoFailureMessage('unsupported')
  }
  if (state.loading) return LOCATION_MESSAGES.getting
  if (state.liveness === 'cached') return LOCATION_MESSAGES.staleCache
  if (state.error && /accuracy is too low|invalid location/i.test(state.error)) return state.error
  if (state.liveness === 'stale') return LOCATION_MESSAGES.staleCache
  if (state.status === 'timeout' || state.status === 'unavailable') return LOCATION_MESSAGES.unavailable
  return state.error ?? ''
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
    return LOCATION_MESSAGES.blocked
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

function defaultStorage(): GeoStorage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null
    return window.localStorage
  } catch {
    return null
  }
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
    // The Permissions API is not available everywhere; the geolocation request
    // remains the authoritative test.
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
 * reused instead of starting another GPS request. The latest valid fix is
 * saved locally and restored on startup as cached, never as live.
 */
export class GeoAcquirer {
  private env: GeoEnvironment
  private now: () => number
  private timeoutMs: number
  private storage: GeoStorage | null
  private snapshot: GeoSnapshot
  private listeners = new Set<(snapshot: GeoSnapshot) => void>()
  private watchId: number | null = null
  private watcherToken = 0
  private started = false
  private waiter: Waiter | null = null
  private inflight: Promise<GeoAcquireResult> | null = null
  private lastErrorCode: number | null = null
  private lastSource: 'watcher' | 'request' | 'none' = 'none'
  private staleTimer: ReturnType<typeof setTimeout> | null = null

  constructor(env: GeoEnvironment, options: GeoAcquirerOptions = {}) {
    this.env = env
    this.now = env.now ?? (() => Date.now())
    this.timeoutMs = options.timeoutMs ?? 12_000
    this.storage = options.storage !== undefined ? options.storage : defaultStorage()
    const cached = this.loadCached()
    this.snapshot = this.compute({
      position: null,
      cached,
      status: 'unknown',
      error: null,
      lastError: null,
      permission: 'unknown',
      loading: false,
      liveness: 'unavailable',
      tracking: false,
      accuracyM: null,
      timestamp: cached?.timestamp ?? null,
      recoveredAt: null,
    })
  }

  private loadCached(): GeoPosition | null {
    if (!this.storage) return null
    try {
      const raw = this.storage.getItem(LOCATION_STORAGE_KEY)
      if (!raw) return null
      const data = JSON.parse(raw) as { lat?: number; lon?: number; accuracy_m?: number | null; timestamp?: number }
      const pos = normalizePosition(
        {
          lat: Number(data.lat),
          lon: Number(data.lon),
          accuracy_m: typeof data.accuracy_m === 'number' ? data.accuracy_m : undefined,
          timestamp: typeof data.timestamp === 'number' ? data.timestamp : undefined,
        },
        this.now(),
      )
      if (!pos || !validCoordinates(pos.lat, pos.lon)) return null
      locationDiag('cached_restored', {
        age_ms: Math.max(0, this.now() - (pos.timestamp ?? 0)),
        accuracy_m: accuracyOf(pos),
      })
      return pos
    } catch {
      return null
    }
  }

  private persist(pos: GeoPosition): void {
    if (!this.storage) return
    try {
      this.storage.setItem(
        LOCATION_STORAGE_KEY,
        JSON.stringify({
          lat: pos.lat,
          lon: pos.lon,
          accuracy_m: accuracyOf(pos),
          timestamp: pos.timestamp,
        }),
      )
    } catch {
      /* storage unavailable — live fixes still work for this session */
    }
  }

  private livenessOf(snapshot: GeoSnapshot, now = this.now()): LocationLiveness {
    const pos = snapshot.position
    if (pos) {
      const check = assessFix(pos, now)
      if (check.usable) {
        return (check.ageMs ?? Infinity) <= GEO_LIMITS.freshMs ? 'live' : 'stale'
      }
    }
    if (snapshot.cached) {
      const check = assessFix(snapshot.cached, now)
      return check.usable ? 'cached' : 'stale'
    }
    return 'unavailable'
  }

  private compute(snapshot: GeoSnapshot): GeoSnapshot {
    const now = this.now()
    const liveness = this.livenessOf(snapshot, now)
    const shown = snapshot.position ?? snapshot.cached
    return {
      ...snapshot,
      liveness,
      tracking: this.started && this.watchId !== null,
      accuracyM: shown ? accuracyOf(shown) : null,
      timestamp: shown?.timestamp ?? null,
    }
  }

  private view(): GeoSnapshot {
    return this.compute(this.snapshot)
  }

  /** Mark the current fix stale when it ages past the thresholds. */
  private scheduleStaleCheck(): void {
    if (this.staleTimer != null) {
      clearTimeout(this.staleTimer)
      this.staleTimer = null
    }
    const now = this.now()
    const shown = this.snapshot.position ?? this.snapshot.cached
    if (!shown?.timestamp) return
    const age = Math.max(0, now - shown.timestamp)
    const limits = [GEO_LIMITS.freshMs, GEO_LIMITS.recentMs]
      .map((ms) => ms - age)
      .filter((ms) => ms > 0)
    if (!limits.length) return
    const delay = Math.min(...limits) + 25
    const timer = setTimeout(() => {
      this.staleTimer = null
      this.expireStale()
    }, delay)
    // A background freshness timer must never keep a test process alive.
    ;(timer as unknown as { unref?: () => void }).unref?.()
    this.staleTimer = timer
  }

  private expireStale(): void {
    const now = this.now()
    const patch: Partial<GeoSnapshot> = {}
    const pos = this.snapshot.position
    if (pos) {
      const check = assessFix(pos, now)
      if (!check.usable) {
        // Keep the service alive and retain the fix as cached, never live.
        patch.position = null
        patch.cached = this.newer(this.snapshot.cached, pos)
        if (this.snapshot.status === 'available') {
          patch.status = 'timeout'
          patch.error = geoFailureMessage('timeout', { stale: true })
        }
        locationDiag('fix_stale', { age_ms: check.ageMs, accuracy_m: check.accuracyM })
      }
    }
    this.emit(patch)
  }

  private newer(a: GeoPosition | null, b: GeoPosition | null): GeoPosition | null {
    if (!a) return b
    if (!b) return a
    return (b.timestamp ?? 0) >= (a.timestamp ?? 0) ? b : a
  }

  getSnapshot(): GeoSnapshot {
    return this.view()
  }

  subscribe(listener: (snapshot: GeoSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(patch: Partial<GeoSnapshot>): void {
    this.snapshot = this.compute({ ...this.snapshot, ...patch })
    for (const listener of this.listeners) listener(this.snapshot)
    this.scheduleStaleCheck()
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.snapshot = this.compute(this.snapshot)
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
      locationDiag('service_started', { tracking: this.watchId !== null, cached: Boolean(this.snapshot.cached) })
      if (permission === 'denied') {
        this.emit({ status: 'denied', error: LOCATION_MESSAGES.blocked, position: null })
        return
      }
      // Do not trigger a permission prompt before the driver asks for a fix.
      // Where the Permissions API is missing ("unknown"), a saved fix shows the
      // driver used location before, so watching can resume without a prompt.
      if (this.env.watchPosition && (permission === 'granted' || (permission === 'unknown' && this.snapshot.cached))) {
        this.startWatcher()
      }
    })
  }

  stop(): void {
    this.started = false
    this.watcherToken += 1
    if (this.watchId !== null) {
      locationDiag('watch_stopped', { reason: 'owner-ended' })
      if (this.env.clearWatch) this.env.clearWatch(this.watchId)
    }
    this.watchId = null
    if (this.staleTimer != null) {
      clearTimeout(this.staleTimer)
      this.staleTimer = null
    }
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
    this.snapshot = this.compute(this.snapshot)
  }

  /**
   * Revalidate when the tab returns to the foreground: reflect revocation,
   * restart a missing watcher and refresh an ageing fix.
   */
  handleForeground(): void {
    if (!this.started) return
    locationDiag('foreground', { tracking: this.watchId !== null, liveness: this.view().liveness })
    void this.refreshPermission().then((permission) => {
      if (!this.started) return
      // A real fix already proved permission; a stale "prompt" answer from the
      // optional Permissions API must not stop foreground revalidation.
      const effective = permission === 'prompt' && this.snapshot.permission === 'granted'
        ? 'granted'
        : permission
      if (permission !== 'unknown' && effective !== permission) {
        locationDiag('permission_state', { state: effective, phase: 'foreground', reported: permission })
      } else {
        if (permission !== 'unknown') this.emit({ permission })
        locationDiag('permission_state', { state: permission, phase: 'foreground' })
      }
      if (effective === 'denied') {
        if (this.watchId !== null) {
          if (this.env.clearWatch) this.env.clearWatch(this.watchId)
          this.watchId = null
          locationDiag('watch_stopped', { reason: 'permission-revoked' })
        }
        this.emit({
          status: 'denied',
          permission: 'denied',
          error: LOCATION_MESSAGES.blocked,
          lastError: LOCATION_MESSAGES.blocked,
          position: null,
        })
        return
      }
      if (effective === 'prompt') return
      const wasDenied = this.snapshot.status === 'denied'
      if (wasDenied) this.emit({ status: 'unknown', error: null })
      if (this.env.watchPosition && this.watchId === null) this.startWatcher()
      const current = this.snapshot.position ? assessFix(this.snapshot.position, this.now()) : null
      const fresh = Boolean(current?.usable && (current.ageMs ?? Infinity) <= GEO_LIMITS.freshMs)
      if (!fresh && !this.snapshot.loading && this.env.getCurrentPosition) this.refreshOnce()
    })
  }

  acquire(): Promise<GeoAcquireResult> {
    if (this.inflight) return this.inflight
    const task = this.runAcquire().finally(() => {
      if (this.inflight === task) this.inflight = null
    })
    this.inflight = task
    return task
  }

  /**
   * Like acquire(), but never empty-handed when the driver has been located
   * before: after a short wait the last known or a rough position is returned,
   * marked lastKnown. The search for a live fix goes on in the background.
   */
  async locate(waitMs = LAST_KNOWN_WAIT_MS): Promise<GeoAcquireResult> {
    const live = this.acquire()
    let timer: ReturnType<typeof setTimeout> | undefined
    let unsubscribe = () => {}
    const patience = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        const settle = () => { if (bestKnown(this.snapshot, this.now())) resolve(null) }
        unsubscribe = this.subscribe(settle)
        settle()
      }, waitMs)
    })
    const result = await Promise.race([live, patience])
    clearTimeout(timer)
    unsubscribe()
    if (result?.position) return result
    const position = bestKnown(this.snapshot, this.now())
    if (!position) return result ?? live
    const check = assessFix(position, this.now(), LAST_KNOWN_LIMITS)
    return {
      ...(result ?? this.resultFromState()),
      position,
      approximate: check.approximate,
      ageMs: check.ageMs,
      accuracyM: check.accuracyM,
      quality: check.quality,
      lastKnown: !assessFix(position, this.now()).usable,
    }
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
    const token = ++this.watcherToken
    locationDiag('watch_started', { tracker: token })
    try {
      this.watchId = this.env.watchPosition(
        (raw) => this.onRawSuccess(raw, 'watcher', token),
        (err) => this.onError(err, token),
        { enableHighAccuracy: true, maximumAge: 1000, timeout: 15_000 },
      )
      this.snapshot = this.compute(this.snapshot)
    } catch {
      this.watchId = null
      this.emit({ status: 'unavailable', error: LOCATION_MESSAGES.unavailable, lastError: LOCATION_MESSAGES.unavailable })
    }
  }

  private onRawSuccess(
    raw: RawGeolocationPosition,
    source: 'watcher' | 'request',
    token = this.watcherToken,
  ): void {
    if (token !== this.watcherToken) return
    const now = this.now()
    const pos = normalizePosition(raw, now)
    if (!pos) {
      this.lastErrorCode = null
      locationDiag('fix_rejected', { source, reason: 'invalid-coordinates' })
      const existing = this.snapshot.position ? assessFix(this.snapshot.position, now) : null
      if (existing?.usable) {
        this.emit({ lastError: 'This device sent an invalid location. Try again.' })
        return
      }
      const error = 'This device sent an invalid location. Try again.'
      this.emit({ position: null, status: 'unavailable', error, lastError: error })
      this.resolveWaiter(this.resultFromState())
      return
    }
    const check = assessFix(pos, now)
    this.lastSource = source
    if (!check.usable) {
      locationDiag('fix_rejected', {
        source,
        reason: check.reason,
        accuracy_m: check.accuracyM,
        age_ms: check.ageMs,
      })
      if (check.reason === 'low-accuracy' && (check.accuracyM ?? Infinity) <= ROUGHEST_M) this.snapshot = { ...this.snapshot, rough: pos }
      const existing = this.snapshot.position ? assessFix(this.snapshot.position, now) : null
      if (existing?.usable) {
        // One poor reading must not throw away a good live fix.
        this.emit({ lastError: this.rejectionMessage(check, pos) })
        this.resolveWaiter(this.resultFromState())
        return
      }
      const error = this.rejectionMessage(check, pos)
      if (check.reason === 'low-accuracy') {
        this.emit({ position: null, status: 'unavailable', error, lastError: error })
      } else if (check.reason === 'stale') {
        this.emit({
          position: null,
          cached: this.newer(this.snapshot.cached, pos),
          status: 'timeout',
          error,
          lastError: error,
        })
      } else {
        this.emit({ position: null, status: 'unavailable', error, lastError: error })
      }
      return
    }
    this.lastErrorCode = null
    const prior = this.snapshot
    const hadPrior = Boolean(prior.cached || prior.status === 'unavailable' || prior.status === 'timeout' || prior.status === 'denied')
    const recoveredAt = hadPrior ? now : prior.recoveredAt
    this.persist(pos)
    this.emit({
      position: pos,
      cached: pos,
      status: 'available',
      error: null,
      lastError: null,
      permission: 'granted',
      recoveredAt,
    })
    locationDiag('fix', {
      source,
      quality: check.quality,
      accuracy_m: check.accuracyM,
      age_ms: check.ageMs,
      recovered: hadPrior,
    })
    if (hadPrior) locationDiag('recovered', { accuracy_m: check.accuracyM })
    this.resolveWaiter(this.resultFromState())
  }

  private rejectionMessage(check: FixAssessment, _pos: GeoPosition): string {
    if (check.reason === 'low-accuracy') {
      return `GPS accuracy is too low (about ${Math.round(check.accuracyM ?? 0)} m). Move to an open area and try again.`
    }
    if (check.reason === 'stale') return geoFailureMessage('timeout', { stale: true })
    return geoFailureMessage('unavailable')
  }

  private onError(err: { code?: number; message?: string }, token = this.watcherToken): void {
    if (token !== this.watcherToken) return
    const code = typeof err?.code === 'number' ? err.code : null
    const status = geoStatusFromErrorCode(code)
    this.lastErrorCode = code
    locationDiag('error', { code, status, permission: this.snapshot.permission, tracking: this.watchId !== null })
    if (status === 'denied') {
      // Browsers end a watch when access is refused. Drop it, so that trying
      // again after location is allowed starts a new one.
      if (this.watchId !== null) this.env.clearWatch?.(this.watchId)
      this.watchId = null
      this.emit({
        status,
        error: LOCATION_MESSAGES.blocked,
        lastError: LOCATION_MESSAGES.blocked,
        permission: 'denied',
        position: null,
      })
      this.resolveWaiter(this.resultFromState({ status: 'denied', position: null, pending: false }))
      return
    }
    const current = this.snapshot.position ? assessFix(this.snapshot.position, this.now()) : null
    if (current?.usable) {
      // Temporary GPS trouble: keep the watcher alive and the fix usable.
      this.emit({ lastError: geoFailureMessage(status, { stale: code === 3 }) })
      return
    }
    const stale = code === 3 && Boolean(this.snapshot.position || this.snapshot.cached)
    const error = status === 'timeout'
      ? geoFailureMessage('timeout', { stale: Boolean(this.snapshot.position) })
      : geoFailureMessage(status)
    this.emit({ status, error, lastError: error })
    if (code === 2) {
      this.resolveWaiter(this.resultFromState({ status, position: null }))
    }
    void stale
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
    const view = this.view()
    return {
      position: usable ? pos : null,
      cached: this.snapshot.cached,
      status,
      permission,
      error,
      errorCode: this.lastErrorCode,
      pending: permission === 'prompt' && !usable,
      approximate: Boolean(usable && check?.approximate),
      ageMs: check?.ageMs ?? null,
      accuracyM: check?.accuracyM ?? null,
      quality: check?.quality ?? 'none',
      liveness: view.liveness,
      tracking: view.tracking,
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
    const last = this.snapshot.position ?? this.snapshot.cached
    const check = last ? assessFix(last, this.now()) : null
    const pending = this.snapshot.permission === 'prompt'
    const lowAccuracy = Boolean(
      this.snapshot.error && (/accuracy is too low/.test(this.snapshot.error) || check?.reason === 'low-accuracy'),
    )
    const error = lowAccuracy
      ? (this.snapshot.error ?? geoFailureMessage('unavailable'))
      : geoFailureMessage('timeout', {
          pending,
          stale: check?.reason === 'stale' || /too old/.test(this.snapshot.error ?? ''),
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
      liveness: this.view().liveness,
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
      if (this.env.queryPermission) {
        this.emit({ status: 'denied', error: LOCATION_MESSAGES.blocked })
        return this.logResult(this.resultFromState({ status: 'denied', position: null, pending: false }))
      }
      // No Permissions API: the geolocation request is the only test. One
      // explicit retry can recover after the driver changes browser settings.
      this.emit({ permission: 'unknown', status: 'unknown', error: null })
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
      liveness: result.liveness,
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
    const token = this.watcherToken
    try {
      this.env.getCurrentPosition?.(
        (raw) => this.onRawSuccess(raw, 'request', token),
        (err) => {
          this.onError(err, token)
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
      const token = this.watcherToken
      locationDiag('request_once_started', {})
      try {
        this.env.getCurrentPosition!(
          (raw) => {
            this.onRawSuccess(raw, 'request', token)
            const result = this.resultFromState()
            if (result.position || result.status === 'unavailable' || result.status === 'timeout') finish(result)
          },
          (err) => {
            this.onError(err, token)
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

/** A report's GPS evidence. An old or rough fix still marks the place, so the
 *  report is sent as a plain point instead of being refused by the server. */
export function reportLocation(at: { lat: number; lon: number; accuracy_m?: number; location_timestamp?: number }, now = Date.now()) {
  const { lat, lon, accuracy_m, location_timestamp } = at
  // The server accepts 45 s and 100 m; leave time for the request to arrive.
  const fresh = accuracy_m != null && accuracy_m <= 100 && location_timestamp != null && now - location_timestamp <= 35_000
  return fresh ? { lat, lon, accuracy_m, location_timestamp } : { lat, lon }
}
