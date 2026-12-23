/**
 * Conversational phrases + client-side decision helpers for Sleep Drive.
 *
 * MACHINE EXPLANATION and HUMAN CONVERSATION are deliberately separated: the
 * UI shows technical metrics, the spoken assistant uses short warm human
 * phrases. A good passenger never says "your response latency is within
 * normal parameters" — they say "Good to hear."
 */
import type { DriverRiskState, RoadContext } from '../../types'
import { distance } from '../../lib/soundsLike.ts'
import {
  LANGUAGE_ANSWERS,
  normalizeVoiceText,
  sleepTriggerNotice,
  detectSleepTrigger,
  guardedPatternMatch,
  isEmergencyDisclosure,
  isMedicalSafetyDisclosure,
  type SleepTrigger,
} from '../../lib/voiceVocabulary.ts'
import { companionshipFallback } from '../../lib/companionship.ts'

export const INTRO =
  "Hi, I'm Routiq, your driving companion. I'll check in with you from time to time during the drive. If you start feeling tired, just tell me."

/** Clear, deterministic warning for explicit severe fatigue ("sleepy",
 *  "can't concentrate", "falling asleep"). Never softened by an LLM. */
export const PULL_OVER_WARNING =
  'You sound very sleepy or unable to concentrate. Please pull over at the nearest safe place as soon as you can and stop driving. Do not keep driving — take a break and rest. Do not rely on coffee, water, music or conversation to stay awake. If you still feel unwell or it gets worse, call 112.'

/** Advice for a milder "starting to feel tired" disclosure; a live rest-stop
 *  search recommendation is appended by the backend. */
export const TIRED_BREAK_ADVICE =
  'Thanks for telling me. Please plan a break soon and pull over somewhere safe. Take a proper break and rest before you drive on. Once you are parked, have some water and check whether you have eaten or had enough to drink. If your vehicle is obstructing traffic when stopped, switch on your hazard warning lights. If you still feel unwell or need help, ask for assistance.'

/** Immediate spoken acknowledgement before handing over to Emergency Mode. */
export function emergencyReply(language = 'en-IN'): string {
  return language.toLowerCase().startsWith('hi')
    ? 'कृपया सुरक्षित जगह पर गाड़ी रोकें। मैं समझ रहा हूँ। आपातकालीन सहायता शुरू कर रहा हूँ।'
    : 'Please stop safely if you can. I understand. Activating emergency assistance.'
}

/** First missed response: one audible retry, never treated as alertness. */
export const NO_RESPONSE_RETRY =
  "I didn't hear you. Are you still with me? Please answer if you can."

/** Second missed response: escalate to an audible pull-over warning. */
export const NO_RESPONSE_WARNING =
  "I haven't heard from you. Please pull over at the next safe place as soon as you can and stop driving to take a break."

export function fatigueReply(severity: 'tired' | 'significant' | 'severe' | null | undefined): string {
  if (severity === 'severe') return PULL_OVER_WARNING
  if (severity === 'significant') {
    return 'You sound quite drowsy. Continuing to drive can be dangerous; please find a safe place to pull over and rest. Do not rely on coffee, water, music or conversation to keep driving.'
  }
  return TIRED_BREAK_ADVICE
}

// ---------------------------------------------------------------------------
// Language selection onboarding — the opening step of every Sleep Drive
// session. Routiq asks which language the driver wants FIRST, and only then
// begins the real conversation in that language.
// ---------------------------------------------------------------------------

/** "Which language would you like me to speak in?" — in each supported
 *  language, so a returning Hindi-speaking driver hears the ask in Hindi. */
const LANG_ASK: Record<string, string> = {
  'en-IN': 'First, which language would you like me to speak in?',
  'hi-IN': 'पहले बताइए, आप किस भाषा में बात करना चाहेंगे?',
  'ta-IN': 'முதலில், நீங்கள் எந்த மொழியில் பேச விரும்புகிறீர்கள்?',
  'te-IN': 'మొదట, మీరు ఏ భాషలో మాట్లాడాలనుకుంటున్నారు?',
  'kn-IN': 'ಮೊದಲು, ನೀವು ಯಾವ ಭಾಷೆಯಲ್ಲಿ ಮಾತನಾಡಲು ಬಯಸುತ್ತೀರಿ?',
  'ml-IN': 'ആദ്യം, ഏത് ഭാഷയിൽ സംസാരിക്കണമെന്ന് നിങ്ങൾ ആഗ്രഹിക്കുന്നു?',
  'mr-IN': 'आधी सांगा, तुम्हाला कोणत्या भाषेत बोलायला आवडेल?',
  'bn-IN': 'প্রথমে বলুন, আপনি কোন ভাষায় কথা বলতে চান?',
  'gu-IN': 'પહેલા કહો, તમે કઈ ભાષામાં વાત કરવા માંગો છો?',
  'pa-IN': 'ਪਹਿਲਾਂ ਦੱਸੋ, ਤੁਸੀਂ ਕਿਹੜੀ ਭਾਸ਼ਾ ਵਿੱਚ ਗੱਲ ਕਰਨੀ ਚਾਹੁੰਦੇ ਹੋ?',
  'od-IN': 'ପ୍ରଥମେ କୁହନ୍ତୁ, ଆପଣ କେଉଁ ଭାଷାରେ କଥା ହେବାକୁ ଚାହାଁନ୍ତି?',
}

/** The options list (English names — detection also understands the native
 *  script, e.g. "हिंदी" or "தமிழ்", so drivers can answer their own way). */
const LANG_OPTIONS =
  'You can say English, Hindi, Tamil, Telugu, Kannada, Malayalam, Marathi, Bengali, Gujarati, Punjabi, or Odia.'

/** The full spoken/displayed language-selection question. */
export function languagePrompt(current: string): string {
  return `${LANG_ASK[current] ?? LANG_ASK['en-IN']} ${LANG_OPTIONS}`
}

/** Opening turn: Routiq introduces itself proactively, then asks which
 *  language to use for the rest of the drive. */
export function openingPrompt(current: string): string {
  const intro = current === 'auto' ? INTRO : introFor(current)
  return `${intro} ${languagePrompt(current)}`
}

/** Confirmation spoken in the NEWLY chosen language. */
const LANG_CONFIRM: Record<string, string> = {
  'en-IN': "Great. I'll speak English for this drive.",
  'hi-IN': 'बहुत बढ़िया। मैं इस ड्राइव में हिंदी बोलूँगा।',
  'ta-IN': 'அருமை. இந்த ஓட்டத்தில் நான் தமிழில் பேசுவேன்.',
  'te-IN': 'బాగుంది. ఈ ప్రయాణంలో నేను తెలుగులో మాట్లాడతాను.',
  'kn-IN': 'ಅದ್ಭುತ. ಈ ಪ್ರಯಾಣದಲ್ಲಿ ನಾನು ಕನ್ನಡದಲ್ಲಿ ಮಾತನಾಡುತ್ತೇನೆ.',
  'ml-IN': 'കൊള്ളാം. ഈ യാത്രയിൽ ഞാൻ മലയാളത്തിൽ സംസാരിക്കും.',
  'mr-IN': 'छान. या ड्राइवमध्ये मी मराठीत बोलेन.',
  'bn-IN': 'চমৎকার। এই ড্রাইভে আমি বাংলায় কথা বলব।',
  'gu-IN': 'સરસ. આ ડ્રાઇવમાં હું ગુજરાતીમાં વાત કરીશ.',
  'pa-IN': 'ਵਧੀਆ. ਇਸ ਡਰਾਈਵ ਵਿੱਚ ਮੈਂ ਪੰਜਾਬੀ ਵਿੱਚ ਗੱਲ ਕਰਾਂਗਾ।',
  'od-IN': 'ବଢ଼ିଆ. ଏହି ଡ୍ରାଇଭରେ ମୁଁ ଓଡ଼ିଆରେ କଥା ହେବି।',
}

export function languageConfirm(code: string): string {
  return LANG_CONFIRM[code] ?? LANG_CONFIRM['en-IN']
}

/** "Sleep Drive is active…" — localized so a driver who chose Hindi/Tamil/…
 *  hears the greeting in their own language. */
const INTRO_BY_LANG: Record<string, string> = {
  'en-IN': INTRO,
  'hi-IN': 'स्लीप ड्राइव शुरू हो गया है। ड्राइव के दौरान मैं आपसे बीच-बीच में बात करती रहूँगी।',
  'ta-IN': 'ஸ்லீப் டிரைவ் செயல்படுகிறது. ஓட்டும்போது நான் அவ்வப்போது உங்களிடம் பேசுவேன்.',
  'te-IN': 'స్లీప్ డ్రైవ్ యాక్టివ్ అయింది. ప్రయాణంలో నేను మిమ్మల్ని అప్పుడప్పుడు అడుగుతుంటాను.',
  'kn-IN': 'ಸ್ಲೀಪ್ ಡ್ರೈವ್ ಆನ್ ಆಗಿದೆ. ಚಾಲನೆ ಮಾಡುವಾಗ ನಾನು ಆಗಾಗ ನಿಮ್ಮೊಂದಿಗೆ ಮಾತನಾಡುತ್ತೇನೆ.',
  'ml-IN': 'സ്ലീപ്പ് ഡ്രൈവ് സജീവമാണ്. യാത്രയ്ക്കിടയിൽ ഞാൻ ഇടയ്ക്കിടെ നിങ്ങളോട് സംസാരിക്കും.',
  'mr-IN': 'स्लीप ड्राइव सुरू झाला आहे. ड्राइव्ह करताना मी तुमच्याशी वेळोवेळी बोलत राहीन.',
  'bn-IN': 'স্লিপ ড্রাইভ সক্রিয়। গাড়ি চালানোর সময় আমি মাঝে মাঝে আপনার সঙ্গে কথা বলব।',
  'gu-IN': 'સ્લીપ ડ્રાઇવ સક્રિય છે. ડ્રાઇવિંગ દરમિયાન હું તમારી સાથે વચ્ચે વચ્ચે વાત કરીશ.',
  'pa-IN': 'ਸਲੀਪ ਡਰਾਈਵ ਚਾਲੂ ਹੈ। ਗੱਡੀ ਚਲਾਉਂਦੇ ਸਮੇਂ ਮੈਂ ਸਮੇਂ-ਸਮੇਂ ਤੇ ਤੁਹਾਡੇ ਨਾਲ ਗੱਲ ਕਰਾਂਗਾ।',
  'od-IN': 'ସ୍ଲିପ ଡ୍ରାଇଭ ସକ୍ରିୟ ଅଛି। ଗାଡି ଚଲାଉଥିବା ସମୟରେ ମୁଁ ବେଳେବେଳେ ଆପଣଙ୍କ ସହ କଥା ହେବି।',
}

export function introFor(code: string): string {
  return INTRO_BY_LANG[code] ?? INTRO
}

/** English name of a language code (used by the deterministic demo reply). */
const LANG_EN_NAMES: Record<string, string> = {
  'en-IN': 'English',
  'hi-IN': 'Hindi',
  'ta-IN': 'Tamil',
  'te-IN': 'Telugu',
  'kn-IN': 'Kannada',
  'ml-IN': 'Malayalam',
  'mr-IN': 'Marathi',
  'bn-IN': 'Bengali',
  'gu-IN': 'Gujarati',
  'pa-IN': 'Punjabi',
  'od-IN': 'Odia',
}

export function languageEnglishName(code: string): string {
  return LANG_EN_NAMES[code] ?? 'English'
}

/** Recognizable names per language — English names plus native script, so
 *  "Hindi", "हिंदी", "தமிழ்" or "English please" all resolve. */
const LANG_DETECT: Record<string, string[]> = {
  'en-IN': [...LANGUAGE_ANSWERS['en-IN']],
  'hi-IN': [...LANGUAGE_ANSWERS['hi-IN']],
  'ta-IN': ['tamil', 'தமிழ்'],
  'te-IN': ['telugu', 'తెలుగు'],
  'kn-IN': ['kannada', 'ಕನ್ನಡ'],
  'ml-IN': ['malayalam', 'മലയാളം'],
  'mr-IN': ['marathi', 'मराठी'],
  'bn-IN': ['bengali', 'bangla', 'বাংলা'],
  'gu-IN': ['gujarati', 'ગુજરાતી'],
  'pa-IN': ['punjabi', 'ਪੰਜਾਬੀ'],
  'od-IN': ['odia', 'oriya', 'ଓଡ଼ିଆ'],
}

/** Extract the language a driver named in their reply. Returns the BCP-47
 *  code, or null when no language name is present. */
export function detectLanguage(text: string): string | null {
  const t = normalizeVoiceText(text)
  if (!t) return null
  const words = t.match(/[\p{L}\p{M}]+/gu) ?? []
  const found = new Set<string>()
  for (const [code, names] of Object.entries(LANG_DETECT)) {
    for (const name of names) {
      if (t.includes(name.toLowerCase())) found.add(code)
    }
  }
  if (found.size > 0) {
    const matches = [...found]
    return matches.length === 1 ? matches[0] : null
  }
  // A slightly misheard language name still counts when it is unambiguous.
  for (const word of words) {
    if (word.length < 4) continue
    for (const [code, names] of Object.entries(LANG_DETECT)) {
      if (names.some((name) => distance(word, name.toLowerCase()) <= (name.length > 6 ? 2 : 1))) {
        found.add(code)
      }
    }
  }
  const matches = [...found]
  return matches.length === 1 ? matches[0] : null
}

/** Local, LLM-free reply for sleepiness or dizziness. Never changes the journey. */
export function sleepDisclosureReply(trigger: SleepTrigger, language = 'en-IN'): string {
  const notice = sleepTriggerNotice(trigger, language)
  if (trigger.kind === 'dizzy' || trigger.severity === 'severe') return notice
  return fatigueReply('significant')
}

/** True when the utterance is a local sleepiness/dizziness statement. */
export function detectSleepDisclosure(text: string): SleepTrigger | null {
  return detectSleepTrigger(text)
}

/** Short acknowledgements after a healthy response. Then: silence.
 *  A large, varied pool — a drive should never hear the same line twice. */
const ACK_PHRASES = [
  'Good to hear.',
  'Alright.',
  'Sounds good.',
  'Got you.',
  "Okay, take it easy.",
  "Nice, I'm with you.",
  "Good stuff.",
  "Understood.",
  "Fair enough.",
  "Alright, noted.",
  "Good to know.",
  "Got it, thanks.",
  "Okay, you're doing fine.",
  "Perfect, keep it steady.",
  "Cool, I'm here if you need me.",
  "Nice and calm up there, good.",
  "Okay, I'll stay quiet and keep watching.",
  "Alright, all good on my end too.",
]

const ATTENTION_REPLIES = [
  'You seem a little quiet — everything alright up there?',
  'Hey, you doing okay? Just checking in.',
  "You've been quiet for a few minutes — all good?",
  'Quick check: still with me?',
]

const ELEVATED_REPLIES = [
  'A couple of those replies were slow. Hey, you still with me?',
  "You've been a little quiet. Want me to help you find a place to stop?",
  'Your replies have slowed — how are you feeling right now?',
  "Let's take stock: are you okay to keep driving, or should we plan a stop?",
]

/** The one prompt that requests music. Consent is ALWAYS required. */
export const MUSIC_OFFER = 'Want me to play some music?'

/**
 * Scripted conversational reply after a driver response, by state.
 * Returns null when the assistant should stay silent.
 */
export function scriptedReply(state: DriverRiskState, seed: number): string | null {
  if (state === 'NORMAL') return ACK_PHRASES[seed % ACK_PHRASES.length]
  if (state === 'ATTENTION') return ATTENTION_REPLIES[seed % ATTENTION_REPLIES.length]
  if (state === 'ELEVATED') return ELEVATED_REPLIES[seed % ELEVATED_REPLIES.length]
  return null // HIGH_CONCERN escalates via the critical message instead
}

/** Is this prompt asking the driver for permission to play music? */
export function isMusicOffer(text: string): boolean {
  const t = text.toLowerCase()
  return /play (some |any )?music|play something|want (me to play|some music)|a song/.test(t)
}

export type MusicIntent = 'yes' | 'no' | 'maybe'

/**
 * Classify a driver's reply to the music offer. Consent is never assumed:
 * only a clearly positive answer starts music; anything ambiguous is treated
 * as NO.
 */
export function classifyMusicIntent(text: string): MusicIntent {
  // Normalize curly apostrophes/quotes — ASR may produce either form.
  const t = (text || '')
    .trim()
    .toLowerCase()
    .replace(/[\u2018\u2019\u201c\u201d]/g, "'")
    .replace(/[.,!?]+$/, '')
  if (!t) return 'maybe'
  if (/^(no|nope|nah|not now|no thanks|no thank you|don'?t|stop|never ?mind|skip|pass|cancel|i'?m ?(good|fine|okay|ok)|i don'?t (want|need)|not really|maybe later|later)/.test(t)) {
    return 'no'
  }
  if (/^(yes|yeah|yep|yup|sure|okay|ok|alright|fine|please|go ahead|play it|play something|music|do it|good idea|sounds good|why not)/.test(t)) {
    return 'yes'
  }
  return 'maybe'
}

/** Scripted fallback reply for a classified driver intent (backend mirrors
 *  this in main.py `_scripted_for`). */
export function scriptedForIntent(intent: string, fallbackPrompt: string): string {
  switch (intent) {
    case 'PROACTIVE_CHECKIN':
      return fallbackPrompt
    case 'EMERGENCY':
      return emergencyReply()
    case 'MEDICAL_SAFETY':
      return sleepTriggerNotice({ kind: 'dizzy', severity: 'severe' })
    case 'COMPANIONSHIP':
      return companionshipFallback(fallbackPrompt || 'tell me something interesting', [], 'en-IN')
    case 'FATIGUE_DISCLOSURE':
      return TIRED_BREAK_ADVICE
    case 'ROUTE_REQUEST':
      return 'Sure — I’m checking safer alternatives now.'
    case 'SAFETY_QUERY':
      return 'Let me check the road ahead and the risk along your route.'
    case 'MUSIC_REQUEST':
      return 'Happy to play something. Want me to put on some music?'
    case 'LANGUAGE_SWITCH':
      return "Sure — I'll switch."
    case 'PLACE_SEARCH':
      return "I couldn't check live places right now. Please try again in a moment."
    case 'PLACE_SELECTION':
      return "Which one would you like? Say the name or the position from the list."
    case 'RESUME_JOURNEY':
      return "I couldn't reach the routing service, so I haven't changed your navigation. Check your connection and try again."
    case 'CANCEL_STOP':
      return "Okay — I'll cancel the temporary stop and go back to your original destination."
    case 'DESTINATION_CHANGE':
      return "What's the new permanent destination? I'll ask you to confirm before replacing your original journey."
    case 'DESTINATION_QUERY':
      return "I don't have an active route with a destination yet, so I can't tell how far you are from your destination."
    case 'RESPONSE':
      return 'Good to hear. I’ll keep an eye on things.'
    case 'GENERAL_CONVERSATION':
      return "I'm here with you. We can keep talking or find a place to stop."
    default:
      return "I'm here. Ask me about the road ahead, a safer route, or take a break whenever you need."
  }
}

/** Offline fallback for journey-progress questions when the backend is
 *  unreachable. Uses only attached route context — never invents a distance. */
export function destinationReplyFromContext(ctx: RoadContext | null | undefined): string | null {
  if (!ctx) return null
  let remainingKm: number | null = null
  let remainingMin: number | null =
    typeof ctx.remaining_min === 'number' && Number.isFinite(ctx.remaining_min)
      ? Math.max(0, ctx.remaining_min)
      : null
  if (typeof ctx.remaining_km === 'number' && Number.isFinite(ctx.remaining_km)) {
    remainingKm = Math.max(0, ctx.remaining_km)
  } else if (
    typeof ctx.distance_km === 'number' &&
    typeof ctx.progress === 'number' &&
    Number.isFinite(ctx.distance_km) &&
    Number.isFinite(ctx.progress)
  ) {
    const progress = Math.max(0, Math.min(1, ctx.progress))
    remainingKm = Math.max(0, ctx.distance_km * (1 - progress))
    if (
      remainingMin == null &&
      typeof ctx.duration_min === 'number' &&
      Number.isFinite(ctx.duration_min)
    ) {
      remainingMin = Math.max(0, ctx.duration_min * (1 - progress))
    }
  }
  if (remainingKm == null) return null
  const destination = ctx.destination ? ` from ${ctx.destination}` : ' from your destination'
  if (remainingKm <= 0.05) {
    return `You're at your destination${ctx.destination ? ` — ${ctx.destination}` : ''}.`
  }
  const dist =
    remainingKm < 1
      ? `about ${Math.round((remainingKm * 1000) / 50) * 50} metres`
      : `about ${remainingKm.toFixed(1)} km`
  let reply = `You're ${dist}${destination}`
  if (remainingMin != null && remainingMin > 0) {
    const mins = Math.max(1, Math.round(remainingMin))
    reply += `, roughly ${mins} minute${mins === 1 ? '' : 's'} away by road`
  }
  return `${reply}.`
}

const FATIGUE_RE =
  /\b(tired|sleepy|drowsy|exhausted|fatigued|dozy|yawning)\b|\b(falling|about to fall|gonna fall|going to fall)\b.*\b(asleep|sleep)\b|\bcan'?t (keep|hold) (my )?eyes open\b|\b(can'?t|cannot|can not|unable to)\s+(concentrate|focus|stay awake)\b|\b(losing|lost)\s+(my\s+)?(focus|concentration)\b|\beyes?\s+(are\s+|feel\s+)?(closing|heavy|dropping)\b|\b(need|want|have)\b.*\b(a\s+)?(rest|break|nap)\b|\btake a break\b|\b(so )?tired\b|\bneend\b|\bnind\b|\bthak\w*\b|\baankh\w* (lag|band|bhaari|bhari)\b|\b(ni?nd)\b|\b(surukku|sirukku)\b|\btired ah\b/
const SEVERE_FATIGUE_RE =
  /\b(falling|about to fall|gonna fall|going to fall)\b.*\b(asleep|sleep)\b|\bcan'?t (keep|hold) (my )?eyes open\b|\b(can'?t|cannot|can not|unable to)\s+(concentrate|focus|stay awake)\b|\b(losing|lost)\s+(my\s+)?(focus|concentration)\b|\bnodding off\b|\bstruggling to keep (my )?eyes open\b/
const SIGNIFICANT_FATIGUE_RE =
  /\b(sleepy|drowsy|dozy|drowsiness|dozing)\b|\bexhausted\b|\beyes?\s+(are\s+|feel\s+)?(closing|heavy|dropping)\b|\b(neend aa|nind aa|aankh\w* band|surukku|sirukku)\b/

/** 'severe' (pull over & stop) vs 'tired' (plan a break) vs null. */
export function fatigueSeverityClient(text: string): 'tired' | 'significant' | 'severe' | null {
  const t = (text || '').trim().toLowerCase()
  if (!t) return null
  const trigger = detectSleepTrigger(t)
  if (trigger) return trigger.severity === 'severe' ? 'severe' : 'significant'
  if (guardedPatternMatch([SEVERE_FATIGUE_RE], t)) return 'severe'
  if (guardedPatternMatch([SIGNIFICANT_FATIGUE_RE], t)) return 'significant'
  if (guardedPatternMatch([FATIGUE_RE], t)) return 'tired'
  return null
}

// Mirrors backend/app/services/intent.py place-search patterns. Category +
// natural-language request/locative framing (plurals, "on the way",
// "near my destination", "around here", ...) rather than rigid keywords.
const PLACE_CATEGORY = String.raw`caf(?:e|é)s?|coffee(?:\s+shops?)?|tea\s*(?:shops?|stalls?)?|chai|restaurants?|dhabas?|eater(?:y|ies)|food(?:\s+(?:joints?|places?))?|snacks?|breakfast|lunch|dinner|meals?|eat(?:ing)?|khana|rest\s+stops?|rest\s+areas?|service\s+areas?|lay-?bys?|truck\s+stops?|places?\s+to\s+(?:rest|stop|eat)|somewhere\s+to\s+(?:rest|stop|eat)|something\s+to\s+eat|anything\s+to\s+eat|petrol\s+pumps?|petrol\s+bunks?|fuel\s+stations?|gas\s+stations?|petrol|diesel|fuel|charging\s+stations?|ev\s+chargers?|chargers?|pharmac(?:y|ies)|medical\s+stores?|chemists?|dawai|atms?|hotels?|motels?|lodges?|parking|washrooms?|toilets?|restrooms?|baker(?:y|ies)|shops?|stores?|supermarkets?|grocer(?:y|ies)|hospitals?|clinics?|emergency\s+(?:rooms?|departments?|care|wards?)|trauma\s+cent(?:er|re)s?|drive[\s-]?throughs?`
const PLACE_REQUEST_VERB = String.raw`find|search(?:ing)?|look(?:ing)?\s+for|show|suggest|recommend|need|want|get\s+me|give\s+me|take\s+me\s+to|where(?:\s+(?:can|could|should|do|is|are|will|might|to))?|grab|stop\s+(?:at|by)|pull\s+over\s+(?:at|by)|do\s+you\s+have|can\s+i\s+get|could\s+i\s+get`
const PLACE_QUALIFIER = String.raw`nearby|near\s+me|near\s+us|around\s+here|around\s+me|close\s+by|close\s+to\s+(?:me|here)|near\s+(?:my\s+|the\s+|our\s+)?destination|close\s+to\s+(?:my\s+|the\s+|our\s+)?destination|on\s+(?:my\s+|the\s+|our\s+)?(?:route|way)|along\s+(?:my\s+|the\s+|our\s+)?(?:route|way)|ahead(?:\s+on\s+(?:my\s+|the\s+|our\s+)?(?:route|way))?|open\s+now|right\s+now|near\s+[a-z][a-z\s'.-]{1,30}`
const PLACE_RE = new RegExp(
  [
    String.raw`\b(?:${PLACE_REQUEST_VERB})\b.*\b(?:${PLACE_CATEGORY})\b`,
    String.raw`\b(?:${PLACE_CATEGORY})\b.*\b(?:${PLACE_QUALIFIER})\b`,
    String.raw`\b(?:${PLACE_QUALIFIER})\b.*\b(?:${PLACE_CATEGORY})\b`,
    String.raw`^\s*(?:(?:any|some|good|best|are\s+there|is\s+there|do\s+you\s+know|do\s+you\s+have|please|can\s+you|could\s+you|suggest|recommend)\s+)*(?:${PLACE_CATEGORY})\s*(?:please|around|nearby|near\s+me|around\s+here)?\s*[?.!]*\s*$`,
    String.raw`\b(?:open now|nearby|near me|near us|on my route|along my route|ahead on my route|on the way|along the way|near destination|near my destination)\b`,
    String.raw`\b(take|need|want|have)\b.*\b(a\s+)?(?:break|rest|nap)\b`,
    String.raw`\b(hungry|starving)\b`,
    String.raw`\b(coffee|chai|khana|petrol|dawai|dukaan|hotel)\b.*\b(kahan|paas|aage|dhoondo|dikhao)\b`,
  ].join('|'),
)

/** True when the utterance asks for live place/business discovery. */
const SELECTION_REFERENCE_RE = new RegExp(
  [
    String.raw`\b(?:let'?s|let us|go|take me|drive me|navigate|head|select|choose)\b.*\b(?:first|second|third|fourth|fifth|last|\d+(?:st|nd|rd|th)?)\b`,
    String.raw`\b(?:go there|take me there|let'?s go there|head there|navigate there)\b`,
    String.raw`\b(?:that|this)\s+(?:one|place|cafe|restaurant|stop|shop)\b`,
    String.raw`\b(?:that'?s the one|sounds good,? let'?s go|okay,? let'?s go|yes,? let'?s go)\b`,
  ].join('|'),
)

/** True when the utterance only points at a previously listed place. */
export function isPlaceSelectionClient(text: string): boolean {
  return SELECTION_REFERENCE_RE.test((text || '').toLowerCase())
}

export function isPlaceSearchClient(text: string): boolean {
  if (isPlaceSelectionClient(text)) return false
  return PLACE_RE.test((text || '').toLowerCase())
}

/** Requests to talk more, share a fact/story, ask a question or discuss a
 *  topic. Ordinary companionship does not imply fatigue or emergency. */
export function isCompanionshipRequestClient(text: string): boolean {
  const t = (text || '').trim()
  if (!t) return false
  return [
    /\b(?:talk|chat)\b.*\b(?:to me|with me|more|a bit|a little|something|anything)\b/i,
    /\b(?:tell|share|give)\b.*\b(?:something|anything|some|a|fun)\b.*\b(?:interesting|facts?|stor(?:y|ies)|trivia|joke)\b/i,
    /\b(?:tell|share|give)\b.*\b(?:a\s+)?(?:short\s+)?(?:story|tale|kahani)\b/i,
    /\bfun\s+facts?\b/i,
    /\bask me\b.*\b(?:something|anything|a question|interesting)\b/i,
    /\b(?:let'?s|i want to|i'd like to|can we)\s+(?:talk|chat)\s+about\b/i,
    /\b(?:talk|tell me)\s+about\s+(?:space|technology|tech|science|history|animals|ocean|food|india|cricket|movies|music|travel|sports|nature|the world|anything)\b/i,
    /\b(?:tell|say)\s+(?:me\s+)?something\s+about\s+(?:space|technology|tech|science|history|animals|ocean|food|india|cricket|movies|music|travel|sports|nature|the world|anything)\b/i,
    /\bkeep me company\b/i,
    /\b(?:tell|say)\s+(?:me\s+)?something\s+(?:interesting|new|fun)\b/i,
    /\b(?:tell|share)\s+some\s+fun\s+facts?\b/i,
    /\b(?:tell|say|share|give)\s+(?:me\s+)?(?:another|one more|more)\b/i,
    /\b(?:tell me more|what else|anything else|another one|keep going)\b/i,
    /\b(?:stay|keep)\s+(?:with me|me company)\b/i,
    /\bconversation\b/i,
    /\b(?:i'?m\s+)?bored\b/i,
  ].some((re) => re.test(t))
}

const DESTINATION_RE =
  /\bhow far\b.*\b(destination|from here|to go|left|away|there)\b|\bhow far (am i|are we)\b|\bhow (many|much) (kilometers?|kilometres?|km|miles?)\b.*\b(left|remaining|to go|further|farther)\b|\b(remaining|left)\b.*\b(distance|kilometers?|kilometres?|km|miles?)\b|\bhow long\b.*\b(reach|get there|destination|arrive)\b|\bwhen will (i|we)\b.*\b(reach|arrive|get there)\b|\b(eta|estimated time of arrival|arrival time)\b|\b(kitn[aei])\s+(door|dur)\b|\bkitn[aei]\s+(km|kilometer|distance)\b.*\b(bacha|baaki|baki|door|dur)\b/

/** Client-side intent mirror of backend app/services/intent.py — used for
 *  offline prompt/action decisions. Safety-critical intents always win. */
export function classifyIntentClient(text: string): string {
  const t = (text || '').trim().toLowerCase()
  if (!t) return 'GENERAL_CONVERSATION'
  // Emergency (severe symptoms, crashes, explicit calls for help) always wins.
  if (isEmergencyDisclosure(t)) {
    return 'EMERGENCY'
  }
  // Dizziness is a medical-safety hospital search, never a cafe/rest stop.
  if (isMedicalSafetyDisclosure(t) || detectSleepTrigger(t)?.kind === 'dizzy') {
    return 'MEDICAL_SAFETY'
  }
  if (detectSleepTrigger(t)) {
    return 'FATIGUE_DISCLOSURE'
  }
  if (guardedPatternMatch([FATIGUE_RE], t)) {
    return 'FATIGUE_DISCLOSURE'
  }
  if (/\b(safer|alternative|different|another|better)\b.*\broute\b/.test(t) || /\breroute\b/.test(t) || /\b(change|switch)\b.*\broute\b/.test(t) || /\broute\b.*\b(change|switch)\b/.test(t) || /\bavoid\b.*\b(road|route|area|traffic)\b/.test(t) || /\b(doosra|dusra|safer)\b.*\b(rasta|road)\b/.test(t)) {
    return 'ROUTE_REQUEST'
  }
  if (/\b(safe|risky|dangerous|hazard|risk)\b.*\b(road|route|ahead|here|segment|stretch)\b/.test(t) || /\bsafety score\b/.test(t) || /\bkhatra\b/.test(t) || /\b(how|what)\b.*\b(safe|risky|risk)\b/.test(t) || /\b(road|route)\b.*\b(risk|danger|hazard)\b/.test(t)) {
    return 'SAFETY_QUERY'
  }
  if (/\bplay\b.*\b(music|song|songs|something|audio)\b/.test(t) || /\b(music|song)\b.*\b(play|please|chalao|bajao|lao)\b/.test(t) || /\bsome music\b/.test(t)) {
    return 'MUSIC_REQUEST'
  }
  if (
    /\bswitch\b.*\b(?:to|language)\b/.test(t) ||
    /\bspeak\b.*\b(hindi|tamil|telugu|kannada|malayalam|marathi|bengali|gujarati|punjabi|odia|english)\b/.test(t) ||
    /\b(hindi|tamil|telugu|kannada|malayalam|marathi|bengali|gujarati|punjabi|odia|english)\b.*\b(mein|me)\b.*\b(baat|batao|bolo)\b/.test(t) ||
    /\b(baat|batao|bolo)\b.*\b(hindi|tamil|telugu|kannada|malayalam|marathi|bengali|gujarati|punjabi|odia|english)\b.*\b(mein|me)\b/.test(t) ||
    /\btamil (la|il|le)\b/.test(t) ||
    /\benglish please\b/.test(t) ||
    /\bhindi mein\b/.test(t) ||
    /\b(hindi|tamil|telugu|kannada|malayalam|marathi|bengali|gujarati|punjabi|odia|english)\b.*\b(mein|me|la|il|le|please)\b/.test(t)
  ) {
    return 'LANGUAGE_SWITCH'
  }
  if (
    /\b(?:resume|continue|go back|head back|return)\b.*\b(?:journey|trip|drive|route|destination|original\s+(?:destination|route|journey))\b/.test(t) ||
    /\blet'?s\s+(?:continue|resume|go back|head back|keep going|move on)\b/.test(t) ||
    /\b(?:ready|good|okay|ok|time)\s+to\s+(?:continue|resume|go|leave|move)\b/.test(t) ||
    /\bresume\s+(?:my\s+)?(?:journey|drive|trip|route|navigation)\b/.test(t) ||
    /\bcontinue\s+to\s+(?:my|the|our)\s+(?:original\s+)?destination\b/.test(t) ||
    /\bback\s+to\s+(?:my|the|our)\s+(?:original\s+)?(?:destination|journey|route|trip)\b/.test(t)
  ) {
    return 'RESUME_JOURNEY'
  }
  if (
    /\b(?:cancel|skip|forget|dismiss)\s+(?:the\s+|this\s+|my\s+)?(?:temporary\s+)?(?:cafe|cafe\s+stop|restaurant|stop|place|detour|break)\b/.test(t) ||
    /\b(?:stop|break)\s+(?:is\s+)?(?:cancelled|cancel(?:led)?)\b/.test(t)
  ) {
    return 'CANCEL_STOP'
  }
  if (
    /\b(?:change|set|make|update|replace)\b.*\b(?:destination|journey|trip)\b.*\bto\b/.test(t) ||
    /\bnew\s+(?:permanent\s+)?destination\b/.test(t)
  ) {
    return 'DESTINATION_CHANGE'
  }
  // Place selections are list references (position/pronoun), never a plain
  // named destination: a new name may be a permanent destination and is
  // resolved against the latest search results by the backend.
  if (
    /\b(?:let'?s|let us|go|take me|drive me|navigate|head|select|choose)\b.*\b(?:first|second|third|fourth|fifth|last|one|two|three|four|five|\d+(?:st|nd|rd|th)?)\b/.test(t) ||
    /\b(?:option|number|choice)\s*(?:#|number)?\s*(?:one|two|three|four|five|first|second|third|fourth|fifth|last|\d+(?:st|nd|rd|th)?)\b/.test(t) ||
    /\b(?:go there|take me there|let'?s go there|head there|navigate there)\b/.test(t) ||
    /\b(?:that|this)\s+(?:one|place|cafe|restaurant|stop|shop)\b/.test(t) ||
    /\b(?:that'?s the one|sounds good,? let'?s go|okay,? let'?s go|yes,? let'?s go)\b/.test(t)
  ) {
    return 'PLACE_SELECTION'
  }
  if (PLACE_RE.test(t)) {
    return 'PLACE_SEARCH'
  }
  if (DESTINATION_RE.test(t)) {
    return 'DESTINATION_QUERY'
  }
  if (isCompanionshipRequestClient(t)) {
    return 'COMPANIONSHIP'
  }
  return 'GENERAL_CONVERSATION'
}

/**
 * Words that indicate a short driver answer rather than the assistant's own
 * voice. A language name is deliberately included even when the prompt lists
 * that same language ("English ... Malayalam ..."): the driver saying
 * "English" is a reply, not an echo of the prompt.
 */
const ANSWER_WORD_RE =
  /\b(?:english|hindi|tamil|telugu|kannada|malayalam|marathi|bengali|gujarati|punjabi|odia|yes|no|yeah|yep|sure|okay|ok|thanks|thank|one|two|three|four|five|second|third|fourth|fifth|last|resume|please)\b/i

function normalizeSpeechText(t: string): string {
  return (t || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function speechWords(t: string): string[] {
  return normalizeSpeechText(t).split(/\s+/).filter(Boolean)
}

function hasAnswerCue(text: string): boolean {
  return ANSWER_WORD_RE.test(normalizeSpeechText(text))
}

/**
 * Longest-common-subsequence alignment between the driver transcript and the
 * current TTS text. Returns the transcript words that do NOT participate in
 * the alignment: the non-echo remainder. If the remainder is empty the
 * transcript is (at worst) a fragment/verbatim copy of the prompt.
 */
function echoRemainder(driver: string[], tts: string[]): string[] {
  const n = driver.length
  const m = tts.length
  if (n === 0 || m === 0) return driver.slice()
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] =
        driver[i] === tts[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const kept = new Array<boolean>(n).fill(false)
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (driver[i] === tts[j]) {
      kept[i] = true
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++
    } else {
      j++
    }
  }
  return driver.filter((_, idx) => !kept[idx])
}

export type TtsEchoVerdict = 'echo' | 'genuine'

/**
 * Decide whether a transcript is the assistant's own TTS echo or a genuine
 * driver utterance.
 *
 * Text overlap alone is NEVER enough to reject a short answer: "English",
 * "Malayalam", "Yes", "One", "Second one" and "Resume" all occur in (or are
 * valid replies to) the prompt. Instead:
 *   - short answer cues are always genuine;
 *   - long transcripts are compared against the prompt with an LCS alignment;
 *     words that are not part of the prompt are the driver's contribution and
 *     make the transcript genuine (this handles "prompt + English" and a
 *     swapped language name);
 *   - a transcript that is fully contained in the prompt is treated as echo
 *     unless the driver speech-onset detector fired during playback, in which
 *     case a non-exact transcript is still accepted.
 *
 * The caller should pass `speechStartDuringTts` when the transport observed a
 * speech onset while TTS was active (mic VAD / recognizer onset).
 */
export function classifyTtsEcho(
  driverText: string,
  ttsText: string,
  opts: { speechStartDuringTts?: boolean } = {},
): TtsEchoVerdict {
  const driver = speechWords(driverText)
  const tts = speechWords(ttsText)
  if (driver.length === 0) return 'echo'
  if (tts.length === 0) return 'genuine'

  // Short, explicit answers must survive even when the word appears in the
  // prompt. Cap the length so a long echo that happens to contain a language
  // name is still judged by its remainder below.
  if (driver.length <= 4 && hasAnswerCue(driverText)) return 'genuine'

  const residual = echoRemainder(driver, tts)
  if (residual.length === 0) return 'echo'

  // Short transcript with any non-prompt word: the remainder is the driver's
  // contribution (e.g. "Check cafes" against a prompt containing "check").
  // Do not require a long transcript or an 8-char residual to accept it.
  if (driver.length <= 4 && residual.length > 0) return 'genuine'

  const residualText = residual.join(' ')
  if (opts.speechStartDuringTts) return 'genuine'
  if (hasAnswerCue(residualText)) return 'genuine'
  if (driver.length >= 5) return 'genuine'
  if (residual.length >= 2) return 'genuine'
  if (residualText.length >= 8) return 'genuine'
  return 'echo'
}

/**
 * True when a recognized utterance is really the assistant's OWN voice
 * echoing back through the microphone (the TTS coming out of the speakers).
 * Used by the barge-in filter so the assistant never cuts itself off — only
 * speech that does NOT match what is currently being spoken counts as a
 * genuine driver interruption. Works across scripts (Devanagari, Tamil, ...).
 */
export function isTtsEcho(driverText: string, ttsText: string): boolean {
  return classifyTtsEcho(driverText, ttsText) === 'echo'
}

/**
 * True when an interim (partial) transcript looks like the assistant's own
 * voice echoing back while TTS is playing. Short answers and answer cues are
 * never treated as echo, even when their words appear in the prompt; longer
 * fragments that are fully contained in the prompt still are.
 */
export function isInterimTtsEcho(interimText: string, ttsText: string): boolean {
  return classifyTtsEcho(interimText, ttsText) === 'echo'
}

/** BCP-47 target when the utterance is a language switch. */
const LANGUAGE_ALIASES: Record<string, string> = {
  english: 'en-IN',
  hindi: 'hi-IN',
  tamil: 'ta-IN',
  telugu: 'te-IN',
  kannada: 'kn-IN',
  malayalam: 'ml-IN',
  marathi: 'mr-IN',
  bengali: 'bn-IN',
  gujarati: 'gu-IN',
  punjabi: 'pa-IN',
  odia: 'od-IN',
}

export function targetLanguage(text: string): string | null {
  const t = (text || '').toLowerCase()
  for (const [alias, code] of Object.entries(LANGUAGE_ALIASES)) {
    if (
      new RegExp(`\\b(switch|speak|talk|bolo|batao|baat)\\b.*\\b${alias}\\b`).test(t) ||
      new RegExp(`\\b${alias}\\b.*\\b(mein|me|la|il|le|please)\\b`).test(t)
    ) {
      return code
    }
  }
  return null
}
