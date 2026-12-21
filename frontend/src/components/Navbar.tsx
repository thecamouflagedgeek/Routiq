import { useState } from 'react'
import { Moon, Navigation, Settings2, Siren, Sun, TriangleAlert, Waves } from 'lucide-react'
import type { MemoryFilter } from './memories/MemoriesView'
import { SettingsSheet } from './SettingsSheet'

export type Page = 'dashboard' | 'sleep' | 'emergency'

interface NavProps {
  onNavigate: (page: Page) => void
  onReportHazard: () => void
  onOpenMemories: (filter: MemoryFilter) => void
  dark: boolean
  onToggleDark: () => void
}

export function Wordmark({ dark, className = '' }: { dark: boolean; className?: string }) {
  return (
    <img
      src={dark ? '/routiq-wordmark-dark.png' : '/routiq-wordmark-light.png'}
      alt="Routiq"
      width={560}
      height={149}
      className={className}
    />
  )
}

/**
 * Primary navigation, shown on the map screen only (Sleep Drive and Emergency
 * have their own back button). `dock` floats over the map below lg; `bar` sits
 * under the map frame at lg+.
 */
export function Navbar({ variant, onNavigate, onReportHazard, onOpenMemories, dark, onToggleDark }: NavProps & { variant: 'dock' | 'bar' }) {
  const [settings, setSettings] = useState(false)
  const dock = variant === 'dock'

  const items = [
    { label: 'Navigate', Icon: Navigation, onClick: () => onNavigate('dashboard'), current: true },
    { label: dock ? 'Report' : 'Report hazard', Icon: TriangleAlert, onClick: onReportHazard },
    { label: 'Sleep Drive', Icon: Waves, onClick: () => onNavigate('sleep') },
    { label: 'Emergency', Icon: Siren, onClick: () => onNavigate('emergency'), urgent: true },
    { label: 'Settings', Icon: Settings2, onClick: () => setSettings(true) },
  ]

  return (
    <>
      <nav
        aria-label="Primary"
        className={dock
          ? 'fixed inset-x-0 bottom-0 z-[1200] border-t pb-[env(safe-area-inset-bottom)] md:inset-x-auto md:bottom-5 md:left-1/2 md:w-[460px] md:-translate-x-1/2 md:rounded-[24px] md:border md:pb-0 lg:hidden'
          : 'hidden shrink-0 items-center gap-2 rounded-b-[28px] border p-2 lg:flex'}
        style={{ background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: dock ? 'var(--shadow-lg)' : undefined }}
      >
        <div className={dock ? 'grid h-[64px] grid-cols-5 px-1' : 'grid h-16 flex-1 grid-cols-5 gap-2'}>
          {items.map(({ label, Icon, onClick, current, urgent }) => (
            <button
              key={label}
              type="button"
              onClick={onClick}
              aria-current={current ? 'page' : undefined}
              className={dock
                ? 'flex min-w-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl text-[11px] font-medium active:scale-95'
                : 'flex min-w-0 cursor-pointer items-center justify-center gap-2.5 rounded-2xl text-[15px] font-semibold hover:bg-[var(--bg-2)]'}
              style={{
                color: current ? 'var(--accent-ink)' : urgent ? 'var(--ink-critical)' : 'var(--text-3)',
                background: current && !dock ? 'var(--accent-soft)' : undefined,
              }}
            >
              <span
                className={dock ? 'flex h-7 w-14 items-center justify-center rounded-full' : 'flex'}
                style={{ background: current && dock ? 'var(--accent-soft)' : undefined }}
              >
                <Icon size={dock ? 20 : 22} strokeWidth={2} />
              </span>
              <span className="whitespace-nowrap">{label}</span>
            </button>
          ))}
        </div>
        {!dock && (
          <button
            type="button"
            onClick={onToggleDark}
            aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            title={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            className="flex h-12 w-12 cursor-pointer items-center justify-center rounded-2xl hover:bg-[var(--bg-2)]"
            style={{ color: 'var(--text-3)' }}
          >
            {dark ? <Sun size={20} /> : <Moon size={20} />}
          </button>
        )}
      </nav>
      {settings && <SettingsSheet dark={dark} onToggleDark={onToggleDark} onOpenMemories={filter => { setSettings(false); onOpenMemories(filter) }} onClose={() => setSettings(false)} />}
    </>
  )
}
