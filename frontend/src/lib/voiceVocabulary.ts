/**
 * One central, easy-to-edit voice vocabulary for Routiq.
 *
 * Speech engines do not know the name "Routiq", Hindi/English words arrive
 * in either script, and sleepiness can be said in English, Hindi or Hinglish.
 * Keep all of those word lists here so they are simple to extend.
 */
import type { TalkLanguage } from './talkLanguage.ts'

/** Ways speech engines write the wake word "Routiq". */
export const WAKE_WORD_VARIANTS: readonly string[] = [
  'routiq', 'routik', 'rutik', 'rootik', 'route iq', 'route ick', 'root ik',
  'rootick', 'routique', 'rhetoric', 'retoric', 'rutoric', 'rootik',
  'रूटीक', 'रुटिक', 'रूटिक', 'रूटीक',
]

/** Greetings that may come just before the wake word. */
export const WAKE_GREETINGS: readonly string[] = [
  'hey', 'hay', 'hai', 'he', 'hi', 'hello', 'ok', 'okay',
  'हे', 'हेय', 'है', 'हाय', 'हैलो', 'ओके',
]

/** Real words engines write for the name, accepted only after a greeting. */
export const WAKE_STAND_INS: readonly string[] = [
  'routine', 'routing', 'boutique', 'critique', 'critic', 'neurotic',
]

/** People's names and ordinary words that sound the same (never the wake word). */
export const WAKE_OTHERS: readonly string[] = [
  "hritik", "ritik", 'ritika', 'retake', 'retakes', 'redux', 'radix', 'redox',
  'reddick', 'erotic', 'ritika', 'रितिक', 'ऋतिक', 'रितिका',
]

/** Language answers and likely mishearings in English and Hindi script. */
export const LANGUAGE_ANSWERS: Record<TalkLanguage, readonly string[]> = {
  'en-IN': [
    'english', 'inglish', 'englesh', 'englis', 'englsh', 'angrezi', 'angreji',
    'angrejee', 'angreezi', 'angrezi', 'इंग्लिश', 'इंगलिश', 'इंग्लीश', 'अंग्रेजी',
    'अंग्रेज़ी', 'अंगरेज़ी', 'अंग्रेज़ी',
  ],
  'hi-IN': [
    'hindi', 'hindhi', 'hendi', 'hinndi', 'hindee', 'hindi', 'हिंदी', 'हिन्दी',
    'हिंदि', 'हिंदी', 'हिंदी',
  ],
}

/** Words that answer "which language?" with a short reply. */
export const LANGUAGE_ANSWER_CUES: readonly string[] = [
  'english', 'hindi', 'inglish', 'englesh', 'angrezi', 'angreji', 'hindhi',
  'hendi', 'इंग्लिश', 'इंगलिश', 'अंग्रेजी', 'अंग्रेज़ी', 'हिंदी', 'हिन्दी',
]

/**
 * Self-referential sleepiness, English, Hinglish and Hindi script.
 * These never match unrelated uses such as "Sleepy Hollow".
 */
export const SLEEPY_PHRASES: readonly RegExp[] = [
  /\b(?:i(?:'m| am| feel| am feeling|'m feeling|'m getting| am getting|'ve been| have been)|feeling|getting)\s+(?:really\s+|so\s+|very\s+|quite\s+|a little\s+|kind of\s+|a bit\s+)*(?:sleepy|drowsy|dozy|sleepy-headed)\b/i,
  /\b(?:i(?:'m| am)?\s*(?:falling|about to fall|going to fall|gonna fall))\s+asleep\b/i,
  /\b(?:i\s*(?:can'?t|cannot|can not|am unable to)\s*(?:keep|hold)\s*(?:my\s+)?eyes open)\b/i,
  /\b(?:my\s+eyes|eyes?)\s+(?:are\s+|feel\s+)?(?:closing|heavy|dropping)\b/i,
  /\b(?:struggling to keep (?:my )?eyes open|nodding off)\b/i,
  /\b(?:mujhe|mujhko|meri)\s+(?:neend|nind|nid|neendh)\s+(?:aa|a)\s*(?:rahi|raha|rhi|rahe|rahee)?\b/i,
  /\b(?:neend|nind|nid)\s+aa\s+(?:rahi|raha|rhi|rahe)\s*(?:hai|h)?\b/i,
  /मुझे\s*(?:नींद|निंद|निद|नीद)\s*(?:आ|आने)\s*(?:रही|रहा)?/u,
  /(?:नींद|निंद|निद|नीद)\s*आ\s*रही/u,
  /(?:आँख|आंख)(?:ें|े)?\s*(?:बंद|भारी)/u,
]

/** Dizziness phrases; these also start Sleep Drive with pull-over advice. */
export const DIZZY_PHRASES: readonly RegExp[] = [
  /\b(?:i(?:'m| am| feel| am feeling|'m feeling)|feeling)\s+(?:really\s+|so\s+|very\s+|a little\s+|a bit\s+)*dizzy\b/i,
  /\b(?:i(?:'m| am)?\s*(?:having|feeling))\s+(?:a\s+)?(?:dizzy|dizziness)\b/i,
  /\b(?:mujhe|mujhko)\s+(?:chakkar|chakar|dizzy)\s*(?:aa|a)?\s*(?:raha|rahi)?\b/i,
  /मुझे\s*(?:चक्कर|चकर)\s*(?:आ|आने)?\s*(?:रहा|रही)?/u,
  /(?:चक्कर|चकर)\s*आ\s*रहा/u,
]

/** Negations in English, Hinglish and Hindi script. */
export const NEGATION_WORDS: readonly string[] = [
  'not', 'no', 'never', 'nahi', 'nahin', 'nai', 'mat', 'मत', 'नहीं', 'नही', "n't",
]

/** Phrases that mean "pull over now" (English use only; localized below). */
export const SEVERE_SLEEPY_PATTERNS: readonly RegExp[] = [
  /\b(?:falling|about to fall|going to fall|gonna fall)\s+asleep\b/i,
  /\bcan'?t\s*(?:keep|hold)\s*(?:my\s+)?eyes open\b/i,
  /\bcannot\s*(?:keep|hold)\s*(?:my\s+)?eyes open\b/i,
  /\bstruggling to keep (?:my )?eyes open\b/i,
  /\bnodding off\b/i,
]

export function normalizeVoiceText(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

const HYPOTHETICAL_RE = /\b(?:what if|if (?:i|you|someone|somebody|a driver|we) (?:feel|feels|were|was|am|is|get|gets|had|have)|suppose|supposing|imagine|hypothetically|for example)\b/i
const NEGATION_RE = /\b(?:not|no|never|without|nahi|nahin|nai|mat)\b|\b\w+n't\b|नहीं|नही|मत|बिना/iu
const CONTRAST_RE = /\b(?:but|however|though|although|yet)\b/i

/** Match a disclosure pattern while skipping negated or hypothetical sentences. */
export function guardedPatternMatch(patterns: readonly RegExp[], text: string): boolean {
  for (const sentence of (text || '').split(/[.!?।;]+/)) {
    const s = sentence.trim()
    if (!s || HYPOTHETICAL_RE.test(s)) continue
    for (const pattern of patterns) {
      const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`)
      let match: RegExpExecArray | null
      while ((match = global.exec(s))) {
        const prefix = s.slice(0, match.index).split(CONTRAST_RE).at(-1) ?? ''
        const local = prefix.trim().split(/\s+/).slice(-4).join(' ')
        if (NEGATION_RE.test(local)) continue
        return true
      }
    }
  }
  return false
}

function isNegated(text: string): boolean {
  const t = normalizeVoiceText(text)
  return /(?:\b(?:not|no|never|n't|nahi|nahin|nai|mat)\b|नहीं|नही|मत)/u.test(t)
}

/** Explicit emergency requests, severe medical symptoms and crashes. */
export const EMERGENCY_PATTERNS: readonly RegExp[] = [
  /\bcrashe?d?\b/i,
  /\baccident\b/i,
  /\bambulance\b/i,
  /\b(?:bleeding|blood)\b/i,
  /\b(?:chest\s+(?:pain|tightness|pressure)|heart\s+attack)\b/i,
  /\b(?:can'?t|cannot|can not|unable to|difficulty|trouble)\s+(?:breathe|breathing)\b/i,
  /\b(?:shortness of breath|not breathing|stopped breathing)\b/i,
  /\b(?:stroke|seizure|seizing|anaphylaxis|throat closing)\b/i,
  /\b(?:fainted|passed out|unconscious|not responding)\b/i,
  /\b(?:heavy|severe)\s+bleeding\b/i,
  /\b(?:coughing|vomiting)\s+blood\b/i,
  /\b(?:slurred speech|face drooping|numbness on one side|weakness on one side)\b/i,
  /\b(?:severe head injury|suicidal|want to die|overdose)\b/i,
  /\b(?:medical|health)\s+emergency\b/i,
  /\b(?:i(?:'m| am)?\s+having|this is|it'?s)\s+(?:a\s+)?emergency\b/i,
  /\bemergency\b/i,
  /\b(?:help|help me)\b.*\b(?:now|immediately|quick|emergency|urgent|somebody|someone|anybody)\b/i,
  /\b(?:i\s+need|need|please|call|get|send|contact)\b.*\bhelp\b/i,
  /\b(?:call|dial|phone|ring)\s+(?:112|100|108|911|999)\b/i,
  /\b(?:call|dial|phone|ring)\s+(?:for\s+help|an?\s+ambulance|the\s+ambulance|emergency)\b/i,
  /\b(?:contact|call|reach|notify|get|send)\s+(?:somebody|someone|anybody|anyone|help)\b/i,
  /\b(?:need|want|get)\s+(?:immediate|urgent|emergency)\s+(?:assistance|help)\b/i,
  /\b(?:urgent|serious)\b.*\b(?:help|problem)\b/i,
  /\b(?:help karo|madad karo|bachao)\b/i,
  /\b(?:accident ho gaya|accident ho gaya hai)\b/i,
  /\b(?:emergency hai|emergency help|turant madad)\b/i,
  /(?:सीने में दर्द|सांस नहीं|बेहोश|दौरा|खून बह)/u,
  /(?:आपातकालीन|इमरजेंसी).*(?:मदद|सहायता)|(?:मदद|सहायता).*(?:आपातकालीन|इमरजेंसी)/u,
]

/** True for an explicit request for emergency help or a severe medical symptom. */
export function isEmergencyDisclosure(text: string): boolean {
  return guardedPatternMatch(EMERGENCY_PATTERNS, text)
}

/** Dizziness or a non-severe medical disclosure (after emergency is ruled out). */
export function isMedicalSafetyDisclosure(text: string): boolean {
  if (isEmergencyDisclosure(text)) return false
  const t = normalizeVoiceText(text)
  if (!t || isNegated(t)) return false
  if (guardedPatternMatch(DIZZY_PHRASES, t)) return true
  return guardedPatternMatch(
    [/\b(?:feeling|i feel|i am|i'm)\s+(?:very\s+)?(?:unwell|sick|ill)\b/i],
    t,
  )
}

export type SleepKind = 'sleepy' | 'dizzy'
export type SleepSeverity = 'tired' | 'significant' | 'severe'

export interface SleepTrigger {
  kind: SleepKind
  severity: SleepSeverity
}

/**
 * Detect a self-statement of sleepiness or dizziness. Negations such as
 * "I'm not sleepy" and unrelated uses such as "find Sleepy Hollow" return null.
 */
export function detectSleepTrigger(text: string): SleepTrigger | null {
  const t = normalizeVoiceText(text)
  if (!t) return null
  if (isNegated(t)) return null
  // A place or command named "Sleepy Hollow" is not a statement about me.
  if (/\bsleepy\s+hollow\b/.test(t)) return null
  for (const pattern of DIZZY_PHRASES) {
    if (pattern.test(t)) return { kind: 'dizzy', severity: 'severe' }
  }
  for (const pattern of SLEEPY_PHRASES) {
    if (!pattern.test(t)) continue
    const severe = SEVERE_SLEEPY_PATTERNS.some((re) => re.test(t))
    return { kind: 'sleepy', severity: severe ? 'severe' : 'significant' }
  }
  return null
}

export function sleepTriggerFromText(text: string): SleepTrigger | null {
  return detectSleepTrigger(text)
}

/** Plain pull-over advice for a voice-started Sleep Drive. */
export function sleepTriggerNotice(trigger: SleepTrigger, language: string = 'en-IN'): string {
  if (trigger.kind === 'dizzy') {
    return language === 'hi-IN'
      ? 'मुझे खेद है कि आपको चक्कर आ रहा है। कृपया रफ्तार धीरे करें, सबसे नजदीकी सुरक्षित और कानूनी जगह पर गाड़ी रोकें और गाड़ी चलाना बंद करें। सुरक्षित रुकने के बाद हैजर्ड लाइट चालू करें। मैं नजदीकी अस्पताल ढूँढने में मदद करूँगा। अगर चक्कर तेज़ हो या ठीक न हो, तो 112 पर कॉल करें।'
      : "I'm sorry you're feeling dizzy. Please slow down safely, pull over at the nearest safe and legal place, and stop driving. Turn on your hazard warning lights once you are safely stopped. I'll help you find the nearest hospital. Call 112 if it is severe or gets worse."
  }
  if (trigger.severity === 'severe') {
    return language === 'hi-IN'
      ? 'आपको बहुत नींद आ रही है। कृपया जल्द से जल्द सुरक्षित जगह पर गाड़ी रोकें और आराम करें। बातचीत, संगीत, कॉफी या पानी को नींद में गाड़ी चलाने का सहारा न बनाएं। अगर हालत ठीक न हो तो 112 पर कॉल करें।'
      : 'You sound very sleepy. Please pull over safely as soon as possible and rest. Do not rely on conversation, music, coffee or water to keep driving. Call 112 if it gets worse or does not pass.'
  }
  return language === 'hi-IN'
    ? 'स्लीप ड्राइव चालू हो गया है। कृपया जल्द ही सुरक्षित जगह पर रुककर आराम करें।'
    : 'Sleep Drive is on. Please plan a break soon and pull over somewhere safe to rest.'
}
