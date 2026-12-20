<<<<<<< Updated upstream
import { useCallback, useEffect, useState } from 'react'
import { Navbar, type Page } from './components/Navbar'
import { Dashboard } from './pages/Dashboard'
import { Emergency } from './pages/Emergency'
import { SleepDrive } from './pages/SleepDrive'
=======
import { useCallback, useEffect, useState } from "react";
import { Navbar, type Page } from "./components/Navbar";
import type { MemoryFilter } from "./components/memories/MemoriesView";
import { Dashboard } from "./pages/Dashboard";
import { Emergency } from "./pages/Emergency";
import { SleepDrive } from "./pages/SleepDrive";
>>>>>>> Stashed changes

function parseHash(): { page: Page; report: boolean } {
  const raw = window.location.hash.replace(/^#\/?/, '')
  const [path, query] = raw.split('?')
  const page: Page = ['dashboard', 'sleep', 'emergency'].includes(path)
    ? (path as Page)
    : 'dashboard'
  return { page, report: query?.includes('report=1') ?? false }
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
<<<<<<< Updated upstream
  const [route, setRoute] = useState(() => parseHash())
  const [dark, setDark] = useState(() => {
    try {
      const saved = localStorage.getItem('routiq.dark')
      if (saved !== null) return saved === 'true'
    } catch { /* noop */ }
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
  })

  useEffect(() => {
    const onHash = () => setRoute(parseHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    try { localStorage.setItem('routiq.dark', String(dark)) } catch { /* noop */ }
  }, [dark])

  const navigate = useCallback((page: Page) => {
    window.location.hash = `#/${page}`
  }, [])

  const openReportHazard = useCallback(() => {
    window.location.hash = '#/dashboard?report=1'
  }, [])
=======
  const [page, setPage] = useState<Page>(() => parseHash().page);
  const [reportOpen, setReportOpen] = useState(() => parseHash().report);
  const [dark, setDark] = useState(readDark);
  const [memories, setMemories] = useState<MemoryFilter | null>(null);
  const [dockHidden, setDockHidden] = useState(false);

  const navigate = useCallback((next: Page) => {
    window.location.hash = `#/${next}`;
  }, []);

  useEffect(() => {
    const onHash = () => {
      const next = parseHash();
      setPage(next.page);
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
>>>>>>> Stashed changes

  const closeMemories = useCallback(() => setMemories(null), []);

  const goDashboard = useCallback(() => navigate("dashboard"), [navigate]);
  const goEmergency = useCallback(() => navigate("emergency"), [navigate]);
  const nav = { onNavigate: navigate, onReportHazard: openReport, onOpenMemories: setMemories, dark, onToggleDark: toggleDark };

  return (
<<<<<<< Updated upstream
    <div className="min-h-screen" style={{ background: 'var(--bg)', color: 'var(--text)' }}>
      <Navbar
        page={route.page}
        onNavigate={navigate}
        onReportHazard={openReportHazard}
        dark={dark}
        onToggleDark={() => setDark((d) => !d)}
      />

      {route.page === 'sleep' && <SleepDrive onGoEmergency={() => navigate('emergency')} />}
      {route.page === 'emergency' && <Emergency onGoDashboard={() => navigate('dashboard')} />}
      {route.page === 'dashboard' && (
        <Dashboard
          onOpenEmergency={() => navigate('emergency')}
          initialReport={route.report}
          dark={dark}
        />
=======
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
>>>>>>> Stashed changes
      )}
      {page === "sleep" && <SleepDrive onGoDashboard={goDashboard} onGoEmergency={goEmergency} />}
      {page === "emergency" && <Emergency onGoDashboard={goDashboard} dark={dark} />}
    </div>
  )
}
