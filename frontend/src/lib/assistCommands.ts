import { formatDistance, formatMinutes, type RouteHazard } from './geo.ts'
import { closest } from './soundsLike.ts'
import { warningLabel } from './warnings.ts'

/** Requests answered from the journey itself, without asking the server. */
export type LocalCommand =
  | { kind: 'time' | 'hazards' | 'save' | 'tired' | 'end' }
  | { kind: 'go'; name: string }

/** Words the commands below depend on, and what a misheard one is corrected to. */
const VOCABULARY = ['hazard', 'hazards', 'warning', 'warnings', 'pothole', 'potholes', 'danger', 'dangers', 'ahead', 'route',
  'location', 'remaining', 'arrive', 'navigate', 'tired', 'sleepy', 'drowsy', 'exhausted']

/** What was asked, first as it was heard, then with misheard words put right. */
export function localCommand(text: string): LocalCommand | null {
  return command(text) ?? command(text.replace(/[a-z]+/gi, word => closest(word, VOCABULARY) ?? word))
}

function command(text: string): LocalCommand | null {
  const t = text.toLowerCase().replace(/[.,!?।]/g, ' ').replace(/\s+/g, ' ').trim()
  if (/^((thanks?( you)?|ok(ay)?) )?(that'?s all|that is all|bye|goodbye|never ?mind|you can go|stop talking)( routiq)?$/.test(t)) return { kind: 'end' }
  if (/\bsave\b.*\b(place|location|spot|here|this)\b|जगह (सेव|याद)|सेव कर/.test(t)) return { kind: 'save' }
  if (/\b(how (much|long)|when)\b.*\b(time|long|left|remain\w*|arrive|reach|get there|away)\b|\btime (left|remaining)\b|\beta\b|\bhow far (is it|am i|to go|left|until)\b|कितना (समय|टाइम)|कितनी देर|कब पहुँच/.test(t)) return { kind: 'time' }
  if (/\b(hazards?|warnings?|potholes?|dangers?)\b.*\b(ahead|route|road|way|near\w*|here)\b|\bwhat'?s ahead\b|आगे (कोई )?(खतर|गड्ढ|हैज)|हैज\u093c?ा?र्ड.*(अहेड|आगे|रूट|रोड)/.test(t)) return { kind: 'hazards' }
  if (/\b(i'?m|i am|feeling|getting|feel)\b.*\b(tired|sleepy|drowsy|exhausted)\b|नींद आ|थक गय/.test(t)) return { kind: 'tired' }
  const go = /\b(?:take me|navigate|drive|go|route)\s+(?:to\s+)?(?:my\s+)?(.+)$/.exec(t)
  return go ? { kind: 'go', name: go[1] } : null
}

export function timeAnswer(trip: { remaining_s: number; remaining_m: number } | null, destination: string, hindi: boolean, now = Date.now()): string {
  if (!trip) return hindi ? 'अभी कोई यात्रा चालू नहीं है।' : 'You are not navigating right now. Start navigation and I can tell you.'
  const minutes = formatMinutes(Math.max(1, Math.ceil(trip.remaining_s / 60)))
  const left = formatDistance(trip.remaining_m)
  const arrival = new Date(now + trip.remaining_s * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return hindi
    ? `लगभग ${minutes} और ${left} बाकी है। आप ${arrival} तक पहुँचेंगे।`
    : `About ${minutes} and ${left} left to ${destination || 'your destination'}. You should arrive around ${arrival}.`
}

/** Only warnings Routiq really knows about, and it says that there may be others. */
export function hazardsAnswer(hazards: RouteHazard[], drivenM: number, hindi: boolean): string {
  const ahead = hazards.filter(h => h.along_m > drivenM)
  if (!ahead.length) {
    return hindi ? 'आगे कोई दर्ज खतरा नहीं है, फिर भी ध्यान से चलाएँ।' : 'I know of no warnings ahead on your route. Stay alert, not everything is reported.'
  }
  const [next] = ahead
  const more = ahead.length - 1
  const what = warningLabel(next)
  if (next.source === 'user' && next.status) {
    const distance = formatDistance(next.along_m - drivenM)
    const confidence = Math.round((next.confidence ?? 0) * 100)
    const impact = next.risk_points
      ? ' Its severity and proximity lower the estimated segment score by ' + next.risk_points + ' points.'
      : ' This is not official verification.'
    return hindi ? distance + ' आगे ' + what + ' की सामुदायिक रिपोर्ट है। अनुमानित विश्वास ' + confidence + ' प्रतिशत है।'
      : 'Drivers reported ' + what + ' ' + distance + ' ahead. The report is ' + next.status + ' with ' +
        confidence + '% estimated confidence.' + impact
  }
  const far = formatDistance(next.along_m - drivenM)
  return hindi
    ? `अगली चेतावनी ${far} आगे है: ${what}।${more ? ` उसके बाद ${more} और हैं।` : ''}`
    : `${what} in ${far}.${more ? ` There ${more === 1 ? 'is 1 more warning' : `are ${more} more warnings`} after that.` : ' That is the only one I know of.'}`
}

/** True when the microphone most likely picked up Routiq's own voice. */
export function isEcho(heard: string, spoken: string): boolean {
  // Transcripts may write "I'm" as "I am", so compare the long forms.
  const words = (s: string) => s.toLowerCase().replace(/’/g, "'")
    .replace(/'m\b/g, ' am').replace(/'re\b/g, ' are').replace(/'s\b/g, ' is').replace(/'ll\b/g, ' will')
    .replace(/[^\p{L}\p{N}\s]/gu, '').split(/\s+/).filter(Boolean)
  const said = new Set(words(spoken))
  const got = words(heard)
  return got.length >= 2 && got.filter(w => said.has(w)).length / got.length >= 0.75
}
