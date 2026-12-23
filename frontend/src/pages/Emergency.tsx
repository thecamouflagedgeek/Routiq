import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, CarFront, Check, ExternalLink, LoaderCircle, MapPin, Phone, Share2 } from "lucide-react";
import { MapView } from "../components/map/MapView";
import { Button, IconButton } from "../components/ui";
import { DEFAULT_MAP_CENTER, DEV_LOCATION } from "../config";
import { useCountdown } from "../hooks/useCountdown";
import { useGeolocation } from "../hooks/useGeolocation";
import { formatMinutes } from "../lib/geo";
import { assessFix } from "../lib/geolocation";
import {
  DEMO_CALL_WARNING,
  SIM_CALL_CONNECTED_MS,
  SIM_CALL_RINGING_MS,
  isSimulatedCall,
  simCallStatusLabel,
  type SimCallState,
} from "../lib/emergencyDemo";
import { api, friendlyError } from "../services/api";
import type { EmergencyResponse, EmergencyRoute, Hospital, LatLng } from "../types";

type Mode = "idle" | "confirm" | "loading" | "active";
type Point = { lat: number; lon: number };

const DEMO_LOCATION: Point = { lat: DEFAULT_MAP_CENTER[0], lon: DEFAULT_MAP_CENTER[1] };
/** Time to say "I am OK" after a simulated crash before help is looked up. */
const CRASH_CONFIRM_S = 10;
const STEP_TEXT = {
  location: "Finding your location",
  hospitals: "Finding hospitals near you",
  routing: "Working out the fastest way there",
} as const;

// Distance (meters) from the drawn route that triggers a route recalculation.
const ROUTE_DEVIATION_M = 250;
// Minimum time between automatic route recalculations (avoid API spam).
const ROUTE_RECALC_COOLDOWN_MS = 20_000;
/** Minimum distance (meters) from a point to a polyline, in local meters. */
function distanceToRouteMeters(
  pos: { lat: number; lon: number },
  geometry: LatLng[],
): number {
  const R = 6371000;
  const latRef = (pos.lat * Math.PI) / 180;
  const toLocal = ([lat, lon]: LatLng) => ({
    x: (((lon - pos.lon) * Math.PI) / 180) * R * Math.cos(latRef),
    y: (((lat - pos.lat) * Math.PI) / 180) * R,
  });
  const distToSegment = (
    p: { x: number; y: number },
    a: { x: number; y: number },
    b: { x: number; y: number },
  ) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
    let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  };
  let min = Infinity;
  for (let i = 0; i < geometry.length - 1; i++) {
    min = Math.min(
      min,
      distToSegment(
        { x: 0, y: 0 },
        toLocal(geometry[i]),
        toLocal(geometry[i + 1]),
      ),
    );
  }
  return min;
}

export function Emergency({ onGoDashboard, dark, autoDemo = false }: { onGoDashboard: () => void; dark: boolean; autoDemo?: boolean }) {
  const [mode, setMode] = useState<Mode>("idle");
  const [step, setStep] = useState<keyof typeof STEP_TEXT>("location");
  const [emergency, setEmergency] = useState<EmergencyResponse | null>(null);
  const [navRoute, setNavRoute] = useState<EmergencyRoute | null>(null);
  const [hospitalId, setHospitalId] = useState<string | null>(null);
  const [demoLocation, setDemoLocation] = useState(false);
  const [error, setError] = useState<"location" | "service" | null>(null);
  const [errorText, setErrorText] = useState("");
  const [routeFailed, setRouteFailed] = useState(false);
  const [shareNote, setShareNote] = useState("");
  /** Simulated 112 call experience. This never dials, sends SMS or calls out. */
  const [simCall, setSimCall] = useState<SimCallState | null>(null);
  const [activationNote, setActivationNote] = useState("");
  const simCallRef = useRef(false);
  const autoStartedRef = useRef(false);
  const geo = useGeolocation();

  const lastRecalc = useRef(0);
  const recalcInFlight = useRef(false);
  // Bumped on cancel and on every new lookup, so late answers are ignored.
  const run = useRef(0);

  // Only a usable live fix (or an explicit development override) is treated
  // as the current location. The automatic demo never invents a position.
  const live = geo.position && assessFix(geo.position).usable ? geo.position : null;
  const known: Point | null = live ?? DEV_LOCATION;
  const location = demoLocation ? DEMO_LOCATION : known ?? DEMO_LOCATION;
  const hospital = emergency?.hospitals.find((h) => h.id === hospitalId) ?? null;
  const number = emergency?.emergency_number ?? "112";

  const startSimulatedCall = useCallback((note?: string) => {
    if (simCallRef.current) return
    simCallRef.current = true
    setActivationNote(note ?? "Please stop safely if you can. I understand. Activating emergency assistance.")
    setSimCall({ phase: "calling", startedAt: Date.now() })
  }, []);

  const routeTo = useCallback(async (from: Point, to: Hospital) => {
    const token = run.current;
    lastRecalc.current = Date.now();
    setRouteFailed(false);
    try {
      const next = await api.getEmergencyRoute([from.lat, from.lon], [to.lat, to.lon], to.id);
      if (token === run.current) setNavRoute(next);
    } catch {
      if (token === run.current) setRouteFailed(true);
    }
  }, []);

  const activate = useCallback(
    async (useDemo: boolean) => {
      const token = ++run.current;
      setError(null);
      setEmergency(null);
      setNavRoute(null);
      setHospitalId(null);
      setDemoLocation(useDemo);
      setStep("location");
      setMode("loading");
      const here = useDemo ? DEMO_LOCATION : known ?? (await geo.getPosition());
      if (token !== run.current) return;
      if (!here) {
        setError("location");
        setMode("idle");
        return;
      }
      try {
        setStep("hospitals");
        const response = await api.activateEmergency(here.lat, here.lon);
        if (token !== run.current) return;
        setEmergency(response);
        const nearest = response.hospitals[0];
        if (nearest) {
          setStep("routing");
          setHospitalId(nearest.id);
          await routeTo(here, nearest);
          if (token !== run.current) return;
        }
        setMode("active");
      } catch (err) {
        if (token !== run.current) return;
        setError("service");
        setErrorText(friendlyError(err, "Hospital search is not answering."));
        setMode("idle");
      }
    },
    [geo, known, routeTo],
  );

  // Automatic activation from an explicit emergency request: no extra button
  // press. Starting the demo call state is local-only; hospital lookup uses
  // the latest valid GPS position when one exists.
  useEffect(() => {
    if (!autoDemo || autoStartedRef.current) return;
    autoStartedRef.current = true;
    startSimulatedCall();
    void activate(false);
  }, [autoDemo, activate, startSimulatedCall]);

  const simStartedAt = simCall?.startedAt;
  useEffect(() => {
    if (!simStartedAt) return;
    const ringing = window.setTimeout(() => {
      setSimCall((s) => (s && s.phase === "calling" ? { ...s, phase: "ringing" } : s));
    }, SIM_CALL_RINGING_MS);
    const connected = window.setTimeout(() => {
      setSimCall((s) => (s ? { ...s, phase: "connected" } : s));
    }, SIM_CALL_CONNECTED_MS);
    return () => {
      window.clearTimeout(ringing);
      window.clearTimeout(connected);
    };
  }, [simStartedAt]);

  const cancel = useCallback(() => {
    run.current++;
    simCallRef.current = false;
    setSimCall(null);
    setActivationNote("");
    setMode("idle");
    setEmergency(null);
    setNavRoute(null);
    setHospitalId(null);
    setDemoLocation(false);
    setError(null);
  }, []);

  const crash = useCountdown(CRASH_CONFIRM_S, () => {
    if (mode === "confirm") void activate(false);
  });

  // Arrival times drift with traffic, so the ranking is refreshed on a timer.
  const refresh = useCountdown(emergency?.countdown_seconds ?? 60, () => void refreshTimes());
  const resetRefresh = refresh.reset;
  async function refreshTimes() {
    if (mode !== "active") return;
    const token = run.current;
    try {
      const response = await api.activateEmergency(location.lat, location.lon);
      if (token !== run.current) return;
      setEmergency(response);
      if (hospitalId && !response.hospitals.some((h) => h.id === hospitalId)) {
        const nearest = response.hospitals[0];
        setHospitalId(nearest?.id ?? null);
        setNavRoute(null);
        if (nearest) void routeTo(location, nearest);
      }
    } catch {
      // Keep the last times on screen and try again next round.
      if (token === run.current) resetRefresh();
    }
  }
  const activatedAt = emergency?.activated_at;
  const refreshEvery = emergency?.countdown_seconds;
  useEffect(() => {
    if (mode === "active" && activatedAt) resetRefresh(refreshEvery);
  }, [mode, activatedAt, refreshEvery, resetRefresh]);

  // Recalculate only when the driver leaves the route, at most every 20 s.
  useEffect(() => {
    if (mode !== "active" || demoLocation || !navRoute || !hospital || !geo.position) return;
    const due = Date.now() - lastRecalc.current > ROUTE_RECALC_COOLDOWN_MS;
    if (!due || recalcInFlight.current) return;
    if (distanceToRouteMeters(geo.position, navRoute.geometry) <= ROUTE_DEVIATION_M) return;
    recalcInFlight.current = true;
    void routeTo(geo.position, hospital).finally(() => {
      recalcInFlight.current = false;
    });
  }, [geo.position, mode, demoLocation, navRoute, hospital, routeTo]);

  useEffect(() => {
    if (!shareNote) return;
    const timer = window.setTimeout(() => setShareNote(""), 4000);
    return () => window.clearTimeout(timer);
  }, [shareNote]);

  const share = async () => {
    // Only ever share a real position, never the demo one.
    const here = known ?? (await geo.getPosition());
    if (!here) {
      setShareNote("We can’t see your location, so there is nothing to share. Allow location access and try again.");
      return;
    }
    const link = `https://www.google.com/maps?q=${here.lat},${here.lon}`;
    const text = `I need help. My location: ${link}`;
    if (navigator.share) {
      try {
        await navigator.share({ title: "Emergency location from Routiq", text });
      } catch {
        // The driver closed the share sheet.
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setShareNote("Location copied. Paste it into a message.");
    } catch {
      setShareNote(`Could not copy. Your location is ${here.lat.toFixed(5)}, ${here.lon.toFixed(5)}.`);
    }
  };

  const center = useMemo<[number, number]>(() => [location.lat, location.lon], [location.lat, location.lon]);
  const directions = hospital
    ? `https://www.google.com/maps/dir/?api=1&origin=${location.lat},${location.lon}&destination=${hospital.lat},${hospital.lon}`
    : null;

  return (
    <div className="flex h-dvh flex-col lg:flex-row-reverse" style={{ background: "var(--surface)" }}>
      <div className="relative h-[34dvh] shrink-0 lg:h-full lg:flex-1">
        <MapView
          key={`${center[0].toFixed(2)},${center[1].toFixed(2)}`}
          center={center}
          zoom={13}
          userLocation={known || demoLocation ? location : null}
          hospitals={emergency?.hospitals.filter((h) => h.id !== hospitalId)}
          showHospitals={mode === "active"}
          emergencyRoute={navRoute}
          emergencyDestinationName={hospital?.name ?? "Hospital"}
          dark={dark}
        />
        {demoLocation && (
          <p className="absolute left-3 top-3 z-[1000] rounded-full px-3 py-1.5 text-xs font-semibold" style={{ background: "var(--surface)", boxShadow: "var(--shadow-sm)" }}>
            Demo location, not yours
          </p>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col lg:w-[440px] lg:flex-none lg:border-r" style={{ borderColor: "var(--border)" }}>
        <header className="flex shrink-0 items-center gap-1 px-2 pt-2 lg:pt-4">
          <IconButton label="Back to map" onClick={onGoDashboard}><ArrowLeft size={20} /></IconButton>
          <h1 className="text-xl font-semibold">Emergency</h1>
          {mode === "active" && <button type="button" onClick={cancel} className="ml-auto min-h-[44px] cursor-pointer px-3 text-sm font-semibold" style={{ color: "var(--text-3)" }}>Cancel</button>}
        </header>

        <div className="slim-scroll min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-2">
          {isSimulatedCall(simCall) && simCall && (
            <section
              role="status"
              aria-label="Simulated emergency call"
              className="mb-4 rounded-2xl border p-4"
              style={{ borderColor: "var(--ink-critical)", background: "var(--surface-2)" }}
            >
              <p className="text-xs font-bold tracking-wide" style={{ color: "var(--ink-critical)" }}>
                {DEMO_CALL_WARNING}
              </p>
              <p className="mt-2 flex items-center gap-2 text-lg font-semibold">
                <LoaderCircle
                  size={20}
                  className={simCall.phase === "connected" ? "opacity-60" : "animate-spin"}
                  style={{ color: "var(--ink-critical)" }}
                />
                Calling {number}...
              </p>
              <p className="mt-1 text-sm font-medium">Emergency assistance activated.</p>
              <p className="mt-1 text-sm" style={{ color: "var(--text-2)" }}>
                Simulated call status: {simCallStatusLabel(simCall.phase)}
              </p>
              <p className="mt-1 text-sm" style={{ color: "var(--text-2)" }}>
                Emergency state: Active (demo simulation)
              </p>
              <p className="mt-1 text-sm" style={{ color: "var(--text-2)" }}>
                Current location: {known ? `${known.lat.toFixed(5)}, ${known.lon.toFixed(5)}` : "Unavailable"}
              </p>
              <p className="mt-1 text-sm" style={{ color: "var(--text-2)" }}>
                Location sharing:{" "}
                {known
                  ? "Location available for manual sharing — nothing was sent automatically."
                  : "Unavailable — share your area verbally."}
              </p>
              <p className="mt-2 text-xs leading-relaxed" style={{ color: "var(--text-3)" }}>
                {activationNote}{" "}
                This is a demonstration only. No telephone call, SMS or message has been sent to emergency services.
              </p>
            </section>
          )}
          {mode === "idle" && (
            <>
              {error && (
                <div role="alert" className="mb-4 rounded-2xl p-4" style={{ background: "var(--accent-soft)" }}>
                  <p className="font-semibold">{error === "location" ? "We can’t see your location" : "Hospital search failed"}</p>
                  <p className="mt-1 text-sm leading-relaxed" style={{ color: "var(--text-2)" }}>
                    {error === "location" ? "Allow location access in your browser and try again." : errorText} If you need help now, call {number}.
                  </p>
                  <button type="button" onClick={() => void activate(true)} className="mt-1 min-h-[44px] cursor-pointer text-sm font-semibold" style={{ color: "var(--accent-ink)" }}>
                    Try it with a demo location in Mumbai
                  </button>
                </div>
              )}
              <p className="text-[15px] leading-relaxed" style={{ color: "var(--text-2)" }}>
                If anyone is hurt, call first. Then find the fastest hospital to reach by road.
              </p>
              <Button className="mt-4 min-h-[56px] w-full text-base" onClick={() => void activate(false)}>
                <MapPin size={19} /> {error ? "Try again" : "Find nearest hospital"}
              </Button>
              <Button variant="outline" className="mt-3 min-h-[52px] w-full" onClick={() => void share()}>
                <Share2 size={17} /> Share my location
              </Button>
              {!known && <p className="mt-2 text-sm" style={{ color: "var(--text-3)" }}>{geo.error ? "Location access is off." : "Looking for your location…"}</p>}

              <section className="mt-7 border-t pt-5" style={{ borderColor: "var(--border)" }}>
                <h2 className="text-base font-semibold">Crash detection demo</h2>
                <p className="mt-1 text-sm leading-relaxed" style={{ color: "var(--text-3)" }}>
                  After a hard impact, Routiq asks if you are OK. With no answer in {CRASH_CONFIRM_S} seconds, it finds a hospital for you.
                </p>
                <Button variant="quiet" className="mt-3 w-full" onClick={() => { crash.reset(CRASH_CONFIRM_S); setMode("confirm"); }}>
                  <CarFront size={18} /> Simulate a crash
                </Button>
              </section>
            </>
          )}

          {mode === "confirm" && (
            <div role="alertdialog" aria-labelledby="crash-title" className="pt-3 text-center">
              <h2 id="crash-title" className="text-3xl font-semibold">Are you OK?</h2>
              <p className="mt-2 text-[15px]" style={{ color: "var(--text-2)" }}>We noticed a hard impact. Finding help in</p>
              <p className="my-3 font-display text-7xl font-semibold tabular-nums" style={{ color: "var(--ink-critical)" }}>{crash.remaining}</p>
              <Button variant="quiet" className="min-h-[60px] w-full text-lg" onClick={() => { crash.pause(); cancel(); }}>I’m OK</Button>
              <Button className="mt-3 min-h-[56px] w-full text-base" onClick={() => { crash.pause(); void activate(false); }}>Find help now</Button>
            </div>
          )}

          {mode === "loading" && (
            <div role="status" className="pt-4">
              <p className="flex items-center gap-3 text-lg font-semibold"><LoaderCircle size={22} className="animate-spin" style={{ color: "var(--accent-ink)" }} />{STEP_TEXT[step]}</p>
              <div className="mt-5 space-y-3"><div className="skeleton h-16" /><div className="skeleton h-16" /><div className="skeleton h-16" /></div>
              <Button variant="quiet" className="mt-5 w-full" onClick={cancel}>Cancel</Button>
            </div>
          )}

          {mode === "active" && emergency && (
            <>
              {hospital ? (
                <section>
                  <p className="text-sm" style={{ color: "var(--text-3)" }}>{hospital.id === emergency.hospitals[0].id ? "Fastest hospital to reach" : "Your chosen hospital"}</p>
                  <div className="mt-1 flex items-start justify-between gap-4">
                    <h2 className="text-2xl font-semibold leading-tight">{hospital.name}</h2>
                    <p className="shrink-0 font-display text-2xl font-semibold tabular-nums">{hospital.eta_min != null ? formatMinutes(hospital.eta_min) : `${hospital.distance_km.toFixed(1)} km`}</p>
                  </div>
                  {hospital.address && <p className="mt-1 text-sm leading-relaxed" style={{ color: "var(--text-3)" }}>{hospital.address}</p>}
                  {routeFailed && <p role="alert" className="mt-2 text-sm" style={{ color: "var(--ink-moderate)" }}>The route could not be drawn here. Directions still work.</p>}
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    <a href={directions!} target="_blank" rel="noreferrer" className="flex min-h-[52px] items-center justify-center gap-2 rounded-2xl bg-[var(--blue)] text-sm font-semibold text-[var(--on-accent)]"><ExternalLink size={17} /> Directions</a>
                    <Button variant="quiet" className="min-h-[52px]" onClick={() => void share()}><Share2 size={17} /> Share</Button>
                  </div>
                  {hospital.phone && hospital.phone !== number && (
                    <p className="mt-1 flex min-h-[44px] items-center gap-2 text-sm" style={{ color: "var(--text-2)" }}>
                      <Phone size={16} /> Hospital phone: {hospital.phone} (demo — no call placed)
                    </p>
                  )}
                </section>
              ) : (
                <p className="text-[15px] leading-relaxed">No hospitals found within {emergency.search_radius_km} km. Call {number} and share your location.</p>
              )}

              {emergency.hospitals.length > 1 && (
                <section className="mt-6">
                  <div className="flex items-baseline justify-between gap-3">
                    <h3 className="text-base font-semibold">All nearby hospitals</h3>
                    <p className="text-xs tabular-nums" style={{ color: "var(--text-3)" }}>{refresh.running ? `Times update in ${refresh.remaining} s` : "Updating times…"}</p>
                  </div>
                  <ul className="mt-2">
                    {emergency.hospitals.map((h) => (
                      <li key={h.id}>
                        <button
                          type="button"
                          aria-pressed={h.id === hospitalId}
                          onClick={() => {
                            setHospitalId(h.id);
                            setNavRoute(null);
                            void routeTo(location, h);
                          }}
                          className="-mx-2 flex min-h-[60px] w-[calc(100%+16px)] cursor-pointer items-center gap-3 rounded-2xl px-2 text-left hover:bg-[var(--bg-2)]"
                          style={{ background: h.id === hospitalId ? "var(--accent-soft)" : undefined }}
                        >
                          <span className="flex w-5 shrink-0 justify-center">{h.id === hospitalId && <Check size={18} style={{ color: "var(--accent-ink)" }} />}</span>
                          <span className="min-w-0 flex-1">
                            <span className="line-clamp-2 text-sm font-semibold leading-snug">{h.name}</span>
                            <span className="block text-xs tabular-nums" style={{ color: "var(--text-3)" }}>{h.distance_km.toFixed(1)} km{h.source === "demo" ? " · sample data" : ""}</span>
                          </span>
                          <span className="shrink-0 text-sm font-semibold tabular-nums">{h.eta_min != null ? `${h.eta_source === "estimated" ? "about " : ""}${formatMinutes(h.eta_min)}` : "Time unknown"}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
          <p role="status" className="mt-2 text-sm" style={{ color: "var(--text-2)" }}>{shareNote}</p>
        </div>

        <div className="shrink-0 border-t px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3" style={{ borderColor: "var(--border)" }}>
          <button
            type="button"
            onClick={() => {
              startSimulatedCall();
              if (mode === "idle") void activate(false);
            }}
            className="flex min-h-[60px] w-full cursor-pointer items-center justify-center gap-2.5 rounded-2xl bg-red-600 text-lg font-semibold text-white active:scale-[0.98]"
          >
            <Phone size={21} /> {simCall ? `Simulated call to ${number} in progress` : `Call ${number} (demo simulation)`}
          </button>
          <p className="mt-2 text-center text-xs" style={{ color: "var(--text-3)" }}>
            Demo only — no real call is placed.
          </p>
        </div>
      </div>
    </div>
  )
}
