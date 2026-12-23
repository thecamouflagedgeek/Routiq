/**
 * Turn directions and hazard alerts, in the same natural voice as the rest of
 * Routiq. Only one voice talks at a time: a direction pauses the conversation
 * and the conversation carries on after it.
 */
import type { TTSResponse } from '../../types'
import { request } from '../api'
import { speak, stopSpeaking } from '../speech'
import { voiceDiag } from './diagnostics'

/** A turn cannot wait for a slow connection; after this the browser says it. */
const FETCH_MS = 4000
const KEEP = 12

type Chat = { hold: () => void; release: () => void }
const chats = new Set<Chat>()
/** Something that talks and has to make room for a direction. */
export function sharesVoice(chat: Chat): () => void {
  chats.add(chat)
  return () => { chats.delete(chat) }
}

let talking: { done: Promise<void>; free: () => void } | null = null
/** Resolves when no direction is being spoken, or after `maxMs`. */
export function directionsDone(maxMs = 6000): Promise<void> {
  if (!talking) return Promise.resolve()
  return Promise.race([talking.done, new Promise<void>(resolve => { setTimeout(resolve, maxMs) })])
}

function takeFloor(): () => void {
  let resolve = () => {}
  const mine = { done: new Promise<void>(r => { resolve = r }), free: () => {
    if (talking !== mine) return
    talking = null
    resolve()
    for (const chat of chats) chat.release()
  } }
  for (const chat of chats) chat.hold()
  talking = mine
  return mine.free
}

const ready = new Map<string, Promise<string>>()
/** Fetch the speech early, so a turn is announced without a delay. */
export function prepareDirection(text: string, language = 'en-IN'): Promise<string> {
  const key = `${language} ${text}`
  const known = ready.get(key)
  if (known) return known
  const audio = request<TTSResponse>('/fatigue/tts', { method: 'POST', body: JSON.stringify({ text, language }) }, 12000)
    .then(data => {
      if (!data.audio_base64) throw new Error('no audio')
      return `data:${data.format === 'mp3' ? 'audio/mpeg' : 'audio/wav'};base64,${data.audio_base64}`
    })
  audio.catch(() => { ready.delete(key) })
  ready.set(key, audio)
  if (ready.size > KEEP) ready.delete(ready.keys().next().value!)
  return audio
}

/** Say it. Returns a way to stop, after which `onEnd` is not called. */
export function sayDirection(text: string, { language, onStart, onEnd }: { language?: string; onStart?: () => void; onEnd?: () => void } = {}): () => void {
  let over = false
  let robotic = false
  let audio: HTMLAudioElement | null = null
  let free = () => {}
  let guard = 0
  const finish = () => {
    if (over) return
    over = true
    clearTimeout(guard)
    free()
    onEnd?.()
  }
  const begin = () => {
    free = takeFloor()
    guard = window.setTimeout(finish, 15000)
    onStart?.()
  }
  const browser = (reason: string) => {
    if (over || robotic) return
    robotic = true
    voiceDiag('tts:fallback', { reason, source: 'directions' })
    if (!guard) begin()
    speak(text, { rate: 1.02, lang: language, onEnd: finish })
  }
  let late = 0
  Promise.race([
    prepareDirection(text, language),
    new Promise<string>((_, reject) => { late = window.setTimeout(() => reject(new Error('slow')), FETCH_MS) }),
  ]).then(url => {
    if (over) return
    audio = new Audio(url)
    audio.onended = finish
    audio.onerror = () => browser('playback-failed')
    begin()
    return audio.play()
  }).catch(() => browser('unavailable')).finally(() => clearTimeout(late))
  return () => {
    if (over) return
    over = true
    clearTimeout(guard)
    if (audio) { audio.onended = audio.onerror = null; audio.pause() }
    if (robotic) stopSpeaking()
    free()
  }
}
