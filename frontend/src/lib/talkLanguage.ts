import { distance } from './soundsLike.ts'

/** The languages Ask Routiq can hold a whole conversation in. */
export type TalkLanguage = 'en-IN' | 'hi-IN'

const NAMES: Record<string, TalkLanguage> = {
  english: 'en-IN', inglish: 'en-IN', angrezi: 'en-IN', angreji: 'en-IN',
  'इंग्लिश': 'en-IN', 'इंगलिश': 'en-IN', 'अंग्रेजी': 'en-IN', 'अंग्रेज\u093cी': 'en-IN',
  hindi: 'hi-IN', 'हिंदी': 'hi-IN', 'हिन्दी': 'hi-IN', 'हिंदि': 'hi-IN',
}
const tokens = (text: string) => text.toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? []

function named(words: string[], loose: boolean): TalkLanguage | null {
  const found = new Set<TalkLanguage>()
  for (const word of words) {
    const exact = NAMES[word]
    if (exact) found.add(exact)
    else if (loose && word.length >= 4) {
      const near = Object.keys(NAMES).find(name => distance(word, name) <= (name.length > 6 ? 2 : 1))
      if (near) found.add(NAMES[near])
    }
  }
  return found.size === 1 ? [...found][0] : null
}

/** The answer to "which language?", also when it was slightly misheard. Both or neither is null. */
export const languageAnswer = (text: string) => named(tokens(text), true)

/**
 * A request to change language in the middle of a conversation; "ask" when none was named.
 * While Hindi is on, English words arrive in Hindi script ("स्विच टू इंग्लिश").
 */
export function languageRequest(text: string): TalkLanguage | 'ask' | null {
  const words = tokens(text)
  if (words.length > 9) return null
  const language = named(words, false)
  if (language && (words.length === 1 || /\b(speak|talk|switch|change|reply|answer|converse|continue)\b|\b(baat|bolo|bol|mein)\b|में|बोल|बात|स्विच|चेंज|स्पीक|टॉक|प्लीज|प्लीज\u093c/i.test(text)
    || (words.length === 2 && /\b(please|in)\b/i.test(text)))) return language
  return /\b(change|switch|different|another)\b.*\blanguages?\b|भाषा (बदल|चेंज)|(चेंज|स्विच).*लैंग्वे|\bbhasha badl/i.test(text) ? 'ask' : null
}

/** Hindi when the words are written in Hindi script. */
export const languageOf = (text: string): TalkLanguage => /[\u0900-\u097f]/.test(text) ? 'hi-IN' : 'en-IN'
