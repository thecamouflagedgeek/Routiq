<<<<<<< Updated upstream
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  Car,
  CheckCircle2,
  ClipboardCopy,
  ExternalLink,
  Loader2,
  MapPin,
  Navigation,
  PhoneCall,
  Share2,
  Siren,
} from 'lucide-react'
import { MapView } from '../components/map/MapView'
import { PillButton, SectionLabel, Spinner } from '../components/ui'
import { DEFAULT_MAP_CENTER } from '../config'
import { useCountdown } from '../hooks/useCountdown'
import { useGeolocation } from '../hooks/useGeolocation'
import { api } from '../services/api'
import type { EmergencyResponse } from '../types'

type Mode = 'idle' | 'crash' | 'active'

export function Emergency({ onGoDashboard }: { onGoDashboard: () => void }) {
  const [mode, setMode] = useState<Mode>('idle')
  const [emergency, setEmergency] = useState<EmergencyResponse | null>(null)
  const [activating, setActivating] = useState(false)
  const [sharing, setSharing] = useState<'ok' | 'copied' | null>(null)
  const [recovered, setRecovered] = useState(false)
  const geo = useGeolocation()

  const location = geo.position ?? { lat: DEFAULT_MAP_CENTER[0], lon: DEFAULT_MAP_CENTER[1] }
  const countdown = useCountdown(emergency?.countdown_seconds ?? 60)

  useEffect(() => {
    if (mode === 'active' && emergency) countdown.reset(emergency.countdown_seconds)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, emergency?.activated_at])

  const activate = useCallback(async () => {
    setActivating(true)
    try {
      const res = await api.activateEmergency(location.lat, location.lon)
      setEmergency(res)
      setMode('active')
      countdown.reset(res.countdown_seconds)
    } catch (e) {
      console.error(e)
    } finally {
      setActivating(false)
    }
  }, [location, countdown])

  const share = useCallback(async () => {
    if (!emergency) return
    const text = `Emergency detected.\nCurrent location: ${emergency.map_link}`
    try {
      if (navigator.share) {
        await navigator.share({ title: 'RoadSafe AI — Emergency', text, url: emergency.map_link })
        setSharing('ok')
      } else {
        await navigator.clipboard.writeText(text)
        setSharing('copied')
      }
    } catch {
      /* share cancelled */
    } finally {
      setTimeout(() => setSharing(null), 2500)
    }
  }, [emergency])

  const ring = useMemo(() => {
    const total = emergency?.countdown_seconds ?? 60
    const remaining = Math.max(0, countdown.remaining)
    const r = 62
    const circ = 2 * Math.PI * r
    return { total, remaining, circ, filled: (remaining / total) * circ }
  }, [emergency, countdown.remaining])

  return (
    <div
      className="min-h-screen pb-28 transition-colors overflow-y-auto"
      style={{ background: 'var(--bg)', color: 'var(--text)' }}
    >
      <div className="mx-auto pt-16 sm:pt-24 max-w-6xl px-4">

        {/* Header */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-red-600 text-white shadow-lg">
              <Siren size={20} />
            </span>
            <div>
              <h1 className="text-2xl font-extrabold tracking-tight" style={{ color: 'var(--text)' }}>
                {mode === 'active' ? 'EMERGENCY MODE' : 'Emergency Response'}
              </h1>
              <p className="text-xs" style={{ color: 'var(--text-3)' }}>
                {mode === 'active'
                  ? 'Response active — nearest hospitals ranked by road ETA.'
                  : 'When seconds matter, you shouldn’t be searching for a number.'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {mode === 'active' && emergency && (
              <div className="rounded-full bg-red-500/10 px-4 py-2 text-sm font-bold text-red-500 border border-red-500/20">
                {emergency.emergency_number} · {emergency.region}
              </div>
            )}
            <button
              onClick={onGoDashboard}
              className="cursor-pointer rounded-full px-4 py-2 text-xs font-bold transition-all shadow-sm"
              style={{
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                color: 'var(--text)',
              }}
            >
              Back to Ride
            </button>
          </div>
        </div>

        <div className="grid gap-5 lg:grid-cols-[1fr_380px]">

          {/* Map */}
          <div
            className="relative h-[260px] sm:h-[400px] lg:h-[520px] overflow-hidden rounded-2xl border shadow-sm"
            style={{ borderColor: 'var(--border)' }}
          >
            <MapView
              center={[location.lat, location.lon]}
              zoom={13}
              userLocation={location}
              hospitals={mode === 'active' ? emergency?.hospitals ?? [] : undefined}
              showHospitals={mode === 'active'}
            />
            {mode === 'idle' && (
              <div
                className="absolute left-3 top-3 z-[1000] rounded-xl px-3 py-2 text-xs font-semibold shadow backdrop-blur-md"
                style={{
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  color: 'var(--text)',
                }}
              >
                <MapPin size={11} className="mr-1 inline text-blue-500" />
                Your location{geo.position ? '' : ' (demo location)'}
              </div>
            )}
          </div>

          {/* Right Panel */}
          <div className="space-y-4">
            {mode === 'idle' && (
              <section
                className="rounded-2xl p-5 shadow-sm border"
                style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
              >
                <SectionLabel>Crash detection</SectionLabel>
                <h2 className="mt-1.5 text-lg font-bold" style={{ color: 'var(--text)' }}>Simulate a collision</h2>
                <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--text-3)' }}>
                  In a real vehicle, accelerometer spikes would trigger this. For the demo, simulate it — then activate emergency response in one tap.
                </p>
                <PillButton variant="red" className="mt-4 w-full" onClick={() => setMode('crash')}>
                  <Car size={15} /> SIMULATE CRASH
                </PillButton>
                <p className="mt-3 text-[10px] leading-relaxed" style={{ color: 'var(--text-4)' }}>
                  Pipeline: sensor spike → velocity change → potential crash → driver confirmation → emergency mode.
                </p>
=======
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, CarFront, Check, ExternalLink, LoaderCircle, MapPin, Phone, Share2 } from "lucide-react";
import { MapView } from "../components/map/MapView";
import { Button, IconButton } from "../components/ui";
import { DEFAULT_MAP_CENTER, DEV_LOCATION } from "../config";
import { useCountdown } from "../hooks/useCountdown";
import { useGeolocation } from "../hooks/useGeolocation";
import { formatMinutes } from "../lib/geo";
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

export function Emergency({ onGoDashboard, dark }: { onGoDashboard: () => void; dark: boolean }) {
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
  const geo = useGeolocation();

  const lastRecalc = useRef(0);
  const recalcInFlight = useRef(false);
  // Bumped on cancel and on every new lookup, so late answers are ignored.
  const run = useRef(0);

  const known: Point | null = geo.position ?? DEV_LOCATION;
  const location = demoLocation ? DEMO_LOCATION : known ?? DEMO_LOCATION;
  const hospital = emergency?.hospitals.find((h) => h.id === hospitalId) ?? null;
  const number = emergency?.emergency_number ?? "112";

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

  const cancel = useCallback(() => {
    run.current++;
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
>>>>>>> Stashed changes
              </section>
            </>
          )}

<<<<<<< Updated upstream
            {mode === 'active' && emergency && (
              <>
                {/* Countdown */}
                <section
                  className="rounded-2xl border border-red-500/20 p-5 text-center shadow-sm"
                  style={{ background: 'var(--surface)' }}
                >
                  <div className="relative mx-auto h-[140px] w-[140px]">
                    <svg width={140} height={140} className="-rotate-90">
                      <circle cx={70} cy={70} r={58} fill="none" stroke="rgba(239,68,68,0.2)" strokeWidth={8} />
                      <circle
                        cx={70}
                        cy={70}
                        r={58}
                        fill="none"
                        stroke="#ef4444"
                        strokeWidth={8}
                        strokeLinecap="round"
                        strokeDasharray={`${ring.filled} ${ring.circ}`}
                        className="transition-all duration-1000 ease-linear"
                      />
                    </svg>
                    <div className="absolute inset-0 flex flex-col items-center justify-center">
                      <span className="text-[10px] font-bold uppercase tracking-widest text-red-500">Response active</span>
                      <span className="text-2xl font-black tabular-nums" style={{ color: 'var(--text)' }}>
                        {String(Math.floor(ring.remaining / 60)).padStart(2, '0')}:
                        {String(ring.remaining % 60).padStart(2, '0')}
                      </span>
                      <span className="text-[9px]" style={{ color: 'var(--text-4)' }}>until ETA estimate refreshes</span>
                    </div>
                  </div>
                  <div
                    className="mt-3 rounded-xl p-3 text-left border"
                    style={{ background: 'var(--bg-2)', borderColor: 'var(--border)' }}
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span style={{ color: 'var(--text-3)' }}>Nearest hospital</span>
                      <span className="font-bold" style={{ color: 'var(--text)' }}>
                        {emergency.hospitals[0]?.name ?? '—'}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-xs">
                      <span style={{ color: 'var(--text-3)' }}>Estimated road ETA</span>
                      <span className="text-lg font-black text-red-500">{emergency.hospitals[0]?.eta_min} min</span>
                    </div>
                  </div>
=======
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
                    <a href={`tel:${hospital.phone}`} className="mt-1 flex min-h-[44px] items-center gap-2 text-sm font-semibold" style={{ color: "var(--accent-ink)" }}><Phone size={16} /> Call the hospital</a>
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
>>>>>>> Stashed changes
                </section>
              )}
            </>
          )}
          <p role="status" className="mt-2 text-sm" style={{ color: "var(--text-2)" }}>{shareNote}</p>
        </div>

<<<<<<< Updated upstream
                {/* Actions */}
                <section
                  className="rounded-2xl p-4 shadow-sm border"
                  style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
                >
                  <SectionLabel>One-tap actions</SectionLabel>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <a
                      href={`tel:${emergency.emergency_number}`}
                      className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-red-600 py-3 text-xs font-bold text-white hover:bg-red-500 shadow-md"
                    >
                      <PhoneCall size={14} /> Call {emergency.emergency_number}
                    </a>
                    <button
                      onClick={share}
                      className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl py-3 text-xs font-bold text-white shadow-md"
                      style={{ background: 'var(--text)' }}
                    >
                      {sharing === 'copied' ? <ClipboardCopy size={14} /> : sharing === 'ok' ? <CheckCircle2 size={14} /> : <Share2 size={14} />}
                      {sharing === 'copied' ? 'Copied!' : sharing === 'ok' ? 'Shared!' : 'Share location'}
                    </button>
                    <a
                      href={emergency.map_link}
                      target="_blank"
                      rel="noreferrer"
                      className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl py-3 text-xs font-semibold border transition-all"
                      style={{ background: 'var(--bg-2)', borderColor: 'var(--border)', color: 'var(--text)' }}
                    >
                      <ExternalLink size={13} /> Open map
                    </a>
                    <button
                      onClick={() => setMode('idle')}
                      className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl py-3 text-xs font-semibold border text-red-500 transition-all"
                      style={{ background: 'var(--bg-2)', borderColor: 'var(--border)' }}
                    >
                      Cancel mode
                    </button>
                  </div>
                </section>
              </>
            )}

            {/* Hospital Ranking List */}
            {mode === 'active' && emergency && (
              <section
                className="rounded-2xl p-4 shadow-sm border max-h-64 overflow-y-auto slim-scroll"
                style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
              >
                <SectionLabel>Ranked Hospitals ({emergency.hospitals.length})</SectionLabel>
                <div className="mt-2 space-y-2">
                  {emergency.hospitals.map((h, i) => (
                    <div
                      key={h.id}
                      className="flex items-center justify-between rounded-xl p-2.5 border"
                      style={{ background: 'var(--bg-2)', borderColor: 'var(--border)' }}
                    >
                      <div>
                        <div className="text-xs font-bold" style={{ color: 'var(--text)' }}>
                          {i + 1}. {h.name}
                        </div>
                        <div className="text-[10px]" style={{ color: 'var(--text-4)' }}>
                          {h.distance_km.toFixed(1)} km · {h.type}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-sm font-black text-red-500">{h.eta_min} min</div>
                        <div className="text-[9px] font-semibold text-green-500">Fastest ETA</div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
=======
        <div className="shrink-0 border-t px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3" style={{ borderColor: "var(--border)" }}>
          <a href={`tel:${number}`} className="flex min-h-[60px] items-center justify-center gap-2.5 rounded-2xl bg-red-600 text-lg font-semibold text-white active:scale-[0.98]">
            <Phone size={21} /> Call {number}
          </a>
>>>>>>> Stashed changes
        </div>
      </div>
    </div>
  )
}
