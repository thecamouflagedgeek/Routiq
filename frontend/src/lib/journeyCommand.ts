/**
 * Spoken requests to start a trip, look at its route first, or watch the demo.
 *
 * Only says what was asked for. Where the places are and what may start is
 * decided in journeyVoice.ts. Anything unclear returns null, so place searches,
 * stops and picks from a list keep going to the server.
 */
export type JourneyAction = 'START_NAVIGATION' | 'ROUTE_PREVIEW' | 'DEMO_DRIVE'

export interface JourneyCommand {
  action: JourneyAction
  /** Where to, as spoken; null when no place was named. */
  destination: string | null
  /** A named starting point; null for "from here" or when none was named. */
  origin: string | null
  /** "from my location", "from here". */
  fromHere: boolean
  /** "Start navigation", not only "take me to": while driving the second may mean a stop. */
  explicit: boolean
}

/** Speech recognition rarely gets "demo drive" right the first time. */
const DEMO_HEARD = /\b(?:d[aeiou]*h?m+[aeiou]+|demmo|devo|memo|nemo|them ?o|the mo(?:re)?|test|practi[cs]e|trial)\s+(?:drives?|drive mode|dry|dri|ride|mode|dive)\b/iu
const DEMO = /\b(?:demo|demonstration|simulated|simulation|simulate)\b|\bhow (?:does )?(?:the |this |your )?navigation (?:work|works|looks)\b|डेमो/iu
const PREVIEW = [
  /\bpreview\b|प्रीव्यू/iu,
  /\b(?:show|see|view|look at|display)(?:\s+(?:me|us))?(?:\s+(?:the|my|our|a|all|full|whole|entire|available|possible|planned|other|alternative))*\s+(?:routes?|journey|trip|way|directions)\b/i,
  /\b(?:how|what)\b.*\b(?:route|journey|trip|drive)\b.*\blooks?\b/i,
  /\bwhat\s+(?:are\s+)?(?:the\s+|my\s+)?(?:available\s+|possible\s+)?routes\b|\broutes\s+(?:are\s+)?available\b/i,
  /(?:रास्ता|रूट|route|rasta)\s*(?:दिखा|dikha)/iu,
]
/** Questions about the route, the past, or one other route: not a preview. */
const NOT_PREVIEW = /\b(?:traffic|hazards?|risks?|risky|safe|safer|safety|danger\w*|weather|potholes?|history|memor\w+|photos?|different|better|another|(?:alternative|other) route)\b/i
const START = /\b(?:start|begin|commence|launch|activate)\s+(?:(?:the|my|our|a|this|live|real)\s+)*(?:navigation|navigating|navigate|journey|trip|drive|driving|ride|route|guidance|directions|travel)\b|(?:नेविगेशन|सफ़?र|यात्रा|जर्नी|ट्रिप)\s*(?:शुरू|चालू|स्टार्ट)|\b(?:navigation|safar|yatra)\s+(?:shuru|chalu)\b/iu
/** "Begin from my location please", "let's start": the trip on screen is meant. */
const BEGIN = /^(?:(?:please|okay|ok|now|so|yes|alright|just|can you|could you|will you|let'?s|let us|i want to|i'd like to)\s+)*(?:start|begin|commence|go)(?:\s+(?:it|now|please|moving|going|driving|travelling|traveling|off|right away))*(?=$|\s+(?:from|to|towards)\b)|^(?:चलो\s+)?(?:शुरू|स्टार्ट|shuru|start)\s+(?:करो|करें|करिए|कीजिए|कर\s*दो|karo|kar\s*do|kijiye)$/iu
const GO = /\b(?:take|drive|bring|get|guide)\s+(?:me|us)\s+(?=to\b|from\b|home\b)|\bnavigate\b|\bdirections\s+(?=to\b|from\b)|\b(?:(?:want|need|like|have)\s+to|wanna|let'?s|let us)\s+(?:go|get|travel|drive)\s+(?=to\b|from\b|home\b)|^(?:go|drive|head)\s+(?=to\b|from\b|home\b)/i
const HINDI_GO = /^(?:(?:मुझे|मुझको|हमें|mujhe|mujhko|hume|hame)\s+)?(?:(.+?)\s+(?:से|se)\s+)?(.+?)(?:\s+(?:तक|tak|को|ko))?\s+(?:ले\s*च\S*|le\s*chal\S*|जाना\s+(?:है|चाहत\S*(?:\s+\S+)?)|ja+na\s+(?:hai|chaht\S*(?:\s+\S+)?))$/iu
const HINDI_TO = /^(?:(?:मुझे|mujhe)\s+)?(?:(.+?)\s+(?:से|se)\s+)?(.+?)\s+(?:तक|tak|का|की|के लिए|ka|ki|ke liye)\s+/iu

const REFUSED = /^(?:(?:please|can you|could you)\s+)*(?:stop|end|cancel|exit|quit|pause|close|resume|continue|report)\b|\b(?:don'?t|do not|never|not)\s+(?:\w+\s+){0,2}?(?:start|begin|show|take|navigate|go|want)\b|मत|नहीं|\bnahi\b/iu
const ASKING = /^(?:when|why|how long|how far|what time|should i|is it|did|have)\b/i
const HERE = /^(?:(?:my|the|our)\s+)?(?:(?:current|present|live|exact)\s+)?(?:location|position|place)$|^(?:right\s+)?here$|^where\s+(?:i am|i'm|we are)(?:\s+(?:right\s+)?now)?$|^this\s+(?:place|location|spot)$|^(?:(?:मेरी|मेरे|अपनी|meri|mere)\s+)?(?:लोकेशन|जगह|location|यहाँ|यहां|yahan)$/iu
/** Kinds of places, picks from a list and other things that are not the name of a place. */
const NOT_A_NAME = /^(?:(?:the\s+)?(?:nearest|closest|next|first|second|third|fourth|fifth|last|other)\b.*|(?:a|an|some|any|another|nearby|somewhere|anywhere|someplace)\b.*|(?:number|option)\b.*|(?:that|this|it|there|them|one|two|three|sleep|bed|वहाँ|वहां|wahan|आगे|aage)(?:\s+(?:one|place|cafe|restaurant|stop|shop|hospital))?|(?:the\s+|my\s+)?(?:hospital|clinic|caf[eé]|coffee|restaurant|food|petrol|petrol pump|fuel|gas station|parking|car park|rest stop|rest area|hotel|atm|pharmacy|bathroom|washroom|toilet|restroom|shop|अस्पताल|हॉस्पिटल|पेट्रोल पंप|ढाबा|ढाबे|होटल|aspatal|dhaba)s?(?:\s+(?:nearby|near me|near here|around here))?)$/iu
const CURRENT_END = /^(?:my|the|our)?\s*(?:original\s+|final\s+)?destination$/i

function tidy(name: string): string {
  let t = name.trim().replace(/^[\s,.!?।]+|[\s,.!?।]+$/g, '')
  for (let before = ''; before !== t;) {
    before = t
    t = t
      .replace(/[\s,.!?।]+(?:please|now|right now|right away|immediately|today|for me|thanks|thank you|by car|first|will look|would look|looks?(?: like)?)$/i, '')
      .replace(/[\s,]+(?:before (?:starting|i|we|going|you)\b.*|and (?:then )?(?:show|tell|start|find|also|let|give|keep|talk)\b.*|without (?:starting|driving)\b.*)$/i, '')
      .replace(/^(?:get|go|reach|be|drive|travel)\s+(?:to\s+)?/i, '')
      .trim()
  }
  return /^(?:घर|ghar)$/iu.test(t) ? 'home' : t
}

/** The two ends in "from A to B", "to B from A", "to B". */
function ends(rest: string): { from: string; to: string } {
  const both = /\bfrom\s+(.+?)\s+(?:to|towards|till)\s+(.+)$/i.exec(rest)
  if (both) return { from: tidy(both[1]), to: tidy(both[2]) }
  const turned = /\b(?:to|towards|for)\s+(.+?)\s+(?:starting\s+)?from\s+(.+)$/i.exec(rest)
  if (turned) return { from: tidy(turned[2]), to: tidy(turned[1]) }
  const to = /\b(?:to|towards|for)\s+(.+)$/i.exec(rest)
  if (to) return { from: '', to: tidy(to[1]) }
  const from = /\bfrom\s+(.+)$/i.exec(rest)
  return { from: from ? tidy(from[1]) : '', to: /^\W*(?:\w+\s+){1,3}home\b/i.test(rest) ? 'home' : '' }
}

export function parseJourneyCommand(text: string): JourneyCommand | null {
  const said = (text || '').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim().replace(/[.!?।]+$/, '')
  if (!said || REFUSED.test(said)) return null

  let action: JourneyAction
  let match: RegExpExecArray | null
  let explicit = true
  if ((match = DEMO.exec(said) ?? DEMO_HEARD.exec(said))) {
    if (/\b(?:emergency|accident|sleep|alarm)\b/i.test(said)) return null
    action = 'DEMO_DRIVE'
  } else if (!NOT_PREVIEW.test(said) && (match = PREVIEW.map(p => p.exec(said)).find(Boolean) ?? null)) {
    action = 'ROUTE_PREVIEW'
  } else {
    if (ASKING.test(said)) return null
    action = 'START_NAVIGATION'
    match = START.exec(said) ?? BEGIN.exec(said)
    // "Go to Bandra" on a drive may be a stop, and "go" alone says too little.
    if (match && /\bgo$/i.test(match[0]) && !/\bfrom\b/i.test(said)) match = null
    if (!match) {
      explicit = false
      match = GO.exec(said)
    }
  }

  let found = match ? ends(said.slice(match.index)) : { from: '', to: '' }
  if (!found.to) {
    const hindi = match && action !== 'START_NAVIGATION' ? HINDI_TO.exec(said) : HINDI_GO.exec(said)
    if (hindi) found = { from: tidy(hindi[1] ?? ''), to: tidy(hindi[2]) }
    else if (!match) return null
  }
  if (CURRENT_END.test(found.to)) found.to = ''
  // "Take me to a cafe" and "go to the second one" are searches and picks.
  if (found.to && (NOT_A_NAME.test(found.to) || HERE.test(found.to))) return null
  // "Navigate" or "take me" with no place says too little to act on.
  if (!found.to && !explicit && !/^navigate$/i.test(said)) return null
  const fromHere = HERE.test(found.from)
  return { action, destination: found.to || null, origin: found.from && !fromHere ? found.from : null, fromHere, explicit }
}

/** The answer to "Where would you like to go?", or null when it is another request. */
export function spokenPlace(text: string): string | null {
  const t = tidy((text || '').replace(/^(?:to|i want to go to|it'?s|umm?|uh)\s+/i, ''))
  if (!t || t.split(/\s+/).length > 7 || NOT_A_NAME.test(t) || HERE.test(t)) return null
  if (/^(?:find|search|how|what|when|where|why|who|show|tell|talk|report|save|play|is|are|can|could|do|i|i'm|yes|no|okay|ok|stop|repeat|thanks|thank)\b/i.test(t)) return null
  return t
}
