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
import { Button, Modal, SafetyLegend } from "../components/ui";
import { CIVIC_ALERT_METERS, DEFAULT_END, DEFAULT_MAP_CENTER, DEFAULT_START } from "../config";
import { useEdges } from "../hooks/useEdges";
import { useFatigue, type DriveSituation, type EmergencyActivationOptions } from "../hooks/useFatigue";
import { useSafeStops } from "../hooks/useSafeStops";
import { nextStop } from "../lib/safeStops";
import { useGeolocation } from "../hooks/useGeolocation";
import { assessFix, locationStatusMessage, type GeoPosition, type GeoStatus } from "../lib/geolocation";
import { toPlace as searchedPlace } from "../hooks/usePlaceSearch";
import { evaluateDriveStart, savedJourneyStart, type SavedJourneyStart } from "../lib/navStart";
import { fetchRouteOptions, shouldRequestOptions } from "../lib/routeOptions";
import { useJourneyRecorder } from "../hooks/useJourneyRecorder";
import { useLiveTraffic, type LiveTraffic } from "../hooks/useLiveTraffic";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { readingFor, type MapMode } from "../lib/traffic";
import { TrafficLegend } from "../components/TrafficView";
import { useNavigation, type NavMode } from "../hooks/useNavigation";
import { useNavVoice } from "../hooks/useNavVoice";
import { usePlaceSuggestions } from "../hooks/usePlaceSuggestions";
import { useCivicPulse } from "../hooks/useCivicPulse";
import { useSimulation } from "../hooks/useSimulation";
import { useWakeLock } from "../hooks/useWakeLock";
import { useWakeWord } from "../hooks/useWakeWord";
import { loadAvatar, saveAvatar } from "../lib/avatars";
import { cumulativeM, distanceM, formatDistance, hazardsAlongRoute } from "../lib/geo";
import { findAt, toPlace, type Journey, type SavedPlace } from "../lib/memories";
import { headingAlong, type NavFix } from "../lib/navigation";
import { hazardsAnswer, localCommand, timeAnswer } from "../lib/assistCommands";
import { parseJourneyCommand } from "../lib/journeyCommand";
import { createJourneyVoice, type JourneyActions } from "../lib/journeyVoice";
import { savedPlace } from "../lib/savedPlace";
import { supportRequest, withYou } from "../lib/supportTalk";
import { detectSleepTrigger, isEmergencyDisclosure, sleepTriggerNotice, type SleepTrigger } from "../lib/voiceVocabulary";
import { emergencyReply } from "../services/conversation/phrases";
import { dangerWarning, riskyRoad } from "../lib/dangerTalk";
import { roadAt } from "../lib/warnings";
import { api, friendlyError } from "../services/api";
import { locationDiag } from "../services/location/diagnostics";
import { voiceDiag } from "../services/audio/diagnostics";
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

interface RouteSet {
  route: RouteResponse;
  options: RouteResponse[];
  at: number;
}
const NO_OPTIONS: RouteResponse[] = [];
const TRAFFIC_FRESH_MS = 5 * 60_000;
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
const HAZARD_PROXIMITY_M = CIVIC_ALERT_METERS;
const ALERT_MS = 7000;
/** Resting height of the planning sheet on phones, as a share of the screen. */
const SHEET_HALF = 0.56;
/** Wait between attempts to find a new route after leaving the old one. */
const REROUTE_EVERY_MS = 15000;
/** Real driving is viewed close up; the sped-up demo needs more road in view. */
const NAV_ZOOM = { live: 16.8, demo: 15.4 } as const;

type StartIssue =
  | { kind: "no-gps"; text: string; status: GeoStatus; pending: boolean; stale: boolean; error?: string | null }
  | { kind: "approx"; fix: GeoPosition; accuracy_m: number | null; age_ms: number; error?: string | null }
  | { kind: "far"; distance: number; fix: GeoPosition; approximate: boolean; error?: string | null };

type RouteOrigin = "default" | "selected" | "saved" | "current" | "manual" | "journey";

/** Load the hazards in a circle that covers the whole route. */
function fetchRouteHazards(route: RouteResponse): Promise<Hazard[]> {
  const box = new LngLatBounds();
  for (const [lat, lon] of route.geometry) box.extend([lon, lat]);
  const center = box.getCenter();
  const corner = box.getNorthEast();
  const radius = distanceM([center.lat, center.lng], [corner.lat, corner.lng]) + 400;
  return api.getHazards(center.lat, center.lng, Math.ceil(Math.min(radius, 50000)), 60);
}

function civicGpsFix(fix: GeoPosition | null): {
  lat: number; lon: number; accuracy_m: number; location_timestamp: number
} {
  const check = assessFix(fix)
  if (!fix || !check.usable) throw new Error('Get a usable GPS fix before updating this report.')
  if (!check.fresh || check.accuracyM == null) {
    throw new Error(check.accuracyM != null && check.accuracyM > 100
      ? 'GPS accuracy must be within 100 metres. Try again outdoors.'
      : 'A fresh GPS fix is needed. Wait for location to update, then retry.')
  }
  return {
    lat: fix.lat,
    lon: fix.lon,
    accuracy_m: check.accuracyM,
    location_timestamp: fix.timestamp ?? Date.now(),
  }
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

function issueTitle(issue: StartIssue): string {
  if (issue.kind === "far") return "You are not at the start";
  if (issue.kind === "approx") return "Your location is approximate";
  return issue.pending ? "Allow location access" : "Your location is off";
}

function issueSubtitle(issue: StartIssue): string {
  if (issue.kind === "far") {
    const origin = issue.approximate ? "approximate location" : "current location";
    return `This route is ${formatDistance(issue.distance)} away from your ${origin}. Routiq can guide you from where you are now.`;
  }
  if (issue.kind === "approx") {
    const age = Math.max(0, Math.round(issue.age_ms / 1000));
    const accuracy = issue.accuracy_m != null ? `, about ±${Math.round(issue.accuracy_m)} m` : "";
    return `Your last location may be approximate (${age} s old${accuracy}). Use it, try GPS again, or enter a starting point.`;
  }
  return issue.text;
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
  onOpenEmergency: (opts?: EmergencyActivationOptions) => void;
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
  const [baseRoute, setRoute] = useState<RouteResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [roadRecords, setHazards] = useState<Hazard[]>([]);

  // The planner edits a draft, so backing out leaves the current route alone.
  const [draft, setDraft] = useState<{ start: Place | null; end: Place | null }>({ start: null, end: null });
  const [plannerOpen, setPlannerOpen] = useState(false);
  const [plannerField, setPlannerField] = useState<RouteField>("end");
  const [snap, setSnap] = useState<SheetSnap>("half");

  const [selected, setSelected] = useState<Segment | null>(null);
  const [fromBreakdown, setFromBreakdown] = useState(false);
  const [showBreakdown, setShowBreakdown] = useState(false);
  const [pickMode, setPickMode] = useState<PickMode>(null);
  const [reportLocation, setReportLocation] = useState<{
    lat: number; lon: number; accuracy_m?: number; location_timestamp?: number
  } | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [riskAlert, setRiskAlert] = useState<Segment | null>(null);
  const [hazardAlert, setHazardAlert] = useState<HazardAhead | null>(null);
  const [activeJourney, setActiveJourney] = useState<StoredJourney | null>(null);
  const [journeyError, setJourneyError] = useState<string | null>(null);
  const [map, setMap] = useState<MapLibreMap | null>(null);
  const [baseOptions, setOptions] = useState<RouteResponse[]>([]);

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
  const [liveFix, setLiveFix] = useState<GeoPosition | null>(null);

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
  const [sleepNotice, setSleepNotice] = useState<string | null>(null);

  const alertedHazardIdsRef = useRef<Set<string>>(new Set());
  const requestRef = useRef(0);
  const geo = useGeolocation();
  const {
    error: geoError,
    position: geoPosition,
    liveness: geoLiveness,
    loading: geoLoading,
    status: geoStatus,
    permission: geoPermission,
    recoveredAt: geoRecoveredAt,
    getPosition,
    acquire,
  } = geo;

  const fatigue = useFatigue(onOpenEmergency, () => setSleepOn(false));
  const civic = useCivicPulse(baseRoute, baseOptions, geoPosition,
    fatigue.phase === "idle" ? undefined : fatigue.driver.state);
  const route = civic.route;
  const options = useMemo(() => baseOptions.map(r => civic.scores.get(r) ?? r), [baseOptions, civic.scores]);
  const hazards = useMemo(() => [...roadRecords.filter(h => h.source !== "user"), ...civic.reports],
    [roadRecords, civic.reports]);
  useEffect(() => {
    alertedHazardIdsRef.current.clear()
    setHazardAlert(null)
  }, [route?.geometry])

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
  const { sim, start: simStart, pause: simPause, resume: simResume, reset: simReset } = useSimulation(baseRoute);
  const cumulative = useMemo(() => (route ? cumulativeM(route.geometry) : [0]), [route]);
  const routeHazards = useMemo(
    () => {
      if (!route) return []
      const corridor = new Set(route.segments.flatMap(s => s.hazards.map(h => h.id)))
      return hazardsAlongRoute(hazards.filter(h => h.source !== 'user' || corridor.has(h.id)), route.geometry, cumulative)
    },
    [route, hazards, cumulative],
  );
  useEffect(() => {
    if (hazardAlert && !routeHazards.some(h => h.id === hazardAlert.hazard.id)) setHazardAlert(null)
  }, [hazardAlert, routeHazards])
  // A driver's own report stays visible even when it is off this route.
  const mapHazards = useMemo(() => {
    const onRoute = new Set(routeHazards.map((h) => h.id));
    return hazards.filter(h => h.source === "user" ? civic.visible :
      onRoute.has(h.id) && prefs.showWarnings);
  }, [hazards, routeHazards, civic.visible, prefs.showWarnings]);

  // ── navigation ──────────────────────────────────────────────────────────
  // The demo feeds the same code as the phone's GPS, so both behave alike.
  const watcherFix = useMemo<NavFix | null>(() => {
    if (!geoPosition) return null;
    // Only a usable live fix drives navigation; a cached saved fix never does.
    if (!assessFix(geoPosition).usable) return null;
    return { ...geoPosition, timestamp: geoPosition.timestamp ?? Date.now() };
  }, [geoPosition]);

  const liveNavFix = useMemo<NavFix | null>(() => {
    // The fix that started the drive is used until the watcher reports newer data.
    if (liveFix && (liveFix.timestamp ?? 0) > (watcherFix?.timestamp ?? 0) && assessFix(liveFix).usable) {
      return { ...liveFix, timestamp: liveFix.timestamp ?? Date.now() };
    }
    return watcherFix;
  }, [watcherFix, liveFix]);

  const fix = useMemo<NavFix | null>(() => {
    if (navMode === "demo") {
      return sim.position
        ? { lat: sim.position[0], lon: sim.position[1], speed: sim.speed, timestamp: Date.now() }
        : null;
    }
    return liveNavFix;
  }, [navMode, sim.position, sim.speed, liveNavFix]);
  const trip = useNavigation({ route, cumulative, mode: navMode, fix });
  const { clearOffRoute } = trip;

  // ── what the route colours show ──
  const [mapMode, setMapMode] = useState<MapMode>("safety");
  const { readings, add: addTraffic } = useLiveTraffic(route, navMode !== null && mapMode === "traffic");
  const trafficReading = readingFor(readings, route);
  // The time left follows live traffic too, once it is known for this road.
  const pace = trafficReading && route?.duration_min ? trafficReading.duration_min / route.duration_min : 1;
  const navProgress = useMemo(
    () => (trip.progress && pace !== 1 ? { ...trip.progress, remaining_s: trip.progress.remaining_s * pace } : trip.progress),
    [trip.progress, pace],
  );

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

  const locationNotice = locationStatusMessage({
    liveness: geoLiveness,
    loading: geoLoading,
    error: geoError,
    status: geoStatus,
    permission: geoPermission,
    recoveredAt: geoRecoveredAt,
  });
  const navGpsNotice = navMode === "live" && drivePhase === "running"
    ? geoLiveness === "live"
      ? null
      : geoPermission === "denied"
        ? "Location access is blocked. Using your last position."
        : geoLiveness === "cached"
          ? "Waiting for a fresh GPS fix. Using your last position."
          : geoLiveness === "stale"
            ? "Your GPS fix is old. Using your last position."
            : geoLoading
              ? "Getting your current location..."
              : "GPS signal lost. Trying again..."
    : null;

  /** Nearest hazard still in front of the vehicle. */
  const nextHazard = useMemo<HazardAhead | null>(() => {
    const path = trip.path
    if (!isDriving || !navProgress || !path || trip.offRoute) return null;
    const hazard = routeHazards.find((h) => {
      if (h.along_m <= drivenM) return false
      const bearing = headingAlong(path, h.along_m)
      const difference = Math.abs(((navProgress.heading - bearing + 540) % 360) - 180)
      return difference <= 100
    });
    return hazard ? { hazard, distance_m: hazard.along_m - drivenM } : null;
  }, [isDriving, navProgress, trip.path, trip.offRoute, routeHazards, drivenM]);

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
    if (!nextHazard || nextHazard.distance_m > HAZARD_PROXIMITY_M || trip.offRoute) return;
    if (alertedHazardIdsRef.current.has(nextHazard.hazard.id)) return;
    alertedHazardIdsRef.current.add(nextHazard.hazard.id);
    if (nextHazard.hazard.severity === "low") return; // the sign on the map is enough
    setHazardAlert(nextHazard);
    playPing();
  }, [nextHazard, playPing, trip.offRoute]);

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

  const {
    phase: fatiguePhase,
    start: startFatigue,
    stop: stopFatigue,
    recover: recoverFatigue,
    yieldMicrophone,
    resume: resumeFatigue,
    announceSafety,
    ignoreSpeech,
    setLocalAnswer,
    listenNow,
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
    routeKey: baseRoute,
    progress: navProgress,
    active: drivePhase === "running" && fatiguePhase !== "alert",
    arrived: drivePhase === "finished",
    busy: fatigue.speaking || assisting,
    fallbackSpeed: 8,
    language: prefs.language || "en-IN",
    onSpeak: ignoreSpeech,
  });

  // ── what Sleep Drive needs to know about the drive ──
  const { setSituation, setDemoDrive, disclosed } = fatigue;
  useEffect(() => { setDemoDrive(navMode === "demo"); }, [navMode, setDemoDrive]);
  const stops = useSafeStops(baseRoute?.geometry, navMode !== null);
  const situation = useRef<DriveSituation>({ moving: null });
  useEffect(() => {
    situation.current = {
      moving: !navProgress ? null : drivePhase === "running" ? navProgress.moving : false,
      speed: navProgress?.speed,
      heading: navProgress?.heading,
      turnInS: navProgress?.next ? navProgress.next_m / Math.max(3, navProgress.speed ?? 8) : null,
      stop: nextStop(stops, drivenM),
    };
  });
  useEffect(() => {
    if (!isDriving) return;
    // Steadily, not per reading: a parked phone may stop reporting positions.
    const feed = () => setSituation(situation.current);
    feed();
    const timer = window.setInterval(feed, 2000);
    return () => window.clearInterval(timer);
  }, [isDriving, setSituation]);

  const { warn } = voice;
  /** How far along the route the driver has been warned already, and when. */
  const warned = useRef({ until: -1, at: -Infinity });
  useEffect(() => { warned.current = { until: -1, at: -Infinity } }, [baseRoute, navMode]);
  const warnedOf = useRef<HazardAhead | null>(null);
  const danger = useRef({ routeHazards, drivenM, hindi: false, language: "en-IN" });
  useEffect(() => { danger.current = { routeHazards, drivenM, hindi: prefs.language === "hi-IN", language: prefs.language || "en-IN" } });
  useEffect(() => {
    if (!hazardAlert || warnedOf.current === hazardAlert) return;
    const { hazard } = hazardAlert;
    const { routeHazards: known, drivenM: driven, hindi, language } = danger.current;
    const next = known.find((h) => h.id === hazard.id);
    if (!next) return;
    if (hazard.source === "user" && (safetyPriority || civic.stale)) return;
    // Spots close together were mentioned with the first one.
    if (next.along_m <= warned.current.until && !["high", "critical"].includes(hazard.severity)) return;
    warnedOf.current = hazardAlert;
    const { text, until } = dangerWarning(next, known, driven, hindi);
    warned.current = { until, at: Date.now() };
    warn(text, language);
  }, [hazardAlert, warn, safetyPriority, civic.stale]);

  useEffect(() => {
    if (!riskAlert || !["HIGH", "CRITICAL"].includes(riskAlert.risk_level)) return;
    // One "careful" at a time: a danger spot was just announced.
    if (Date.now() - warned.current.at < 20000) return;
    const { hindi, language } = danger.current;
    warned.current.at = Date.now();
    warn(riskyRoad(/^Km \d/.test(riskAlert.name) ? null : riskAlert.name, hindi), language);
  }, [riskAlert, warn]);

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
    setSleepOn(false);
    setSleepNotice(null);
    setLiveFix(null);
    setFinished(null);
    setItem(null);
    alertedHazardIdsRef.current.clear();
  }, [simReset, stopFatigue]);

  const assistLocationRequest = useRef<Promise<GeoPosition | null> | null>(null);

  const refreshAssistLocation = useCallback((): Promise<GeoPosition | null> => {
    if (assistLocationRequest.current) return assistLocationRequest.current;
    const request = acquire().then((result) => result.position);
    assistLocationRequest.current = request;
    const clear = () => {
      if (assistLocationRequest.current === request) assistLocationRequest.current = null;
    };
    void request.then(clear, clear);
    return request;
  }, [acquire]);

  useEffect(() => {
    if (!assisting) return;
    const refresh = () => {
      if (Date.now() - (geoPosition?.timestamp ?? 0) > 30000) void refreshAssistLocation();
    };
    refresh();
    // A slow or missed fix is worth another try; a refusal is checked only once.
    if (geo.status === "denied" || geo.status === "unsupported") return;
    const timer = window.setInterval(refresh, 10000);
    return () => window.clearInterval(timer);
  }, [assisting, geo.status, geoPosition, refreshAssistLocation]);

  useEffect(() => {
    if (assisting && !safetyPriority && fatiguePhase !== "idle" && fatiguePhase !== "paused") {
      resumeSleep.current = true;
      yieldMicrophone();
    } else if ((!assisting || safetyPriority) && resumeSleep.current) {
      resumeSleep.current = false;
      if (fatiguePhase === "paused" && isDriving) resumeFatigue();
    }
  }, [assisting, safetyPriority, isDriving, fatiguePhase, yieldMicrophone, resumeFatigue]);

  // Sleep Drive starts when asked (voice, button or Settings) and stays on
  // until switched off or the drive ends. It never restarts when already on.
  useEffect(() => {
    if (sleepOn && fatiguePhase === "idle" && !assisting) startFatigue();
  }, [sleepOn, fatiguePhase, assisting, startFatigue]);
  useEffect(() => {
    if ((!sleepOn || drivePhase === "finished") && fatiguePhase !== "idle") {
      resumeSleep.current = false;
      stopFatigue();
    }
    if (!sleepOn) setSleepNotice(null);
  }, [sleepOn, drivePhase, fatiguePhase, stopFatigue]);

  // ── "Hey Routiq" ──
  const canWake = prefs.voiceMode === "wake" && !assisting && !safetyPriority && (navMode === null || (isDriving && prefs.drivingAssistant));
  const wakeCount = useRef(0);
  /** Start Sleep Drive in the current screen, without a button, confirmation or page change. */
  const startSleepByVoice = useCallback((trigger: SleepTrigger, text?: string) => {
    const notice = sleepTriggerNotice(trigger, prefs.language || "en-IN");
    // "I'm sleepy, can you talk to me?" gets a yes before the advice.
    const spoken = trigger.kind === "sleepy" && text && supportRequest(text)
      ? `${withYou(prefs.language || "en-IN")} ${notice}` : notice;
    const reason = trigger.kind === "dizzy" ? "unwell" : "sleepy";
    const severe = trigger.kind === "sleepy" && trigger.severity === "severe";
    setSleepNotice(notice);
    setSleepOn(true);
    voiceDiag("sleep_drive:voice_activated", {
      kind: trigger.kind,
      severity: trigger.severity,
      phase: fatiguePhase,
      alreadyOn: fatiguePhase !== "idle",
    });
    if (fatiguePhase === "idle") {
      // Dizziness: after the pull-over advice, the manager asks the backend
      // for verified nearby hospitals using the latest valid GPS position.
      startFatigue("live", spoken, trigger.kind === "dizzy" ? text : undefined);
      if (severe) disclosed(reason, true);
    } else if (fatiguePhase === "paused") {
      resumeFatigue();
      disclosed(reason, severe);
      announceSafety(spoken);
    } else {
      // Already listening: do not restart the mode, only give the advice.
      disclosed(reason, severe);
      announceSafety(spoken);
    }
  }, [fatiguePhase, prefs.language, startFatigue, resumeFatigue, announceSafety, disclosed]);

  /** While driving, Ask Routiq is Sleep Drive: one conversation that stays on until the driver ends it. */
  const talkWhileDriving = useCallback((command?: string) => {
    ensureAudio();
    if (fatiguePhase === "idle") {
      setSleepOn(true);
      startFatigue("live", undefined, undefined, command);
    } else if (fatiguePhase === "paused") resumeFatigue();
    else listenNow();
  }, [ensureAudio, fatiguePhase, startFatigue, resumeFatigue, listenNow]);

  const onWake = useCallback((command: string) => {
    ensureAudio();
    playPing();
    if (isEmergencyDisclosure(command)) {
      const message = emergencyReply(prefs.language || "en-IN");
      voiceDiag("wake:emergency_phrase", { simulated: true });
      onOpenEmergency({ autoDemoCall: true, message });
      return;
    }
    const trigger = detectSleepTrigger(command);
    if (trigger) {
      voiceDiag("wake:sleep_phrase", { kind: trigger.kind, severity: trigger.severity });
      startSleepByVoice(trigger, command);
      return;
    }
    if (isDriving) talkWhileDriving(command);
    else setWake({ id: ++wakeCount.current, command });
  }, [ensureAudio, playPing, startSleepByVoice, onOpenEmergency, prefs.language, isDriving, talkWhileDriving]);
  // Sleep Drive holds the microphone while it runs and hears its own name there.
  const sleepListening = fatiguePhase !== "idle" && fatiguePhase !== "paused";
  const wakeState = useWakeWord(canWake && !sleepListening, prefs.language || "en-IN", onWake);

  const { suggestion, dismiss: dismissSuggestion } = usePlaceSuggestions({
    enabled: prefs.placeSuggestions && !geoError,
    position: geoPosition && assessFix(geoPosition).usable ? geoPosition : null,
    driving: navMode === "live" && drivePhase !== "finished",
    getPosition,
  });

  const pausedByAlarm = useRef(false);
  // A critical fatigue alert asks the driver to stop, so the demo car stops too.
  useEffect(() => {
    if (fatiguePhase === "alert" && sim.phase === "running") {
      pausedByAlarm.current = true;
      simPause();
    } else if (fatiguePhase !== "alert" && pausedByAlarm.current) {
      // Answered, by voice or by touch.
      pausedByAlarm.current = false;
      if (navMode === "demo") simResume();
    }
  }, [fatiguePhase, sim.phase, simPause, simResume, navMode]);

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
    const current = geo.position && assessFix(geo.position).usable ? geo.position : null;
    const currentCheck = current ? assessFix(current) : null;
    // Never send a route start as if it were the driver's present position.
    const gpsStatus = current
      ? currentCheck?.approximate ? "stale" : "available"
      : geoLiveness === "cached" || geoLiveness === "stale"
        ? "stale"
        : geo.status === "available" ? "stale" : geo.status !== "unknown" ? geo.status : "unknown";
    const step = Math.max(1, Math.ceil(route.geometry.length / 120));
    const geometry = route.geometry.filter(
      (_, i) => i % step === 0 || i === route.geometry.length - 1,
    ) as [number, number][];
    const ctx: RoadContext = {
      overall_risk: route.overall_risk,
      overall_score: route.overall_score,
      distance_km: route.distance_km,
      duration_min: route.duration_min,
      ...(current ? {
        lat: current.lat,
        lon: current.lon,
        location_accuracy_m: current.accuracy_m ?? current.accuracy ?? undefined,
        location_timestamp: current.timestamp,
      } : {}),
      gps_status: gpsStatus,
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
    geoLiveness,
    navProgress,
    driveShare,
    end,
    setRoadContext,
  ]);

  // ── route loading ────────────────────────────────────────────────────────
  const optionsRequest = useRef(0);
  const trafficRequest = useRef(0);
  const [trafficStatus, setTrafficStatus] = useState<LiveTraffic["status"]>("idle");
  // Safety and traffic each suggest their own routes for the same trip.
  const routeSets = useRef<Record<MapMode, RouteSet | null>>({ safety: null, traffic: null });
  const [routeKind, setRouteKind] = useState<MapMode>("safety");
  const routeKindRef = useRef(routeKind);
  useEffect(() => { routeKindRef.current = routeKind; }, [routeKind]);
  const cancelTraffic = useCallback(() => {
    trafficRequest.current++;
    setTrafficStatus("idle");
  }, []);
  /** A new trip: whatever was suggested for the last one is dropped. */
  const newTrip = useCallback((next: RouteResponse) => {
    routeSets.current = { safety: { route: next, options: [], at: Date.now() }, traffic: null };
    setRouteKind("safety");
    setOptions([]);
    optionsRequest.current++;
    cancelTraffic();
  }, [cancelTraffic]);

  const display = useCallback((next: RouteResponse) => {
    setRoute(next);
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

  const showRoute = useCallback((next: RouteResponse) => {
    newTrip(next);
    display(next);
  }, [newTrip, display]);

  const showSet = useCallback((kind: MapMode, set: RouteSet) => {
    routeSets.current[kind] = set;
    setRouteKind(kind);
    setOptions(set.options);
    setSelected(null);
    setShowBreakdown(false);
    display(set.route);
  }, [display]);

  const applyAssistantRoute = useCallback((next: RouteResponse, target: { name: string; lat: number; lon: number; route?: RouteResponse | null }) => {
    requestRef.current++;
    navRequest.current++;
    setRerouting(false);
    if (navMode === "demo") restartDemo.current = true;
    else simReset();
    clearOffRoute();
    setStop(null);
    newTrip(next);
    setSelected(null);
    setShowBreakdown(false);
    setRouteError(null);
    setStart(pointPlace(next.start, "Current location"));
    if (!target.route) setEnd(pointPlace(next.end, target.name));
    setRoute(next);
    setHazards(next.hazards.filter((h) => h.source !== "demo"));
  }, [navMode, simReset, clearOffRoute, newTrip]);

  // A hospital route becomes available ONLY after the driver explicitly
  // confirms they are safely stopped. Before confirmation the backend sends
  // no journey route and the manager clears any stale preview. The original
  // journey destination is never overwritten by this preview.
  const appliedJourneyRoute = useRef<RouteResponse | null>(null);
  useEffect(() => {
    const next = fatigue.journeyRoute;
    const state = fatigue.journey;
    if (!next || !state) return;
    if (appliedJourneyRoute.current === next) return;
    const selected = state.temporary_destination;
    const previewHospital =
      state.safe_stop_confirmed && state.medical_safety_state === "hospital_route_ready"
        ? state.medical_safety_hospitals?.[0]
        : undefined;
    const target = selected ?? previewHospital;
    if (!target || target.lat == null || target.lon == null) return;
    appliedJourneyRoute.current = next;
    const stored = { state, route: next };
    setActiveJourney(stored);
    try {
      localStorage.setItem(JOURNEY_KEY, JSON.stringify(stored));
    } catch {
      /* storage unavailable — in-memory journey still works */
    }
    applyAssistantRoute(next, { name: target.title, lat: target.lat, lon: target.lon });
  }, [fatigue.journeyRoute, fatigue.journey, applyAssistantRoute]);

  /** Routes picked by live traffic. False when there are none to show. */
  const loadTrafficRoutes = useCallback(async (trip: RouteResponse): Promise<boolean> => {
    const request = ++trafficRequest.current;
    const safety = routeSets.current.safety;
    const shown = safety?.options.length ? safety.options : [trip];
    setTrafficStatus("loading");
    try {
      const found = await api.getTrafficRoutes(trip.start, trip.end, shown);
      if (request !== trafficRequest.current) return false;
      const { source, checked_at } = found;
      addTraffic([...found.routes, ...shown], { source, checked_at, routes: [...found.traffic, ...found.shown] });
      setTrafficStatus(found.routes.length ? "idle" : "failed");
      if (!found.routes.length) return false;
      showSet("traffic", { route: found.routes[0], options: found.routes, at: Date.now() });
      return true;
    } catch (err) {
      if (request !== trafficRequest.current) return false;
      console.warn("traffic routes could not be loaded", err);
      setTrafficStatus("failed");
      return false;
    }
  }, [addTraffic, showSet]);

  // Outside a drive the routes follow the chosen view. During one only the colours change.
  useEffect(() => {
    if (navMode || starting || loading || !route || routeKind === mapMode) return;
    const kept = routeSets.current[mapMode];
    if (kept && (mapMode === "safety" || Date.now() - kept.at < TRAFFIC_FRESH_MS)) {
      showSet(mapMode, kept);
      return;
    }
    void loadTrafficRoutes(route);
    return cancelTraffic;
  }, [navMode, starting, loading, route, routeKind, mapMode, showSet, loadTrafficRoutes, cancelTraffic]);

  const traffic = useMemo<LiveTraffic>(() => ({
    readings,
    status: trafficStatus,
    refresh: () => { if (route) void loadTrafficRoutes(route); },
  }), [readings, trafficStatus, route, loadTrafficRoutes]);

  /** Other ways to get there. They arrive after the first route, so it is never held up. */
  const findOptions = useCallback((shown: RouteResponse, from: Place, to: Place) => {
    const request = optionsRequest.current;
    // Compare routes only when a valid live route context exists.
    if (!shouldRequestOptions(shown, from, to)) return;
    void fetchRouteOptions({
      shown,
      from,
      to,
      load: (start, end) => api.getRouteOptions(start, end),
    }).then((result) => {
      if (request !== optionsRequest.current) return;
      locationDiag("route_options_result", {
        ok: result.ok,
        count: result.options.length,
        traffic_source: result.options[0]?.traffic_source ?? "none",
      });
      if (!result.ok) {
        console.warn("other routes could not be loaded");
        return;
      }
      if (result.options.length < 2) return;
      const set = routeSets.current.safety;
      if (set) routeSets.current.safety = { ...set, options: result.options };
      if (routeKindRef.current === "safety") setOptions(result.options);
    });
  }, []);

  const chooseOption = useCallback((next: RouteResponse) => {
    if (next === route) return;
    const set = routeSets.current[routeKind];
    showSet(routeKind, { route: next, options, at: set?.at ?? Date.now() });
  }, [route, options, routeKind, showSet]);

  /** Resolves once this route is on screen; a newer request wins over it. */
  const loadRoute = useCallback(
    async (from: Place, to: Place, origin: RouteOrigin = "selected"): Promise<{ ok: boolean; error: string | null; route?: RouteResponse }> => {
      const request = ++requestRef.current;
      setLoading(true);
      setRouteError(null);
      setSelected(null);
      setShowBreakdown(false);
      simReset();
      locationDiag("route_request_started", { origin });
      try {
        const next = await api.getRoute([from.lat, from.lon], [to.lat, to.lon]);
        if (request !== requestRef.current) return { ok: false, error: null };
        setStart(from);
        setEnd(to);
        showRoute(next);
        locationDiag("route_request_ok", {
          origin,
          source: next.source,
          provider: next.provider,
          distance_km: next.distance_km,
        });
        if (next.source === "live") findOptions(next, from, to);
        return { ok: true, error: null, route: next };
      } catch (err) {
        if (request !== requestRef.current) return { ok: false, error: null };
        console.error("route failed", err);
        const message = friendlyError(err, "Could not find a route between these places. Please try again.");
        locationDiag("route_request_failed", {
          origin,
          error: err instanceof Error ? err.name : "unknown",
        });
        setLoading(false);
        setRouteError(message);
        return { ok: false, error: message };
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
      if ((await loadRoute(start, place, "saved")).ok) {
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
      void loadRoute(DEFAULT_START, DEFAULT_END, "default");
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
    }
  }, [])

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
    const here = geoPosition && assessFix(geoPosition).usable ? geoPosition : null;
    const at = navProgress?.position ?? (here ? [here.lat, here.lon] : null);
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
  }, [navProgress, geoPosition]);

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

  const beginDrive = useCallback((mode: NavMode, startFix?: GeoPosition | null) => {
    setSelected(null);
    setShowBreakdown(false);
    setStartIssue(null);
    setNavError(null);
    setNotice(null);
    setItem(null);
    setFinished(null);
    setSleepOn((on) => on || (preferences().talkOnDrive && preferences().drivingAssistant));
    setAvatar(loadAvatar()); // may have been changed in Settings
    setCamera("follow");
    setOrientation("heading");
    alertedHazardIdsRef.current.clear();
    // Pass the validated fix into navigation so the first frame is not empty.
    setLiveFix(mode === "live" ? startFix ?? null : null);
    setNavMode(mode);
    if (mode === "demo") simStart();
  }, [simStart]);

  const startDemo = useCallback(() => {
    if (!route) return;
    ensureAudio(); // browsers only unlock audio inside a tap
    beginDrive("demo");
  }, [route, ensureAudio, beginDrive]);

  /** Real navigation starts only from a validated position. */
  const startDrive = useCallback(async () => {
    if (!route || starting) return;
    ensureAudio();
    setStartIssue(null);
    setStarting(true);
    const acquired = await acquire();
    setStarting(false);
    const decision = evaluateDriveStart({ acquired, route, cumulative });
    if (decision.action === "no-fix") {
      locationDiag("start_blocked", {
        status: decision.status,
        pending: decision.pending,
        stale: decision.stale,
        permission: decision.permission,
      });
      const cachedNote = !acquired.position && acquired.cached && assessFix(acquired.cached).usable
        ? " Using a recently saved location. Waiting for a fresh update."
        : "";
      setStartIssue({
        kind: "no-gps",
        text: `${decision.message}${cachedNote}`,
        status: decision.status,
        pending: decision.pending,
        stale: decision.stale,
      });
      return;
    }
    if (decision.action === "far") {
      setStartIssue({
        kind: "far",
        distance: decision.distanceM,
        fix: decision.fix,
        approximate: decision.approximate,
      });
      return;
    }
    if (decision.action === "confirm-approximate") {
      setStartIssue({
        kind: "approx",
        fix: decision.fix,
        accuracy_m: decision.accuracyM,
        age_ms: decision.ageMs,
      });
      return;
    }
    locationDiag("start_confirmed", { origin: "current", accuracy_m: acquired.accuracyM });
    beginDrive("live", decision.fix);
  }, [route, starting, ensureAudio, acquire, cumulative, beginDrive]);

  /** Build a route from a known current fix, then start live guidance. */
  const startFromFix = useCallback(
    async (fix: GeoPosition, issue: StartIssue) => {
      if (!end || starting) return;
      locationDiag("route_from_fix_started", {
        issue: issue.kind,
        accuracy_m: fix.accuracy_m ?? fix.accuracy ?? null,
      });
      setStarting(true);
      setStartIssue(null);
      const from = await placeAt(fix.lat, fix.lon, "Current location");
      const result = await loadRoute({ ...from, name: "Current location" }, end, "current");
      // Without a traffic route the drive still starts, on the normal one.
      if (result.route && mapMode === "traffic") await loadTrafficRoutes(result.route);
      setStarting(false);
      if (!result.ok) {
        setStartIssue({
          ...issue,
          error: result.error ?? "Could not find a route from your location. Please try again.",
        });
        return;
      }
      beginDrive("live", fix);
    },
    [end, starting, loadRoute, beginDrive, mapMode, loadTrafficRoutes],
  );

  // ── journeys asked for by voice ──
  // The same actions as the buttons: nothing here loads, starts or simulates on its own.
  const [voiceCommand, setVoiceCommand] = useState(false);
  const [demoAsked, setDemoAsked] = useState(false);
  useEffect(() => {
    // Waits until the route that was asked for is the one on screen.
    if (!demoAsked || !route || loading) return;
    setDemoAsked(false);
    startDemo();
  }, [demoAsked, route, loading, startDemo]);
  const journeyActions = useRef<JourneyActions | null>(null);
  useEffect(() => {
    journeyActions.current = {
      now: () => ({ mode: navMode, start, end, route, chosen: start !== DEFAULT_START || end !== DEFAULT_END }),
      locate: acquire,
      findPlace: async (name, near) => {
        const saved = savedPlace(name);
        if (saved) return saved === "unset" ? saved : toPlace(saved);
        const [found] = await api.geocode(name, undefined, near ?? DEFAULT_MAP_CENTER);
        return found ? searchedPlace(found) : null;
      },
      show: async (from, to) => {
        const result = await loadRoute(from, to, "selected");
        if (result.route && mapMode === "traffic") await loadTrafficRoutes(result.route);
        return result;
      },
      offRoute: (acquired) => {
        const decision = route ? evaluateDriveStart({ acquired, route, cumulative }) : null;
        return decision?.action === "far" ? decision.distanceM : 0;
      },
      startLive: (fix) => {
        ensureAudio();
        beginDrive("live", fix);
      },
      startDemo: () => setDemoAsked(true),
      preview: () => {
        if (navMode) {
          setCamera("overview");
          return;
        }
        closePlanner();
        setItem(null);
        setSelected(null);
      },
      askOrigin: (to) => {
        setStartIssue(null);
        setDraft({ start: null, end: to ?? end });
        setPlannerField("start");
        setSnap("half");
        setPlannerOpen(true);
      },
      change: (to) => rerouteTo(to, null),
    };
  });
  const [journeyVoice] = useState(() => {
    const act = () => journeyActions.current!;
    const handle = createJourneyVoice({
      now: () => act().now(),
      locate: () => act().locate(),
      findPlace: (name, near) => act().findPlace(name, near),
      show: (from, to) => act().show(from, to),
      offRoute: (acquired) => act().offRoute(acquired),
      startLive: (fix) => act().startLive(fix),
      startDemo: () => act().startDemo(),
      preview: () => act().preview(),
      askOrigin: (to) => act().askOrigin(to),
      change: (to) => act().change(to),
    });
    return (text: string, language: string) => {
      const answer = handle(text, language);
      // Loading its own route must not close the conversation that asked for it.
      if (answer) setVoiceCommand(true);
      return answer?.finally(() => setVoiceCommand(false)) ?? null;
    };
  });

  const journeyStart = useMemo<SavedJourneyStart | null>(
    () => savedJourneyStart({ routeStart: activeJourney?.route?.start, state: activeJourney?.state }, end),
    [activeJourney, end],
  );

  const startFromSavedJourney = useCallback(async () => {
    if (!journeyStart || !end || starting) return;
    setStarting(true);
    setStartIssue(null);
    const from = pointPlace([journeyStart.lat, journeyStart.lon], journeyStart.label);
    const result = await loadRoute(from, end, "journey");
    setStarting(false);
    if (!result.ok) {
      setStartIssue((current) => current
        ? { ...current, error: result.error ?? "Could not find a route from the saved journey start." }
        : current);
      return;
    }
    locationDiag("route_from_journey_start", {});
  }, [journeyStart, end, starting, loadRoute]);

  const chooseStartingPoint = useCallback(() => {
    setStartIssue(null);
    setDraft({ start: null, end });
    setPlannerField("start");
    setSnap("half");
    setPlannerOpen(true);
  }, [end]);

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

  // What Ask Routiq answers from the journey itself, Sleep Drive answers too.
  const offeredPlace = useRef<{ place: Place; until: number } | null>(null);
  useEffect(() => {
    setLocalAnswer((text, language) => {
      const hindi = language.startsWith("hi");
      const journey = offeredPlace.current && !parseJourneyCommand(text) ? null : journeyVoice(text, language);
      if (journey) return journey.then((answer) => answer.reply);
      const offer = offeredPlace.current;
      offeredPlace.current = null;
      if (offer && Date.now() < offer.until) {
        const said = text.toLowerCase().replace(/[.,!?।]/g, "").trim();
        if (/^(yes|yeah|yep|sure|ok|okay|confirm|go ahead|haan|हाँ|हां|जी हाँ|जी)( please| go ahead)?$/.test(said)) {
          return rerouteTo(offer.place, null).then((done) => done
            ? (hindi ? "रास्ता अपडेट हो गया।" : "Route updated.")
            : (hindi ? "नया रास्ता नहीं मिला। पुराना रास्ता चालू है।" : "I could not find a new route. Yours is unchanged."));
        }
        if (/^(no|nope|cancel|no thanks|नहीं|रहने दो)$/.test(said)) return Promise.resolve(hindi ? "ठीक है, रास्ता वही है।" : "Okay, route unchanged.");
      }
      const asked = localCommand(text);
      if (asked?.kind === "time") {
        return Promise.resolve(timeAnswer(navProgress ? { remaining_s: navProgress.remaining_s, remaining_m: navProgress.remaining_m } : null, end?.label.split(",")[0] ?? "", hindi));
      }
      if (asked?.kind === "hazards") return Promise.resolve(hazardsAnswer(routeHazards, drivenM, hindi));
      if (asked?.kind === "save") return saveHere(new AbortController().signal);
      if (asked?.kind === "go") {
        const place = savedPlace(asked.name);
        if (place === "unset") return Promise.resolve(hindi ? "आपने यह जगह अभी सेट नहीं की है।" : "You have not set that place yet.");
        if (place) {
          offeredPlace.current = { place: toPlace(place), until: Date.now() + 45000 };
          return Promise.resolve(hindi ? `${place.name} का रास्ता लगाऊँ? हाँ या नहीं बोलें।` : `Change your route to ${place.name}? Say yes or no.`);
        }
      }
      return null;
    });
  }, [setLocalAnswer, journeyVoice, rerouteTo, navProgress, end, routeHazards, drivenM, saveHere]);
  useEffect(() => () => setLocalAnswer(null), [setLocalAnswer]);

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
      // Top leaves room for the destination label, right for the map buttons, bottom for the colour key.
      top: wide ? 72 : 124,
      right: 40,
      bottom: planning && !wide ? Math.round(window.innerHeight * SHEET_HALF) : planning && desktop ? 72 : 0,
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
    const here = geoPosition && assessFix(geoPosition).usable ? geoPosition : null;
    const at = navProgress?.position ?? (here ? [here.lat, here.lon] : null);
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
      gpsError={geo.error}
      gpsPosition={geoPosition && assessFix(geoPosition).usable ? [geoPosition.lat, geoPosition.lon] : null}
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
      onFindRoutes={async () => (draft.start && draft.end ? (await loadRoute(draft.start, draft.end, "manual")).ok : false)}
    />
  );

  const planningContent = (
    <PlanningContent
      start={start}
      end={end}
      route={route}
      routeOptions={options}
      onChooseRoute={chooseOption}
      mode={mapMode}
      onMode={setMapMode}
      traffic={traffic}
      choice={routeKind === mapMode && options.length > 1}
      starting={starting}
      onStartDemo={startDemo}
      loading={loading}
      routeError={routeError}
      hazards={routeHazards}
      locationNotice={locationNotice}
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
        if (start && end) void loadRoute(start, end, "selected");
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
      {sleepOn && fatiguePhase !== "idle" && (
        <div
          role="status"
          className="absolute left-1/2 top-[calc(max(12px,env(safe-area-inset-top))+56px)] z-[1260] flex max-w-[min(92vw,440px)] -translate-x-1/2 items-center gap-3 rounded-2xl px-4 py-2 text-sm font-medium shadow-lg"
          style={{ background: "var(--surface)", color: "var(--text)", border: "1px solid var(--border)" }}
        >
          <span className="min-w-0 flex-1">{sleepNotice ?? "Sleep Drive is on."}</span>
          <button
            type="button"
            className="min-h-[36px] shrink-0 cursor-pointer underline underline-offset-4"
            onClick={() => { setSleepOn(false); setSleepNotice(null); }}
          >
            Stop
          </button>
        </div>
      )}
      <RoutiqAssist
        onCivic={civic.submitted}
        civicStale={civic.stale}
        active={assisting}
        setActive={setAssisting}
        blocked={safetyPriority || (loading && !voiceCommand) || drivePhase === "finished"}
        onJourney={journeyVoice}
        map={map}
        driving={isDriving ? { top: beside ? 16 : bannerBottom + 8, bottom: beside ? 28 : panelTop + 12 } : null}
        cardRef={assistRef}
        trip={navProgress ? { remaining_s: navProgress.remaining_s, remaining_m: navProgress.remaining_m, driven_m: drivenM } : null}
        hazards={routeHazards}
        onSavePlace={saveHere}
        wake={wake}
        wakeState={wakeState}
        onAskWhileDriving={() => talkWhileDriving()}
        onSleepDrive={startSleepByVoice}
        onEmergency={onOpenEmergency}
        onShowPlaces={() => {
          if (navMode) setCamera("free");
        }}
        journey={{
          route,
          position: geoPosition && assessFix(geoPosition).usable ? geoPosition : null,
          geoStatus: geo.status,
          journeyState: activeJourney?.state ?? null,
          refreshLocation: refreshAssistLocation,
          hazards: routeHazards,
          selected,
          destination: end?.label ?? "",
          simulation: navMode === "demo" ? currentSegment : null,
          driver: fatiguePhase === "idle" ? null : fatigue.driver,
        }}
        syncJourney={(state, nextRoute) => {
          if (!state.original_route && !state.original_destination &&
              !state.temporary_destination && !state.active_route) return;
          const stored = { state, route: nextRoute ?? route };
          setActiveJourney(stored);
          try {
            localStorage.setItem("roadsafe.activeJourney", JSON.stringify(stored));
          } catch {
            /* storage unavailable — in-memory journey still works */
          }
        }}
        apply={applyAssistantRoute}
      />

      {/* Map: full screen below lg; framed beside the planning panel from lg up. */}
      <main className={`absolute inset-0 z-0 flex flex-col lg:gap-2 lg:p-3 ${planning ? "lg:left-[400px]" : ""}`}>
        <h1 className="sr-only">Routiq route map</h1>
        <div className="relative min-h-0 w-full flex-1 overflow-hidden lg:rounded-[28px] lg:border lg:border-[var(--border)]">
          <MapView
            route={route}
            hazards={item?.kind === "warning" || navMode || mapMode === "safety" ? mapHazards : mapHazards.filter(h => h.source === "user")}
            civic={{ visible: civic.visible, stale: civic.stale, toggle: () => civic.setVisible(!civic.visible) }}
            memories={memoryLayer}
            tracks={tracks}
            selectedItem={item}
            onSelectItem={selectItem}
            onHold={(lat, lon) => void dropPin(lat, lon)}
            selectedSegment={selected}
            options={navMode || routeKind === mapMode ? options : NO_OPTIONS}
            onSelectOption={chooseOption}
            mode={mapMode}
            traffic={readings}
            navigation={mapNavigation}
            stop={stop ? { lat: stop.lat, lon: stop.lon, name: stop.name ?? stop.label } : null}
            onSelectSegment={(segment) => {
              if (isDriving || pickMode) return;
              setItem(null);
              setShowBreakdown(false);
              setFromBreakdown(false);
              setSelected(segment);
            }}
            userLocation={geoPosition && assessFix(geoPosition).usable ? geoPosition : null}
            onLocate={async () => {
              const fix = await getPosition();
              return fix ? { lat: fix.lat, lon: fix.lon } : null;
            }}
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
            <div
              className="absolute bottom-4 left-4 z-[1040] max-w-[calc(100%-5rem)] rounded-2xl border px-4 py-2.5"
              style={{ background: "var(--surface)", borderColor: "var(--border)" }}
            >
              {mapMode === "traffic" ? <TrafficLegend reading={trafficReading} /> : <SafetyLegend />}
            </div>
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
              mode={mapMode}
              onMode={setMapMode}
              reading={trafficReading}
              demo={navMode === "demo" ? { paused: sim.phase === "paused", onToggle: sim.phase === "paused" ? simResume : simPause } : null}
              voice={{
                on: sleepOn,
                micBlocked: fatigue.micBlocked,
                onToggle: setSleepOn,
              }}
              nextHazard={nextHazard}
              gpsNotice={navGpsNotice}
              stop={stop ? stop.name ?? stop.label : null}
              onExit={() => setConfirmExit(true)}
              onEmergency={() => onOpenEmergency()}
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
        />
      )}

      {choosingAvatar && (
        <AvatarPicker
          value={avatar}
          onClose={() => setChoosingAvatar(false)}
          onDone={(next) => {
            setAvatar(next);
            saveAvatar(next);
            setChoosingAvatar(false);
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
          title={issueTitle(startIssue)}
          subtitle={issueSubtitle(startIssue)}
          onClose={() => setStartIssue(null)}
        >
          <div className="space-y-2 pt-4">
            {startIssue.error && (
              <p role="alert" className="text-sm font-medium" style={{ color: "var(--ink-critical)" }}>
                {startIssue.error}
              </p>
            )}
            {startIssue.kind === "far" && (
              <Button className="w-full" disabled={starting} onClick={() => void startFromFix(startIssue.fix, startIssue)}>
                {starting ? "Finding a route…" : "Navigate from my location"}
              </Button>
            )}
            {startIssue.kind === "approx" && (
              <Button className="w-full" disabled={starting} onClick={() => void startFromFix(startIssue.fix, startIssue)}>
                {starting ? "Finding a route…" : "Use approximate location"}
              </Button>
            )}
            {startIssue.kind !== "far" && (
              <Button
                variant={startIssue.kind === "approx" ? "outline" : undefined}
                className="w-full"
                disabled={starting}
                onClick={() => void startDrive()}
              >
                {starting ? "Finding you…" : startIssue.kind === "approx" ? "Try GPS again" : "Try again"}
              </Button>
            )}
            {startIssue.kind === "no-gps" && journeyStart && (
              <Button variant="outline" className="w-full" disabled={starting} onClick={() => void startFromSavedJourney()}>
                Use {journeyStart.label.toLowerCase()}
              </Button>
            )}
            <Button variant="outline" className="w-full" onClick={chooseStartingPoint}>Enter a starting point</Button>
            <Button variant="quiet" className="w-full" onClick={startDemo}>Watch a demo drive</Button>
          </div>
        </Modal>
      )}

      {fatiguePhase === "alert" && (
        <CriticalAlert
          onRecover={recoverFatigue}
          onEmergency={() => onOpenEmergency()}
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
            canContribute={!navMode && (geoPosition?.speed == null || geoPosition.speed < 1.5)}
            onVote={async (hazard, action) => {
              if (navMode) throw new Error('Stop safely before changing a report.')
              const fix = civicGpsFix(await getPosition())
              return api.civicSubmit({
                id: hazard.id, action, ...fix,
              })
            }}
            onEvidence={async (hazard, description, photos) => {
              if (navMode || (geoPosition?.speed != null && geoPosition.speed >= 1.5))
                throw new Error('Stop safely before adding evidence.')
              return api.addHazardEvidence(hazard.id, description, photos, civicGpsFix(await getPosition()))
            }}
            onHazardUpdated={(updated) => {
              civic.submitted(updated)
              setItem(current => current?.kind === 'warning'
                ? { ...current, hazards: current.hazards.map(h => h.id === updated.id ? updated : h) }
                : current)
            }}
          />
        </div>
      )}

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
          )}
        </div>
      )}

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
          }}
        />
      )}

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
          roadSegmentId={reportLocation && route ? roadAt(route.segments, reportLocation.lat, reportLocation.lon) : null}
          onClose={closeReport}
          onPickFromMap={() => setPickMode("hazard")}
          onUseMyLocation={async () => {
            const fix = await getPosition();
            if (fix) setReportLocation({
              lat: fix.lat, lon: fix.lon,
              accuracy_m: fix.accuracy_m ?? fix.accuracy ?? undefined,
              location_timestamp: fix.timestamp,
            });
            return Boolean(fix);
          }}
          onSubmitted={civic.submitted}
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
        </div>
      )}
    </div>
  )
}
