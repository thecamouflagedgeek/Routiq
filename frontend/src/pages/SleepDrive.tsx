import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Mic, MicOff, Pause, Play, Square } from "lucide-react";
import { CriticalAlert } from "../components/CriticalAlert";
import { Button, IconButton, RiskBadge, ScoreGauge, Switch } from "../components/ui";
import { LANGUAGES } from "../config";
import { useFatigue, type EmergencyActivationOptions } from "../hooks/useFatigue";
import { useGeolocation } from "../hooks/useGeolocation";
import { assessFix } from "../lib/geolocation";
import type { RiskLevel, RoadContext } from "../types";

const DRIVER_RISK: Record<string, RiskLevel> = {
  NORMAL: "SAFE",
  ATTENTION: "MODERATE",
  ELEVATED: "HIGH",
  HIGH_CONCERN: "CRITICAL",
};
const ATTENTION_TEXT: Record<RiskLevel, string> = {
  SAFE: "You sound alert",
  MODERATE: "Your answers are slowing down",
  HIGH: "You sound tired. Plan a break soon",
  CRITICAL: "Stop and rest as soon as it is safe",
};
const QUICK_REPLIES = ["I’m fine", "I’m getting tired", "I need a break"];

export function SleepDrive({
  onGoDashboard,
  onGoEmergency,
}: {
  onGoDashboard: () => void;
  onGoEmergency: (opts?: EmergencyActivationOptions) => void;
}) {
  const f = useFatigue(onGoEmergency);
  const setRoadContext = f.setRoadContext;
  const geo = useGeolocation();
  const storedCtxLoaded = useRef(false);
  const storedCtxRef = useRef<RoadContext | null>(null);
  if (!storedCtxLoaded.current) {
    storedCtxLoaded.current = true;
    try {
      const raw = localStorage.getItem("roadsafe.roadContext");
      if (raw) {
        const parsed = JSON.parse(raw) as RoadContext;
        if (parsed && typeof parsed === "object") storedCtxRef.current = parsed;
      }
    } catch {
      /* noop */
    }
  }

  // Merge the active route/destination/journey context persisted by the
  // Dashboard with the driver's live position so "coffee shop near me",
  // "rest stop on my route" and "how far to my destination?" all work here.
  useEffect(() => {
    const base = storedCtxRef.current;
    const hasStatus = geo.status !== "unknown";
    if (!base && !geo.position && !hasStatus) {
      setRoadContext(null);
      return;
    }
    const merged: RoadContext = { ...(base ?? {}) };
    const check = geo.position ? assessFix(geo.position) : null;
    if (geo.position && check?.usable) {
      merged.lat = geo.position.lat;
      merged.lon = geo.position.lon;
      merged.location_accuracy_m = geo.position.accuracy_m ?? geo.position.accuracy ?? undefined;
      merged.location_timestamp = geo.position.timestamp;
      merged.gps_status = check.approximate ? "stale" : "available";
    } else if (geo.liveness === "cached" || geo.liveness === "stale") {
      // A restored saved fix is never sent as the current live position.
      merged.gps_status = "stale";
    } else if (hasStatus) {
      merged.gps_status = geo.status;
    }
    setRoadContext(merged);
  }, [geo.position, geo.status, geo.liveness, setRoadContext]);

  const [typed, setTyped] = useState("");
  const idle = f.phase === "idle";
  const waiting = f.phase === "waiting";
  const settling = f.phase === "starting" || f.phase === "intro";
  const measured = !idle && f.driver.baseline_samples + f.driver.missed_responses > 0;
  const risk = DRIVER_RISK[f.driver.state] ?? "SAFE";

  const status = f.phase === "paused"
    ? "Paused"
    : f.awaitingLanguage
      ? "Choose a language"
      : f.speaking
        ? "Routiq is speaking"
        : f.phase === "analyzing"
          ? "Checking your answer"
          : f.micBlocked
            ? "Microphone is off"
            : f.listening
              ? "Listening"
              : "Tap the microphone to talk";

  // Replies outside a check-in are only in the history, not in `question`.
  const spoken = f.history.filter((turn) => turn.role !== "driver").at(-1)?.text || f.question;
  const prompt = f.awaitingLanguage
    ? "Which language should I speak?"
    : spoken || (settling ? "Getting ready…" : "I’ll check in with you shortly.");

  const say = (text: string) => {
    if (waiting) f.demoReply(text);
    else f.driverSays(text);
  };

  const stop = f.journey?.temporary_destination;
  const destination = f.journey?.original_destination;
  const reportedSeverity = f.lastAction?.severity ?? f.lastAction?.fatigue_severity;
  const card = { background: "var(--surface)", borderColor: "var(--border)" };

  return (
    <div className="min-h-dvh pb-10" style={{ background: "var(--bg)", color: "var(--text)" }}>
      <header className="sticky top-0 z-[1200] border-b pt-[env(safe-area-inset-top)]" style={card}>
        <div className="mx-auto flex h-14 max-w-5xl items-center gap-1 px-2">
          <IconButton label="Back to map" onClick={onGoDashboard}><ArrowLeft size={20} /></IconButton>
          <h1 className="text-xl font-semibold">Sleep Drive</h1>
        </div>
      </header>

      <div className="mx-auto grid max-w-5xl gap-4 px-4 pt-4 lg:grid-cols-[1.4fr_1fr] lg:gap-6 lg:pt-6">
        <section className="flex min-w-0 flex-col rounded-[28px] border p-5 lg:min-h-[480px] lg:p-8" style={card} aria-label="Check-in">
          {idle ? (
            <div className="my-auto">
              <h2 className="max-w-[16ch] text-3xl font-semibold leading-tight lg:text-4xl">Someone to keep you awake</h2>
              <p className="mt-3 max-w-md text-[15px] leading-relaxed" style={{ color: "var(--text-2)" }}>
                Routiq talks with you while you drive. If your answers get slow or stop, it tells you to take a break.
              </p>
              <Button className="mt-6 min-h-[60px] w-full text-base sm:w-auto sm:px-8" onClick={f.start}><Play size={18} fill="currentColor" /> Start Sleep Drive</Button>
              <p className="mt-3 text-sm" style={{ color: "var(--text-3)" }}>Needs your microphone. Start it before you set off.</p>
            </div>
          ) : (
            <>
              <div className="my-auto py-2 text-center">
                <p role="status" className="text-sm font-semibold" style={{ color: f.micBlocked ? "var(--ink-moderate)" : "var(--accent-ink)" }}>{status}</p>
                <p aria-live="polite" className={`mx-auto mt-3 min-h-[84px] max-w-lg ${prompt.length > 120 ? "text-base font-medium leading-relaxed" : "text-xl font-semibold leading-snug lg:text-2xl"}`}>
                  {prompt}
                </p>

                {f.awaitingLanguage ? (
                  <div className="my-5 flex flex-wrap justify-center gap-2" role="group" aria-label="Languages">
                    {LANGUAGES.filter((l) => l.code !== "auto").map((language) => (
                      <Button key={language.code} variant="outline" onClick={() => say(language.native)}>{language.label}</Button>
                    ))}
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={f.pushToTalk}
                      disabled={!f.micSupported || f.phase === "paused"}
                      aria-label="Talk to Routiq"
                      className="mx-auto mt-5 flex h-24 w-24 cursor-pointer items-center justify-center rounded-full transition-colors active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
                      style={{ background: f.listening ? "var(--blue)" : "var(--accent-soft)", color: f.listening ? "var(--on-accent)" : "var(--accent-ink)" }}
                    >
                      {f.micBlocked ? <MicOff size={34} /> : <Mic size={34} />}
                    </button>
                    <p className="mt-3 h-5 text-sm tabular-nums" style={{ color: "var(--text-3)" }}>{waiting ? `${f.elapsed.toFixed(0)} s` : ""}</p>
                  </>
                )}
              </div>

              {(f.micBlocked || !f.micSupported) && !f.awaitingLanguage && f.phase !== "paused" && (
                <div className="mb-5 rounded-2xl p-4" style={{ background: "var(--surface-2)" }}>
                  <p className="text-sm leading-relaxed">{f.micSupported ? "Allow microphone access to talk hands-free. While parked, you can answer here." : "This browser has no microphone support. While parked, you can answer here."}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {QUICK_REPLIES.map((text) => <Button key={text} variant="outline" className="px-4" onClick={() => say(text)}>{text}</Button>)}
                  </div>
                  <form
                    className="mt-2 flex gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (!typed.trim()) return;
                      say(typed.trim());
                      setTyped("");
                    }}
                  >
                    <label htmlFor="sleep-reply" className="sr-only">Type an answer</label>
                    <input id="sleep-reply" value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="Type an answer" autoComplete="off" className="min-h-[48px] min-w-0 flex-1 rounded-2xl border px-4 text-base" style={card} />
                    <button type="submit" disabled={!typed.trim()} className="min-h-[48px] cursor-pointer rounded-2xl bg-[var(--blue)] px-5 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50">Send</button>
                  </form>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                {f.phase === "paused"
                  ? <Button className="min-h-[56px]" onClick={f.resume}><Play size={18} /> Resume</Button>
                  : <Button variant="quiet" className="min-h-[56px]" onClick={f.pause}><Pause size={18} /> Pause</Button>}
                <Button variant="quiet" className="min-h-[56px]" onClick={f.stop}><Square size={16} /> End</Button>
              </div>
            </>
          )}
        </section>

        <div className="min-w-0 space-y-4">
          {(destination || stop) && (
            <section className="rounded-[24px] border p-5" style={card} aria-label="Journey">
              <p className="font-semibold">{stop ? `${f.journey?.stop_status === "arrived" ? "Stopped at" : "Stopping at"} ${stop.title}` : `On the way to ${destination}`}</p>
              <p className="mt-0.5 text-sm" style={{ color: "var(--text-3)" }}>
                {[f.journey?.active_route && `${f.journey.active_route.distance_km.toFixed(1)} km`, stop && destination && `then on to ${destination}`].filter(Boolean).join(", ")}
              </p>
              {f.journey?.pending_permanent_change && <p className="mt-2 text-sm font-medium" style={{ color: "var(--ink-moderate)" }}>Change destination to {f.journey.pending_permanent_change}? Say “yes” to confirm.</p>}
              {stop && f.journey?.stop_status !== "ended" && (
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <Button onClick={() => f.driverSays("Resume my journey")}>Resume</Button>
                  <Button variant="outline" onClick={() => f.driverSays("Cancel the stop")}>Cancel stop</Button>
                </div>
              )}
            </section>
          )}

          <section className="rounded-[24px] border p-5" style={card} aria-label="Attention">
            <div className="flex items-center gap-5">
              <ScoreGauge score={measured ? Math.round(f.driver.engagement * 100) : null} caption="Attention" size={96} />
              <div>
                <h2 className="text-base font-semibold">Attention</h2>
                <p className="mt-0.5 text-sm leading-relaxed" style={{ color: "var(--text-3)" }}>
                  {measured ? `${ATTENTION_TEXT[risk]}.` : idle ? "Starts with your first answer." : "Waiting for your first answer."}
                </p>
                {measured && <RiskBadge level={risk} className="mt-2" />}
              </div>
            </div>
            {(f.lastAction?.type === "fatigue_check" || f.lastAction?.fatigue_severity) && (
              <p role="alert" className="mt-4 rounded-2xl p-3 text-sm font-medium leading-relaxed" style={{ background: "var(--surface-2)", color: reportedSeverity === "severe" ? "var(--ink-critical)" : "var(--ink-moderate)" }}>
                {reportedSeverity === "severe" ? "You said you are very tired. Pull over safely and stop driving." : "You said you are tired. Plan a break soon."}
              </p>
            )}
          </section>

          {!idle && (
            <section className="rounded-[24px] border p-5" style={card} aria-label="Conversation">
              <h2 className="text-base font-semibold">Conversation</h2>
              {f.aiAvailable === false && <p className="mt-1 text-sm" style={{ color: "var(--text-3)" }}>AI replies are unavailable, so Routiq is using its built-in ones.</p>}
              <ul className="slim-scroll mt-3 max-h-72 space-y-2 overflow-y-auto pr-2">
                {f.history.length === 0 && <li className="text-sm" style={{ color: "var(--text-3)" }}>What you and Routiq say shows up here.</li>}
                {f.history.slice(-10).map((turn, i) => (
                  <li key={`${turn.at}-${i}`} className={`flex ${turn.role === "driver" ? "justify-end" : ""}`}>
                    <span className="max-w-[85%] rounded-2xl px-3.5 py-2 text-sm leading-relaxed" style={{ background: turn.role === "driver" ? "var(--accent-soft)" : "var(--bg-2)" }}>
                      <span className="sr-only">{turn.role === "driver" ? "You: " : "Routiq: "}</span>{turn.text}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="rounded-[24px] border px-5 py-2" style={card} aria-label="Voice settings">
            <Switch checked={f.ttsEnabled} onChange={f.setTts} label="Speak out loud" hint="Off shows check-ins as text only" />
            <Switch checked={f.aiEnabled} onChange={f.setAi} label="AI conversation" hint="Off uses built-in check-ins only" />
          </section>
        </div>
      </div>

      {f.phase === "alert" && <CriticalAlert onRecover={f.recover} onEmergency={() => onGoEmergency()} onEnd={f.stop} />}
    </div>
  )
}
