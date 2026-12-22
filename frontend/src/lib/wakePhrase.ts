/**
 * Finding Routiq's name in a transcript. Speech engines do not know the name
 * and write whatever is closest to it ("retox", "root ick", "रूटीक"), so it is
 * recognised by its sound: r, t, k.
 */
import { sound } from './soundsLike.ts'

const GREETING = /^(?:hey+|hay|hai|he|hi|hello|ok|okay|हे|हेय|है|हाय|हैलो|ओके)$/i
/** Real words that engines write for the name, accepted only after a greeting. */
const STAND_INS = /^(?:routine|routing|boutique|critique|critic|neurotic|r[ou]+[pb][ie]+[kgq])$/i
/** People's names and ordinary words that sound the same. */
const OTHERS = /^(?:h?rit[h]?ik(?:'?s)?|ritika|retakes?|redux|radix|redox|reddick|erotic|रितिक|ऋतिक|रितिका)$/i
/** Radhika, Ritika, राधिका: the name never ends in an open a. */
const OPEN_END = /[aा]$/i

const one = (word: string) => /^rtks?$/.test(sound(word))
/** The name split in two: "root ick", "route iq", "ro tik", "Ruth Teek". */
const two = (a: string, b: string) =>
  (/^r(?:ou|oo|o|u|e)t+e?$/i.test(a) && /^(?:[aeiy]+(?:ck|k|c|q|x|g)s?|[kqx])$/i.test(b))
  || (/^r(?:ou|oo|o|u|e)(?:t|d|th)e?$/i.test(a) && /^t(?:i|ee|ea|e)(?:ck|k|c|q|g)s?$/i.test(b))
  || (/^r(?:o|oo|u|ue|ow|e|a)$/i.test(a) && /^t(?:i|ee|ea|e|o|u|y)(?:ck|k|c|q|x|que)s?$/i.test(b))

/** What was said after Routiq was called ("" when nothing), or null when it was not. */
export function afterWakePhrase(text: string): string | null {
  const words = [...text.matchAll(/[\p{L}\p{M}\p{N}'’]+/gu)].map(m => ({ word: m[0].replace(/’/g, "'"), end: m.index + m[0].length }))
  for (let i = 0; i < words.length; i++) {
    // "heyretox" run together counts as greeted.
    const joined = /^h[ea]y(?=r)/i.test(words[i].word)
    const word = joined ? words[i].word.slice(3) : words[i].word
    const greeted = joined || (i > 0 && GREETING.test(words[i - 1].word))
    // Without a greeting it has to open the sentence, or talk about Routiq would wake it.
    if (!greeted && i > 0) continue
    const next = words[i + 1]
    let end: number | null = null
    if (next && two(word, next.word)) end = next.end
    else if (greeted ? STAND_INS.test(word) || (one(word) && !OPEN_END.test(word)) : /^[rwर]/i.test(word) && one(word) && !OPEN_END.test(word) && !OTHERS.test(word)) end = words[i].end
    if (end !== null) return text.slice(end).replace(/^[\s,.!?।]+/, '').trim()
  }
  return null
}

/** A request without Routiq's name at its start or end. */
export function withoutName(text: string): string {
  const rest = afterWakePhrase(text) ?? text
  const last = /^(.*\S)[\s,]+(\S+?)[.!?।]*$/su.exec(rest)
  return last && one(last[2]) && !OTHERS.test(last[2]) && /^[rर]/i.test(last[2]) ? last[1].replace(/,$/, '') : rest
}
