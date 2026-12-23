/**
 * Explicitly simulated emergency-call state helpers.
 *
 * The demo NEVER places a real call, opens a dialing URL or sends an SMS.
 * Keeping the warning and state machine here makes the boundary between the
 * demo and any future real emergency integration easy to see and test.
 */

export const DEMO_CALL_WARNING =
  "DEMO SIMULATION — NO EMERGENCY CALL HAS BEEN PLACED."

export const DEMO_EMERGENCY_NUMBER = "112"
export const SIM_CALL_RINGING_MS = 1400
export const SIM_CALL_CONNECTED_MS = 4200

export type SimCallPhase = "calling" | "ringing" | "connected"

export interface SimCallState {
  phase: SimCallPhase
  startedAt: number
}

/** State for an elapsed time in the simulated call (no side effects). */
export function simCallPhaseAt(elapsedMs: number): SimCallPhase {
  if (elapsedMs >= SIM_CALL_CONNECTED_MS) return "connected"
  if (elapsedMs >= SIM_CALL_RINGING_MS) return "ringing"
  return "calling"
}

export function simCallStatusLabel(phase: SimCallPhase): string {
  if (phase === "connected") return "Connected (demo simulation only)"
  if (phase === "ringing") return "Ringing…"
  return "Calling…"
}

/** True only for the local simulation; never invokes any external action. */
export function isSimulatedCall(state: SimCallState | null | undefined): boolean {
  return Boolean(state && typeof state.startedAt === "number")
}
