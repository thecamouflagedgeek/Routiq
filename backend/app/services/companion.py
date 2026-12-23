"""Engaging, safety-aware companionship for Sleep Drive.

The LLM (Groq) normally writes the reply. This module supplies a deterministic
fallback with facts, short stories, questions and topic answers so Routiq still
sounds alive when the model or network is unavailable. It also keeps the
conversation honest: chatting, facts, water, coffee or music are never offered
as a way to make driving while drowsy safe.
"""
from __future__ import annotations

import re
from typing import Any

_HINDI_RE = re.compile(r"^hi(?:-|$)", re.I)


def _hi(language: str | None) -> bool:
    return bool(_HINDI_RE.match((language or "").strip()))


# ---------------------------------------------------------------------------
# Safety: never present companionship as a substitute for stopping.
# ---------------------------------------------------------------------------

_STOPPED_RE = re.compile(
    r"\b(?:stopped|pulled over|parked|parking|resting|taking a break|reached|"
    r"at a rest stop|safe place|rasha|ruk gaya|ruki|park kar)\b|रुक गया|रुक गई|पार्क",
    re.I,
)
_SIGNIFICANT_FATIGUE_RE = re.compile(
    r"\b(?:sleepy|drowsy|dozy|falling asleep|about to fall asleep|"
    r"can'?t keep (?:my )?eyes open|cannot keep (?:my )?eyes open|"
    r"struggling to keep (?:my )?eyes open|nodding off|neend aa|nind aa)\b|"
    r"नींद आ|नींद आ रही|नींद आ रहा|आँखें बंद",
    re.I,
)


def recent_unresolved_fatigue(history: list[dict[str, Any]] | None) -> bool:
    """True when a recent driver turn reported significant drowsiness and the
    driver has not since said they stopped or rested."""
    if not history:
        return False
    for message in reversed(history[-8:]):
        role = str(message.get("role") or "").lower()
        content = str(message.get("content") or "")
        if role not in ("user", "driver"):
            continue
        if _STOPPED_RE.search(content):
            return False
        if _SIGNIFICANT_FATIGUE_RE.search(content):
            return True
    return False


def companionship_safety_reminder(language: str | None = None) -> str:
    if _hi(language):
        return (
            "कृपया पहली सुरक्षित जगह पर गाड़ी रोकें और आराम करें। "
            "बातचीत, संगीत या कॉफ़ी नींद में गाड़ी चलाने को सुरक्षित नहीं बनाते।"
        )
    return (
        "Please pull over safely and rest at the first safe place. "
        "Talking, music, coffee or water do not make driving while sleepy safe."
    )


_TALK_RE = re.compile(r"\b(?:talk|talking|chat|company|with me)\b|बात", re.I)
_FACT_RE = re.compile(r"\b(?:facts?|stor(?:y|ies)|trivia|interesting|something|another|more)\b|रोचक|कहानी|तथ्य", re.I)
_NERVOUS_RE = re.compile(r"\b(?:nervous|scared|anxious|worried|afraid|stressed|panick\w*)\b|डर|घबरा", re.I)
_SEVERE_RE = re.compile(
    r"\b(?:falling asleep|fall asleep|nodding off)\b"
    r"|\b(?:can'?t|cannot|struggling to)\s+(?:keep|hold|stay)\s+(?:my\s+)?(?:eyes open|awake)\b", re.I)


def supportive_opening(
    text: str, history: list[dict[str, Any]] | None = None, language: str | None = None
) -> str:
    """A few calm words for a driver who still has to stop: company, one short
    fact or reassurance. Never a question, a game or a reason to drive on."""
    hi = _hi(language)
    drowsy = [str(m.get("content") or "") for m in (history or [])[-8:]
              if str(m.get("role") or "").lower() in ("user", "driver")]
    if any(_SEVERE_RE.search(said) for said in drowsy):
        return "मैं आपके साथ हूँ।" if hi else "I'm here with you."
    if _NERVOUS_RE.search(text or ""):
        return ("घबराना स्वाभाविक है। मैं आपके साथ हूँ, कोई जल्दी नहीं है।" if hi
                else "That's understandable. I'm here with you, and there's no rush.")
    if _FACT_RE.search(text or "") and not (_TALK_RE.search(text or "")):
        facts = _FACTS_HI if hi else _FACTS_EN
        seed = sum(1 for m in history or [] if str(m.get("role") or "").lower() in ("assistant", "routiq"))
        fact = _pick(facts.get(_topic_of(text) or "general") or facts["general"], history, seed)
        return f"ज़रूर। {fact}" if hi else f"Of course. {fact}"
    return "ज़रूर, मैं आपके साथ हूँ।" if hi else "Of course. I'm here with you."


def supportive_reply(
    text: str, history: list[dict[str, Any]] | None = None, language: str | None = None
) -> str:
    """Company while a sleepy driver looks for a place to stop. Stopping stays the advice."""
    return f"{supportive_opening(text, history, language)} {companionship_safety_reminder(language)}"


# ---------------------------------------------------------------------------
# Content pools. Every entry is a plain fact/story; none is a medical claim.
# ---------------------------------------------------------------------------

_FACTS_EN: dict[str, list[str]] = {
    "general": [
        "Octopuses have three hearts: two pump blood to the gills, and the third pumps it to the rest of the body.",
        "Honey never spoils. Sealed jars of honey found in ancient Egyptian tombs were still edible.",
        "Bananas are berries, but strawberries are not.",
        "A day on Venus is longer than its year. Venus turns once every 243 Earth days but orbits the Sun every 225 days.",
        "The Pacific Ocean is deeper than Mount Everest is tall. The Mariana Trench is about 11 kilometres deep.",
        "Cows have best friends and get stressed when they are separated.",
        "The first computer programmer was Ada Lovelace, who wrote instructions for a mechanical computer in the 1840s.",
        "Wombats produce cube-shaped droppings, which stop them from rolling away.",
        "A group of flamingos is called a flamboyance.",
        "The human nose can remember thousands of different smells, and your sense of smell is strongest in the morning.",
    ],
    "space": [
        "Jupiter is so large that more than 1,300 Earths could fit inside it.",
        "A day on Mercury lasts about 59 Earth days, and its year lasts only 88 Earth days.",
        "There are more stars in the observable universe than grains of sand on all of Earth's beaches.",
        "The Moon is slowly drifting away from Earth by about 3.8 centimetres every year.",
        "Saturn's rings are mostly made of ice and rock, and some are only a few metres thick.",
        "The Sun holds about 99.8 percent of the mass of our solar system.",
    ],
    "technology": [
        "The first computer mouse was carved from wood and had only one button.",
        "The term 'bug' for a software fault became popular after a real moth was found in a computer relay in 1947.",
        "A single modern smartphone has more computing power than the guidance computer that helped land Apollo 11 on the Moon.",
        "The world's first webcam watched a coffee pot at Cambridge University so researchers could see when it was empty.",
        "Wi-Fi was invented partly from research into radio astronomy and failsafe wireless cash registers.",
        "There are more possible arrangements of a shuffled deck of cards than there are atoms on Earth.",
    ],
    "animals": [
        "Elephants are one of the few animals that can recognise themselves in a mirror.",
        "A hummingbird's heart can beat more than 1,200 times a minute.",
        "Tardigrades can survive for years without water and can withstand extreme heat, cold and radiation.",
        "Dolphins give each other names using distinctive whistles.",
        "Butterflies taste with their feet.",
        "Crows can remember human faces and can even hold grudges for years.",
    ],
    "health": [
        "Your bones are made of living tissue that constantly repairs itself.",
        "The human body contains about 37 trillion cells.",
        "A sneeze can travel faster than a car on a highway, so it is worth covering your mouth.",
        "Your heart beats about 100,000 times a day.",
        "Stretching gently and moving around after a long sit helps circulation, but it is not a substitute for rest when you are truly sleepy.",
    ],
    "india": [
        "India has 22 official languages and more than 1,000 spoken languages and dialects.",
        "The Indian Railways runs one of the largest rail networks in the world, covering over 65,000 kilometres of track.",
        "Chess is believed to have originated in India, where it was known as chaturanga.",
        "The Kumbh Mela is one of the largest peaceful gatherings of people on Earth.",
        "Mangoes have been cultivated in India for more than 4,000 years.",
    ],
}

_FACTS_HI: dict[str, list[str]] = {
    "general": [
        "ऑक्टोपस के तीन दिल होते हैं: दो गिल्स में खून पंप करते हैं और तीसरा पूरे शरीर में।",
        "शहद कभी खराब नहीं होता। मिस्र के पुराने मकबरों में रखा शहद सदियों बाद भी खाने लायक मिला।",
        "केला एक बेरी है, लेकिन स्ट्रॉबेरी बेरी नहीं है।",
        "शुक्र ग्रह का एक दिन उसके एक साल से लंबा होता है।",
        "प्रशांत महासागर की गहराई माउंट एवरेस्ट की ऊँचाई से भी ज्यादा है।",
        "गायों के भी पक्के दोस्त होते हैं और अलग होने पर वे उदास हो जाती हैं।",
        "पहली कंप्यूटर प्रोग्रामर एडा लवलेस थीं, जिन्होंने 1840 के दशक में यांत्रिक कंप्यूटर के निर्देश लिखे।",
    ],
    "space": [
        "बृहस्पति इतना बड़ा है कि उसमें 1,300 से ज्यादा पृथ्वियाँ समा सकती हैं।",
        "बुध ग्रह का एक दिन लगभग 59 पृथ्वी दिन का होता है और एक साल सिर्फ 88 दिन का।",
        "चाँद हर साल पृथ्वी से करीब 3.8 सेंटीमीटर दूर जा रहा है।",
        "सूर्य हमारे सौरमंडल के कुल द्रव्यमान का करीब 99.8 प्रतिशत रखता है।",
        "शनि के छल्ले ज्यादातर बर्फ और चट्टान से बने हैं।",
    ],
    "technology": [
        "पहला कंप्यूटर माउस लकड़ी से बना था और उसमें सिर्फ एक बटन था।",
        "आज के एक स्मार्टफोन में अपोलो 11 को चाँद पर उतारने वाले गाइडेंस कंप्यूटर से ज्यादा ताकत है।",
        "दुनिया का पहला वेबकैम कैंब्रिज विश्वविद्यालय में एक कॉफी पॉट देखने के लिए लगाया गया था।",
        "ताश की गड्डी को मिलाने के जितने तरीके हैं, उतने पृथ्वी पर परमाणु भी नहीं हैं।",
    ],
    "animals": [
        "हाथी उन कुछ जानवरों में से हैं जो आईने में खुद को पहचान सकते हैं।",
        "हमिंगबर्ड का दिल एक मिनट में 1,200 से ज्यादा बार धड़क सकता है।",
        "डॉल्फिन एक-दूसरे को अलग सीटी से नाम देती हैं।",
        "तितलियाँ अपने पैरों से स्वाद पहचानती हैं।",
        "कौवे इंसानों के चेहरे वर्षों तक याद रख सकते हैं।",
    ],
    "health": [
        "हमारी हड्डियाँ जीवित ऊतक हैं जो लगातार खुद को ठीक करती रहती हैं।",
        "मानव शरीर में करीब 37 ट्रिलियन कोशिकाएँ होती हैं।",
        "आपका दिल दिन में करीब एक लाख बार धड़कता है।",
        "लंबे समय तक बैठने के बाद हल्की स्ट्रेचिंग से रक्त संचार बेहतर होता है, लेकिन नींद की जगह आराम जरूरी है।",
    ],
    "india": [
        "भारत में 22 आधिकारिक भाषाएँ और 1,000 से ज्यादा बोलियाँ हैं।",
        "भारतीय रेलवे दुनिया के सबसे बड़े रेल नेटवर्क में से एक है, जिसकी पटरियाँ 65,000 किलोमीटर से ज्यादा लंबी हैं।",
        "शतरंज की शुरुआत भारत में हुई मानी जाती है, जहाँ इसे चतुरंग कहा जाता था।",
        "आम भारत में 4,000 साल से ज्यादा समय से उगाए जा रहे हैं।",
    ],
}

_STORIES_EN: dict[str, list[str]] = {
    "general": [
        "In 1969, a programmer named Margaret Hamilton was working on the Apollo software when a radar sent extra data. Her code told the computer to drop the low-priority task and keep the landing on track. The crew landed safely minutes later.",
        "A farmer in Japan noticed that a rice plant grew better near a small patch of weeds. That observation led to a soil bacterium that became one of the most important natural pesticides in the world.",
        "The inventor of the frisbee, Fred Morrison, first sold flying cake pans on a beach in California. People kept asking for them, so he turned the toy into a business.",
    ],
    "space": [
        "When Voyager 1 left Earth in 1977, nobody expected it to still be sending data nearly fifty years later. It is now in interstellar space, carrying a golden record of sounds from Earth.",
        "In 2012, a car-sized rover called Curiosity was lowered onto Mars by a rocket-powered sky crane. For a few seconds, the team on Earth could only wait for a signal.",
    ],
    "technology": [
        "Grace Hopper helped build one of the first compilers because she was tired of writing machine code by hand. Her team's work made programming languages easier for everyone who came after.",
        "The first text message ever sent said simply 'Merry Christmas'. It was sent in 1992 and the sender did not expect it to become a new way people talk.",
    ],
    "animals": [
        "A parrot named Alex was studied for thirty years. He learned the names of colours, shapes and numbers, and would ask the researchers questions when he wanted more.",
        "In New Zealand, a dog named Paddy led a flock of sheep for years. Farmers said the sheep followed the dog more calmly than they followed any human.",
    ],
}

_STORIES_HI: dict[str, list[str]] = {
    "general": [
        "1969 में प्रोग्रामर मार्गरेट हैमिल्टन अपोलो सॉफ्टवेयर पर काम कर रही थीं। एक रडार ने ज्यादा डेटा भेजा, पर उनके कोड ने कम जरूरी काम छोड़कर लैंडिंग सही रखी। कुछ ही मिनटों बाद दल सुरक्षित उतरा।",
        "जापान के एक किसान ने देखा कि एक छोटे से खरपतवार के पास धान का पौधा ज्यादा अच्छा बढ़ा। इस देखभाल से मिट्टी के एक बैक्टीरिया का पता चला, जो दुनिया के सबसे जरूरी प्राकृतिक कीटनाशकों में बन गया।",
        "फ्रिसबी के आविष्कारक फ्रेड मॉरिसन ने पहले समुद्र तट पर उड़ने वाले केक पैन बेचे। लोग बार-बार उन्हें माँगने लगे, तो उन्होंने उस खिलौने को एक कारोबार बना दिया।",
    ],
    "space": [
        "1977 में वोयेजर 1 जब पृथ्वी से निकला था, तब किसी ने नहीं सोचा था कि वह लगभग पचास साल बाद भी संदेश भेजता रहेगा। वह अब अंतरतारकीय अंतरिक्ष में पृथ्वी की आवाजों की एक सुनहरी डिस्क लेकर चल रहा है।",
    ],
    "technology": [
        "ग्रेस हॉपर ने पहले कंपाइलरों में से एक बनाने में मदद की, क्योंकि वे मशीन कोड हाथ से लिखते-लिखते थक गई थीं। उनके काम ने बाद के लोगों के लिए प्रोग्रामिंग आसान बना दी।",
    ],
    "animals": [
        "एलेक्स नाम के तोते पर तीस साल तक अध्ययन हुआ। उसने रंग, आकार और संख्याओं के नाम सीखे और जब उसे और जानना होता था तो वह शोधकर्ताओं से सवाल पूछता था।",
    ],
}

_QUESTIONS_EN = [
    "If you could visit any place in the world for one day, where would you go?",
    "What is one small thing that always makes your day better?",
    "If you could learn any skill instantly, what would you pick?",
    "What is the best meal you have had on a long drive?",
    "Which invention do you think changed daily life the most?",
    "If you had a free afternoon with no plans, what would you do?",
]

_QUESTIONS_HI = [
    "अगर आपको दुनिया में किसी एक जगह एक दिन बिताने का मौका मिले, तो आप कहाँ जाएँगे?",
    "ऐसी कौन सी छोटी चीज है जो आपका दिन अच्छा बना देती है?",
    "अगर कोई भी हुनर तुरंत सीख सकें, तो आप कौन सा चुनेंगे?",
    "लंबी यात्रा में आपको अब तक का सबसे अच्छा खाना कौन सा याद है?",
    "आपके हिसाब से किस आविष्कार ने रोजमर्रा की जिंदगी सबसे ज्यादा बदली?",
    "अगर एक खाली दोपहर बिना किसी योजना के मिले, तो आप क्या करेंगे?",
]

_SUGGESTIONS_EN = [
    "If you are parked somewhere safe, a short walk and some water can help you feel more comfortable before you set off again. It is not a cure for drowsiness, so rest first if you are truly sleepy.",
    "When you take your next proper break, step out of the car, stretch gently, and check whether you have eaten and had enough water. Plan the break before you feel too tired to drive safely.",
    "If your vehicle is stopped where it could block traffic, switch on your hazard warning lights once you are safely stopped. Then take a real rest before continuing.",
]

_SUGGESTIONS_HI = [
    "अगर आप किसी सुरक्षित जगह पर रुके हैं, तो थोड़ी देर टहलना और पानी पीना आराम दे सकता है। यह नींद का इलाज नहीं है, इसलिए सच में नींद आ रही हो तो पहले आराम करें।",
    "अगली बार जब आप ठीक से ब्रेक लें, तो गाड़ी से बाहर निकलें, हल्की स्ट्रेचिंग करें और देखें कि आपने खाना और पानी लिया है या नहीं। ब्रेक की योजना पहले ही बना लें।",
    "अगर आपकी गाड़ी ऐसी जगह रुकी है जहाँ ट्रैफिक रुक सकता है, तो सुरक्षित रुकने के बाद हैजर्ड लाइट चालू करें। फिर आगे बढ़ने से पहले पूरा आराम करें।",
]


def _topic_of(text: str) -> str | None:
    lowered = (text or "").lower()
    mapping = {
        "space": ("space", "planet", "star", "universe", "moon", "mars", "sun", "galaxy", "astronaut", "अंतरिक्ष", "ग्रह", "तारा", "चाँद", "सूरज"),
        "technology": ("technology", "tech", "computer", "internet", "phone", "robot", "ai", "software", "प्रौद्योगिकी", "कंप्यूटर", "तकनीक", "फोन"),
        "animals": ("animal", "animals", "octopus", "elephant", "bird", "dog", "cat", "whale", "ocean", "जानवर", "पशु", "ऑक्टोपस", "हाथी"),
        "health": ("body", "health", "heart", "bone", "sleep", "शरीर", "सेहत", "दिल", "हड्डी"),
        "india": ("india", "indian", "history", "language", "railway", "food", "भारत", "इतिहास", "रेल", "खाना"),
    }
    for topic, words in mapping.items():
        if any(word in lowered for word in words):
            return topic
    return None


def _topic_from_history(history: list[dict[str, Any]] | None) -> str | None:
    for message in reversed((history or [])[-8:]):
        if str(message.get("role") or "").lower() in ("assistant", "routiq"):
            topic = _topic_of(str(message.get("content") or ""))
            if topic:
                return topic
    return None


def _pick(pool: list[str], history: list[dict[str, Any]] | None, seed: int) -> str:
    if not pool:
        return ""
    used_text = " ".join(
        str(m.get("content") or "").lower()
        for m in (history or [])
        if str(m.get("role") or "").lower() in ("assistant", "routiq")
    )
    fresh = [item for item in pool if item.lower()[:45] not in used_text]
    choices = fresh or pool
    return choices[seed % len(choices)]


def companionship_kind(text: str) -> str:
    lowered = (text or "").lower()
    if re.search(r"\b(?:ask me|ask a question|question for me)\b", lowered):
        return "question"
    if re.search(r"\b(?:story|stories|tale|kahani|कहानी)\b", lowered):
        return "story"
    if re.search(r"\b(?:suggest|suggestion|advice|idea|what should i)\b", lowered):
        return "suggestion"
    if re.search(r"\b(?:more|another|else|why|what happened|go on|continue)\b", lowered):
        return "followup"
    if re.search(r"\b(?:about|regarding)\b", lowered) and _topic_of(lowered):
        return "topic"
    return "fact"


def companionship_fallback(
    text: str,
    history: list[dict[str, Any]] | None = None,
    language: str | None = "en-IN",
) -> str:
    """Deterministic engaging reply. Never repeats a recent fact/story when it
    can avoid it, and follows the driver's topic or follow-up question."""
    hi = _hi(language)
    history = history or []
    kind = companionship_kind(text)
    seed = sum(
        1 for m in history if str(m.get("role") or "").lower() in ("assistant", "routiq")
    )
    topic = _topic_of(text) or _topic_from_history(history)
    facts = _FACTS_HI if hi else _FACTS_EN
    stories = _STORIES_HI if hi else _STORIES_EN
    questions = _QUESTIONS_HI if hi else _QUESTIONS_EN
    suggestions = _SUGGESTIONS_HI if hi else _SUGGESTIONS_EN
    topic_key = topic if topic in facts else "general"

    if kind == "question":
        question = questions[seed % len(questions)]
        return (
            f"ठीक है, यह है मेरा सवाल: {question}"
            if hi
            else f"Alright, here is one for you: {question}"
        )
    if kind == "story":
        story = _pick(stories.get(topic_key, []) or stories.get("general", []), history, seed)
        return (
            f"एक छोटी सी कहानी: {story} और सुनना चाहेंगे?"
            if hi
            else f"Here is a short story: {story} Want another one or a fun fact?"
        )
    if kind == "suggestion":
        tip = suggestions[seed % len(suggestions)]
        return (
            f"{tip} कुछ और पूछना चाहेंगे?"
            if hi
            else f"{tip} Want another idea?"
        )
    if kind == "followup":
        fact = _pick(facts.get(topic_key, facts["general"]), history, seed + 1)
        return (
            f"और एक बात: {fact} इसके बारे में और जानना चाहेंगे?"
            if hi
            else f"Here is one more: {fact} Want to hear more about that?"
        )
    fact = _pick(facts.get(topic_key, facts["general"]), history, seed)
    if hi:
        return f"बिल्कुल! एक रोचक बात: {fact} क्या आप इसके बारे में और जानना चाहेंगे, या कोई छोटी कहानी सुनेंगे?"
    return f"Of course! Here's something interesting: {fact} Want another fact, a short story, or should I ask you something fun?"
