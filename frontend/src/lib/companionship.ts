/**
 * Deterministic offline companionship fallback.
 *
 * Mirrors backend `services/companion.py`: when Groq (or the network) is
 * unavailable, Routiq still responds to requests to talk, share a fact/story,
 * ask a question or discuss a topic without repeating recent content.
 *
 * Safety: conversation is NEVER a way to stay awake while drowsy. If recent
 * turns disclose unresolved drowsiness, this returns a pull-over reminder.
 */

export interface CompanionHistoryItem {
  role?: string
  text?: string
  content?: string
}

interface Fact {
  topic: string
  keywords: string[]
  en: string
  hi: string
}

const FACTS: Fact[] = [
  {
    topic: 'space',
    keywords: ['space', 'universe', 'planet', 'star', 'galaxy', 'sun', 'moon', 'astronomy'],
    en: 'did you know that a day on Venus is longer than its year? Venus takes about 243 Earth days to spin once, but only 225 days to orbit the Sun.',
    hi: 'क्या आप जानते हैं कि शुक्र ग्रह का एक दिन उसके एक साल से भी लंबा है? शुक्र को अपनी धुरी पर एक बार घूमने में लगभग 243 पृथ्वी दिन लगते हैं, जबकि सूर्य की परिक्रमा में सिर्फ 225 दिन।',
  },
  {
    topic: 'space',
    keywords: ['space', 'universe', 'planet', 'star', 'galaxy', 'astronomy'],
    en: 'scientists think there are more stars in the observable universe than grains of sand on all of Earth’s beaches.',
    hi: 'वैज्ञानिकों का अनुमान है कि दिखाई देने वाले ब्रह्मांड में तारे पृथ्वी के सभी समुद्र तटों की रेत के कणों से भी ज़्यादा हैं।',
  },
  {
    topic: 'technology',
    keywords: ['technology', 'tech', 'computer', 'internet', 'phone', 'ai', 'robot', 'code'],
    en: 'the first computer “bug” was a real moth stuck in a relay of the Harvard Mark II in 1947, and the log book still has it taped in.',
    hi: 'पहला कंप्यूटर “बग” असल में 1947 में हार्वर्ड मार्क II के एक रिले में फंसा एक पतंगा था, और उसकी लॉग बुक में आज भी वह चिपका हुआ है।',
  },
  {
    topic: 'technology',
    keywords: ['technology', 'tech', 'computer', 'internet', 'phone', 'ai', 'robot', 'code'],
    en: 'the first text message ever sent, in 1992, simply said “Merry Christmas” and was sent over a mobile network.',
    hi: '1992 में भेजा गया पहला टेक्स्ट संदेश सिर्फ “मेरी क्रिसमस” कहता था और उसे मोबाइल नेटवर्क पर भेजा गया था।',
  },
  {
    topic: 'animals',
    keywords: ['animal', 'animals', 'octopus', 'ocean', 'sea', 'fish', 'nature', 'bird', 'wildlife'],
    en: 'did you know that octopuses have three hearts? Two pump blood to the gills, while the third pumps it to the rest of the body.',
    hi: 'क्या आप जानते हैं कि ऑक्टोपस के तीन दिल होते हैं? दो दिल खून को गिल्स तक पंप करते हैं, और तीसरा पूरे शरीर में।',
  },
  {
    topic: 'animals',
    keywords: ['animal', 'animals', 'ocean', 'sea', 'fish', 'nature', 'bird', 'wildlife', 'honey', 'bee'],
    en: 'a group of flamingos is called a “flamboyance”, and they often stand on one leg to keep warm.',
    hi: 'फ्लेमिंगो के समूह को “फ्लैम्बॉयंस” कहा जाता है, और वे अक्सर गर्म रहने के लिए एक पैर पर खड़े होते हैं।',
  },
  {
    topic: 'history',
    keywords: ['history', 'past', 'ancient', 'india', 'world'],
    en: 'the ancient city of Mohenjo-daro had covered drains and organised streets more than 4,500 years ago.',
    hi: 'प्राचीन शहर मोहनजोदड़ो में 4,500 साल से भी पहले ढके हुए नालों और व्यवस्थित सड़कों की व्यवस्था थी।',
  },
  {
    topic: 'food',
    keywords: ['food', 'eat', 'cooking', 'kitchen', 'spice', 'chocolate'],
    en: 'chilli peppers are actually fruits, and they are in the same nightshade family as tomatoes and potatoes.',
    hi: 'मिर्च असल में एक फल है, और यह टमाटर तथा आलू की तरह ही नाइटशेड परिवार का हिस्सा है।',
  },
  {
    topic: 'music',
    keywords: ['music', 'song', 'sound', 'sing', 'instrument'],
    en: 'music can make your brain release dopamine, which is why a favourite song can give you goosebumps.',
    hi: 'संगीत आपके दिमाग में डोपामिन छोड़ सकता है, इसलिए पसंदीदा गाना सुनकर रोंगटे खड़े हो सकते हैं।',
  },
  {
    topic: 'travel',
    keywords: ['travel', 'journey', 'road', 'map', 'country', 'world', 'train'],
    en: 'the longest train journey in the world runs through Russia, from Moscow across the Ural mountains and Siberia to Vladivostok.',
    hi: 'दुनिया की सबसे लंबी ट्रेन यात्रा रूस से होकर गुज़रती है, मॉस्को से यूराल पहाड़ों और साइबेरिया के पार व्लादिवोस्तोक तक।',
  },
]

interface Story {
  keywords: string[]
  en: string
  hi: string
}

const STORIES: Story[] = [
  {
    keywords: ['sea', 'ocean', 'water', 'travel', 'boat', 'story', 'space'],
    en: 'Here’s a short one. In 1977, a small golden record was placed on each Voyager spacecraft — a greeting to whoever might find it. It carried sounds of rain, laughter, greetings in dozens of languages, and music. Both spacecraft kept going, and Voyager 1 is now in interstellar space, still carrying those sounds.',
    hi: 'एक छोटी सी कहानी। साल 1977 में वोयेजर अंतरिक्ष यानों पर एक सुनहरी डिस्क रखी गई — किसी ऐसे व्यक्ति के लिए संदेश जो उसे कभी ढूँढ ले। उसमें बारिश, हँसी, दर्जनों भाषाओं के अभिवादन और संगीत की आवाज़ें थीं। दोनों यान चलते रहे, और वोयेजर 1 अब तारों के बीच अंतरिक्ष में है, वे आवाज़ें अब भी साथ लिए हुए।',
  },
  {
    keywords: ['technology', 'computer', 'story', 'internet', 'code'],
    en: 'Here’s a short one. In 1971, a young engineer named Ray Tomlinson sent the first email between two computers. He chose the @ symbol to separate the user from the machine, because it was unlikely to appear in anyone’s name. We still use that same little symbol every day.',
    hi: 'एक छोटी सी कहानी। साल 1971 में रे टॉमलिंसन नाम के एक युवा इंजीनियर ने दो कंप्यूटरों के बीच पहला ईमेल भेजा। उन्होंने उपयोगकर्ता और मशीन को अलग करने के लिए @ चिह्न चुना, क्योंकि किसी के नाम में इसके आने की संभावना कम थी। आज भी हम रोज़ वही छोटा चिह्न इस्तेमाल करते हैं।',
  },
  {
    keywords: [],
    en: 'Here’s a short one. A lighthouse keeper once noticed that a seabird kept returning every evening at the same time. He started leaving a small light on the railing, and the bird would land, rest for a minute, and fly off. Sometimes the smallest routines make a long journey feel a little less lonely.',
    hi: 'एक छोटी सी कहानी। एक लाइटहाउस के रखवाले ने देखा कि एक समुद्री पक्षी हर शाम उसी समय लौटता था। उसने रेलिंग पर एक छोटी रोशनी छोड़नी शुरू की, और पक्षी आकर रुकता, एक मिनट आराम करता और उड़ जाता। कभी-कभी छोटी दिनचर्या एक लंबी यात्रा को थोड़ा कम अकेला बना देती है।',
  },
]

const QUESTIONS: string[] = [
  'If you could learn any skill in a week, what would you choose?',
  'What’s a place you’ve always wanted to visit, and why?',
  'What’s something small that made you smile recently?',
  'If you could have dinner with anyone from history, who would it be?',
  'What’s a movie or song you never get tired of?',
]

const QUESTIONS_HI: string[] = [
  'अगर आप एक हफ़्ते में कोई भी हुनर सीख सकें, तो कौन सा चुनेंगे?',
  'ऐसी कौन सी जगह है जहाँ आप हमेशा जाना चाहते थे, और क्यों?',
  'हाल में किस छोटी बात ने आपको मुस्कुरा दिया?',
  'अगर आप इतिहास में किसी एक इंसान के साथ खाना खा सकें, तो कौन होंगे?',
  'ऐसी कौन सी फिल्म या गाना है जो आपको कभी बोर नहीं करता?',
]

const FATIGUE_DISCLOSURE_RE = /\b(?:i(?:'m| am| feel| am feeling|'m feeling)|feeling)\s+(?:really\s+|so\s+|very\s+|a little\s+|a bit\s+|quite\s+)*(?:sleepy|drowsy|tired|exhausted|dizzy|woozy)\b|\b(?:can'?t|cannot|unable to)\s+(?:keep my eyes open|stay awake|concentrate)\b|\b(?:neend|neendh|thak)\b|नींद|थकान|चक्कर/i
const SAFE_ACK_RE = /\b(?:pulled over|parked|stopped|safely stopped|took a break|resting|waiting for help|sleep drive)/i

function recentTexts(history: CompanionHistoryItem[]): string[] {
  return history.map((item) => `${item.text ?? item.content ?? ''}`).filter(Boolean)
}

/** True when the driver disclosed unresolved drowsiness/fatigue in recent turns. */
export function recentUnresolvedFatigue(history: CompanionHistoryItem[]): boolean {
  let unresolved = false
  for (const item of history.slice(-6)) {
    const text = `${item.text ?? item.content ?? ''}`
    if (!text) continue
    const role = item.role ?? 'driver'
    if (role === 'driver' || role === 'user') {
      if (SAFE_ACK_RE.test(text)) {
        unresolved = false
      } else if (FATIGUE_DISCLOSURE_RE.test(text)) {
        unresolved = true
      }
    } else if (role === 'routiq' || role === 'assistant') {
      if (/pull over|stop driving|rest before|stop somewhere safe|safely stopped/i.test(text)) {
        // The reminder itself does not clear fatigue; only the driver saying
        // they are safely stopped does.
      }
    }
  }
  return unresolved
}

/** One short fact not heard yet in this conversation, with no question after it. */
export function shortFact(history: CompanionHistoryItem[], language: string = 'en-IN'): string {
  const hi = language.toLowerCase().startsWith('hi')
  const heard = recentTexts(history).join(' ').toLowerCase()
  const lines = FACTS.map((f) => (hi ? f.hi.replace(/^क्या आप जानते हैं कि /, '').replace(/\?/g, '।') : f.en.replace(/^did you know that /, '').replace(/\?/g, '.')))
  const line = lines.find((l) => !heard.includes(l.slice(0, 40).toLowerCase())) ?? lines[history.length % lines.length]
  return line[0].toUpperCase() + line.slice(1)
}

export function companionshipSafetyReminder(language: string = 'en-IN'): string {
  if (language.toLowerCase().startsWith('hi')) {
    return 'मैं आपके साथ हूँ। पहले सुरक्षित जगह पर गाड़ी रोककर आराम करें। बातचीत, संगीत, कॉफी या पानी नींद में गाड़ी चलाने को सुरक्षित नहीं बनाते।';
  }
  return "I'm here with you. Please pull over somewhere safe first and rest. Conversation, music, coffee or water do not make driving while drowsy safe.";
}

function pickIndex(poolSize: number, seed: number): number {
  return seed % poolSize
}

/**
 * Produce an engaging deterministic reply. `history` is used to avoid
 * repeating facts/stories/questions the driver has already heard.
 */
export function companionshipFallback(
  text: string,
  history: CompanionHistoryItem[] = [],
  language: string = 'en-IN',
): string {
  const hi = language.toLowerCase().startsWith('hi')
  if (recentUnresolvedFatigue(history)) return companionshipSafetyReminder(language)

  const t = (text || '').toLowerCase()
  const heard = recentTexts(history).join(' \n ').toLowerCase()
  let seed = 0
  for (let i = 0; i < t.length; i += 1) seed = (seed * 31 + t.charCodeAt(i)) % 100003

  // Topic discussion
  const topicMatch = t.match(/\b(?:about|on)\s+([a-z\s]{3,30})/) ?? t.match(/\b(space|technology|tech|science|history|animals|ocean|nature|food|music|travel|sports|cricket|movies?|india)\b/)
  if (topicMatch) {
    const topic = topicMatch[1].trim()
    const matches = FACTS.filter((f) => f.keywords.some((k) => topic.includes(k)) || topic.includes(f.topic))
    if (matches.length) {
      const fresh = matches.filter((f) => !heard.includes(f.topic) || !heard.includes((hi ? f.hi : f.en).slice(0, 40).toLowerCase()))
      const pool = fresh.length ? fresh : matches
      const fact = pool[pickIndex(pool.length, seed)]
      const lead = hi ? `चलिए ${topic} के बारे में बात करते हैं। ` : `Let's talk about ${topic}. `
      const invite = hi ? ' इस बारे में आप क्या सोचते हैं?' : ' What do you think about that?'
      return `${lead}${hi ? fact.hi : fact.en}${invite}`
    }
  }

  // Follow-up: continue with a fresh fact/story/question from recent context
  if (/\b(?:another|one more|more|what else|anything else|keep going)\b/.test(t)) {
    const pool = hi ? QUESTIONS_HI : QUESTIONS
    const fresh = pool.filter((q) => !heard.includes(q.slice(0, 32).toLowerCase()))
    if (fresh.length) {
      const pick = fresh[pickIndex(fresh.length, seed)]
      return hi ? `और एक बात: ${pick}` : `Here's one more: ${pick}`
    }
  }

  // Short story
  if (/\b(?:story|stories|tale|kahani)\b|कहानी/.test(t)) {
    const related = STORIES.filter((s) => s.keywords.some((k) => t.includes(k)))
    const pool = related.length ? related : STORIES
    const fresh = pool.filter((s) => !heard.includes((hi ? s.hi : s.en).slice(0, 48).toLowerCase()))
    const pick = (fresh.length ? fresh : pool)[pickIndex(fresh.length ? fresh.length : pool.length, seed)]
    return hi ? pick.hi : pick.en
  }

  // Ask the driver a question
  if (/\b(?:ask me|question)\b|सवाल/.test(t)) {
    const pool = hi ? QUESTIONS_HI : QUESTIONS
    const fresh = pool.filter((q) => !heard.includes(q.slice(0, 32).toLowerCase()))
    const pick = (fresh.length ? fresh : pool)[pickIndex(fresh.length ? fresh.length : pool.length, seed)]
    return hi ? pick : `Here's one: ${pick}`
  }

  // Fun fact (topic-aware, fallback to any fresh fact)
  if (/\b(?:fact|facts|interesting|trivia|something|know)\b|तथ्य|रोचक/.test(t) || t.trim().length < 3) {
    const recent = history.slice(-6).map((h) => `${h.text ?? h.content ?? ''}`.toLowerCase()).join(' ')
    const pool = FACTS.filter((f) => !recent.includes((hi ? f.hi : f.en).slice(0, 42).toLowerCase()))
    const overheardTopic = FACTS.find((f) => f.keywords.some((k) => recent.includes(k)))
    const candidates = pool.length ? pool : FACTS
    const preferred = overheardTopic
      ? candidates.filter((f) => f.topic === overheardTopic.topic)
      : []
    const pick = (preferred.length ? preferred : candidates)[pickIndex(preferred.length ? preferred.length : candidates.length, seed)]
    const lead = hi ? 'ज़रूर! एक रोचक बात: ' : "Of course! Here's something interesting: "
    const tail = hi ? ' क्या आपको यह मज़ेदार लगा?' : ' Did you know that already?'
    return `${lead}${hi ? pick.hi : pick.en}${tail}`
  }

  // Generic "talk to me more": continue with a fresh fact or question
  const pool = FACTS.filter((f) => !heard.includes((hi ? f.hi : f.en).slice(0, 40).toLowerCase()))
  if (pool.length) {
    const pick = pool[pickIndex(pool.length, seed)]
    const lead = hi ? 'बिल्कुल! एक रोचक बात: ' : "Of course! Here's something interesting: "
    return `${lead}${hi ? pick.hi : pick.en}`
  }
  const questions = hi ? QUESTIONS_HI : QUESTIONS
  const q = questions[pickIndex(questions.length, seed)]
  return hi ? q : `I'm enjoying this. ${q}`
}

