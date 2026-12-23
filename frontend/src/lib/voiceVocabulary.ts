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
  'rhetorics', 'rhetorical', 'rutvik', 'ruthvik', 'rutwik',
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
  'ta-IN': ['tamil', 'தமிழ்', 'तमिल'],
  'te-IN': ['telugu', 'తెలుగు', 'तेलुगु', 'तेलुगू'],
  'kn-IN': ['kannada', 'ಕನ್ನಡ', 'कन्नड़'],
  'ml-IN': ['malayalam', 'മലയാളം', 'मलयालम'],
  'mr-IN': ['marathi', 'मराठी'],
  'bn-IN': ['bengali', 'bangla', 'বাংলা', 'बंगाली', 'बांग्ला'],
  'gu-IN': ['gujarati', 'ગુજરાતી', 'गुजराती'],
  'pa-IN': ['punjabi', 'ਪੰਜਾਬੀ', 'पंजाबी'],
  'od-IN': ['odia', 'oriya', 'ଓଡ଼ିଆ', 'उड़िया'],
}

/** Words that answer "which language?" with a short reply. */
export const LANGUAGE_ANSWER_CUES: readonly string[] = [
  'english', 'hindi', 'inglish', 'englesh', 'angrezi', 'angreji', 'hindhi',
  'hendi', 'इंग्लिश', 'इंगलिश', 'अंग्रेजी', 'अंग्रेज़ी', 'हिंदी', 'हिन्दी',
]

/** "I can't stay awake", "I'm struggling to stay awake". */
const STAYING_AWAKE = /\b(?:can'?t|cannot|can not|unable to|struggling to|hard to|difficult to|(?:difficulty|trouble)(?: in)?)\s+(?:stay|staying|keep|keeping)\s+(?:myself\s+)?awake\b/i

/**
 * After "rhetoric" or a name such as Rutik with no greeting, these mean the
 * driver is talking about it, not to Routiq: "rhetoric is an art".
 */
export const WAKE_TALKED_ABOUT = /^(?:is(?!\s+(?:there|it|this|that|the\s+(?:road|route|traffic))\b)|was|were|has|had|and|or|of|in|called|calls|said|says|told|wants?|likes?|lives?|comes?|came|went|loves?|ne|ka|ki|ke|ko|aur|ने|का|की|के|को|और)(?=\s|$)/iu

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
  STAYING_AWAKE,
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
  STAYING_AWAKE,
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
  /\b(?:fainting|about to faint|going to faint|feel(?:ing)? faint)\b/i,
  /\b(?:severe|sudden)\s+weakness\b/i,
  /\b(?:sudden\s+numbness|vision\s+loss|sudden\s+confusion|cannot\s+speak|can'?t\s+speak)\b/i,
  /\b(?:paralyz(?:ed|is)|one\s+side\s+of\s+(?:my\s+)?(?:body|face))\b/i,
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
  // Hindi puts the "not" after the verb, so anywhere in the sentence counts.
  if (/\b(?:nahi|nahin|nai|mat)\b|नहीं|नही|मत/u.test(t)) return null
  // A place or command named "Sleepy Hollow" is not a statement about me.
  if (/\bsleepy\s+hollow\b/.test(t)) return null
  for (const pattern of DIZZY_PHRASES) {
    if (guardedPatternMatch([pattern], t)) return { kind: 'dizzy', severity: 'severe' }
  }
  for (const pattern of SLEEPY_PHRASES) {
    if (!guardedPatternMatch([pattern], t)) continue
    const severe = SEVERE_SLEEPY_PATTERNS.some((re) => re.test(t))
    return { kind: 'sleepy', severity: severe ? 'severe' : 'significant' }
  }
  return null
}

export function sleepTriggerFromText(text: string): SleepTrigger | null {
  return detectSleepTrigger(text)
}

export const DIZZINESS_PULL_OVER_INSTRUCTION =
  "Please slow down carefully, pull over somewhere safe and legal, and stop driving. I'll help you find medical assistance."
export const SAFE_STOP_CONFIRMATION_PROMPT =
  "When you are safely stopped, tell me, for example: 'I've pulled over.'"
const HINDI_PULL_OVER_INSTRUCTION =
  'कृपया रफ्तार धीरे करें, सड़क के किनारे सुरक्षित और कानूनी जगह पर गाड़ी रोकें और गाड़ी चलाना बंद करें। मैं आपको चिकित्सा सहायता ढूँढने में मदद करूँगा।'
const HINDI_SAFE_STOP_PROMPT =
  "सुरक्षित रुकने के बाद मुझे बताएं, जैसे: 'मैंने गाड़ी रोक दी है।'"

/** The exact first response for a dizziness disclosure (localized). */
export function dizzinessSafetyNotice(language: string = 'en-IN'): string {
  if (language.toLowerCase().startsWith('hi')) {
    return `${HINDI_PULL_OVER_INSTRUCTION} ${HINDI_SAFE_STOP_PROMPT}`
  }
  return `${DIZZINESS_PULL_OVER_INSTRUCTION} ${SAFE_STOP_CONFIRMATION_PROMPT}`
}

/** Spoken while waiting for the driver to confirm they are safely stopped. */
export function awaitingSafeStopReminder(language: string = 'en-IN'): string {
  if (language.toLowerCase().startsWith('hi')) {
    return "कृपया पहले पुष्टि करें कि आपने गाड़ी सुरक्षित रोक दी है। जब आप सुरक्षित हों तो कहें: 'मैंने गाड़ी रोक दी है।'"
  }
  return "Please confirm you are safely stopped before I start navigation or search for other places. Say 'I've pulled over' when you are safe."
}

/** Honest offline fallback after safe-stop confirmation, with no invented hospitals. */
export function safeStopConfirmedFallback(language: string = 'en-IN'): string {
  if (language.toLowerCase().startsWith('hi')) {
    return 'धन्यवाद कि आपने पुष्टि की कि आप सुरक्षित रूप से रुक गए हैं। अगर आपकी गाड़ी ट्रैफिक रोक रही है, तो हैजर्ड लाइट चालू करें। मैं अभी लाइव अस्पताल के नतीजे नहीं देख सका। अगर आप खुद गाड़ी चलाने के लिए ठीक महसूस नहीं करते, तो किसी यात्री या आसपास किसी से मदद माँगें, या 112 पर कॉल करें।'
  }
  return "Thank you for confirming you are safely stopped. If your vehicle is blocking traffic, switch on your hazard warning lights. I couldn't check live verified hospitals right now. If you feel too unwell to drive yourself, ask a passenger or someone nearby for help, or call 112 if you need urgent help."
}

/** Explicit safe-stop confirmations; GPS, speed or silence are never enough. */
const SAFE_STOP_CONFIRMATION_PATTERNS: readonly RegExp[] = [
  /\b(?:i(?:'ve| have)|we(?:'ve| have))\s+(?:now\s+)?(?:safely\s+)?(?:pulled\s+over|stopped|parked)\b/i,
  /\b(?:i(?:'m| am)|we(?:'re| are))\s+(?:now\s+)?(?:safely\s+)?(?:parked|stopped|pulled\s+over)\b/i,
  /\b(?:i(?:'m| am)|we(?:'re| are))\s+(?:safely\s+)?(?:parked|stopped)\s+(?:somewhere\s+)?(?:safe|safely|legally|legal)\b/i,
  /\b(?:the\s+)?(?:car|vehicle|truck|van|bike|scooter)\s+(?:is|has\s+been|'s)\s+(?:now\s+)?(?:safely\s+)?(?:stopped|parked|pulled\s+over)\b/i,
  /\b(?:car|vehicle|truck|van|bike|scooter)\s+stopped\b/i,
  /\b(?:safely\s+(?:stopped|parked)|parked\s+safely|pulled\s+over\s+safely)\b/i,
  /\b(?:i(?:'ve| have)|we(?:'ve| have))\s+(?:stopped|parked)\s+the\s+(?:car|vehicle|truck|van|bike|scooter)\b/i,
  /\b(?:maine|maine\s+toh|humne)\s+(?:gaadi|gaadhi|gadi|car)\s+(?:rok|park)\s*(?:di|dii|li)?\b/i,
  /\b(?:main|hum)\s+(?:safely\s+)?(?:ruk|park)\s*(?:gaya|gaye|hoon|hai)\b/i,
  /गाड़ी\s*(?:रोक|पार्क)\s*(?:दी|ली|है)/u,
  /(?:मैंने|हमने)\s*(?:गाड़ी|कार)\s*(?:रोक|पार्क)/u,
  /सुरक्षित\s*(?:रूप\s*से\s*)?(?:रुक|रोक|पार्क)/u,
]

const STOPPED_IN_TRAFFIC_RE =
  /\b(?:red\s+light|traffic\s+light|signal|junction|intersection|traffic|crossing|middle\s+of\s+the\s+road|in\s+a\s+lane|in\s+the\s+lane)\b/i
const SAFE_STOP_WORDS_RE =
  /\b(?:safely|safety|parked|parking|pulled\s+over|side\s+of\s+the\s+road)\b/i

export function isSafeStopConfirmation(text: string): boolean {
  if (!text || !text.trim()) return false
  const t = text.trim()
  if (!guardedPatternMatch(SAFE_STOP_CONFIRMATION_PATTERNS, t)) return false
  if (STOPPED_IN_TRAFFIC_RE.test(t) && !SAFE_STOP_WORDS_RE.test(t)) return false
  return true
}

/** Plain pull-over advice for a voice-started Sleep Drive. */
export function sleepTriggerNotice(trigger: SleepTrigger, language: string = 'en-IN'): string {
  if (trigger.kind === 'dizzy') {
    return dizzinessSafetyNotice(language)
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
