/**
 * Company for a sleepy or unwell driver who has not stopped yet: a few calm
 * words, one short fact, where to stop. Built in, so it is instant and works
 * without internet. It never asks a question, plays a game or offers talk as a
 * reason to drive on; every reply ends with stopping.
 */
import type { StopAhead } from '../services/fatigue/attention.ts'
import { stopLine } from './checkInTalk.ts'
import { shortFact, type CompanionHistoryItem } from './companionship.ts'

export type SupportRequest = 'stop' | 'fact' | 'nervous' | 'talk'

const WHERE_TO_STOP = /\b(?:where|how far|how long|nearest|closest|next|find|any|is there)\b.*\b(?:(?:place|places|somewhere|spot|point|area)\s+(?:to|for|where i can)\s+(?:safely\s+)?(?:stop|stopping|park|parking|pull over|rest)|(?:stopping|resting|parking)\s+(?:point|place|spot|area)|rest\s+(?:stop|area))\b|\bwhere\b.*\b(?:can|should|could)\s+(?:i|we)\s+(?:safely\s+)?(?:stop|park|pull over)\b|(?:कहाँ|कहां|कितनी दूर).*(?:रुक|रोक|पार्क)|(?:रुकने|पार्किंग).*(?:कहाँ|कहां|कितनी दूर)|\b(?:kahan|kitni door|kitna door)\b.*\b(?:ruk\w*|rok\w*|parking)\b/iu
const TALK = /\b(?:talk|talking|chat|chatting)\b.*\b(?:to|with) me\b|\b(?:keep|continue|start)\s+(?:talking|chatting)\b|\b(?:talk|chat)\b.*\b(?:while|until|till|a bit|a little|a while)\b|\b(?:stay with me|keep me company|say something|let'?s (?:talk|chat)|can we (?:talk|chat)|i(?:'m| am) (?:feeling )?(?:lonely|alone|bored))\b|(?:मुझसे|मेरे साथ)\s*(?:थोड़ी\s*)?(?:बात|बातें)|बात(?:ें)?\s*कर|\bbaat(?:ein|en)?\s+kar/iu
const FACT = /\b(?:fun\s+)?facts?\b|\btrivia\b|\bstor(?:y|ies)\b|\b(?:tell|share|give|say)\b.*\b(?:something|anything|another|one more|more|joke)\b|\b(?:something|anything)\s+interesting\b|\btell me about\b|रोचक|दिलचस्प|तथ्य|कहानी|कुछ (?:सुना|बता)|\bkuch (?:suna|bata)/iu
const NERVOUS = /\b(?:nervous|scared|anxious|worried|afraid|frightened|stressed|panick\w*|uneasy|not feeling great)\b|डर लग|घबरा|चिंता|\b(?:dar lag|ghabra)/iu
const NOT_NERVOUS = /\b(?:not|no longer|n't)\s+(?:\w+\s+){0,2}(?:nervous|scared|anxious|worried|afraid|stressed)\b/i

/** What a driver who still has to stop is asking for, or null for anything else. */
export function supportRequest(text: string): SupportRequest | null {
  const t = (text || '').replace(/[’‘]/g, "'")
  // "Keep talking while I find somewhere to stop" asks for company.
  const talk = TALK.test(t)
  if (WHERE_TO_STOP.test(t) && !talk) return 'stop'
  if (NERVOUS.test(t) && !NOT_NERVOUS.test(t)) return 'nervous'
  if (FACT.test(t)) return 'fact'
  return talk ? 'talk' : null
}

interface Situation {
  language: string
  /** The next stop on record; undefined when none was looked up, null when none is known. */
  stop: StopAhead
  nearM: number
  /** Fighting sleep: no facts, only stopping. */
  severe: boolean
  history: CompanionHistoryItem[]
  /** How many of these replies came before, so the stop is described only now and then. */
  said: number
}

const isHindi = (language: string) => language.startsWith('hi')

/** First words of the reply when the driver asks for company while saying they are sleepy. */
export const withYou = (language: string) => isHindi(language) ? 'ज़रूर, मैं आपके साथ हूँ।' : 'Of course. I’m here with you.'

const STOP_FIRST = {
  en: [
    'Please stop at the first safe place you see.',
    'Getting safely off the road comes first.',
    'Keep looking for a safe place to stop, and rest there.',
  ],
  hi: [
    'पहली सुरक्षित जगह दिखते ही रुक जाइए।',
    'सबसे ज़रूरी है सुरक्षित जगह पर रुकना।',
    'रुकने की सुरक्षित जगह देखते रहिए, और वहाँ आराम कीजिए।',
  ],
}

export function supportReply(ask: SupportRequest, { language, stop, nearM, severe, history, said }: Situation): string {
  const hi = isHindi(language)
  const where = stopLine(language, stop, nearM)
  if (ask === 'stop') return where
  if (severe) return hi
    ? `मैं आपके साथ हूँ। अब और मत चलाइए, अभी सुरक्षित जगह पर रुकिए। ${stop ? where : ''}`.trim()
    : `I’m here with you. Please don’t drive any further than the first safe place. ${stop ? where : ''}`.trim()
  const first = ask === 'nervous'
    ? hi ? 'घबराना स्वाभाविक है। मैं आपके साथ हूँ, और कोई जल्दी नहीं है।' : 'That’s understandable. I’m here with you, and there’s no rush.'
    : ask === 'fact'
      ? `${hi ? 'ज़रूर।' : 'Of course.'} ${shortFact(history, language)}`
      : said % 2 ? `${hi ? 'मैं यहीं हूँ।' : 'I’m still with you.'} ${shortFact(history, language)}` : withYou(language)
  const lines = hi ? STOP_FIRST.hi : STOP_FIRST.en
  // Where the stop is: at first, when it is close, and now and then after that.
  const tellStop = stop && (said % 3 === 0 || stop.ahead_m <= nearM)
  return `${first} ${tellStop ? where : lines[said % lines.length]}`
}

/** After a dizzy driver was told to stop: brief company, and what opens the gate again. */
export function supportWhileAwaitingStop(ask: SupportRequest, situation: Situation): string {
  const hi = isHindi(situation.language)
  const reply = supportReply(ask, situation)
  return `${reply} ${hi ? 'रुकने के बाद कहिए: मैंने गाड़ी रोक दी है।' : 'Then confirm you are safely stopped by saying “I’ve pulled over.”'}`
}
