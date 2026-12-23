/** What Sleep Drive says for check-ins, warnings, breaks and rest. Built in, so it needs no internet. */
import type { NearStop, StopAhead, WarningReason } from '../services/fatigue/attention'

const isHindi = (language: string) => language.startsWith('hi')

/** Short, and never about being fit to drive: only how fast the answer comes matters. */
const QUESTIONS = {
  en: [
    'Quick check: how are you feeling?',
    'Are you still with me?',
    'How are your eyes, any heaviness?',
    'What colour is the vehicle nearest to you?',
    'Can you tell me what day it is?',
    'Is the road busy or quiet right now?',
    'How is the drive going?',
    'Have you yawned in the last few minutes?',
    'Is it bright or dark outside?',
    'Would you like a break soon?',
  ],
  hi: [
    'आप कैसा महसूस कर रहे हैं?',
    'आप मेरे साथ हैं ना?',
    'आँखें भारी तो नहीं लग रहीं?',
    'आपके सबसे पास वाली गाड़ी किस रंग की है?',
    'बताइए, आज कौन सा दिन है?',
    'अभी सड़क पर भीड़ है या खाली है?',
    'ड्राइव कैसी चल रही है?',
    'पिछले कुछ मिनटों में जम्हाई आई क्या?',
    'बाहर उजाला है या अंधेरा?',
    'थोड़ी देर में ब्रेक लेना चाहेंगे?',
  ],
}

export function checkInQuestion(language: string, asked: readonly string[], pick = Math.random()): string {
  const pool = isHindi(language) ? QUESTIONS.hi : QUESTIONS.en
  const fresh = pool.filter(q => !asked.includes(q))
  const from = fresh.length ? fresh : pool
  return from[Math.min(from.length - 1, Math.floor(pick * from.length))]
}

function far(m: number, hindi: boolean): string {
  if (m >= 1000) {
    const km = m >= 9500 ? String(Math.round(m / 1000)) : (m / 1000).toFixed(1).replace(/\.0$/, '')
    return hindi ? `${km} किलोमीटर` : `${km} ${km === '1' ? 'kilometre' : 'kilometres'}`
  }
  const near = Math.max(50, Math.round(m / 50) * 50)
  return hindi ? `${near} मीटर` : `${near} metres`
}

const called = (stop: NearStop, hindi: boolean) => stop.name
  // A pump listed only as "HP" needs the rest said.
  ? stop.name + (stop.kind === 'fuel' && !/petrol|pump|fuel|station|gas|cng|पंप/i.test(stop.name) ? hindi ? ' पेट्रोल पंप' : ' petrol pump' : '')
  : (stop.kind === 'fuel' ? hindi ? 'एक पेट्रोल पंप' : 'a petrol pump' : hindi ? 'एक पार्किंग' : 'a car park')
const capital = (text: string) => text[0].toUpperCase() + text.slice(1)

/** Where to stop. Says so when no stop is known; never makes one up. */
export function stopLine(language: string, stop: StopAhead, nearM: number): string {
  const hindi = isHindi(language)
  if (!stop) {
    return hindi
      ? 'आगे रुकने की कोई जगह मेरे पास दर्ज नहीं है। पेट्रोल पंप, ढाबा या पार्किंग दिखते ही रुक जाइए।'
      : 'I have no stop on record ahead. Pull in at the first petrol pump, restaurant or parking area you see.'
  }
  const d = far(stop.ahead_m, hindi)
  if (stop.ahead_m <= nearM) return hindi ? `${called(stop, hindi)} ${d} आगे है। वहीं रुक जाइए।` : `${capital(called(stop, hindi))} is ${d} ahead. Stop there.`
  return hindi
    ? `रुकने की सबसे पास की जगह ${called(stop, hindi)} है, ${d} आगे। उससे पहले कोई सुरक्षित जगह मिले तो वहीं रुक जाइए। तब तक मैं बार-बार पूछता रहूँगा।`
    : `The nearest stop I know is ${called(stop, hindi)}, ${d} ahead. If you see a safe place sooner, take it. I’ll keep checking on you until you stop.`
}

const WHY: Record<WarningReason, { en: string; hi: string }> = {
  slow: { en: 'Your answers are slower than usual.', hi: 'आपके जवाब पहले से धीमे आ रहे हैं।' },
  unclear: { en: 'I can’t make out your answers.', hi: 'आपके जवाब साफ़ समझ नहीं आ रहे।' },
  missed: { en: 'You didn’t answer me.', hi: 'आपने जवाब नहीं दिया था।' },
  sleepy: { en: 'You told me you’re sleepy.', hi: 'आपने बताया था कि नींद आ रही है।' },
  unwell: { en: 'You told me you’re not feeling well.', hi: 'आपने बताया था कि तबीयत ठीक नहीं है।' },
}

export function warningLine(language: string, reason: WarningReason, stop: StopAhead, nearM: number): string {
  const hindi = isHindi(language)
  return `${WHY[reason][hindi ? 'hi' : 'en']} ${hindi ? 'कृपया पहली सुरक्षित जगह पर गाड़ी रोकिए।' : 'Please stop at the first safe place.'} ${stopLine(language, stop, nearM)}`
}

/** The question after a warning. When already standing still, asks whether it is somewhere safe. */
export const warningQuestion = (language: string, moving: boolean | null) => isHindi(language)
  ? moving === false ? 'क्या आप सुरक्षित जगह पर रुक गए हैं?' : 'क्या आप मुझे सुन रहे हैं?'
  : moving === false ? 'Have you stopped somewhere safe?' : 'Can you hear me?'

export const repeatLine = (language: string) => isHindi(language)
  ? 'मैंने आपकी आवाज़ नहीं सुनी। क्या आप मेरे साथ हैं? जवाब दीजिए।'
  : 'I didn’t hear you. Are you still with me? Please answer.'

export const alarmLine = (language: string, stop: StopAhead, nearM: number) => isHindi(language)
  ? `उठिए! जवाब दीजिए। सुरक्षित जगह पर गाड़ी रोकिए। ${stop && stop.ahead_m <= nearM ? stopLine(language, stop, nearM) : ''}`.trim()
  : `Wake up! Answer me. Stop the car at the first safe place. ${stop && stop.ahead_m <= nearM ? stopLine(language, stop, nearM) : ''}`.trim()

export const breakLine = (language: string, drivenMs: number, stop: NearStop | null | undefined, nearM: number) => {
  const hours = Math.max(1, Math.round(drivenMs / 3_600_000))
  const where = stop ? ` ${stopLine(language, stop, nearM)}` : ''
  return isHindi(language)
    ? `आप करीब ${hours} घंटे से गाड़ी चला रहे हैं। जवाब ठीक हों, तब भी ब्रेक लेने का समय है।${where}`
    : `You’ve been driving for about ${hours} ${hours === 1 ? 'hour' : 'hours'}. It’s time for a break, even if you feel all right.${where}`
}

export const restLine = (language: string) => isHindi(language)
  ? 'अच्छा किया। अब 15 से 20 मिनट की झपकी लीजिए। चाय या कॉफ़ी थोड़ी मदद कर सकती है, पर वह नींद की जगह नहीं ले सकती। आप रुके हैं, इसलिए मैं अभी सवाल नहीं पूछूँगा।'
  : 'Good, you’ve stopped. Take a 15 to 20 minute nap. Tea or coffee can help a little, but it doesn’t replace sleep. I’ll stay quiet while you rest.'

export const cannotHearLine = (language: string) => isHindi(language)
  ? 'मुझे आपकी आवाज़ नहीं आ रही, इसलिए मैं नहीं बता सकता कि आप थके हैं या नहीं। नींद आए तो पहली सुरक्षित जगह पर रुक जाइए।'
  : 'I can’t hear you, so I can’t tell if you’re getting tired. If you feel sleepy, stop at the first safe place.'

export const cannotTellLine = (language: string, noisy: boolean) => isHindi(language)
  ? `${noisy ? 'यहाँ शोर बहुत है।' : 'मुझे आपका जवाब सुनाई नहीं दिया।'} मैं थोड़ी देर में फिर पूछूँगा। नींद आए तो सुरक्षित जगह पर रुक जाइए।`
  : `${noisy ? 'It’s too noisy to hear you.' : 'I couldn’t pick up an answer.'} I’ll ask again soon. If you feel sleepy, stop at a safe place.`

export const cannotTellStopLine = (language: string, stop: StopAhead, nearM: number) => isHindi(language)
  ? `मैं कई बार से आपको सुन नहीं पा रहा, इसलिए नहीं बता सकता कि आप जागे हुए हैं। कृपया सुरक्षित जगह पर रुककर फ़ोन देखिए। ${stopLine(language, stop, nearM)}`
  : `I haven’t been able to hear you for a while, so I can’t tell if you’re alert. Please stop somewhere safe and check your phone. ${stopLine(language, stop, nearM)}`

export const unclearLine = (language: string) => isHindi(language) ? 'मैं ठीक से समझ नहीं पाया। अभी फिर पूछता हूँ।' : 'I didn’t catch that. I’ll ask again in a moment.'
export const heardLine = (language: string) => isHindi(language) ? 'ठीक है, सुन लिया।' : 'Okay, I heard you.'
export const offlineLine = (language: string) => isHindi(language)
  ? 'इंटरनेट नहीं है। मैं सुन सकता हूँ कि आपने जवाब दिया, पर शब्द शायद न समझूँ। नींद आए तो मेरे कहने का इंतज़ार मत कीजिए, सुरक्षित जगह पर रुक जाइए।'
  : 'There’s no internet. I can tell that you answer, but I may not understand the words. If you feel sleepy, don’t wait for me: stop at a safe place.'

/** An AI reply telling the driver they may carry on. Routiq cannot know that, so it is never spoken. */
export function clearsToDrive(text: string): boolean {
  const t = text.toLowerCase().replace(/’/g, "'")
  const go = String.raw`(?:drive|driving|carry on|keep going|keep driving|continue|go on|the road)`
  const clears = new RegExp(String.raw`\b(?:safe|fine|okay|ok|alright|all right|good|fit|clear|alert enough|awake enough)\s+(?:for you\s+)?(?:to|for)\s+(?:keep\s+)?${go}\b`)
  const not = /\b(?:not|isn't|aren't|never|no longer|if|unless|whether|until|before|when)\b[^.!?]*$/
  return t.split(/(?<=[.!?।])\s+/).some(sentence => {
    const hit = clears.exec(sentence)
    if (hit && !sentence.trim().endsWith('?') && !not.test(sentence.slice(0, hit.index))) return true
    return /\byou(?:'re| are) (?:perfectly |totally |completely )?safe\b/.test(sentence) && !/\b(?:until|once|when|if)\b/.test(sentence)
      || /गाड़ी चला(?:ना|ते रहना) (?:ठीक|सुरक्षित) है|आप (?:आराम से )?चलाते रह सकते/.test(sentence)
  })
}
