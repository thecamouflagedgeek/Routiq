import { useEffect } from 'react'

/** Keeps the screen on while driving. Browsers without support simply dim as usual. */
export function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return
    let lock: WakeLockSentinel | null = null
    let over = false
    const take = () => {
      if (document.hidden) return
      navigator.wakeLock.request('screen')
        .then(taken => {
          if (over) void taken.release()
          else lock = taken
        })
        .catch(() => {}) // low battery or not allowed
    }
    take()
    // The browser drops the lock whenever the page is hidden.
    document.addEventListener('visibilitychange', take)
    return () => {
      over = true
      document.removeEventListener('visibilitychange', take)
      void lock?.release()
    }
  }, [active])
}
