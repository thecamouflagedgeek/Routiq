/** What keeps a Sleep Drive conversation going, and what ends it. */

/**
 * The driver asking for Sleep Drive to be switched off. Nothing else ends it,
 * so this needs a clear request: "bye", "never mind" or "I have stopped" are not one.
 */
export function wantsSleepDriveOff(text: string): boolean {
  const t = text.toLowerCase().replace(/’/g, "'").replace(/[.,!?।]/g, ' ').replace(/\s+/g, ' ').trim()
  if (/\b(don'?t|do not|never|without)\b|\bmat (karo|karna)\b|मत\b|मत /.test(t)) return false
  const what = String.raw`(?:the |this |your )?(?:sleep ?drive|sleep mode|assistant|routiq|conversation)`
  return new RegExp(String.raw`\b(?:stop|end|close|exit|quit|disable|turn off|switch off|shut down)\s+${what}\b`).test(t)
    || new RegExp(String.raw`\b(?:turn|switch|shut)\s+${what}\s+(?:off|down)\b`).test(t)
    || /^(?:(?:okay|ok|please|just|now|can you|could you) )*(?:stop (?:talking|listening|chatting)(?: to me)?|turn (?:yourself )?off|switch (?:yourself )?off|shut up|be quiet|leave me alone)(?: (?:please|now))*$/.test(t)
    || /स्लीप ?(?:ड्राइव|मोड).*(?:बंद|ऑफ|स्टॉप)|(?:स्टॉप|बंद).*स्लीप ?ड्राइव|^(?:अब )?(?:बात करना|बोलना|सुनना) बंद (?:करो|कर दो|कीजिए)$|^चुप (?:हो जाओ|रहो)$|^बंद (?:करो|हो जाओ|कर दो)$/.test(t)
    || /\bsleep ?drive (?:band|bandh)\b|^(?:baat karna|bolna|sunna) band (?:karo|kar do)$/.test(t)
}

/** Easy subjects for when the AI is out of reach. None can be answered with only yes or no. */
const TOPICS = {
  en: [
    'What’s the best meal you’ve had recently?',
    'If you could drive anywhere this weekend, where would you go?',
    'Which song do you never get tired of?',
    'What’s a film you could watch again and again?',
    'Who taught you to drive, and how did it go?',
    'What’s the first thing you’ll do when you get there?',
    'Tea or coffee, and how do you like it made?',
    'What’s the longest drive you’ve ever done?',
    'If you got a free day tomorrow, how would you spend it?',
    'Which cricketer or player do you enjoy watching most, and why?',
    'What’s a place from your childhood you’d love to see again?',
    'Name three things you can see on the road right now.',
    'What did you want to be when you were a kid?',
    'Which street food would you stop for any day?',
  ],
  hi: [
    'हाल में सबसे अच्छा खाना आपने कहाँ खाया?',
    'इस वीकेंड कहीं भी जा सकते, तो कहाँ जाते?',
    'कौन सा गाना है जिससे आप कभी बोर नहीं होते?',
    'कौन सी फ़िल्म आप बार-बार देख सकते हैं?',
    'गाड़ी चलाना आपको किसने सिखाया?',
    'पहुँचकर सबसे पहले क्या करेंगे?',
    'चाय या कॉफ़ी, और कैसी पसंद है?',
    'आपकी अब तक की सबसे लंबी ड्राइव कौन सी थी?',
    'कल छुट्टी मिल जाए, तो दिन कैसे बिताएँगे?',
    'किस खिलाड़ी को खेलते देखना सबसे ज़्यादा पसंद है?',
    'बचपन की कौन सी जगह फिर से देखना चाहेंगे?',
    'अभी सड़क पर दिख रही तीन चीज़ें बताइए।',
    'बचपन में आप क्या बनना चाहते थे?',
    'कौन सा स्ट्रीट फ़ूड देखकर आप ज़रूर रुकते हैं?',
  ],
}

/** The next subject, not one already asked while any are left. */
export function nextTopic(language: string, asked: readonly string[], pick = Math.random()): string | null {
  // Only English and Hindi are written here; other languages use the usual check-ins.
  const pool = language.startsWith('hi') ? TOPICS.hi : /^(en|auto)/.test(language) ? TOPICS.en : null
  if (!pool) return null
  const fresh = pool.filter(topic => !asked.includes(topic))
  const from = fresh.length ? fresh : pool
  return from[Math.min(from.length - 1, Math.floor(pick * from.length))]
}

export const listeningReply = (language: string) => language.startsWith('hi') ? 'जी, मैं सुन रहा हूँ। बताइए।' : 'Yes, I’m listening. Go ahead.'
export const offReply = (language: string) => language.startsWith('hi')
  ? 'ठीक है, स्लीप ड्राइव बंद कर रहा हूँ। ध्यान से चलाइए।'
  : 'Okay, turning Sleep Drive off. Drive safely.'
