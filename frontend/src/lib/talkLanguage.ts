import { distance } from './soundsLike.ts'
import { LANGUAGE_ANSWERS } from './voiceVocabulary.ts'

/** What Routiq answers in. The driver may speak any language, whichever is chosen here. */
export type TalkLanguage = 'en-IN' | 'hi-IN' | 'ta-IN' | 'te-IN' | 'kn-IN' | 'ml-IN' | 'mr-IN' | 'bn-IN' | 'gu-IN' | 'pa-IN' | 'od-IN'

const NAMES: Record<string, TalkLanguage> = {}
for (const [code, words] of Object.entries(LANGUAGE_ANSWERS) as [TalkLanguage, readonly string[]][]) {
  for (const word of words) NAMES[word.toLowerCase()] = code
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
  // Only a request about how Routiq talks: not Hindi songs, an English exam, or "don't speak Hindi".
  if (/\b(about|songs?|music|movies?|news|class|exam|gaan[ae]|don['’]?t|can['’]?t|not|mat)\b|गान|मत(?=\s|$)/i.test(text)) return null
  const language = named(words, false)
  if (language && (words.length === 1 || /\b(speak|talk|switch|change|reply|answer|converse|continue)\b|\b(baat|bolo|bol|mein)\b|में|बोल|बात|स्विच|चेंज|स्पीक|टॉक|प्लीज|प्लीज\u093c/i.test(text)
    || (words.length === 2 && /\b(please|in)\b/i.test(text)))) return language
  return /\b(change|switch|different|another)\b.*\blanguages?\b|भाषा (बदल|चेंज)|(चेंज|स्विच).*लैंग्वे|\bbhasha badl/i.test(text) ? 'ask' : null
}

/** Hindi when the words are written in Hindi script. */
export const languageOf = (text: string): TalkLanguage => /[\u0900-\u097f]/.test(text) ? 'hi-IN' : 'en-IN'
