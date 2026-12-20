<<<<<<< Updated upstream
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  List,
  MapPin,
  MapPinned,
  Pause,
  Play,
  Plus,
  RotateCcw,
  ShieldCheck,
  Square,
} from 'lucide-react'
import L from 'leaflet'
import { BookingCard } from '../components/BookingCard'
import { DriveHUD } from '../components/DriveHUD'
import { HazardForm } from '../components/HazardForm'
import { MapView } from '../components/map/MapView'
import { PlaceAutocomplete } from '../components/PlaceAutocomplete'
import { SavedPlaces } from '../components/SavedPlaces'
import { SegmentPanel } from '../components/SegmentPanel'
import { SectionLabel } from '../components/ui'
import { DEFAULT_END, DEFAULT_START, RISK_META, SEVERITY_META } from '../config'
import { useFatigue } from '../hooks/useFatigue'
import { useGeolocation } from '../hooks/useGeolocation'
import { useSimulation } from '../hooks/useSimulation'
import { api } from '../services/api'
import type { Hazard, HazardType, Place, RouteResponse, Segment } from '../types'

type PickMode = 'start' | 'end' | 'hazard' | null

export function Dashboard({
  onOpenEmergency,
  initialReport = false,
  dark,
}: {
  onOpenEmergency: () => void
  initialReport?: boolean
  dark?: boolean
}) {
  const [start, setStart] = useState<Place | null>(DEFAULT_START)
  const [end, setEnd] = useState<Place | null>(DEFAULT_END)
  const [route, setRoute] = useState<RouteResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState<Segment | null>(null)
  const [hazards, setHazards] = useState<Hazard[]>([])
  const [showList, setShowList] = useState(false)
  const [pickMode, setPickMode] = useState<PickMode>(null)
  const [reportOpen, setReportOpen] = useState(false)
  const [reportLocation, setReportLocation] = useState<{ lat: number; lon: number } | null>(null)
  const [reportPreset, setReportPreset] = useState<{ type?: HazardType } | undefined>(undefined)
  const [fullscreen, setFullscreen] = useState(false)
  const mapRef = useRef<L.Map | null>(null)
  const geo = useGeolocation()

  // ── simulation ──────────────────────────────────────────────────────────
  const { sim, start: simStart, pause: simPause, resume: simResume, reset: simReset } = useSimulation(route)
  const isSimulating = sim.phase === 'running' || sim.phase === 'paused'

  // ── fatigue (Sleep Drive running in background during sim) ───────────────
  const fatigue = useFatigue()
=======
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { MapPin } from "lucide-react";
import { LngLatBounds, type Map as MapLibreMap } from "maplibre-gl";
import { BottomSheet, type SheetSnap } from "../components/BottomSheet";
import { CriticalAlert } from "../components/CriticalAlert";
import { HazardForm } from "../components/HazardForm";
import type { MemoryLayer } from "../components/map/MemoryMarkers";
import { MapView } from "../components/map/MapView";
import type { Track } from "../components/map/RouteLayers";
import { ItemCard } from "../components/memories/ItemCard";
import { JourneyEditor } from "../components/memories/JourneyEditor";
import { JourneySummary } from "../components/memories/JourneySummary";
import { isSelected, type MapItem } from "../components/memories/mapItem";
import { MemoriesView, type MemoryFilter } from "../components/memories/MemoriesView";
import { PlaceEditor } from "../components/memories/PlaceEditor";
import { SuggestionCard } from "../components/memories/SuggestionCard";
import type { CameraMode, Insets, MapNavigation, Orientation } from "../components/map/mapTypes";
import { AvatarPicker } from "../components/navigation/AvatarPicker";
import { NavAlert, NavBanner, type HazardAhead } from "../components/navigation/NavBanner";
import { NavControls, RecenterButton } from "../components/navigation/NavControls";
import { NavPanel } from "../components/navigation/NavPanel";
import { NavSearch } from "../components/navigation/NavSearch";
import { Wordmark } from "../components/Navbar";
import { PlanningContent } from "../components/PlanningContent";
import { RouteBreakdown, SegmentPanel } from "../components/SegmentPanel";
import { RoutiqAssist } from "../components/RoutiqAssist";
import { Button, Modal } from "../components/ui";
import { DEFAULT_END, DEFAULT_START, RISK_META } from "../config";
import { useEdges } from "../hooks/useEdges";
import { useFatigue } from "../hooks/useFatigue";
import { useGeolocation } from "../hooks/useGeolocation";
import { useJourneyRecorder } from "../hooks/useJourneyRecorder";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { useNavigation, type NavMode } from "../hooks/useNavigation";
import { useNavVoice } from "../hooks/useNavVoice";
import { usePlaceSuggestions } from "../hooks/usePlaceSuggestions";
import { useSimulation } from "../hooks/useSimulation";
import { useWakeLock } from "../hooks/useWakeLock";
import { useWakeWord } from "../hooks/useWakeWord";
import { loadAvatar, saveAvatar } from "../lib/avatars";
import { cumulativeM, distanceM, formatDistance, hazardsAlongRoute } from "../lib/geo";
import { findAt, toPlace, type Journey, type SavedPlace } from "../lib/memories";
import { buildRouteLine, projectOnRoute, type NavFix } from "../lib/navigation";
import { afterWakePhrase } from "../lib/wakePhrase";
import { roadAt, warningLabel } from "../lib/warnings";
import { api, friendlyError } from "../services/api";
import { memories as currentMemories, saveJourney, savePlace, useMemories } from "../services/memoryStore";
import { recordPlaceVisit } from "../services/places";
import { preferences, usePreferences } from "../services/preferences";
import type {
  Hazard,
  JourneyState,
  Place,
  RiskLevel,
  RoadContext,
  RouteResponse,
  Segment,
} from "../types";
import { RoutePlanner, type RouteField } from "./RoutePlanner";

type PickMode = RouteField | "hazard" | "save" | null;

const JOURNEY_KEY = "roadsafe.activeJourney";

interface StoredJourney {
  state: JourneyState
  route: RouteResponse | null
}

function readStoredJourney(): StoredJourney | null {
  try {
    const raw = localStorage.getItem(JOURNEY_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as StoredJourney | JourneyState
    const state = (parsed as { state?: JourneyState }).state ?? (parsed as JourneyState)
    if (!state || typeof state.session_id !== "string") return null
    const route = (parsed as { route?: RouteResponse | null }).route ?? null
    return { state, route }
  } catch {
    return null
  }
}

/** Announce a hazard once the vehicle is this close to it. */
const HAZARD_PROXIMITY_M = 500;
const ALERT_MS = 7000;
/** Resting height of the planning sheet on phones, as a share of the screen. */
const SHEET_HALF = 0.56;
/** Further than this from the route, the driver is asked before navigation starts. */
const START_NEAR_M = 150;
/** Wait between attempts to find a new route after leaving the old one. */
const REROUTE_EVERY_MS = 15000;
/** Real driving is viewed close up; the sped-up demo needs more road in view. */
const NAV_ZOOM = { live: 16.8, demo: 15.4 } as const;

type StartIssue = { kind: "no-gps"; text: string } | { kind: "far"; distance: number; lat: number; lon: number };

/** Load the hazards in a circle that covers the whole route. */
function fetchRouteHazards(route: RouteResponse): Promise<Hazard[]> {
  const box = new LngLatBounds();
  for (const [lat, lon] of route.geometry) box.extend([lon, lat]);
  const center = box.getCenter();
  const corner = box.getNorthEast();
  const radius = distanceM([center.lat, center.lng], [corner.lat, corner.lng]) + 400;
  return api.getHazards(center.lat, center.lng, Math.ceil(Math.min(radius, 50000)), 60);
}

/** A named place for coordinates; the coordinates stay usable without a name. */
async function placeAt(lat: number, lon: number, fallbackName: string): Promise<Place> {
  let name = fallbackName;
  let address = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
  try {
    const found = await api.reverseGeocode(lat, lon);
    name = found.name || name;
    address = found.formattedAddress || address;
  } catch {
    // Offline or unknown spot: keep the fallback.
  }
  return { label: name, name, sublabel: address, formattedAddress: address, lat, lon, city: "" };
}

function pointPlace(point: [number, number] | RouteResponse["start"], label: string): Place {
  return { label, name: label, sublabel: "", lat: point[0], lon: point[1], city: "" };
}

export function Dashboard({
  onOpenEmergency,
  reportOpen,
  onOpenReport,
  onCloseReport,
  memoriesOpen,
  onOpenMemories,
  onCloseMemories,
  dark,
  nav,
  onDockHiddenChange,
}: {
  onOpenEmergency: () => void;
  reportOpen: boolean;
  onOpenReport: () => void;
  onCloseReport: () => void;
  /** The memories view, opened from the navigation bar or from settings. */
  memoriesOpen: MemoryFilter | null;
  onOpenMemories: (filter: MemoryFilter) => void;
  onCloseMemories: () => void;
  dark: boolean;
  /** Navigation bar shown under the map on large screens. */
  nav: ReactNode;
  onDockHiddenChange: (hidden: boolean) => void;
}) {
  const wide = useMediaQuery("(min-width: 768px)");
  const desktop = useMediaQuery("(min-width: 1024px)");
  // While driving, a sideways phone has room beside the map but not above it.
  const sideways = useMediaQuery("(orientation: landscape) and (max-height: 500px)");

  const [start, setStart] = useState<Place | null>(DEFAULT_START);
  const [end, setEnd] = useState<Place | null>(DEFAULT_END);
  const [route, setRoute] = useState<RouteResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [hazards, setHazards] = useState<Hazard[]>([]);

  // The planner edits a draft, so backing out leaves the current route alone.
  const [draft, setDraft] = useState<{ start: Place | null; end: Place | null }>({ start: null, end: null });
  const [plannerOpen, setPlannerOpen] = useState(false);
  const [plannerField, setPlannerField] = useState<RouteField>("end");
  const [snap, setSnap] = useState<SheetSnap>("half");

  const [selected, setSelected] = useState<Segment | null>(null);
  const [fromBreakdown, setFromBreakdown] = useState(false);
  const [showBreakdown, setShowBreakdown] = useState(false);
  const [pickMode, setPickMode] = useState<PickMode>(null);
  const [reportLocation, setReportLocation] = useState<{ lat: number; lon: number } | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [riskAlert, setRiskAlert] = useState<Segment | null>(null);
  const [hazardAlert, setHazardAlert] = useState<HazardAhead | null>(null);
  const [activeJourney, setActiveJourney] = useState<StoredJourney | null>(null);
  const [journeyError, setJourneyError] = useState<string | null>(null);
  const [map, setMap] = useState<MapLibreMap | null>(null);
  const [options, setOptions] = useState<RouteResponse[]>([]);

  // ── navigation state ──
  const [navMode, setNavMode] = useState<NavMode | null>(null);
  const [camera, setCamera] = useState<CameraMode>("follow");
  const [orientation, setOrientation] = useState<Orientation>("heading");
  const [avatar, setAvatar] = useState(loadAvatar);
  const [choosingAvatar, setChoosingAvatar] = useState(false);
  const [searching, setSearching] = useState(false);
  const [confirmExit, setConfirmExit] = useState(false);
  const [stop, setStop] = useState<Place | null>(null);
  const [rerouting, setRerouting] = useState(false);
  const [navError, setNavError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [startIssue, setStartIssue] = useState<StartIssue | null>(null);

  // ── saved places and memories ──
  const prefs = usePreferences();
  const { places, visits, journeys, photos } = useMemories();
  const [item, setItem] = useState<MapItem | null>(null);
  const [editingPlace, setEditingPlace] = useState<{ place: SavedPlace; mode: "new" | "edit" | "known" } | null>(null);
  const [editingJourney, setEditingJourney] = useState<Journey | null>(null);
  const [finished, setFinished] = useState<Journey | null>(null);
  const [toast, setToast] = useState<{ text: string; show: MapItem } | null>(null);
  const [wake, setWake] = useState<{ id: number; command: string } | null>(null);
  /** Sleep Drive runs only when the driver asked for it, here or in Settings. */
  const [sleepOn, setSleepOn] = useState(false);

  const alertedHazardIdsRef = useRef<Set<string>>(new Set());
  const requestRef = useRef(0);
  const geo = useGeolocation();
  const { error: geoError, position: geoPosition, getPosition } = geo;

  // last segment's risk level, to detect route colour changes mid-drive
  const prevRiskRef = useRef<RiskLevel | null>(null);
  // WebAudio context for the ping notification (created on a user gesture)
  const audioRef = useRef<AudioContext | null>(null);

  const ensureAudio = useCallback(() => {
    try {
      if (!audioRef.current) {
        const Ctor =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (Ctor) audioRef.current = new Ctor();
      }
      if (audioRef.current?.state === "suspended") {
        audioRef.current.resume().catch(() => {});
      }
    } catch {
      /* audio unavailable — visual notification still shows */
    }
  }, []);

  const playPing = useCallback(() => {
    try {
      const ctx = audioRef.current;
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.exponentialRampToValueAtTime(1318.5, now + 0.09);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.18, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.4);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.45);
    } catch {
      /* noop */
    }
  }, []);

  // ── simulation ──────────────────────────────────────────────────────────
  const { sim, start: simStart, pause: simPause, resume: simResume, reset: simReset } = useSimulation(route);
  const cumulative = useMemo(() => (route ? cumulativeM(route.geometry) : [0]), [route]);
  const routeHazards = useMemo(
    () => (route ? hazardsAlongRoute(hazards, route.geometry, cumulative) : []),
    [route, hazards, cumulative],
  );
  // A driver's own report stays visible even when it is off this route.
  const mapHazards = useMemo(() => {
    const onRoute = new Set(routeHazards.map((h) => h.id));
    return hazards.filter((h) => onRoute.has(h.id) || h.source === "user");
  }, [hazards, routeHazards]);

  // ── navigation ──────────────────────────────────────────────────────────
  // The demo feeds the same code as the phone's GPS, so both behave alike.
  const fix = useMemo<NavFix | null>(() => {
    if (navMode === "demo") {
      return sim.position
        ? { lat: sim.position[0], lon: sim.position[1], speed: sim.speed, timestamp: Date.now() }
        : null;
    }
    return geoPosition ? { ...geoPosition, timestamp: geoPosition.timestamp ?? Date.now() } : null;
  }, [navMode, sim.position, sim.speed, geoPosition]);
  const trip = useNavigation({ route, cumulative, mode: navMode, fix });
  const { progress: navProgress, clearOffRoute } = trip;

  const drivePhase = !navMode
    ? "idle"
    : trip.arrived
      ? "finished"
      : navMode === "demo" && sim.phase === "paused"
        ? "paused"
        : "running";
  const isDriving = drivePhase === "running" || drivePhase === "paused";
  const drivenM = navProgress?.along_m ?? 0;
  const currentSegment = navProgress?.segment ?? null;
  useWakeLock(isDriving);

  /** Nearest hazard still in front of the vehicle. */
  const nextHazard = useMemo<HazardAhead | null>(() => {
    if (!isDriving) return null;
    const hazard = routeHazards.find((h) => h.along_m > drivenM);
    return hazard ? { hazard, distance_m: hazard.along_m - drivenM } : null;
  }, [isDriving, routeHazards, drivenM]);

  // Ping when the road's risk level changes mid-drive.
  useEffect(() => {
    if (!isDriving) {
      prevRiskRef.current = null;
      return;
    }
    const seg = currentSegment;
    if (!seg) return;
    if (prevRiskRef.current != null && seg.risk_level !== prevRiskRef.current) {
      setRiskAlert(seg);
      playPing();
    }
    prevRiskRef.current = seg.risk_level;
  }, [currentSegment, isDriving, playPing]);

  useEffect(() => {
    // A hazard alert covers this one; the clock starts once it is visible.
    if (!riskAlert || hazardAlert) return;
    const t = setTimeout(() => setRiskAlert(null), ALERT_MS);
    return () => clearTimeout(t);
  }, [riskAlert, hazardAlert]);

  // Announce each hazard once, as the vehicle approaches it.
  useEffect(() => {
    if (!nextHazard || nextHazard.distance_m > HAZARD_PROXIMITY_M) return;
    if (alertedHazardIdsRef.current.has(nextHazard.hazard.id)) return;
    alertedHazardIdsRef.current.add(nextHazard.hazard.id);
    if (nextHazard.hazard.severity === "low") return; // the sign on the map is enough
    setHazardAlert(nextHazard);
    playPing();
  }, [nextHazard, playPing]);

  useEffect(() => {
    if (!hazardAlert) return;
    const t = setTimeout(() => setHazardAlert(null), ALERT_MS);
    return () => clearTimeout(t);
  }, [hazardAlert]);

  useEffect(() => {
    if (drivePhase === "finished" || drivePhase === "idle") {
      setRiskAlert(null);
      setHazardAlert(null);
    }
  }, [drivePhase]);

  // ── fatigue (Sleep Drive runs in the background during a drive) ──────────
  const fatigue = useFatigue(onOpenEmergency);
  const {
    phase: fatiguePhase,
    start: startFatigue,
    stop: stopFatigue,
    recover: recoverFatigue,
    yieldMicrophone,
    resume: resumeFatigue,
    ignoreSpeech,
    setWakeHandler,
    setRoadContext,
  } = fatigue;
  const [assisting, setAssisting] = useState(false);
  const safetyPriority =
    fatiguePhase === "alert" ||
    ["ELEVATED", "HIGH_CONCERN"].includes(fatigue.driver.state) ||
    riskAlert?.risk_level === "CRITICAL";
  const resumeSleep = useRef(false);
  const navRequest = useRef(0);
  const restartDemo = useRef(false);

  const voice = useNavVoice({
    routeKey: route,
    progress: navProgress,
    active: drivePhase === "running" && fatiguePhase !== "alert",
    arrived: drivePhase === "finished",
    busy: fatigue.speaking || assisting,
    fallbackSpeed: 8,
    onSpeak: ignoreSpeech,
  });

  const { announce } = voice;
  useEffect(() => {
    if (!hazardAlert || !["high", "critical"].includes(hazardAlert.hazard.severity)) return;
    announce(`${warningLabel(hazardAlert.hazard)} in ${formatDistance(hazardAlert.distance_m)}.`);
  }, [hazardAlert, announce]);

  const recorder = useJourneyRecorder(navProgress, routeHazards);
  const lastTrip = useRef({ start, end, route });
  useEffect(() => { lastTrip.current = { start, end, route } });
  const { begin: beginRecording, finish: finishRecording } = recorder;
  useEffect(() => {
    const { start: from, route: along } = lastTrip.current;
    if (navMode && along) beginRecording(navMode === "demo", from, along);
  }, [navMode, beginRecording]);
  useEffect(() => {
    const { end: to, route: along } = lastTrip.current;
    if (drivePhase !== "finished" || !along) return;
    const journey = finishRecording(to, along);
    if (!journey) return;
    setFinished(journey);
    if (preferences().journeyHistory && !journey.demo) {
      saveJourney(journey).catch((error) => console.warn("journey not kept", error));
    }
  }, [drivePhase, finishRecording]);

  const endDrive = useCallback(() => {
    navRequest.current++;
    setNavMode(null);
    setCamera("follow");
    setOrientation("heading");
    setStop(null);
    setRerouting(false);
    setNavError(null);
    setNotice(null);
    setConfirmExit(false);
    setSearching(false);
    setChoosingAvatar(false);
    simReset();
    stopFatigue();
    setFinished(null);
    setItem(null);
    alertedHazardIdsRef.current.clear();
  }, [simReset, stopFatigue]);

  useEffect(() => {
    if (!assisting || geoError) return;
    const refresh = () => {
      if (Date.now() - (geoPosition?.timestamp ?? 0) > 30000) void getPosition();
    };
    refresh();
    const timer = window.setInterval(refresh, 10000);
    return () => window.clearInterval(timer);
  }, [assisting, geoError, geoPosition, getPosition]);

  useEffect(() => {
    if (assisting && !safetyPriority && fatiguePhase !== "idle" && fatiguePhase !== "paused") {
      resumeSleep.current = true;
      yieldMicrophone();
    } else if ((!assisting || safetyPriority) && resumeSleep.current) {
      resumeSleep.current = false;
      if (fatiguePhase === "paused" && isDriving) resumeFatigue();
    }
  }, [assisting, safetyPriority, isDriving, fatiguePhase, yieldMicrophone, resumeFatigue]);
>>>>>>> Stashed changes

  useEffect(() => {
<<<<<<< Updated upstream
    if (sim.phase === 'running' && fatigue.phase === 'idle') {
      fatigue.start()
    }
    if (sim.phase === 'idle' && fatigue.phase !== 'idle') {
      fatigue.stop()
    }
  }, [sim.phase]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── route loading ────────────────────────────────────────────────────────
  const loadRoute = useCallback(async (s: Place, e: Place) => {
    setLoading(true)
    setSelected(null)
    setShowList(false)
    simReset()
    try {
      const r = await api.getRoute([s.lat, s.lon], [e.lat, e.lon])
      setRoute(r)
      const mid = r.geometry[Math.floor(r.geometry.length / 2)]
      const hz = await api.getHazards(mid[0], mid[1], 3000, 8)
      setHazards(hz)
    } catch (err) {
      console.error('route failed', err)
    } finally {
      setLoading(false)
    }
  }, [simReset])

  useEffect(() => {
    loadRoute(DEFAULT_START, DEFAULT_END)
  }, [loadRoute])

  useEffect(() => {
    if (initialReport) {
      openHazardForm()
      window.history.replaceState(null, '', '#/dashboard')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialReport])

  const onPickMapLocation = useCallback(
    async (lat: number, lon: number) => {
      if (pickMode === 'start' || pickMode === 'end') {
        let label = `Pinned (${lat.toFixed(4)}, ${lon.toFixed(4)})`
        let sublabel = 'Map location'
        try {
          const rev = await api.reverseGeocode(lat, lon)
          if (rev?.formattedAddress) {
            label = rev.name || rev.formattedAddress
            sublabel = rev.formattedAddress
          }
        } catch (e) {
          console.error('Reverse geocode error:', e)
        }
        const place: Place = { label, sublabel, lat, lon, city: 'Mumbai', formattedAddress: sublabel }
        if (pickMode === 'start') { setStart(place); if (end) loadRoute(place, end) }
        else { setEnd(place); if (start) loadRoute(start, place) }
        setPickMode(null)
      } else if (pickMode === 'hazard') {
        setReportLocation({ lat, lon })
        setPickMode(null)
        setReportOpen(true)
      }
    },
    [pickMode, end, start, loadRoute],
  )

  const useMyLocationForPlace = useCallback(
    async (which: 'start' | 'end') => {
      const fix = await geo.getPosition()
      if (!fix) return
      let label = 'My location'
      let sublabel = 'Current GPS position'
      try {
        const rev = await api.reverseGeocode(fix.lat, fix.lon)
        if (rev?.formattedAddress) {
          label = rev.name || 'My location'
          sublabel = rev.formattedAddress
        }
      } catch (e) {
        console.error('Reverse geocode error:', e)
      }
      const place: Place = { label, sublabel, lat: fix.lat, lon: fix.lon, city: 'Mumbai', formattedAddress: sublabel }
      if (which === 'start') { setStart(place); if (end) loadRoute(place, end) }
      else { setEnd(place); if (start) loadRoute(start, place) }
    },
    [geo, end, start, loadRoute],
  )

  const openHazardForm = useCallback((opts?: { lat?: number; lon?: number; type?: HazardType; segment?: Segment }) => {
    setReportPreset(opts?.type ? { type: opts.type } : undefined)
    if (opts?.lat != null && opts?.lon != null) setReportLocation({ lat: opts.lat, lon: opts.lon })
    else setReportLocation(null)
    setReportOpen(true)
  }, [])

  const onSubmitted = useCallback((h: Hazard) => {
    setHazards((prev) => [h, ...prev.filter((x) => x.id !== h.id)])
  }, [])

  const worst = useMemo(() => {
    if (!route?.segments.length) return null
    return [...route.segments].sort((a, b) => a.safety_score - b.safety_score)[0]
  }, [route])

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {})
      setFullscreen(false)
    } else {
      document.documentElement.requestFullscreen().catch(() => {})
      setFullscreen(true)
=======
    if (sleepOn && drivePhase === "running" && fatiguePhase === "idle" && !assisting) startFatigue();
    if ((!sleepOn || drivePhase === "idle" || drivePhase === "finished") && fatiguePhase !== "idle") {
      resumeSleep.current = false;
      stopFatigue();
    }
  }, [sleepOn, drivePhase, assisting, fatiguePhase, startFatigue, stopFatigue]);

  // ── "Hey Routiq" ──
  const canWake = prefs.voiceMode === "wake" && !assisting && !safetyPriority && (navMode === null || (isDriving && prefs.drivingAssistant));
  const wakeCount = useRef(0);
  const onWake = useCallback((command: string) => {
    ensureAudio();
    playPing();
    setWake({ id: ++wakeCount.current, command });
  }, [ensureAudio, playPing]);
  // Sleep Drive holds the microphone while it runs, so it passes the phrase on.
  const sleepListening = fatiguePhase !== "idle" && fatiguePhase !== "paused";
  const wakeState = useWakeWord(canWake && !sleepListening, onWake);
  useEffect(() => {
    setWakeHandler(canWake ? (text) => {
      const command = afterWakePhrase(text);
      if (command === null) return false;
      onWake(command);
      return true;
    } : null);
    return () => setWakeHandler(null);
  }, [canWake, onWake, setWakeHandler]);

  const { suggestion, dismiss: dismissSuggestion } = usePlaceSuggestions({
    enabled: prefs.placeSuggestions && !geoError,
    position: geoPosition,
    driving: navMode === "live" && drivePhase !== "finished",
    getPosition,
  });

  // A critical fatigue alert asks the driver to stop, so the demo car stops too.
  useEffect(() => {
    if (fatiguePhase === "alert" && sim.phase === "running") simPause();
  }, [fatiguePhase, sim.phase, simPause]);

  const driveShare = navProgress
    ? Math.max(0, Math.min(1, drivenM / Math.max(1, cumulative[cumulative.length - 1])))
    : 0;

  // Give the in-drive assistant the live route + position context so
  // "near me / on my route" place search, road-safety replies and journey
  // progress answers are grounded. Persist it so the Sleep Drive page can
  // pick up the same active journey after navigation.
  useEffect(() => {
    if (!route) {
      setRoadContext(null);
      try {
        localStorage.removeItem("roadsafe.roadContext");
      } catch {
        /* noop */
      }
      return;
    }
    const progress = driveShare;
    const anchor = navProgress
      ? { lat: navProgress.position[0], lon: navProgress.position[1] }
      : geo.position ?? { lat: route.start[0], lon: route.start[1] };
    const step = Math.max(1, Math.ceil(route.geometry.length / 120));
    const geometry = route.geometry.filter(
      (_, i) => i % step === 0 || i === route.geometry.length - 1,
    ) as [number, number][];
    const ctx: RoadContext = {
      overall_risk: route.overall_risk,
      overall_score: route.overall_score,
      distance_km: route.distance_km,
      duration_min: route.duration_min,
      lat: anchor.lat,
      lon: anchor.lon,
      gps_status: geo.status !== "unknown" ? geo.status : undefined,
      route_start: [route.start[0], route.start[1]],
      route_end: [route.end[0], route.end[1]],
      route_geometry: geometry,
      destination: end?.name ?? end?.label ?? end?.formattedAddress,
      progress,
      remaining_km: Math.max(0, route.distance_km * (1 - progress)),
      remaining_min: navProgress ? navProgress.remaining_s / 60 : route.duration_min,
    };
    setRoadContext(ctx);
    try {
      localStorage.setItem("roadsafe.roadContext", JSON.stringify(ctx));
    } catch {
      /* storage unavailable — in-memory context still works */
    }
  }, [
    route,
    geo.position,
    geo.status,
    navProgress,
    driveShare,
    end,
    setRoadContext,
  ]);

  // ── route loading ────────────────────────────────────────────────────────
  const optionsRequest = useRef(0);
  const showRoute = useCallback((next: RouteResponse) => {
    setRoute(next);
    setOptions([]);
    optionsRequest.current++;
    setHazards([]);
    setRouteError(null);
    setLoading(false);
    const request = ++requestRef.current;
    fetchRouteHazards(next)
      .then((found) => {
        if (request === requestRef.current) setHazards(found);
      })
      .catch((err) => console.warn("hazards could not be loaded", err));
  }, []);

  /** Other ways to get there. They arrive after the first route, so it is never held up. */
  const findOptions = useCallback((shown: RouteResponse, from: Place, to: Place) => {
    const request = optionsRequest.current;
    api.getRouteOptions([from.lat, from.lon], [to.lat, to.lon])
      .then((found) => {
        if (request === optionsRequest.current && found.length > 1) setOptions([shown, ...found.slice(1)]);
      })
      .catch((err) => console.warn("other routes could not be loaded", err));
  }, []);

  const chooseOption = useCallback((next: RouteResponse) => {
    if (next === route) return;
    const all = options;
    showRoute(next);
    setOptions(all);
    setSelected(null);
    setShowBreakdown(false);
  }, [route, options, showRoute]);

  /** Resolves true once this route is on screen; a newer request wins over it. */
  const loadRoute = useCallback(
    async (from: Place, to: Place): Promise<boolean> => {
      const request = ++requestRef.current;
      setLoading(true);
      setRouteError(null);
      setSelected(null);
      setShowBreakdown(false);
      simReset();
      try {
        const next = await api.getRoute([from.lat, from.lon], [to.lat, to.lon]);
        if (request !== requestRef.current) return false;
        setStart(from);
        setEnd(to);
        showRoute(next);
        if (next.source === "live") findOptions(next, from, to);
        return true;
      } catch (err) {
        if (request !== requestRef.current) return false;
        console.error("route failed", err);
        setLoading(false);
        setRouteError(friendlyError(err, "Could not find a route between these places. Please try again."));
        return false;
      }
    },
    [simReset, showRoute, findOptions],
  );

  /** Choose a destination straight from the planning panel. */
  const goTo = useCallback(
    async (place: Place) => {
      if (!start) return;
      setEnd(place);
      setRoute(null);
      if (await loadRoute(start, place)) {
        recordPlaceVisit(start);
        recordPlaceVisit(place);
      }
    },
    [start, loadRoute],
  );

  const initialLoaded = useRef(false);
  useEffect(() => {
    if (initialLoaded.current) return;
    initialLoaded.current = true;
    const stored = readStoredJourney();
    if (stored) setActiveJourney(stored);
    if (stored?.route) {
      const stop = stored.state.temporary_destination;
      setStart(pointPlace(stored.route.start, "Journey start"));
      setEnd(pointPlace(stored.route.end, stop?.title ?? stored.state.original_destination ?? "Destination"));
      showRoute(stored.route);
    } else {
      void loadRoute(DEFAULT_START, DEFAULT_END);
    }
  }, [loadRoute, showRoute]);

  const resumeOriginal = useCallback(async () => {
    if (!activeJourney || !geoPosition) return;
    setJourneyError(null);
    try {
      const res = await api.journeyResume(activeJourney.state.session_id, geoPosition.lat, geoPosition.lon);
      const next = res.route_response ?? null;
      setActiveJourney({ state: res.state, route: next });
      if (next) {
        setStart(pointPlace(next.start, "Current location"));
        setEnd(pointPlace(next.end, res.state.temporary_destination?.title ?? res.state.original_destination ?? "Destination"));
        showRoute(next);
      }
    } catch (err) {
      setJourneyError(friendlyError(err, "Could not resume the journey. Please try again."));
    }
  }, [activeJourney, geoPosition, showRoute]);

  const clearJourney = useCallback(() => {
    setActiveJourney(null);
    setJourneyError(null);
    try {
      localStorage.removeItem(JOURNEY_KEY);
    } catch {
      /* storage unavailable */
>>>>>>> Stashed changes
    }
  }, [])

<<<<<<< Updated upstream
  const segments = route?.segments ?? []

  // ── start demo ──────────────────────────────────────────────────────────
  const handleStartDemo = useCallback(() => {
    if (!route) return
    setSelected(null)
    setShowList(false)
    simStart()
  }, [route, simStart])

  return (
    <div className="relative h-screen w-full overflow-hidden" style={{ background: 'var(--bg-2)' }}>

      {/* ── Map ── */}
      <div className="absolute inset-0 z-0">
        <MapView
          route={route}
          hazards={hazards}
          selectedSegment={selected}
          vehiclePosition={sim.position}
          currentSegmentId={sim.currentSegment?.id ?? null}
          onSelectSegment={(s) => { if (!isSimulating) { setSelected(s); setShowList(false) } }}
          hazardPickMode={pickMode === 'hazard'}
          onPickLocation={onPickMapLocation}
          onReady={(m) => { mapRef.current = m }}
          onFullscreen={toggleFullscreen}
          isFullscreen={fullscreen}
          startLabel={start?.name ?? start?.label ?? 'Start'}
          endLabel={end?.name ?? end?.label ?? 'Destination'}
          dark={dark}
=======
  // ── planner ──────────────────────────────────────────────────────────────
  const openPlanner = useCallback(
    (field: RouteField) => {
      setRouteError(null);
      setDraft({ start, end });
      setPlannerField(field);
      setSnap("half");
      setPlannerOpen(true);
    },
    [start, end],
  );
  const closePlanner = useCallback(() => {
    setPlannerOpen(false);
    setSnap("half");
  }, []);

  // ── saving and showing places ──
  const openPlaceEditor = useCallback((at: { name: string; address: string; lat: number; lon: number }) => {
    const known = findAt(currentMemories().places, at.lat, at.lon);
    setItem(null);
    setEditingPlace(known ? { place: known, mode: "known" } : {
      mode: "new",
      place: {
        id: crypto.randomUUID(), name: at.name, category: "favourite", address: at.address, lat: at.lat, lon: at.lon,
        note: "", tags: [], photoIds: [], savedAt: Date.now(), visitedAt: null, visits: 0,
      },
    });
  }, []);

  /** Bring something into the part of the map that no panel covers. */
  const reveal = useCallback((next: MapItem) => {
    setSelected(null);
    setShowBreakdown(false);
    setItem(next);
    if (!map) return;
    const { places: allPlaces, visits: allVisits, journeys: allJourneys, photos: allPhotos } = currentMemories();
    const left = wide && !desktop ? 360 : 0;
    const bottom = wide ? 0 : Math.min(400, window.innerHeight * 0.52);
    let at: { lat: number; lon: number } | undefined;
    if (next.kind === "warning") at = next.hazards[0];
    else if (next.kind === "pin") at = next;
    else if (next.kind === "place") at = allPlaces.find((p) => p.id === next.id);
    else if (next.kind === "visit") at = allVisits.find((v) => v.id === next.id);
    else if (next.kind === "photo") {
      const photo = allPhotos.find((p) => p.id === next.id);
      at = photo && photo.lat !== null && photo.lon !== null
        ? { lat: photo.lat, lon: photo.lon }
        : allPlaces.find((p) => p.photoIds.includes(next.id)) ?? allJourneys.find((j) => j.photoIds.includes(next.id))?.end;
    } else {
      const journey = allJourneys.find((j) => j.id === next.id);
      if (journey && journey.track.length > 1) {
        const box = new LngLatBounds();
        for (const [lat, lon] of journey.track) box.extend([lon, lat]);
        map.fitBounds(box, { padding: { top: 130, right: 60, bottom: bottom + 40, left: left + 60 }, maxZoom: 16, duration: 700 });
        return;
      }
      at = journey?.end;
    }
    if (!at) return;
    map.easeTo({ center: [at.lon, at.lat], zoom: Math.max(map.getZoom(), 14.5), offset: [left / 2, (60 - bottom) / 2], duration: 700 });
  }, [map, wide, desktop]);

  const selectItem = useCallback((next: MapItem) => {
    if (navMode) setItem(next);
    else reveal(next);
  }, [navMode, reveal]);

  const dropPin = useCallback(async (lat: number, lon: number) => {
    const pin: MapItem = { kind: "pin", lat, lon, name: "Dropped pin", address: `${lat.toFixed(4)}, ${lon.toFixed(4)}` };
    navigator.vibrate?.(12);
    selectItem(pin);
    const found = await placeAt(lat, lon, pin.name);
    setItem((now) => (now === pin ? { ...pin, name: found.name || pin.name, address: found.sublabel } : now));
  }, [selectItem]);

  /** For "save this place", spoken while driving: no form, details can wait. */
  const saveHere = useCallback(async (signal: AbortSignal): Promise<string> => {
    const at = navProgress?.position ?? (geoPosition && !geoError ? [geoPosition.lat, geoPosition.lon] : null);
    if (!at) return "I do not know where you are. Turn on location and try again.";
    const known = findAt(currentMemories().places, at[0], at[1]);
    if (known) return `${known.name} is already in your places.`;
    const found = await placeAt(at[0], at[1], "Saved stop");
    if (signal.aborted) return "";
    const name = found.name || found.label;
    try {
      await savePlace({
        id: crypto.randomUUID(), name, category: "other", address: found.sublabel, lat: at[0], lon: at[1],
        note: "", tags: [], photoIds: [], savedAt: Date.now(), visitedAt: null, visits: 0,
      });
    } catch {
      return "I could not save it. This device may be out of storage.";
    }
    return `Saved ${name} to your places. Add photos or a note when you are parked.`;
  }, [navProgress, geoPosition, geoError]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), ALERT_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const onPickLocation = useCallback(
    async (lat: number, lon: number) => {
      const mode = pickMode;
      if (!mode) return;
      setPickMode(null);
      if (mode === "hazard") {
        setReportLocation({ lat, lon });
        return;
      }
      if (mode === "save") {
        const found = await placeAt(lat, lon, "Pinned place");
        openPlaceEditor({ name: found.name || found.label, address: found.sublabel, lat, lon });
        return;
      }
      setPlannerField(mode);
      const place = await placeAt(lat, lon, "Pinned location");
      setDraft((d) => ({ ...d, [mode]: place }));
    },
    [pickMode, openPlaceEditor],
  );

  const closeReport = useCallback(() => {
    setReportLocation(null);
    onCloseReport();
  }, [onCloseReport]);

  // ── fullscreen ───────────────────────────────────────────────────────────
  useEffect(() => {
    const sync = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  const toggleFullscreen = useCallback(() => {
    const change = document.fullscreenElement
      ? document.exitFullscreen()
      : document.documentElement.requestFullscreen();
    change.catch(() => {});
  }, []);

  const beginDrive = useCallback((mode: NavMode) => {
    setSelected(null);
    setShowBreakdown(false);
    setStartIssue(null);
    setNavError(null);
    setNotice(null);
    setItem(null);
    setFinished(null);
    setSleepOn(preferences().sleepDriveAuto);
    setAvatar(loadAvatar()); // may have been changed in Settings
    setCamera("follow");
    setOrientation("heading");
    alertedHazardIdsRef.current.clear();
    setNavMode(mode);
    if (mode === "demo") simStart();
  }, [simStart]);

  const startDemo = useCallback(() => {
    if (!route) return;
    ensureAudio(); // browsers only unlock audio inside a tap
    beginDrive("demo");
  }, [route, ensureAudio, beginDrive]);

  /** Real navigation starts only from a real position. */
  const startDrive = useCallback(async () => {
    if (!route || starting) return;
    ensureAudio();
    setStartIssue(null);
    setStarting(true);
    const here = await getPosition();
    setStarting(false);
    if (!here) {
      setStartIssue({ kind: "no-gps", text: "Routiq needs your location to guide you. Allow location access for this site, then try again." });
      return;
    }
    const { off_m } = projectOnRoute(buildRouteLine(route, cumulative), here.lat, here.lon);
    if (off_m > Math.max(START_NEAR_M, here.accuracy ?? 0)) {
      setStartIssue({ kind: "far", distance: off_m, lat: here.lat, lon: here.lon });
      return;
    }
    beginDrive("live");
  }, [route, starting, cumulative, ensureAudio, getPosition, beginDrive]);

  const startFromHere = useCallback(async () => {
    if (startIssue?.kind !== "far" || !end) return;
    setStarting(true);
    const from = await placeAt(startIssue.lat, startIssue.lon, "Current location");
    const ready = await loadRoute({ ...from, name: "Current location" }, end);
    setStarting(false);
    setStartIssue(null);
    if (ready) beginDrive("live");
  }, [startIssue, end, loadRoute, beginDrive]);

  /** New route from where the vehicle is now. Navigation carries on until it arrives. */
  const rerouteTo = useCallback(
    async (to: Place, via: Place | null): Promise<boolean> => {
      const at = navProgress?.position;
      if (!at) return false;
      const request = ++navRequest.current;
      setRerouting(true);
      setNavError(null);
      try {
        const next = await api.getRoute([at[0], at[1]], [to.lat, to.lon], via ? [via.lat, via.lon] : undefined);
        if (request !== navRequest.current) return false;
        // A made-up line is fine for a demo, never for a real driver.
        if (navMode === "live" && next.source !== "live") throw new Error("no live route");
        restartDemo.current = navMode === "demo";
        setStart(pointPlace(next.start, navMode === "demo" ? "Demo position" : "Current location"));
        setEnd(to);
        setStop(via);
        clearOffRoute();
        showRoute(next);
        return true;
      } catch (err) {
        if (request !== navRequest.current) return false;
        console.warn("reroute failed", err);
        setNavError(friendlyError(err, "Could not find a new route from here."));
        return false;
      } finally {
        if (request === navRequest.current) setRerouting(false);
      }
    },
    [navProgress, navMode, clearOffRoute, showRoute],
  );

  // A new route resets the demo; carry on along it.
  useEffect(() => {
    if (!restartDemo.current || !route) return;
    restartDemo.current = false;
    simStart();
  }, [route, simStart]);

  // Off the route: look for a new one, at most every few seconds.
  const lastReroute = useRef(0);
  const reroute = useRef(() => {});
  useEffect(() => {
    reroute.current = () => {
      lastReroute.current = Date.now();
      if (end) void rerouteTo(end, stop);
    };
  });
  useEffect(() => {
    if (!trip.offRoute || rerouting || !isDriving) return;
    const wait = Math.max(0, REROUTE_EVERY_MS - (Date.now() - lastReroute.current));
    const timer = window.setTimeout(() => reroute.current(), wait);
    return () => window.clearTimeout(timer);
  }, [trip.offRoute, rerouting, isDriving]);

  // Once the stop is reached, a later reroute must not send the driver back to it.
  useEffect(() => {
    if (!stop || !trip.path) return;
    const at = trip.path.steps.find((s) => s.maneuver === "waypoint")?.along_m;
    if (at === undefined || drivenM < at - 25) return;
    setNotice(`You have reached ${stop.name ?? stop.label}.`);
    setStop(null);
  }, [stop, trip.path, drivenM]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), ALERT_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // Phones stay silent while parked, so only call it lost when last seen moving.
  const [gpsStale, setGpsStale] = useState(false);
  const moving = navProgress?.moving ?? false;
  useEffect(() => {
    setGpsStale(false);
    if (navMode !== "live" || !moving) return;
    const timer = window.setTimeout(() => setGpsStale(true), 20000);
    return () => window.clearTimeout(timer);
  }, [navMode, moving, geoPosition]);
  const gpsLost = navMode === "live" && (Boolean(geoError) || gpsStale);

  // ── navigation layout ──
  const [bannerRef, banner] = useEdges();
  const [panelRef, panel] = useEdges();
  const [assistRef, assistCard] = useEdges();
  const beside = wide || sideways;
  const panelTop = panel ? window.innerHeight - panel.top : 0;
  const bannerBottom = banner?.bottom ?? 0;

  const planning = !navMode && pickMode === null;
  const dockHidden = !planning || plannerOpen;
  useEffect(() => {
    onDockHiddenChange(dockHidden);
  }, [dockHidden, onDockHiddenChange]);
  useEffect(() => () => onDockHiddenChange(false), [onDockHiddenChange]);

  const insets = useMemo<Insets>(() => {
    if (navMode) {
      return beside
        ? { top: 0, right: 0, bottom: 0, left: 400 }
        : { top: bannerBottom, right: 0, bottom: panelTop, left: 0 };
    }
    return {
      // Top leaves room for the destination label, right for the map buttons.
      top: wide ? 72 : 124,
      right: 40,
      bottom: planning && !wide ? Math.round(window.innerHeight * SHEET_HALF) : 0,
      left: planning && wide && !desktop ? 360 : 0,
    };
  }, [navMode, beside, bannerBottom, panelTop, planning, wide, desktop]);

  const driving = navMode !== null;
  const memoryLayer = useMemo<MemoryLayer>(() => ({
    // Whatever is selected shows even when its layer is off; a drive shows only places.
    places: prefs.showPlaces ? places : places.filter((p) => isSelected(item, "place", p.id)),
    visits: driving ? [] : prefs.showVisits ? visits : visits.filter((v) => isSelected(item, "visit", v.id)),
    journeys: driving ? [] : journeys.filter((j) => (prefs.showMemories && j.saved) || isSelected(item, "journey", j.id)),
    photos: driving ? [] : prefs.showMemories ? photos : photos.filter((p) => isSelected(item, "photo", p.id)),
  }), [prefs.showPlaces, prefs.showVisits, prefs.showMemories, places, visits, journeys, photos, item, driving]);
  const tracks = useMemo<Track[]>(() => (driving ? [] : journeys
    .map((j) => ({ id: j.id, points: j.track, selected: isSelected(item, "journey", j.id) }))
    .filter((t) => t.points.length > 1 && (prefs.showRoutes || t.selected))), [prefs.showRoutes, journeys, item, driving]);

  const distanceTo = (lat: number, lon: number): { m: number; ahead: boolean } | null => {
    const known = navProgress && routeHazards.find((h) => h.lat === lat && h.lon === lon);
    if (known && navProgress && known.along_m > drivenM) return { m: known.along_m - drivenM, ahead: true };
    const at = navProgress?.position ?? (geoPosition && !geoError ? [geoPosition.lat, geoPosition.lon] : null);
    return at ? { m: distanceM([at[0], at[1]], [lat, lon]), ahead: false } : null;
  };

  const mapNavigation = useMemo<MapNavigation | null>(
    () =>
      navMode && trip.path && navProgress
        ? {
            path: trip.path,
            progress: navProgress,
            camera,
            orientation,
            avatar,
            zoom: NAV_ZOOM[navMode],
            onExplore: () => setCamera("free"),
            onVehicleClick: () => setChoosingAvatar(true),
          }
        : null,
    [navMode, trip.path, navProgress, camera, orientation, avatar],
  );

  const toggleCompass = () => {
    const next = orientation === "heading" ? "north" : "heading";
    setOrientation(next);
    // Following does this by itself; a map moved by hand is turned in place.
    if (camera === "free") map?.easeTo({ bearing: next === "north" ? 0 : navProgress?.heading ?? 0, pitch: next === "north" ? 0 : 48, duration: 500 });
    if (camera === "overview" && next === "heading") setCamera("follow");
  };

  const planner = (
    <RoutePlanner
      start={draft.start}
      end={draft.end}
      initialField={plannerField}
      loading={loading}
      routeError={routeError}
      gpsStatus={geo.status}
      gpsPosition={geoPosition ? [geoPosition.lat, geoPosition.lon] : null}
      getCurrentLocation={async () => {
        const fix = await getPosition();
        return fix ? placeAt(fix.lat, fix.lon, "Current location") : null;
      }}
      onStartChange={(place) => setDraft((d) => ({ ...d, start: place }))}
      onEndChange={(place) => setDraft((d) => ({ ...d, end: place }))}
      onPickOnMap={setPickMode}
      onBack={() => {
        if (route) setRouteError(null);
        closePlanner();
      }}
      onSavePlace={(place) => openPlaceEditor({ name: place.name || place.label, address: place.formattedAddress || place.sublabel, lat: place.lat, lon: place.lon })}
      onFindRoutes={async () => (draft.start && draft.end ? loadRoute(draft.start, draft.end) : false)}
    />
  );

  const planningContent = (
    <PlanningContent
      start={start}
      end={end}
      route={route}
      options={options}
      onSelectOption={chooseOption}
      starting={starting}
      onStartDemo={startDemo}
      loading={loading}
      routeError={routeError}
      hazards={routeHazards}
      journey={
        // Without a stop or a pending change the card would only repeat the route.
        activeJourney &&
        (activeJourney.state.temporary_destination || activeJourney.state.pending_permanent_change) ? {
          state: activeJourney.state,
          error: journeyError,
          canResume: Boolean(geoPosition),
          onResume: () => void resumeOriginal(),
          onDismiss: clearJourney,
        } : null
      }
      onRetry={() => {
        if (start && end) void loadRoute(start, end);
      }}
      onOpenPlanner={openPlanner}
      onStartDrive={() => void startDrive()}
      onOpenBreakdown={() => {
        setSelected(null);
        setShowBreakdown(true);
      }}
      onSelectSegment={(segment) => {
        setFromBreakdown(false);
        setSelected(segment);
      }}
      onReportHazard={onOpenReport}
      onSelectSavedPlace={(place) => void goTo(place)}
      onSavePlace={() => {
        setItem(null);
        setPickMode("save");
      }}
      onOpenMemories={() => onOpenMemories("all")}
      onSelectHazard={(hazard) => reveal({ kind: "warning", hazards: [hazard] })}
    />
  );

  return (
    <div className="relative h-dvh w-full overflow-hidden" style={{ background: "var(--bg-2)" }}>
      <RoutiqAssist
        active={assisting}
        setActive={setAssisting}
        blocked={safetyPriority || loading || drivePhase === "finished"}
        map={map}
        driving={isDriving ? { top: beside ? 16 : bannerBottom + 8, bottom: beside ? 28 : panelTop + 12 } : null}
        cardRef={assistRef}
        trip={navProgress ? { remaining_s: navProgress.remaining_s, remaining_m: navProgress.remaining_m, driven_m: drivenM } : null}
        hazards={routeHazards}
        onSavePlace={saveHere}
        wake={wake}
        wakeState={wakeState}
        onShowPlaces={() => {
          if (navMode) setCamera("free");
        }}
        journey={{
          route,
          position: geoError ? null : geoPosition,
          hazards: routeHazards,
          selected,
          destination: end?.label ?? "",
          simulation: navMode === "demo" ? currentSegment : null,
          driver: fatiguePhase === "idle" ? null : fatigue.driver,
        }}
        apply={(next, target) => {
          requestRef.current++;
          optionsRequest.current++;
          navRequest.current++;
          setRerouting(false);
          if (navMode === "demo") restartDemo.current = true;
          else simReset();
          clearOffRoute();
          setStop(null);
          setOptions([]);
          setSelected(null);
          setShowBreakdown(false);
          setRouteError(null);
          setStart(pointPlace(next.start, "Current location"));
          if (!target.route) setEnd(pointPlace(next.end, target.name));
          setRoute(next);
          setHazards(next.hazards.filter((h) => h.source !== "demo"));
        }}
      />

      {/* Map: full screen below lg; framed beside the planning panel from lg up. */}
      <main className={`absolute inset-0 z-0 flex flex-col lg:gap-2 lg:p-3 ${planning ? "lg:left-[400px]" : ""}`}>
        <h1 className="sr-only">Routiq route map</h1>
        <div className="relative min-h-0 w-full flex-1 overflow-hidden lg:rounded-[28px] lg:border lg:border-[var(--border)]">
          <MapView
            route={route}
            hazards={prefs.showWarnings || item?.kind === "warning" ? mapHazards : null}
            memories={memoryLayer}
            tracks={tracks}
            selectedItem={item}
            onSelectItem={selectItem}
            onHold={(lat, lon) => void dropPin(lat, lon)}
            selectedSegment={selected}
            options={options}
            onSelectOption={chooseOption}
            navigation={mapNavigation}
            stop={stop ? { lat: stop.lat, lon: stop.lon, name: stop.name ?? stop.label } : null}
            onSelectSegment={(segment) => {
              if (isDriving || pickMode) return;
              setItem(null);
              setShowBreakdown(false);
              setFromBreakdown(false);
              setSelected(segment);
            }}
            userLocation={geoError ? null : geoPosition}
            pickMode={pickMode !== null}
            onPickLocation={onPickLocation}
            onReady={setMap}
            onFullscreen={toggleFullscreen}
            isFullscreen={fullscreen}
            startLabel={start?.name ?? start?.label ?? "Start"}
            endLabel={end?.name ?? end?.label ?? "Destination"}
            dark={dark}
            insets={insets}
          />
          {route && planning && desktop && !item && (
            <ul
              aria-label="Route risk colours"
              className="absolute bottom-4 left-4 z-[1040] flex gap-4 rounded-2xl border px-4 py-2.5 text-xs font-medium"
              style={{ background: "var(--surface)", borderColor: "var(--border)" }}
            >
              {(Object.keys(RISK_META) as RiskLevel[]).map((level) => (
                <li key={level} className="flex items-center gap-2">
                  <span className="h-2 w-4 rounded-full" style={{ background: RISK_META[level].color }} />
                  {RISK_META[level].label}
                </li>
              ))}
            </ul>
          )}
        </div>
        {planning && desktop && nav}
      </main>

      {!wide && !navMode && (
        <div
          className="pointer-events-none absolute left-3 top-[max(12px,env(safe-area-inset-top))] z-[1050] flex h-11 items-center rounded-full border px-4"
          style={{ background: "var(--surface)", borderColor: "var(--border)", boxShadow: "var(--shadow-sm)" }}
        >
          <Wordmark dark={dark} className="h-5 w-auto" />
        </div>
      )}

      {planning && wide && (
        <aside
          aria-label="Route planning"
          className="absolute inset-y-0 left-0 z-[1050] flex w-[360px] flex-col border-r lg:w-[400px]"
          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
        >
          <div className="shrink-0 px-6 pb-4 pt-6">
            <Wordmark dark={dark} className="h-7 w-auto" />
          </div>
          {plannerOpen ? (
            <div className="min-h-0 flex-1 px-6 pb-2">{planner}</div>
          ) : (
            <div className="slim-scroll min-h-0 flex-1 overflow-y-auto px-6 pb-28 lg:pb-6">{planningContent}</div>
          )}
        </aside>
      )}

      {planning && !wide && (
        <BottomSheet
          label={plannerOpen ? "Route search" : "Route planning"}
          snap={snap}
          half={plannerOpen ? 0.82 : SHEET_HALF}
          onSnap={setSnap}
          away={item !== null}
          onClose={plannerOpen ? closePlanner : undefined}
        >
          {plannerOpen ? planner : (
            <div className="slim-scroll h-full overflow-y-auto px-4 pb-[calc(84px+env(safe-area-inset-bottom))]">{planningContent}</div>
          )}
        </BottomSheet>
      )}

      {isDriving && route && !pickMode && (
        <>
          <div
            ref={bannerRef}
            className={`absolute top-[max(12px,env(safe-area-inset-top))] z-[1060] ${beside ? "left-3 w-[368px] lg:left-7 lg:top-7" : "inset-x-3"}`}
          >
            <NavBanner
              progress={navProgress}
              hasSteps={Boolean(route.steps?.length)}
              destination={end?.name ?? end?.label ?? "Destination"}
              stop={stop ? stop.name ?? stop.label : null}
              rerouting={rerouting}
              offRoute={trip.offRoute}
            />
            <NavAlert
              hazard={hazardAlert}
              risk={riskAlert}
              notice={
                navError && !searching
                  ? { text: navError, action: { label: "Try again", run: () => reroute.current() }, onDismiss: () => setNavError(null) }
                  : gpsLost
                    ? { text: "No GPS signal. Showing your last known position." }
                    : notice
                      ? { text: notice, onDismiss: () => setNotice(null) }
                      : null
              }
              onDismissHazard={() => setHazardAlert(null)}
              onOpenHazard={({ hazard }) => {
                setHazardAlert(null);
                setItem({ kind: "warning", hazards: [hazard] });
              }}
              onOpenRisk={(segment) => {
                setRiskAlert(null);
                setFromBreakdown(false);
                setSelected(segment);
              }}
            />
          </div>

          <div
            className="absolute right-3 z-[1055] flex flex-col flex-wrap-reverse content-start items-center gap-2.5 lg:right-8"
            style={{
              // Sits above the Ask Routiq button, and wraps when the screen is short.
              bottom: (beside ? 28 : panelTop + 12) + 60,
              maxHeight: `calc(100dvh - ${(beside ? 28 : panelTop + 12) + 60}px - ${assistCard ? assistCard.bottom + 12 : beside ? 16 : bannerBottom + 12}px)`,
            }}
          >
            <NavControls
              map={map}
              camera={camera}
              orientation={orientation}
              voice={voice}
              onCompass={toggleCompass}
              onSearch={() => {
                setNavError(null);
                setSearching(true);
              }}
              onOverview={() => setCamera((c) => (c === "overview" ? "follow" : "overview"))}
            />
          </div>

          {camera !== "follow" && (
            <div className="absolute left-3 z-[1055] lg:left-7" style={{ bottom: panelTop + 12 }}>
              <RecenterButton onClick={() => setCamera("follow")} />
            </div>
          )}

          <div ref={panelRef} className={`absolute bottom-0 z-[1060] ${beside ? "left-3 w-[368px] md:bottom-4 lg:bottom-7 lg:left-7" : "inset-x-0"}`}>
            <NavPanel
              route={route}
              progress={navProgress}
              demo={navMode === "demo" ? { paused: sim.phase === "paused", onToggle: sim.phase === "paused" ? simResume : simPause } : null}
              voice={{
                on: sleepOn,
                micBlocked: fatigue.micBlocked,
                onToggle: setSleepOn,
              }}
              nextHazard={nextHazard}
              stop={stop ? stop.name ?? stop.label : null}
              onExit={() => setConfirmExit(true)}
              onEmergency={onOpenEmergency}
              onChooseAvatar={() => setChoosingAvatar(true)}
              onReportHazard={() => {
                if (navProgress) setReportLocation({ lat: navProgress.position[0], lon: navProgress.position[1] });
                onOpenReport();
              }}
            />
          </div>
        </>
      )}

      {searching && isDriving && (
        <NavSearch
          near={navProgress ? [navProgress.position[0], navProgress.position[1]] : null}
          stop={stop ? stop.name ?? stop.label : null}
          busy={rerouting}
          error={navError}
          onAddStop={async (place) => {
            if (end && (await rerouteTo(end, place))) {
              recordPlaceVisit(place);
              setSearching(false);
            }
          }}
          onNewDestination={async (place) => {
            if (await rerouteTo(place, null)) {
              recordPlaceVisit(place);
              setSearching(false);
            }
          }}
          onRemoveStop={async () => {
            if (end && (await rerouteTo(end, null))) setSearching(false);
          }}
          onClose={() => setSearching(false)}
>>>>>>> Stashed changes
        />
      )}

<<<<<<< Updated upstream
      {/* ═══════════════════════════════════════════════════════════════════
          LEFT PANEL — Desktop pre-drive planning / demo controls
      ═══════════════════════════════════════════════════════════════════ */}
      {!isSimulating && sim.phase !== 'finished' && (
        <div
          className="pointer-events-auto hidden md:block absolute inset-y-0 left-0 z-[1050] w-[380px] overflow-y-auto overflow-x-hidden scrollbar-hide p-4 pt-4"
          style={{
            background: 'var(--surface)',
            borderRight: '1px solid var(--border)',
            boxShadow: 'var(--shadow-xl)',
=======
      {choosingAvatar && (
        <AvatarPicker
          value={avatar}
          onClose={() => setChoosingAvatar(false)}
          onDone={(next) => {
            setAvatar(next);
            saveAvatar(next);
            setChoosingAvatar(false);
>>>>>>> Stashed changes
          }}
        />
      )}

      {confirmExit && isDriving && (
        <Modal title="End navigation?" subtitle={end ? `You have not reached ${end.name ?? end.label} yet.` : undefined} onClose={() => setConfirmExit(false)}>
          <div className="grid grid-cols-2 gap-2 pt-4">
            <Button variant="quiet" onClick={() => setConfirmExit(false)}>Keep driving</Button>
            <Button variant="danger" onClick={endDrive}>End</Button>
          </div>
        </Modal>
      )}

      {startIssue && (
        <Modal
          title={startIssue.kind === "far" ? "You are not at the start" : "Your location is off"}
          subtitle={
            startIssue.kind === "far"
              ? `This route is ${formatDistance(startIssue.distance)} away from you. Routiq can guide you from where you are now.`
              : startIssue.text
          }
          onClose={() => setStartIssue(null)}
        >
<<<<<<< Updated upstream
          <div className="pointer-events-auto space-y-3">

            {/* 1. Hero Card */}
            <div
              className="rounded-2xl p-4 shadow-sm"
              style={{ background: 'var(--bg-2)', border: '1px solid var(--border)' }}
            >
              <h1 className="text-2xl font-black leading-[1.1] tracking-tight" style={{ color: 'var(--text)' }}>
                Know the road.<br />
                <span style={{ color: 'var(--orange)' }}>Before you drive it.</span>
              </h1>
              <p className="mt-1.5 text-xs font-medium leading-relaxed" style={{ color: 'var(--text-3)' }}>
                Segment-level safety scores. Real-time driver monitoring. Contextual risk fusion.
              </p>
            </div>

            {/* 2. START DEMO DRIVE Button */}
            {route && (
              <button
                onClick={handleStartDemo}
                disabled={loading}
                className="flex w-full cursor-pointer items-center justify-center gap-2.5 rounded-2xl py-3.5 text-sm font-black text-white shadow-xl transition-all hover:opacity-90 active:scale-[0.98] disabled:opacity-50"
                style={{ background: 'linear-gradient(135deg, #f97316 0%, #ea580c 100%)' }}
              >
                <Play size={16} fill="white" />
                START DEMO DRIVE
              </button>
            )}

            {/* 3. Booking / Route Stats Card */}
            <BookingCard
              route={route}
              loading={loading}
              onPlanRoute={() => start && end && loadRoute(start, end)}
              onShowSegments={() => { setShowList((v) => !v); setSelected(null) }}
              expanded={showList}
            />

            {/* 4. Location Pickers */}
            <div
              className="rounded-2xl p-3 shadow-sm"
              style={{ background: 'var(--bg-2)', border: '1px solid var(--border)' }}
            >
              <div className="space-y-2">
                <PlaceAutocomplete
                  value={start}
                  placeholder="Start — e.g. Bandra West"
                  variant="start"
                  onSelect={(p) => { setStart(p); if (end) loadRoute(p, end) }}
                  onUseMyLocation={() => useMyLocationForPlace('start')}
                  onPickOnMap={() => setPickMode('start')}
                  picking={pickMode === 'start'}
                />
                <PlaceAutocomplete
                  value={end}
                  placeholder="Destination — e.g. Malad West"
                  variant="end"
                  onSelect={(p) => { setEnd(p); if (start) loadRoute(start, p) }}
                  onUseMyLocation={() => useMyLocationForPlace('end')}
                  onPickOnMap={() => setPickMode('end')}
                  picking={pickMode === 'end'}
                />
              </div>
            </div>

            {/* 5. Saved Places (Home & Work) Widget */}
            <SavedPlaces
              onSelectPlace={(place) => {
                setEnd(place)
                if (start) loadRoute(start, place)
              }}
            />
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════
          MOBILE PRE-DRIVE FLOATING CARD SHEET (Uber App Style)
      ═══════════════════════════════════════════════════════════════════ */}
      {!isSimulating && sim.phase !== 'finished' && (
        <div className="fixed inset-x-3 bottom-[74px] z-[1050] md:hidden max-h-[60vh] overflow-y-auto space-y-2.5 p-1 rounded-3xl backdrop-blur-lg">
          
          {/* Location Pickers Card */}
          <div
            className="rounded-2xl p-3 shadow-md border"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <div className="space-y-2">
              <PlaceAutocomplete
                value={start}
                placeholder="Start — e.g. Bandra West"
                variant="start"
                onSelect={(p) => { setStart(p); if (end) loadRoute(p, end) }}
                onUseMyLocation={() => useMyLocationForPlace('start')}
                onPickOnMap={() => setPickMode('start')}
                picking={pickMode === 'start'}
              />
              <PlaceAutocomplete
                value={end}
                placeholder="Destination — e.g. Malad West"
                variant="end"
                onSelect={(p) => { setEnd(p); if (start) loadRoute(start, p) }}
                onUseMyLocation={() => useMyLocationForPlace('end')}
                onPickOnMap={() => setPickMode('end')}
                picking={pickMode === 'end'}
              />
            </div>
          </div>

          {/* Saved Places (Home & Work) Card */}
          <SavedPlaces
            onSelectPlace={(place) => {
              setEnd(place)
              if (start) loadRoute(start, place)
            }}
          />

          {/* Route Booking Stats Card */}
          <BookingCard
            route={route}
            loading={loading}
            onPlanRoute={() => start && end && loadRoute(start, end)}
            onShowSegments={() => { setShowList((v) => !v); setSelected(null) }}
            expanded={showList}
          />

          {/* START DEMO DRIVE Button */}
          {route && (
            <button
              onClick={handleStartDemo}
              disabled={loading}
              className="flex w-full cursor-pointer items-center justify-center gap-2.5 rounded-2xl py-3.5 text-xs font-black text-white shadow-xl transition-all active:scale-95"
              style={{ background: 'linear-gradient(135deg, #f97316 0%, #ea580c 100%)' }}
            >
              <Play size={14} fill="white" /> START DEMO DRIVE
            </button>
          )}
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════
          RIGHT PANEL — DriveHUD during simulation
      ═══════════════════════════════════════════════════════════════════ */}
      {isSimulating && (
        <div className="pointer-events-none absolute right-0 top-16 z-[1050] flex max-h-[calc(100vh-4.5rem)] w-[300px] flex-col overflow-y-auto overflow-x-hidden scrollbar-hide p-3">
          <DriveHUD
            currentSegment={sim.currentSegment}
            nextSegment={sim.nextSegment}
            progress={sim.progress}
            demoPhase={sim.demoPhase}
            fatigueState={fatigue.state}
            fatiguePhase={fatigue.phase}
            onOpenEmergency={onOpenEmergency}
=======
          <div className="space-y-2 pt-4">
            {startIssue.kind === "far" ? (
              <Button className="w-full" disabled={starting} onClick={() => void startFromHere()}>{starting ? "Finding a route…" : "Navigate from my location"}</Button>
            ) : (
              <Button className="w-full" disabled={starting} onClick={() => void startDrive()}>Try again</Button>
            )}
            <Button variant="quiet" className="w-full" onClick={startDemo}>Watch a demo drive</Button>
          </div>
        </Modal>
      )}

      {fatiguePhase === "alert" && (
        <CriticalAlert
          onRecover={() => {
            recoverFatigue();
            if (navMode === "demo") simResume();
          }}
          onEmergency={onOpenEmergency}
          onEnd={endDrive}
        />
      )}

      {item && (
        <div
          className={`absolute z-[1065] ${navMode
            ? beside ? "bottom-4 left-[392px] w-[min(380px,calc(100vw-476px))]" : "inset-x-3"
            : "inset-x-3 bottom-[calc(76px+env(safe-area-inset-bottom))] md:bottom-[100px] md:left-[376px] md:right-auto md:w-[min(380px,calc(100vw-392px))] lg:bottom-[112px] lg:left-[428px]"}`}
          style={navMode && !beside ? { bottom: panelTop + 12 } : undefined}
        >
          <ItemCard
            item={item}
            driving={driving}
            onClose={() => setItem(null)}
            onSelect={selectItem}
            onNavigate={(to) => {
              setItem(null);
              if (navMode) void rerouteTo(toPlace(to), null);
              else void goTo(toPlace(to));
            }}
            onSavePlace={openPlaceEditor}
            onEditPlace={(place) => setEditingPlace({ place, mode: "edit" })}
            onEditJourney={setEditingJourney}
            onReport={(lat, lon) => {
              setItem(null);
              setReportLocation({ lat, lon });
              onOpenReport();
            }}
            roadOf={(hazard) => (route ? roadAt(route.segments, hazard.lat, hazard.lon) : null)}
            distanceTo={distanceTo}
>>>>>>> Stashed changes
          />
        </div>
      )}

<<<<<<< Updated upstream
      {/* ═══════════════════════════════════════════════════════════════════
          Simulation controls bar (top centre, during sim)
      ═══════════════════════════════════════════════════════════════════ */}
      {isSimulating && (
        <div className="absolute top-20 left-1/2 z-[1060] -translate-x-1/2">
          <div
            className="flex items-center gap-2 rounded-2xl px-4 py-2.5 shadow-xl"
            style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
          >
            <span className="flex items-center gap-1.5 text-xs font-bold" style={{ color: 'var(--orange)' }}>
              <span className="h-2 w-2 rounded-full pulse-dot" style={{ background: 'var(--orange)' }} />
              LIVE DEMO
            </span>
            <div className="h-4 w-px" style={{ background: 'var(--border)' }} />
            <span className="text-xs font-semibold" style={{ color: 'var(--text-3)' }}>
              {Math.round(sim.progress * 100)}% complete
            </span>
            <div className="h-4 w-px" style={{ background: 'var(--border)' }} />
            {sim.phase === 'running'
              ? (
                <button
                  onClick={simPause}
                  className="flex cursor-pointer items-center gap-1 rounded-full px-3 py-1 text-xs font-bold transition-colors"
                  style={{ background: 'var(--bg-2)', color: 'var(--text)' }}
                >
                  <Pause size={12} /> Pause
                </button>
              )
              : (
                <button
                  onClick={simResume}
                  className="flex cursor-pointer items-center gap-1 rounded-full px-3 py-1 text-xs font-bold transition-colors"
                  style={{ background: 'var(--orange)', color: '#fff' }}
                >
                  <Play size={12} /> Resume
                </button>
              )
            }
            <button
              onClick={() => { simReset(); fatigue.stop() }}
              className="flex cursor-pointer items-center gap-1 rounded-full px-3 py-1 text-xs font-bold transition-colors"
              style={{ background: 'var(--bg-3)', color: 'var(--text-2)' }}
            >
              <RotateCcw size={12} /> Stop
            </button>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════
          Finished state
      ═══════════════════════════════════════════════════════════════════ */}
      {sim.phase === 'finished' && (
        <div className="absolute inset-0 z-[1200] flex items-center justify-center bg-black/40 backdrop-blur-sm">
          <div
            className="rounded-3xl p-8 text-center shadow-2xl w-80"
            style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
          >
            <div className="mb-3 text-4xl">🏁</div>
            <h2 className="text-xl font-black" style={{ color: 'var(--text)' }}>Drive Complete</h2>
            <p className="mt-1 text-sm" style={{ color: 'var(--text-3)' }}>
              Route of {route?.distance_km.toFixed(1)} km · Safety: {route?.overall_score}/100
            </p>
            <div className="mt-5 flex gap-2">
              <button
                onClick={() => { simReset(); fatigue.stop() }}
                className="flex-1 rounded-2xl py-3 text-sm font-bold text-white cursor-pointer"
                style={{ background: 'var(--orange)' }}
              >
                <RotateCcw size={14} className="inline mr-1" />
                Reset
              </button>
              <button
                onClick={onOpenEmergency}
                className="flex-1 rounded-2xl py-3 text-sm font-bold text-white cursor-pointer"
                style={{ background: '#dc2626' }}
              >
                🚨 Emergency
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════
          Route segment list drawer (pre-drive)
      ═══════════════════════════════════════════════════════════════════ */}
      {showList && route && !isSimulating && (
        <aside
          className="slide-in-right absolute right-4 top-16 bottom-24 z-[1050] flex w-[320px] max-w-[calc(100%-2rem)] flex-col overflow-hidden rounded-2xl shadow-2xl"
          style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
        >
          <div className="flex items-center justify-between p-4" style={{ borderBottom: '1px solid var(--border)' }}>
            <div className="flex items-center gap-2">
              <List size={16} style={{ color: 'var(--text-3)' }} />
              <SectionLabel>Route breakdown</SectionLabel>
            </div>
            <button onClick={() => setShowList(false)} className="cursor-pointer" style={{ color: 'var(--text-4)' }}>
              <ArrowRight size={16} className="rotate-180" />
            </button>
          </div>
          <div className="slim-scroll flex-1 overflow-y-auto p-2">
            {segments.map((seg, i) => (
              <button
                key={seg.id}
                onClick={() => { setSelected(seg); setShowList(false) }}
                className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors"
                style={{ ':hover': { background: 'var(--bg-2)' } } as React.CSSProperties}
                onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--bg-2)')}
                onMouseLeave={(e) => (e.currentTarget.style.background = '')}
              >
                <span
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-black text-white"
                  style={{ backgroundColor: seg.risk_color }}
                >
                  {i + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold" style={{ color: 'var(--text)' }}>{seg.name}</span>
                  <span className="block text-[11px] font-semibold" style={{ color: 'var(--text-4)' }}>{seg.distance_km.toFixed(1)} km</span>
                </span>
                <span className="text-sm font-black" style={{ color: seg.risk_color }}>
                  {seg.safety_score}
                </span>
              </button>
            ))}
          </div>
          {worst && (
            <div className="p-3" style={{ borderTop: '1px solid var(--border)' }}>
              <div className="rounded-xl p-3" style={{ background: 'rgba(239,68,68,0.06)', border: '1px solid rgba(239,68,68,0.2)' }}>
                <div className="text-[10px] font-extrabold uppercase tracking-widest text-red-500">Most dangerous segment</div>
                <div className="mt-0.5 flex items-center justify-between">
                  <span className="text-xs font-bold" style={{ color: 'var(--text)' }}>{worst.name}</span>
                  <span className="text-lg font-black text-red-500">{worst.safety_score}</span>
                </div>
                <button
                  onClick={() => { setSelected(worst); setShowList(false) }}
                  className="mt-2 flex w-full cursor-pointer items-center justify-center gap-1 rounded-lg bg-red-500 py-1.5 text-xs font-bold text-white hover:bg-red-600"
                >
                  <MapPinned size={13} /> Inspect Segment Risk
                </button>
              </div>
            </div>
=======
      {!navMode && (toast || (suggestion && !item && !plannerOpen && !memoriesOpen)) && (
        <div className="absolute inset-x-3 top-[calc(max(12px,env(safe-area-inset-top))+108px)] z-[1250] md:left-auto md:right-4 md:top-20 md:w-[360px] lg:right-24">
          {toast ? (
            <div role="status" className="sheet-up flex min-h-[56px] items-center gap-3 rounded-2xl pl-4 pr-1.5 text-sm font-semibold" style={{ background: "var(--text)", color: "var(--surface)", boxShadow: "var(--shadow-lg)" }}>
              <span className="min-w-0 flex-1 truncate">{toast.text}</span>
              <button type="button" className="min-h-[44px] shrink-0 cursor-pointer px-3 underline underline-offset-4" onClick={() => { setToast(null); reveal(toast.show); }}>Show</button>
            </div>
          ) : suggestion && (
            <SuggestionCard
              suggestion={suggestion}
              onView={(place) => reveal({ kind: "place", id: place.id })}
              onSave={openPlaceEditor}
              onDismiss={dismissSuggestion}
            />
>>>>>>> Stashed changes
          )}
        </div>
      )}

<<<<<<< Updated upstream
      {/* Segment panel (pre-drive only) */}
      {selected && !isSimulating && (
        <SegmentPanel
          segment={selected}
          onClose={() => setSelected(null)}
          onReportHazard={(seg) => {
            const mid = seg.geometry[Math.floor(seg.geometry.length / 2)]
            openHazardForm({ lat: mid[0], lon: mid[1] })
=======
      {finished && route && (
        <JourneySummary
          journey={finished}
          segments={route.segments}
          ask={prefs.journeySuggestions}
          onSavePlace={() => openPlaceEditor({ name: finished.end.name, address: end?.formattedAddress || end?.sublabel || "", lat: finished.end.lat, lon: finished.end.lon })}
          onSaved={(journey) => {
            endDrive();
            setToast({ text: "Journey saved", show: { kind: "journey", id: journey.id } });
          }}
          onClose={endDrive}
        />
      )}

      {editingPlace && (
        <PlaceEditor
          key={editingPlace.place.id}
          place={editingPlace.place}
          mode={editingPlace.mode}
          onClose={() => setEditingPlace(null)}
          onSaved={(place) => {
            setEditingPlace(null);
            if (!finished && !navMode) setToast({ text: `${place.name} saved`, show: { kind: "place", id: place.id } });
>>>>>>> Stashed changes
          }}
        />
      )}

<<<<<<< Updated upstream
      {/* Hazard report modal */}
      <HazardForm
        key={`${reportOpen}-${reportPreset?.type ?? 'none'}`}
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        defaultLocation={reportLocation}
        preset={reportPreset}
        picking={pickMode === 'hazard'}
        onPickFromMap={() => { setReportOpen(false); setPickMode('hazard') }}
        onUseMyLocation={async () => { const fix = await geo.getPosition(); if (fix) setReportLocation({ lat: fix.lat, lon: fix.lon }) }}
        onSubmitted={onSubmitted}
      />

      {pickMode === 'hazard' && (
        <div className="absolute bottom-6 left-1/2 z-[1060] -translate-x-1/2">
          <div
            className="flex items-center gap-2 rounded-full px-5 py-3 text-xs font-bold text-white shadow-2xl"
            style={{ background: 'var(--text)' }}
          >
            <MapPin size={14} style={{ color: 'var(--orange)' }} />
            Click on the map to place hazard
            <button
              onClick={() => setPickMode(null)}
              className="ml-2 cursor-pointer rounded-full px-2.5 py-0.5 text-[10px]"
              style={{ background: 'rgba(255,255,255,0.15)' }}
            >
              Cancel
            </button>
          </div>
=======
      {editingJourney && (
        <JourneyEditor journey={editingJourney} onClose={() => setEditingJourney(null)} onSaved={() => setEditingJourney(null)} />
      )}

      {memoriesOpen && !navMode && (
        <MemoriesView
          initial={memoriesOpen}
          onClose={onCloseMemories}
          onSelect={(next) => {
            onCloseMemories();
            reveal(next);
          }}
        />
      )}

      {showBreakdown && route && !isDriving && (
        <RouteBreakdown
          route={route}
          onClose={() => setShowBreakdown(false)}
          onSelect={(segment) => {
            setShowBreakdown(false);
            setFromBreakdown(true);
            setSelected(segment);
          }}
        />
      )}

      {selected && (
        <SegmentPanel
          key={selected.id}
          segment={selected}
          onClose={() => setSelected(null)}
          onBack={
            fromBreakdown
              ? () => {
                  setSelected(null);
                  setShowBreakdown(true);
                }
              : undefined
          }
          onReportHazard={(segment) => {
            const middle = segment.geometry[Math.floor(segment.geometry.length / 2)];
            setReportLocation({ lat: middle[0], lon: middle[1] });
            setSelected(null);
            onOpenReport();
          }}
        />
      )}

      {reportOpen && (
        <HazardForm
          hidden={pickMode === "hazard"}
          location={reportLocation}
          onClose={closeReport}
          onPickFromMap={() => setPickMode("hazard")}
          onUseMyLocation={async () => {
            const fix = await getPosition();
            if (fix) setReportLocation({ lat: fix.lat, lon: fix.lon });
            return Boolean(fix);
          }}
          onSubmitted={(hazard) => setHazards((prev) => [hazard, ...prev.filter((h) => h.id !== hazard.id)])}
        />
      )}

      {pickMode && (
        <div
          role="status"
          className="absolute inset-x-4 bottom-[max(24px,env(safe-area-inset-bottom))] z-[1200] mx-auto flex max-w-sm items-center gap-3 rounded-2xl border py-2 pl-4 pr-2 text-sm font-medium"
          style={{ background: "var(--surface)", borderColor: "var(--border)", boxShadow: "var(--shadow-lg)" }}
        >
          <MapPin size={18} className="shrink-0" style={{ color: "var(--accent-ink)" }} />
          <span className="flex-1">
            {pickMode === "save" ? "Tap the place you want to save" : `Tap the map to set the ${pickMode === "end" ? "destination" : pickMode}`}
          </span>
          <Button variant="quiet" className="min-h-[44px]" onClick={() => setPickMode(null)}>Cancel</Button>
>>>>>>> Stashed changes
        </div>
      )}
    </div>
  )
}
