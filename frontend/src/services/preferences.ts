import { useSyncExternalStore } from 'react'
import type { TalkLanguage } from '../lib/talkLanguage'

export interface Preferences {
  /** What Ask Routiq listens and answers in. Empty until the driver has chosen; Routiq asks first. */
  language: '' | TalkLanguage
  /** wake: "Hey Routiq" is listened for while the map is open. manual: the microphone opens only on a tap. */
  voiceMode: 'wake' | 'manual'
  /** Off: nothing listens during navigation unless the driver taps Ask Routiq. */
  drivingAssistant: boolean
  /** Routiq starts talking, and listening for answers, with every drive. Replaces sleepDriveAuto, which was off by default. */
  talkOnDrive: boolean
  /** 0 to 1. */
  voiceVolume: number
  /** Notice stops and saved places nearby. */
  placeSuggestions: boolean
  /** Ask to save a journey when it ends. */
  journeySuggestions: boolean
  /** Keep finished journeys in the history even when they are not saved. */
  journeyHistory: boolean
  showWarnings: boolean
  showPlaces: boolean
  showVisits: boolean
  showMemories: boolean
  showRoutes: boolean
}

const DEFAULTS: Preferences = {
  language: '',
  // Nothing listens for "Hey Routiq", follows or records until the driver asks for it.
  voiceMode: 'manual',
  drivingAssistant: true,
  talkOnDrive: true,
  voiceVolume: 0.9,
  placeSuggestions: false,
  journeySuggestions: true,
  journeyHistory: false,
  showWarnings: true,
  showPlaces: true,
  showVisits: true,
  showMemories: true,
  showRoutes: false,
}

const KEY = 'routiq.preferences'

function read(): Preferences {
  const next = { ...DEFAULTS }
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>
    for (const key of Object.keys(DEFAULTS) as (keyof Preferences)[]) {
      if (typeof saved[key] === typeof DEFAULTS[key]) Object.assign(next, { [key]: saved[key] })
    }
    next.voiceVolume = Math.max(0, Math.min(1, next.voiceVolume))
  } catch {
    /* unreadable: use the defaults */
  }
  return next
}

let current = read()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const preferences = () => current

export function setPreference<K extends keyof Preferences>(key: K, value: Preferences[K]): void {
  current = { ...current, [key]: value }
  try {
    localStorage.setItem(KEY, JSON.stringify(current))
    // Sleep Drive talks in the language chosen last, wherever that was.
    if (key === 'language' && value) localStorage.setItem('roadsafe.language', String(value))
  } catch {
    /* storage unavailable: the choice lasts until reload */
  }
  for (const listener of listeners) listener()
}

export function usePreferences(): Preferences {
  return useSyncExternalStore(subscribe, preferences)
}
