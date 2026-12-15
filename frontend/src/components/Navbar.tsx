import { useEffect, useRef, useState } from "react";
import {
  Moon,
  MoreHorizontal,
  Navigation,
  Plus,
  Settings2,
  Siren,
  Sun,
  Waves,
} from "lucide-react";

export type Page = "dashboard" | "sleep" | "emergency";

/** Fourth destination — inline on wide screens, inside More when space is tight. */
const DROWSINESS = { id: "sleep" as Page, label: "Drowsiness Alert", icon: Waves };

/* ------------------------------------------------------------------ *
 *  More menu — holds Drowsiness Alert (when it doesn't fit inline),
 *  the theme toggle, and Settings.
 * ------------------------------------------------------------------ */
function MoreMenu({
  page,
  onNavigate,
  dark,
  onToggleDark,
  variant,
}: {
  page: Page;
  onNavigate: (p: Page) => void;
  dark: boolean;
  onToggleDark: () => void;
  variant: "desktop" | "mobile" | "column";
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const mobile = variant === "mobile";
  const column = variant === "column";
  const itemClass =
    "flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm font-bold transition-colors hover:bg-black/5 dark:hover:bg-white/10";

  return (
    <div ref={ref} className={column ? "relative h-full min-w-0" : "relative"}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title="More"
        className={
          column
            ? "flex h-full w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl text-[13px] font-extrabold transition-all 2xl:text-base"
            : mobile
              ? "flex min-h-[48px] min-w-[56px] cursor-pointer flex-col items-center justify-center rounded-xl px-2 transition-all"
              : "flex min-h-[48px] cursor-pointer items-center gap-1.5 rounded-2xl px-3.5 text-sm font-extrabold transition-all hover:opacity-80"
        }
        style={{
          color: dark ? "rgba(255,255,255,0.75)" : "rgba(0,0,0,0.7)",
          background: open
            ? dark
              ? "rgba(255,255,255,0.10)"
              : "rgba(0,0,0,0.07)"
            : "transparent",
        }}
      >
        <MoreHorizontal size={mobile ? 18 : column ? 28 : 16} />
        <span
          className={
            mobile
              ? "mt-0.5 text-[9px] font-extrabold tracking-tight sm:text-[10px]"
              : column
                ? "whitespace-nowrap"
                : ""
          }
        >
          More
        </span>
      </button>

      {open && (
        <div
          role="menu"
          className="absolute bottom-[calc(100%+10px)] right-0 z-[1300] w-60 rounded-2xl p-1.5 shadow-2xl backdrop-blur-xl"
          style={{
            background: dark
              ? "rgba(30,32,40,0.97)"
              : "rgba(255,255,255,0.97)",
            border: dark
              ? "1px solid rgba(255,255,255,0.12)"
              : "1px solid rgba(0,0,0,0.09)",
            color: "var(--text)",
          }}
        >
          {" "}
          {/* Drowsiness Alert — inline only at lg+ on desktop; always in More on mobile */}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onNavigate(DROWSINESS.id);
              setOpen(false);
            }}
            className={`${itemClass} ${mobile ? "" : "lg:hidden"}`}
            style={page === "sleep" ? { background: "var(--orange)", color: "#fff" } : undefined}
          >
            <Waves size={16} /> {DROWSINESS.label}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onToggleDark();
              setOpen(false);
            }}
            className={itemClass}
            title={dark ? "Switch to light mode" : "Switch to dark mode"}
          >
            {dark ? <Sun size={16} /> : <Moon size={16} />}
            {dark ? "Switch to light mode" : "Switch to dark mode"}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => setOpen(false)}
            className={itemClass}
            title="Settings"
          >
            <Settings2 size={16} /> Settings
          </button>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 *  Desktop column nav (lg+) — rendered by Dashboard directly under
 *  the map frame, spanning the frame's full width. Five evenly
 *  spread items, 80px tall, 28px icons. Hidden below lg.
 * ------------------------------------------------------------------ */
export function DesktopColumnNav({
  page,
  onNavigate,
  onReportHazard,
  dark,
  onToggleDark,
}: {
  page: Page;
  onNavigate: (p: Page) => void;
  onReportHazard: () => void;
  dark: boolean;
  onToggleDark: () => void;
}) {
  const activeStyle = {
    background: "var(--orange)",
    color: "#ffffff",
    boxShadow: "0 4px 14px rgba(249, 115, 22, 0.4)",
  } as const;
  const idleStyle = {
    color: dark ? "rgba(255, 255, 255, 0.75)" : "rgba(0, 0, 0, 0.7)",
    background: "transparent",
  } as const;
  const btn =
    "flex h-full min-w-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl px-1.5 text-[13px] font-extrabold transition-all 2xl:text-base";

  return (
    <nav
      aria-label="Primary"
      data-testid="desktop-column-nav"
      className="hidden h-20 w-full shrink-0 rounded-b-[28px] backdrop-blur-xl lg:block"
      style={{
        background: dark
          ? "rgba(18, 18, 21, 0.88)"
          : "rgba(255, 255, 255, 0.92)",
        border: dark
          ? "1px solid rgba(255, 255, 255, 0.12)"
          : "1px solid rgba(0, 0, 0, 0.08)",
      }}
    >
      <div className="grid h-full grid-cols-5 gap-2 p-2">
        <button
          type="button"
          onClick={() => onNavigate("dashboard")}
          className={btn}
          style={page === "dashboard" ? activeStyle : idleStyle}
        >
          <Navigation size={28} className="shrink-0" />
          <span className="whitespace-nowrap">Navigate</span>
        </button>

        <button
          type="button"
          onClick={onReportHazard}
          className={btn}
          style={{
            background: dark
              ? "rgba(255, 255, 255, 0.08)"
              : "rgba(0, 0, 0, 0.06)",
            color: "var(--text)",
            border: dark
              ? "1px solid rgba(255, 255, 255, 0.10)"
              : "1px solid rgba(0, 0, 0, 0.07)",
          }}
        >
          <Plus size={28} className="shrink-0" />
          <span className="whitespace-nowrap">Report hazard</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate("emergency")}
          className={btn}
          style={page === "emergency" ? activeStyle : idleStyle}
        >
          <Siren size={28} className="shrink-0" />
          <span className="whitespace-nowrap">Emergency</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate(DROWSINESS.id)}
          className={btn}
          style={page === "sleep" ? activeStyle : idleStyle}
        >
          <DROWSINESS.icon size={28} className="shrink-0" />
          <span className="whitespace-nowrap">{DROWSINESS.label}</span>
        </button>

        <MoreMenu
          page={page}
          onNavigate={onNavigate}
          dark={dark}
          onToggleDark={onToggleDark}
          variant="column"
        />
      </div>
    </nav>
  );
}

/* ------------------------------------------------------------------ *
 *  Navbar — 3 large primary actions (Navigate · Report hazard ·
 *  Emergency), Drowsiness Alert as a fourth when space fits,
 *  everything else in More. Min-height 56–64px with safe-area inset.
 * ------------------------------------------------------------------ */
export function Navbar({
  page,
  onNavigate,
  onReportHazard,
  dark,
  onToggleDark,
  hideBrandPill = false,
}: {
  page: Page;
  onNavigate: (p: Page) => void;
  onReportHazard: () => void;
  dark: boolean;
  onToggleDark: () => void;
  hideBrandPill?: boolean;
}) {
  const logoSrc = dark ? "/routiqinverted.png" : "/routiqlogo.png";

  const activeStyle = {
    background: "var(--orange)",
    color: "#ffffff",
    boxShadow: "0 4px 14px rgba(249, 115, 22, 0.4)",
  } as const;
  const idleStyle = {
    color: dark ? "rgba(255, 255, 255, 0.75)" : "rgba(0, 0, 0, 0.7)",
    background: "transparent",
  } as const;

  const desktopBtn =
    "flex min-h-[48px] cursor-pointer items-center gap-1.5 rounded-2xl px-5 text-sm font-extrabold transition-all";
  const mobileBtn =
    "flex min-h-[48px] min-w-[56px] flex-1 cursor-pointer flex-col items-center justify-center rounded-xl px-2 transition-all";

  return (
    <>
      {/* ── Top Floating Brand Badge (Centered Desktop) — hidden on the
          dashboard, which renders its own pill centred over the map area ── */}
      {!hideBrandPill && (
        <div
          className="fixed top-4 left-1/2 -translate-x-1/2 z-[1100] hidden md:flex items-center gap-2.5 rounded-2xl px-5 py-2 shadow-xl backdrop-blur-md transition-all"
          style={{
            background: dark
              ? "rgba(18, 18, 21, 0.85)"
              : "rgba(255, 255, 255, 0.9)",
            border: dark
              ? "1px solid rgba(255, 255, 255, 0.1)"
              : "1px solid rgba(0, 0, 0, 0.08)",
          }}
        >
          <img
            src={logoSrc}
            alt="Routiq"
            className="h-9 w-[132px] object-cover"
            style={{ objectPosition: "center 51%" }}
          />
        </div>
      )}

      {/* ── Desktop Bottom Floating Dock Bar (md–lg only; at lg+ the
          dashboard renders DesktopColumnNav under the map frame) ── */}
      <div
        className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[1100] hidden md:flex lg:hidden justify-center items-center pointer-events-none px-4 transition-all"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div
          className="pointer-events-auto flex min-h-[56px] items-center gap-1.5 rounded-3xl p-1.5 shadow-2xl backdrop-blur-xl transition-all lg:min-h-[64px]"
          style={{
            background: dark
              ? "rgba(18, 18, 21, 0.88)"
              : "rgba(255, 255, 255, 0.92)",
            border: dark
              ? "1px solid rgba(255, 255, 255, 0.12)"
              : "1px solid rgba(0, 0, 0, 0.08)",
          }}
        >
          <nav className="flex items-center gap-1.5" aria-label="Primary">
            {/* Navigate */}
            <button
              type="button"
              onClick={() => onNavigate("dashboard")}
              className={desktopBtn}
              style={page === "dashboard" ? activeStyle : idleStyle}
            >
              <Navigation size={16} /> Navigate
            </button>

            {/* Report hazard — primary action */}
            <button
              type="button"
              onClick={onReportHazard}
              className={desktopBtn}
              style={{
                background: dark
                  ? "rgba(255, 255, 255, 0.08)"
                  : "rgba(0, 0, 0, 0.06)",
                color: "var(--text)",
                border: dark
                  ? "1px solid rgba(255, 255, 255, 0.10)"
                  : "1px solid rgba(0, 0, 0, 0.07)",
              }}
            >
              <Plus size={16} /> Report hazard
            </button>

            {/* Emergency */}
            <button
              type="button"
              onClick={() => onNavigate("emergency")}
              className={desktopBtn}
              style={page === "emergency" ? activeStyle : idleStyle}
            >
              <Siren size={16} /> Emergency
            </button>

            {/* Drowsiness Alert — fourth button, only when space fits (lg+) */}
            <button
              type="button"
              onClick={() => onNavigate(DROWSINESS.id)}
              className={`${desktopBtn} hidden lg:flex`}
              style={page === "sleep" ? activeStyle : idleStyle}
            >
              <DROWSINESS.icon size={16} /> {DROWSINESS.label}
            </button>
          </nav>

          <div
            className="h-6 w-px opacity-20"
            style={{ background: "var(--text)" }}
          />

          <MoreMenu
            page={page}
            onNavigate={onNavigate}
            dark={dark}
            onToggleDark={onToggleDark}
            variant="desktop"
          />
        </div>
      </div>

      {/* ── Mobile Top Header (logo only — Report/theme live in the bottom bar) ── */}
      <header
        className="fixed inset-x-0 top-0 z-[1200] backdrop-blur-md transition-colors md:hidden"
        style={{
          background: dark
            ? "rgba(18, 18, 21, 0.85)"
            : "rgba(255, 255, 255, 0.88)",
          borderBottom: dark
            ? "1px solid rgba(255, 255, 255, 0.08)"
            : "1px solid rgba(0, 0, 0, 0.08)",
        }}
      >
        <div className="flex h-11 items-center px-3 sm:h-12">
          <button
            type="button"
            className="flex cursor-pointer items-center gap-2"
            onClick={() => onNavigate("dashboard")}
          >
            <img
              src={logoSrc}
              alt="Routiq"
              className="h-9 w-[122px] object-cover"
              style={{ objectPosition: "center 51%" }}
            />
          </button>
        </div>
      </header>

      {/* ── Mobile Floating Bottom Dock ── */}
      <div
        className="fixed bottom-2 inset-x-2 z-[1200] md:hidden flex justify-center items-center pointer-events-none"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div
          className="pointer-events-auto flex min-h-[56px] w-full max-w-sm items-center justify-around gap-1 rounded-2xl p-1.5 shadow-2xl backdrop-blur-xl transition-all sm:min-h-[64px]"
          style={{
            background: dark
              ? "rgba(18, 18, 21, 0.92)"
              : "rgba(255, 255, 255, 0.95)",
            border: dark
              ? "1px solid rgba(255, 255, 255, 0.12)"
              : "1px solid rgba(0, 0, 0, 0.1)",
          }}
        >
          <nav className="flex flex-1 items-center gap-1" aria-label="Primary">
            <button
              type="button"
              onClick={() => onNavigate("dashboard")}
              className={mobileBtn}
              style={page === "dashboard" ? activeStyle : idleStyle}
            >
              <Navigation size={18} />
              <span className="mt-0.5 text-[9px] font-extrabold tracking-tight sm:text-[10px]">
                Navigate
              </span>
            </button>

            <button
              type="button"
              onClick={onReportHazard}
              className={mobileBtn}
              style={{
                color: "var(--text)",
                background: dark
                  ? "rgba(255,255,255,0.08)"
                  : "rgba(0,0,0,0.06)",
              }}
            >
              <Plus size={18} />
              <span className="mt-0.5 text-[9px] font-extrabold tracking-tight sm:text-[10px]">
                Report hazard
              </span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate("emergency")}
              className={mobileBtn}
              style={page === "emergency" ? activeStyle : idleStyle}
            >
              <Siren size={18} />
              <span className="mt-0.5 text-[9px] font-extrabold tracking-tight sm:text-[10px]">
                Emergency
              </span>
            </button>
          </nav>

          <MoreMenu
            page={page}
            onNavigate={onNavigate}
            dark={dark}
            onToggleDark={onToggleDark}
            variant="mobile"
          />
        </div>
      </div>
    </>
  );
}
