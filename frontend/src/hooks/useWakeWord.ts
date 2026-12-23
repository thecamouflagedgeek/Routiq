import { useEffect, useRef, useState } from 'react'
import { listenForWakePhrase, type WakeState } from '../services/audio/wakeWord'

/** Listens for "Hey Routiq" while enabled and this tab is in front. */
export function useWakeWord(enabled: boolean, language: string, onWake: (command: string) => void): WakeState {
  const [state, setState] = useState<WakeState>('off')
  const [visible, setVisible] = useState(() => !document.hidden)
  const wake = useRef(onWake)
  useEffect(() => { wake.current = onWake })
  useEffect(() => {
    const sync = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', sync)
    return () => document.removeEventListener('visibilitychange', sync)
  }, [])
  const on = enabled && visible
  useEffect(() => {
    if (!on) return
    const stop = listenForWakePhrase(command => wake.current(command), setState, language)
    return () => {
      stop()
      setState('off')
    }
  }, [on, language])
  return state
}
