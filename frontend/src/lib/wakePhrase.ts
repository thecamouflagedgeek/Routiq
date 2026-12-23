/**
 * Finding Routiq's name in a transcript. Speech engines do not know the name
 * and write whatever is closest to it ("retox", "root ick", "रूटीक"), so the
 * central vocabulary defines the known variants and a sound match catches the
 * rest. The name only counts in the wake-phrase position: at the start of the
 * sentence, or immediately after a greeting.
 */
import { sound } from './soundsLike.ts'
import {
  WAKE_GREETINGS,
  WAKE_OTHERS,
  WAKE_STAND_INS,
  WAKE_TALKED_ABOUT,
  WAKE_WORD_VARIANTS,
} from './voiceVocabulary.ts'

const GREETING = new RegExp(
  `^(?:${WAKE_GREETINGS.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}|hey+|ok(?:ay)?)$`,
  'iu',
)
const STAND_INS = new RegExp(
  `^(?:${WAKE_STAND_INS.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}|r[ou]+[pb][ie]+[kgq])$`,
  'i',
)
const OTHERS = new RegExp(
  `^(?:${WAKE_OTHERS.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}|h?rit[h]?ik(?:'?s)?|retakes?|erotic)$`,
  'iu',
)
/** Radhika, Ritika, राधिका: the name never ends in an open a. */
const OPEN_END = /[aा]$/i

const VARIANTS = new Set(WAKE_WORD_VARIANTS.map((word) => word.toLowerCase()))
const ONE_WORD_VARIANTS = new Set(
  WAKE_WORD_VARIANTS.map((word) => word.toLowerCase()).filter((word) => !word.includes(' ')),
)

// "erratic" and "Arctic" have the same consonants, but the name starts with its r.
const one = (word: string) => /^(?:h?r|wr|[^a-z])/i.test(word) && /^rtks?$/.test(sound(word))
/** Spellings that are only ever Routiq, never a word or a person. */
const ONLY_ROUTIQ = /^(?:rout|root|रूट|राउट)/iu
/** The name split in two: "root ick", "route iq", "ro tik", "Ruth Teek". */
const two = (a: string, b: string) =>
  (/^r(?:ou|oo|o|u|e)t+e?$/i.test(a) && /^(?:[aeiy]+(?:ck|k|c|q|x|g)s?|[kqx])$/i.test(b))
  || (/^r(?:ou|oo|o|u|e)(?:t|d|th)e?$/i.test(a) && /^t(?:i|ee|ea|e)(?:ck|k|c|q|g)s?$/i.test(b))
  || (/^r(?:o|oo|u|ue|ow|e|a)$/i.test(a) && /^t(?:i|ee|ea|e|o|u|y)(?:ck|k|c|q|x|que)s?$/i.test(b))
  || VARIANTS.has(`${a.toLowerCase()} ${b.toLowerCase()}`)

/** What was said after Routiq was called ("" when nothing), or null when it was not. */
export function afterWakePhrase(text: string): string | null {
  const words = [...text.matchAll(/[\p{L}\p{M}\p{N}'’]+/gu)].map(m => ({ word: m[0].replace(/’/g, "'"), end: m.index + m[0].length }))
  for (let i = 0; i < words.length; i++) {
    // "heyretox" run together counts as greeted.
    const joined = /^h[ea]y(?=r)/i.test(words[i].word)
    const word = joined ? words[i].word.slice(3) : words[i].word
    const greeted = joined || (i > 0 && GREETING.test(words[i - 1].word))
      || (i > 1 && /^there$/i.test(words[i - 1].word) && GREETING.test(words[i - 2].word))
    // Without a greeting it has to open the sentence, or talk about Routiq would wake it.
    if (!greeted && i > 0) continue
    const next = words[i + 1]
    const lower = word.toLowerCase()
    let end: number | null = null
    if (next && two(word, next.word)) end = next.end
    else if (ONE_WORD_VARIANTS.has(lower)) end = words[i].end
    else if (greeted ? STAND_INS.test(word) || (one(word) && !OPEN_END.test(word)) : /^[rwर]/i.test(word) && one(word) && !OPEN_END.test(word) && !OTHERS.test(word)) end = words[i].end
    if (end !== null) {
      // A two-word variant such as "Root ik" becomes one wake phrase; strip it.
      const rest = text.slice(end).replace(/^[\s,.!?।]+/, '').trim()
      if (!greeted && !ONLY_ROUTIQ.test(word) && WAKE_TALKED_ABOUT.test(rest)) return null
      // Called twice, "Hey Routiq, hey Routiq, start": the request follows the last one.
      return rest ? afterWakePhrase(rest) ?? rest : rest
    }
  }
  return null
}

/** True when the text carries the wake word in the wake-phrase position. */
export function hasWakePhrase(text: string): boolean {
  return afterWakePhrase(text) !== null
}

/** A request without Routiq's name at its start or end. */
export function withoutName(text: string): string {
  const rest = afterWakePhrase(text) ?? text
  const last = /^(.*\S)[\s,]+(\S+?)[.!?।]*$/su.exec(rest)
  if (!last) return rest
  const tail = last[2]
  const isName = ONE_WORD_VARIANTS.has(tail.toLowerCase())
    || (one(tail) && !OTHERS.test(tail) && /^[rर]/i.test(tail))
  return isName ? last[1].replace(/,$/, '') : rest
}
