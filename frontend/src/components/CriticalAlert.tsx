import { Siren } from 'lucide-react'
import { useDialog } from '../hooks/useDialog'

/** Full-screen stop-the-car alert. Deliberately has no dismiss-by-accident path. */
export function CriticalAlert({ onRecover, onEmergency, onEnd }: { onRecover: () => void; onEmergency: () => void; onEnd: () => void }) {
  const ref = useDialog<HTMLDivElement>()
  return (
    <div
      ref={ref}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="critical-title"
      tabIndex={-1}
      className="fixed inset-0 z-[1500] flex flex-col justify-between bg-red-950 px-6 pb-[max(24px,env(safe-area-inset-bottom))] pt-[max(64px,env(safe-area-inset-top))] text-white"
    >
      <div className="mx-auto w-full max-w-md">
        <Siren size={44} className="pulse-dot text-red-300" />
        <h2 id="critical-title" className="mt-5 text-4xl font-semibold leading-tight">Pull over when it is safe</h2>
        <p className="mt-3 text-lg leading-relaxed text-red-100">
          You didn’t answer. Say anything to stop the alarm, then stop and rest at the first safe place.
        </p>
      </div>
      <div className="mx-auto w-full max-w-md space-y-3">
        <button type="button" onClick={onRecover} className="min-h-[64px] w-full cursor-pointer rounded-2xl bg-white text-lg font-semibold text-red-950 active:scale-[0.98]">I’m awake</button>
        <button type="button" onClick={onEmergency} className="min-h-[64px] w-full cursor-pointer rounded-2xl bg-red-600 text-lg font-semibold active:scale-[0.98]">Get emergency help</button>
        <button type="button" onClick={onEnd} className="min-h-[48px] w-full cursor-pointer text-base text-red-100 underline underline-offset-4">End session</button>
      </div>
    </div>
  )
}
