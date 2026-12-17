/**
 * Development-only voice pipeline diagnostics.
 *
 * Logs stage timestamps and audio measurements so a failed interaction can be
 * traced (mic active -> context running -> samples -> VAD onset -> recording
 * -> endpoint -> STT -> transcript accepted/rejected -> processing). Raw PCM
 * and transcript text are never recorded; only lengths, RMS, phases and
 * rejection reasons are emitted. In production this is a complete no-op.
 */
export interface VoiceDiagDetail {
  [key: string]: string | number | boolean
}

export interface VoiceDiagEvent {
  ts: number
  stage: string
  detail?: VoiceDiagDetail
}

const enabled = (() => {
  try {
    return import.meta.env?.DEV === true
  } catch {
    return false
  }
})()

const MAX_EVENTS = 300
const events: VoiceDiagEvent[] = []

export function voiceDiag(stage: string, detail?: VoiceDiagDetail): void {
  if (!enabled) return
  const event: VoiceDiagEvent = { ts: Math.round(performance.now()), stage, detail }
  events.push(event)
  if (events.length > MAX_EVENTS) events.shift()
  console.debug(`[voice] ${stage}`, detail ?? {})
}

export function voiceDiagReport(): VoiceDiagEvent[] {
  return [...events]
}

export function clearVoiceDiag(): void {
  events.length = 0
}