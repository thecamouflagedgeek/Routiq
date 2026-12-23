import { useCallback, useEffect, useState } from "react";
import { Navbar, type Page } from "./components/Navbar";
import type { MemoryFilter } from "./components/memories/MemoriesView";
import { Dashboard } from "./pages/Dashboard";
import { Emergency } from "./pages/Emergency";
import { SleepDrive } from "./pages/SleepDrive";
import { retainSharedLocation } from "./services/location/sharedLocation";
import type { EmergencyActivationOptions } from "./hooks/useFatigue";

function parseHash(): { page: Page; report: boolean; autoEmergency: boolean } {
  const raw = window.location.hash.replace(/^#\/?/, '')
  const [path, query] = raw.split('?')
  const page: Page = ['dashboard', 'sleep', 'emergency'].includes(path)
    ? (path as Page)
    : 'dashboard'
  return {
    page,
    report: query?.includes('report=1') ?? false,
    autoEmergency: query?.split('&').includes('auto=demo') ?? false,
  }
}

function readDark(): boolean {
  try {
    const saved = localStorage.getItem("routiq.dark");
    if (saved !== null) return saved === "true";
  } catch {
    /* storage unavailable */
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export default function App() {
  const [page, setPage] = useState<Page>(() => parseHash().page);
  const [reportOpen, setReportOpen] = useState(() => parseHash().report);
  const [autoEmergency, setAutoEmergency] = useState(() => parseHash().autoEmergency);
  const [dark, setDark] = useState(readDark);
  const [memories, setMemories] = useState<MemoryFilter | null>(null);
  const [dockHidden, setDockHidden] = useState(false);

  // One live-location watcher for the whole session; it survives page changes.
  useEffect(() => retainSharedLocation(), []);

  const navigate = useCallback((next: Page) => {
    window.location.hash = `#/${next}`;
  }, []);

  useEffect(() => {
    const onHash = () => {
      const next = parseHash();
      setPage(next.page);
      setAutoEmergency(next.autoEmergency);
      if (next.report) setReportOpen(true);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", dark ? "#131416" : "#f3f6fb");
    try {
      localStorage.setItem("routiq.dark", String(dark));
    } catch {
      /* storage unavailable */
    }
  }, [dark]);

  const toggleDark = useCallback(() => setDark((d) => !d), []);
  const openReport = useCallback(() => setReportOpen(true), []);
  const closeReport = useCallback(() => {
    setReportOpen(false);
    // Drop ?report=1 so a reload does not reopen the form.
    if (parseHash().report) window.history.replaceState(null, "", "#/dashboard");
  }, []);

  const closeMemories = useCallback(() => setMemories(null), []);

  const goDashboard = useCallback(() => navigate("dashboard"), [navigate]);
  const goEmergency = useCallback((opts?: EmergencyActivationOptions) => {
    if (opts?.autoDemoCall) {
      window.location.hash = "#/emergency?auto=demo";
      setAutoEmergency(true);
    } else {
      navigate("emergency");
    }
  }, [navigate]);
  const nav = { onNavigate: navigate, onReportHazard: openReport, onOpenMemories: setMemories, dark, onToggleDark: toggleDark };

  return (
    <div className="min-h-dvh" style={{ background: "var(--bg)", color: "var(--text)" }}>
      {page === "dashboard" && (
        <>
          <Dashboard
            onOpenEmergency={goEmergency}
            reportOpen={reportOpen}
            onOpenReport={openReport}
            onCloseReport={closeReport}
            memoriesOpen={memories}
            onOpenMemories={setMemories}
            onCloseMemories={closeMemories}
            dark={dark}
            nav={<Navbar variant="bar" {...nav} />}
            onDockHiddenChange={setDockHidden}
          />
          {!dockHidden && <Navbar variant="dock" {...nav} />}
        </>
      )}
      {page === "sleep" && <SleepDrive onGoDashboard={goDashboard} onGoEmergency={goEmergency} />}
      {page === "emergency" && <Emergency onGoDashboard={goDashboard} dark={dark} autoDemo={autoEmergency} />}
    </div>
  )
}
