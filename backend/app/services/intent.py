"""Deterministic intent classification for Sleep Drive.

Safety-critical transitions are decided by RULES, never by the LLM. If the
driver says "I think I'm falling asleep" or "I've crashed", those MUST map to
FATIGUE_DISCLOSURE / EMERGENCY regardless of what a model proposes.

Priority order (highest wins):
    EMERGENCY > MEDICAL_SAFETY > FATIGUE_DISCLOSURE > ROUTE_REQUEST > SAFETY_QUERY
    > MUSIC_REQUEST > LANGUAGE_SWITCH > START_NAVIGATION / ROUTE_PREVIEW / DEMO_DRIVE
    > PLACE_SEARCH > COMPANIONSHIP > GENERAL_CONVERSATION

Severe medical symptoms and explicit requests for emergency help are EMERGENCY.
Dizziness or another non-severe medical concern is MEDICAL_SAFETY (hospital
discovery, never a cafe/rest-stop search). Ordinary drowsiness stays
FATIGUE_DISCLOSURE. Negated or hypothetical sentences ("I'm not dizzy",
"what if I felt dizzy?") are not treated as disclosures.

The Groq model proposes a semantic intent; this module overrides it when a
deterministic safety pattern matches, and provides the fallback when the
model is unavailable.
"""
from __future__ import annotations

import re

from app.services.journey_command import JOURNEY_COMMANDS, journey_command

# ── EMERGENCY ──────────────────────────────────────────────────────────────
# Highest priority: crashes, severe medical symptoms and explicit requests to
# contact somebody / emergency services. These interrupt ordinary conversation.
SEVERE_EMERGENCY_PATTERNS = [
    r"\bcrashe?d?\b",
    r"\baccident\b",
    r"\bambulance\b",
    r"\b(?:bleeding|blood)\b",
    r"\b(?:chest\s+(?:pain|tightness|pressure)|heart\s+attack)\b",
    r"\b(?:can'?t|cannot|can not|unable to|difficulty|trouble)\s+(?:breathe|breathing)\b",
    r"\b(?:shortness of breath|not breathing|stopped breathing)\b",
    r"\b(?:stroke|seizure|seizing|anaphylaxis|throat closing)\b",
    r"\b(?:fainted|passed out|unconscious|not responding)\b",
    r"\b(?:heavy|severe)\s+bleeding\b",
    r"\b(?:coughing|vomiting)\s+blood\b",
    r"\b(?:slurred speech|face drooping|numbness on one side|weakness on one side)\b",
    r"\b(?:fainting|about to faint|going to faint|feel(?:ing)? faint)\b",
    r"\b(?:severe|sudden)\s+weakness\b",
    r"\b(?:sudden\s+numbness|vision\s+loss|sudden\s+confusion|cannot\s+speak|can'?t\s+speak)\b",
    r"\b(?:paralyz(?:ed|is)|one\s+side\s+of\s+(?:my\s+)?(?:body|face))\b",
    r"\b(?:severe head injury|suicidal|want to die|overdose)\b",
    r"\b(?:medical|health)\s+emergency\b",
    r"\b(?:i(?:'m| am)?\s+having|this is|it'?s)\s+(?:a\s+)?emergency\b",
    r"\bemergency\b",
    r"\b(?:help|help me)\b.*\b(?:now|immediately|quick|emergency|urgent|somebody|someone|anybody)\b",
    r"\b(?:i\s+need|need|please|call|get|send|contact)\b.*\bhelp\b",
    r"\b(?:call|dial|phone|ring)\s+(?:112|100|108|911|999)\b",
    r"\b(?:call|dial|phone|ring)\s+(?:for\s+help|an?\s+ambulance|the\s+ambulance|emergency)\b",
    r"\b(?:contact|call|reach|notify|get|send)\s+(?:somebody|someone|anybody|anyone|help)\b",
    r"\b(?:need|want|get)\s+(?:immediate|urgent|emergency)\s+(?:assistance|help)\b",
    r"\b(?:urgent|serious)\b.*\b(?:help|problem)\b",
    # Hindi / Hinglish
    r"\b(?:help karo|madad karo|bachao)\b",
    r"\b(?:accident ho gaya|accident ho gaya hai)\b",
    r"\b(?:emergency hai|emergency help|turant madad)\b",
    r"(?:सीने में दर्द|सांस नहीं|बेहोश|दौरा|खून बह)",
    r"(?:आपातकालीन|इमरजेंसी).*(?:मदद|सहायता)|(?:मदद|सहायता).*(?:आपातकालीन|इमरजेंसी)",
]

# Emergency phrases that are still checked after MEDICAL_SAFETY so
# "I'm dizzy and need a hospital now" stays a medical-safety hospital search.
EMERGENCY_PATTERNS = [
    r"\b(medical|doctor|hospital)\b.*\b(need|now|quick)",
    r"\b(?:urgent|serious)\b.*\b(?:help|problem)\b",
    r"\b(?:emergency|ambulance)\b",
]

# ── MEDICAL_SAFETY (dizziness / non-severe medical concern) ───────────────
MEDICAL_SAFETY_PATTERNS = [
    r"\b(?:i(?:'m| am| feel| am feeling|'m feeling)|feeling)\s+(?:really\s+|so\s+|very\s+|a little\s+|a bit\s+|kind of\s+|quite\s+)*(?:dizzy|light-?headed|woozy|vertiginous)\b",
    r"\b(?:i(?:'m| am)?\s*(?:having|feeling))\s+(?:a\s+)?(?:dizzy|dizziness|vertigo)\b",
    r"\b(?:dizzy|dizziness|vertigo|light-?headed|woozy)\b",
    r"\b(?:mujhe|mujhko)\s+(?:chakkar|chakar|dizzy)\s*(?:aa|a)?\s*(?:raha|rahi)?\b",
    r"मुझे\s*(?:चक्कर|चकर)\s*(?:आ|आने)?\s*(?:रहा|रही)?",
    r"(?:चक्कर|चकर)\s*आ\s*रहा",
    r"\b(?:feeling|i feel|i am|i'm)\s+(?:very\s+)?(?:unwell|sick|ill)\b",
]

# ── COMPANIONSHIP (talk more / facts / stories / questions / topics) ──────
COMPANIONSHIP_PATTERNS = [
    r"\b(?:keep|continue)\s+(?:talking|chatting)\b",
    r"\b(?:talk|chat)\b.*\b(?:to me|with me|more|a bit|a little|something|anything)\b",
    r"\b(?:tell|share|give)\b.*\b(?:something|anything|some|a|fun)\b.*\b(?:interesting|fact|facts|story|stories|trivia|joke)\b",
    r"\b(?:tell|share|give)\b.*\b(?:a\s+)?(?:short\s+)?(?:story|tale|kahani)\b",
    r"\bfun\s+facts?\b",
    r"\bask me\b.*\b(?:something|anything|a question|interesting)\b",
    r"\b(?:let'?s|i want to|i'd like to|can we)\s+(?:talk|chat)\s+about\b",
    r"\b(?:talk|tell me)\s+about\s+(?:space|technology|tech|science|history|animals|ocean|food|india|cricket|movies|music|travel|sports|nature|the world|anything)\b",
    r"\b(?:tell|say)\s+(?:me\s+)?something\s+about\s+(?:space|technology|tech|science|history|animals|ocean|food|india|cricket|movies|music|travel|sports|nature|the world|anything)\b",
    r"\bkeep me company\b",
    r"\b(?:tell|say)\s+(?:me\s+)?something\s+(?:interesting|new|fun)\b",
    r"\b(?:know|share)\s+(?:any\s+)?fun\s+facts?\b",
    r"\b(?:tell|say|share|give)\s+(?:me\s+)?(?:another|one more|more)\b",
    r"\b(?:tell me more|what else|anything else|another one|keep going)\b",
]

# "Keep talking while I find somewhere to stop" asks for company, not a search.
TALK_WHILE_PATTERNS = [
    r"\b(?:talk|talking|chat|chatting|stay with me|keep me company)\b.*\b(?:while|until|till)\b",
]

# "How far is the nearest safe place to stop?" is a search, not a road-safety question.
STOP_PLACE_PATTERNS = [
    r"\b(?:where|how far|nearest|closest|next|find|any|is there)\b.*\b(?:place|places|somewhere|spot|point|area)\s+(?:to|for|where i can)\s+(?:safely\s+)?(?:stop|stopping|park|parking|pull over|rest)\b",
    r"\b(?:where|how far|nearest|closest|next|find|any|is there)\b.*\b(?:stopping|resting|parking)\s+(?:point|place|spot|area)\b",
    r"\bwhere\b.*\b(?:can|should|could)\s+(?:i|we)\s+(?:safely\s+)?(?:stop|park|pull over)\b",
]

# ── FATIGUE_DISCLOSURE ────────────────────────────────────────────────────
FATIGUE_PATTERNS = [
    r"\b(tired|sleepy|drowsy|exhausted|fatigued|dozy|yawning)\b",
    r"\b(falling|about to fall|gonna fall|going to fall)\b.*\b(asleep|sleep)\b",
    r"\bcan'?t (keep|hold) (my )?eyes open\b",
    r"\b(can'?t|cannot|can not|unable to)\s+(concentrate|focus|stay awake)\b",
    r"\b(losing|lost)\s+(my\s+)?(focus|concentration)\b",
    r"\beyes?\s+(are\s+|feel\s+)?(closing|heavy|dropping)\b",
    r"\b(need|want|have)\b.*\b(a\s+)?(rest|break|nap)\b",
    r"\btake a break\b",
    r"\b(so )?tired\b",
    # Hindi / Hinglish
    r"\bneend\b",
    r"\bnind\b",
    r"\bthak\w*\b",
    r"\baankh\w* (lag|band|bhaari|bhari)\b",
    r"\b(ni?nd)\b",
    # Tamil
    r"\b(surukku|sirukku)\b",
    r"\btired ah\b",
]

# Stronger explicit fatigue statements. These are still FATIGUE_DISCLOSURE as
# an intent, but the assistant must switch from "plan a break" advice to a
# clear, immediate pull-over-and-stop warning.
SEVERE_FATIGUE_PATTERNS = [
    r"\b(falling|about to fall|gonna fall|going to fall)\b.*\b(asleep|sleep)\b",
    r"\bcan'?t (keep|hold) (my )?eyes open\b",
    r"\b(can'?t|cannot|can not|unable to)\s+(concentrate|focus|stay awake)\b",
    r"\b(losing|lost)\s+(my\s+)?(focus|concentration)\b",
    r"\bnodding off\b",
]

SIGNIFICANT_FATIGUE_PATTERNS = [
    r"\b(sleepy|drowsy|dozy|drowsiness|dozing)\b",
    r"\bexhausted\b",
    r"\beyes?\s+(are\s+|feel\s+)?(closing|heavy|dropping)\b",
    r"\bneend aa\b|\bnind aa\b|\baankh\w* band\b|\bsurukku\b|\bsirukku\b",
]

# ── DESTINATION_QUERY ─────────────────────────────────────────────────────
# Journey-progress questions ("How far am I from my destination?") are
# answered deterministically from the active route context — never invented.
DESTINATION_PATTERNS = [
    r"\bhow far\b.*\b(destination|from here|to go|left|away|there)\b",
    r"\bhow far (am i|are we)\b",
    r"\bhow (many|much) (kilometers?|kilometres?|km|miles?)\b.*\b(left|remaining|to go|further|farther)\b",
    r"\b(remaining|left)\b.*\b(distance|kilometers?|kilometres?|km|miles?)\b",
    r"\bhow long\b.*\b(reach|get there|destination|arrive)\b",
    r"\bwhen will (i|we)\b.*\b(reach|arrive|get there)\b",
    r"\b(eta|estimated time of arrival|arrival time)\b",
    # Hindi / Hinglish
    r"\b(kitn[aei])\s+(door|dur)\b",
    r"\bkitn[aei]\s+(km|kilometer|distance)\b.*\b(bacha|baaki|baki|door|dur)\b",
]

# ── ROUTE_REQUEST ─────────────────────────────────────────────────────────
ROUTE_PATTERNS = [
    r"\b(safer|alternative|different|another|better)\b.*\broute\b",
    r"\breroute\b",
    r"\b(change|switch)\b.*\broute\b",
    r"\broute\b.*\b(change|switch)\b",
    r"\bavoid\b.*\b(road|route|area|traffic)\b",
    # Hindi
    r"\b(doosra|dusra|safer)\b.*\b(rasta|road)\b",
]

# ── SAFETY_QUERY ──────────────────────────────────────────────────────────
SAFETY_PATTERNS = [
    r"\b(safe|risky|dangerous|hazard|risk)\b.*\b(road|route|ahead|here|segment|stretch)\b",
    r"\bsafety score\b",
    r"\b(how|what)\b.*\b(safe|risky|risk)\b",
    r"\b(road|route)\b.*\b(risk|danger|hazard)\b",
    r"\b(speed|lighting|traffic)\b.*\b(ahead|here)\b",
    # Hindi
    r"\b(rasta|road|sadak)\b.*\b(risky|safe|khatra)\b",
    r"\bkhatra\b",
]

# ── MUSIC_REQUEST ─────────────────────────────────────────────────────────
MUSIC_PATTERNS = [
    r"\bplay\b.*\b(music|song|songs|something|audio)\b",
    r"\b(music|song)\b.*\b(play|please|chalao|lao)\b",
    r"\bsome music\b",
    # Hindi
    r"\b(gaana|gana|music|song)\b.*\b(chalao|bajao|lao)\b",
]

# ── LANGUAGE_SWITCH ───────────────────────────────────────────────────────
LANGUAGE_PATTERNS = [
    r"\bswitch\b.*\b(?:to|language)\b",
    r"\bspeak\b.*\b(hindi|tamil|telugu|kannada|malayalam|marathi|bengali|gujarati|punjabi|odia|english)\b",
    r"\b(hindi|tamil|telugu|kannada|malayalam|marathi|bengali|gujarati|punjabi|odia|english)\b.*\b(mein|me)\b.*\b(baat|batao|bolo)\b",
    r"\b(baat|batao|bolo)\b.*\b(hindi|tamil|telugu|kannada|malayalam|marathi|bengali|gujarati|punjabi|odia|english)\b.*\b(mein|me)\b",
    r"\btamil (la|il|le)\b",
    r"\benglish please\b",
    r"\bhindi mein\b",
]

# ── PLACE_SEARCH (live business / place discovery via SerpApi) ───────────
# Natural-language place requests are matched with category + request/locative
# patterns rather than a rigid keyword list. Plurals ("cafes", "restaurants",
# "petrol pumps") and route/destination phrasing ("on the way", "along the
# route", "near my destination") are first-class here and mirrored in the
# frontend (frontend/src/services/conversation/phrases.ts).
_PLACE_CATEGORY = (
    r"caf(?:e|é)s?|coffee(?:\s+shops?)?|tea\s*(?:shops?|stalls?)?|chai"
    r"|restaurants?|dhabas?|eater(?:y|ies)|food(?:\s+(?:joints?|places?))?"
    r"|snacks?|breakfast|lunch|dinner|meals?|eat(?:ing)?|khana"
    r"|rest\s+stops?|rest\s+areas?|service\s+areas?|lay-?bys?|truck\s+stops?"
    r"|places?\s+to\s+(?:rest|stop|eat)|somewhere\s+to\s+(?:rest|stop|eat)"
    r"|something\s+to\s+eat|anything\s+to\s+eat"
    r"|petrol\s+pumps?|petrol\s+bunks?|fuel\s+stations?|gas\s+stations?"
    r"|petrol|diesel|fuel"
    r"|charging\s+stations?|ev\s+chargers?|chargers?"
    r"|pharmac(?:y|ies)|medical\s+stores?|chemists?|dawai"
    r"|atms?|hotels?|motels?|lodges?|parking|washrooms?|toilets?|restrooms?"
    r"|baker(?:y|ies)|shops?|stores?|supermarkets?|grocer(?:y|ies)"
    r"|hospitals?|clinics?|drive[\s-]?throughs?"
    r"|tourist\s+attractions?|places?\s+to\s+visit|things?\s+to\s+do|sightseeing"
)
_PLACE_REQUEST_VERB = (
    r"find|search(?:ing)?|look(?:ing)?\s+for|show|suggest|recommend|need|want"
    r"|get\s+me|give\s+me|take\s+me\s+to|where(?:\s+(?:can|could|should|do|is|are|will|might|to))?"
    r"|grab|stop\s+(?:at|by)|pull\s+over\s+(?:at|by)"
    r"|do\s+you\s+have|can\s+i\s+get|could\s+i\s+get"
)
_PLACE_QUALIFIER = (
    r"nearby|near\s+me|near\s+us|around\s+here|around\s+me|close\s+by"
    r"|close\s+to\s+(?:me|here)"
    r"|near\s+(?:my\s+|the\s+|our\s+)?destination"
    r"|close\s+to\s+(?:my\s+|the\s+|our\s+)?destination"
    r"|on\s+(?:my\s+|the\s+|our\s+)?(?:route|way)"
    r"|along\s+(?:my\s+|the\s+|our\s+)?(?:route|way)"
    r"|ahead(?:\s+on\s+(?:my\s+|the\s+|our\s+)?(?:route|way))?"
    r"|open\s+now|right\s+now|near\s+[a-z][a-z\s'.-]{1,30}"
)
PLACE_PATTERNS = [
    rf"\b(?:{_PLACE_REQUEST_VERB})\b.*\b(?:{_PLACE_CATEGORY})\b",
    rf"\b(?:{_PLACE_CATEGORY})\b.*\b(?:{_PLACE_QUALIFIER})\b",
    rf"\b(?:{_PLACE_QUALIFIER})\b.*\b(?:{_PLACE_CATEGORY})\b",
    rf"^\s*(?:(?:any|some|good|best|are\s+there|is\s+there|do\s+you\s+know|do\s+you\s+have|please|can\s+you|could\s+you|suggest|recommend)\s+)*(?:{_PLACE_CATEGORY})\s*(?:please|around|nearby|near\s+me|around\s+here)?\s*[?.!]*\s*$",
    r"\b(?:interesting|popular|tourist)\s+(?:places|spots|attractions)\b|\bthings?\s+to\s+do\b|\bsightseeing\b",
    r"\b(?:open now|nearby|near me|near us|on my route|along my route|ahead on my route|on the way|along the way|near destination|near my destination)\b",
    r"\b(take|need|want|have)\b.*\b(a\s+)?(?:break|rest|nap)\b",
    r"\b(hungry|starving)\b",
    # Hindi / Hinglish
    r"\b(coffee|chai|khana|petrol|dawai|dukaan|hotel)\b.*\b(kahan|paas|aage|dhoondo|dikhao)\b",
]

# ── PLACE_SELECTION (choosing one of the places just returned by search) ──
# Only meaningful with the latest place-search results attached as context;
# the resolver in place_selection.py refuses to invent a place when the
# utterance does not match a real returned candidate.
_POSITION_WORD = r"first|second|third|fourth|fifth|last|1st|2nd|3rd|4th|5th|\d+"
PLACE_SELECTION_PATTERNS = [
    # Position/list references only. A plain named destination
    # ("take me to Bandra West") is NOT a selection here: it may be a new
    # permanent destination, and the chat layer resolves it against the
    # latest search results with context instead of guessing.
    rf"\b(?:let'?s|let us|go|take me|drive me|navigate|head|select|choose)\b.*\b(?:{_POSITION_WORD}|one|two|three|four|five)(?:\s+(?:one|place|option|cafe|restaurant|stop))?\b",
    rf"\b(?:option|number|choice)\s*(?:#|number)?\s*(?:{_POSITION_WORD}|one|two|three|four|five)\b",
    r"\b(?:option|choice)\s+(?:ay|eh|be|bee|see|sea|dee|[a-e])(?=\s*(?:$|[.,!?]|please\b|now\b))",
    rf"^\s*(?:the\s+)?(?:{_POSITION_WORD}|one|two|three|four|five)(?:\s+(?:one|place|option|cafe|restaurant|stop))?\s*[.!?]*\s*$",
    r"\b(?:go there|take me there|let'?s go there|head there|navigate there)\b",
    r"\b(?:that|this)\s+(?:one|place|cafe|restaurant|stop|shop)\b",
    r"\b(?:that'?s the one|sounds good,? let'?s go|okay,? let'?s go|yes,? let'?s go)\b",
]

# ── RESUME_JOURNEY (end a temporary stop and return to the original journey)
RESUME_JOURNEY_PATTERNS = [
    r"\b(?:resume|continue|go back|head back|return)\b.*\b(?:journey|trip|drive|route|destination|original\s+(?:destination|route|journey))\b",
    r"\blet'?s\s+(?:continue|resume|go back|head back|keep going|move on)\b",
    r"\b(?:ready|good|okay|ok|time)\s+to\s+(?:continue|resume|go|leave|move)\b",
    r"\bresume\s+(?:my\s+)?(?:journey|drive|trip|route|navigation)\b",
    r"\bcontinue\s+to\s+(?:my|the|our)\s+(?:original\s+)?destination\b",
    r"\bback\s+to\s+(?:my|the|our)\s+(?:original\s+)?(?:destination|journey|route|trip)\b",
]

# ── SAFE_STOP_CONFIRMATION (explicit proof the driver is safely stopped) ──
# Only an explicit statement confirms the medical-safety gate. GPS, silence or
# a zero-speed reading are never enough and are never consulted here.
SAFE_STOP_CONFIRMATION_PATTERNS = [
    r"\b(?:i(?:'ve| have)|we(?:'ve| have))\s+(?:now\s+)?(?:safely\s+)?(?:pulled\s+over|stopped|parked)\b",
    r"\b(?:i(?:'m| am)|we(?:'re| are))\s+(?:now\s+)?(?:safely\s+)?(?:parked|stopped|pulled\s+over)\b",
    r"\b(?:i(?:'m| am)|we(?:'re| are))\s+(?:safely\s+)?(?:parked|stopped)\s+(?:somewhere\s+)?(?:safe|safely|legally|legal)\b",
    r"\b(?:the\s+)?(?:car|vehicle|truck|van|bike|scooter)\s+(?:is|has\s+been|'s)\s+(?:now\s+)?(?:safely\s+)?(?:stopped|parked|pulled\s+over)\b",
    r"\b(?:car|vehicle|truck|van|bike|scooter)\s+stopped\b",
    r"\b(?:safely\s+(?:stopped|parked)|parked\s+safely|pulled\s+over\s+safely)\b",
    r"\b(?:i(?:'ve| have)|we(?:'ve| have))\s+(?:stopped|parked)\s+the\s+(?:car|vehicle|truck|van|bike|scooter)\b",
    # Hindi / Hinglish
    r"\b(?:maine|maine\s+toh|humne)\s+(?:gaadi|gaadhi|gadi|car)\s+(?:rok|park)\s*(?:di|dii|li)?\b",
    r"\b(?:main|hum)\s+(?:safely\s+)?(?:ruk|park)\s*(?:gaya|gaye|hoon|hai)\b",
    r"गाड़ी\s*(?:रोक|पार्क)\s*(?:दी|ली|है)",
    r"(?:मैंने|हमने)\s*(?:गाड़ी|कार)\s*(?:रोक|पार्क)",
    r"सुरक्षित\s*(?:रूप\s*से\s*)?(?:रुक|रोक|पार्क)",
]

# ── HOSPITAL_NAVIGATION (choosing a verified hospital route after the gate) ─
HOSPITAL_NAVIGATION_PATTERNS = [
    r"\b(?:navigate|take\s+me|drive\s+me|get\s+me|head|go|route|directions?|guide)\b.*\b(?:hospital|nearest|closest|first|second|third|option|there|it)\b",
    r"\b(?:start|begin|show|open|give\s+me)\b.*\b(?:route|navigation|directions?)\b",
    r"\b(?:hospital|nearest\s+hospital|closest\s+hospital)\b.*\b(?:route|navigate|navigation|directions?)\b",
    r"\b(?:yes|okay|ok|sure|please|go\s+ahead)\b.*\b(?:navigate|route|take\s+me|hospital)\b",
]


_STOPPED_IN_TRAFFIC_RE = re.compile(
    r"\b(?:red\s+light|traffic\s+light|signal|junction|intersection|traffic|crossing|"
    r"middle\s+of\s+the\s+road|in\s+a\s+lane|in\s+the\s+lane)\b",
    re.I,
)
_SAFE_STOP_WORDS_RE = re.compile(r"\b(?:safely|safety|parked|parking|pulled\s+over|side\s+of\s+the\s+road)\b", re.I)


def is_safe_stop_confirmation(text: str) -> bool:
    """True only for an explicit, non-negated statement that the car is safely
    stopped somewhere safe (for example "I've pulled over.").

    GPS, speed, silence and a stop in traffic ("stopped at a red light") are
    never proof of a safe stop.
    """
    if not text or not text.strip():
        return False
    t = text.strip()
    if not _guarded_match(SAFE_STOP_CONFIRMATION_PATTERNS, t):
        return False
    if _STOPPED_IN_TRAFFIC_RE.search(t) and not _SAFE_STOP_WORDS_RE.search(t):
        return False
    return True


def is_hospital_navigation_request(text: str) -> bool:
    """True when the driver explicitly asks to start or see a hospital route."""
    if not text or not text.strip():
        return False
    return _any(HOSPITAL_NAVIGATION_PATTERNS, text.strip())


# ── STOP_HERE (pull over somewhere that is not necessarily a searched place)
STOP_HERE_PATTERNS = [
    r"\b(?:i'?m|i am|we'?re|we are|let'?s)\s+(?:stopping|stopped|parking)\s+here\b",
    r"\bstop(?:ping)?\s+here\b",
    r"\btaking a break here\b",
]

# ── CANCEL_STOP (end a temporary stop, keep the original journey) ─────────
# Explicit stop cancellation. Must not be swallowed by DESTINATION_CHANGE:
# "cancel the cafe stop" is not a new permanent destination.
CANCEL_STOP_PATTERNS = [
    r"\b(?:cancel|skip|forget|dismiss)\s+(?:the\s+|this\s+|my\s+)?(?:temporary\s+)?(?:cafe|cafe\s+stop|restaurant|stop|place|detour|break)\b",
    r"\b(?:stop|break)\s+(?:is\s+)?(?:cancelled|cancel(?:led)?)\b",
]

# ── DESTINATION_CHANGE (explicitly replace the original journey; never silent)
DESTINATION_CHANGE_PATTERNS = [
    r"\b(?:change|set|make|update|replace)\b.*\b(?:destination|journey|trip)\b.*\bto\b",
    r"\bnew\s+(?:permanent\s+)?destination\b",
]

# Language mapping used when a language-switch intent is detected.
LANGUAGE_ALIASES: dict[str, str] = {
    "english": "en-IN",
    "hindi": "hi-IN",
    "tamil": "ta-IN",
    "telugu": "te-IN",
    "kannada": "kn-IN",
    "malayalam": "ml-IN",
    "marathi": "mr-IN",
    "bengali": "bn-IN",
    "gujarati": "gu-IN",
    "punjabi": "pa-IN",
    "odia": "od-IN",
}


_HYPOTHETICAL_RE = re.compile(
    r"\b(?:what if|if (?:i|you|someone|somebody|a driver|we) (?:feel|feels|were|was|am|is|get|gets|had|have|say|said|tell|told)|"
    r"suppose|supposing|imagine|hypothetically|for example)\b",
    re.I,
)
_NEGATION_RE = re.compile(
    r"\b(?:not|no|never|without|nahi|nahin|nai|mat)\b|\b\w+n't\b|नहीं|नही|मत|बिना",
    re.I,
)
_CONTRAST_RE = re.compile(r"\b(?:but|however|though|although|yet)\b", re.I)


def _any(patterns: list[str], text: str) -> bool:
    lowered = text.lower()
    return any(re.search(p, lowered) for p in patterns)


def _guarded_match(patterns: list[str], text: str) -> bool:
    """Match a disclosure pattern without treating negated or hypothetical
    sentences as real disclosures ("I'm not dizzy", "what if I felt dizzy?")."""
    for sentence in re.split(r"[.!?।;]+", text or ""):
        sentence = sentence.strip()
        if not sentence or _HYPOTHETICAL_RE.search(sentence):
            continue
        for pattern in patterns:
            for match in re.finditer(pattern, sentence, re.I):
                prefix = sentence[: match.start()]
                # Negation only applies inside the same clause; "I'm not
                # sleepy but I crashed" is still an emergency.
                prefix = _CONTRAST_RE.split(prefix)[-1]
                local = " ".join(prefix.split()[-4:])
                if _NEGATION_RE.search(local):
                    continue
                return True
    return False


def target_language_for(text: str) -> str | None:
    """If this utterance is a language switch, return the target BCP-47 code."""
    lowered = text.lower()
    for alias, code in LANGUAGE_ALIASES.items():
        # "switch to X", "speak X", "X mein baat", "X la/il/le"
        if re.search(rf"\b(switch|speak|talk|bolo|batao|baat)\b.*\b{alias}\b", lowered) or re.search(
            rf"\b{alias}\b.*\b(mein|me|la|il|le|please)\b", lowered
        ):
            return code
    return None


def fatigue_severity(text: str) -> str | None:
    """Classify explicit fatigue disclosure severity.

    Returns "severe" for sleepy / unable to concentrate / falling asleep,
    "tired" for a milder "starting to feel tired" disclosure, and None when
    no fatigue phrase is present. Negated or hypothetical sentences return None.
    """
    if not text or not text.strip():
        return None
    t = text.strip()
    if _guarded_match(SEVERE_FATIGUE_PATTERNS, t):
        return "severe"
    if _guarded_match(SIGNIFICANT_FATIGUE_PATTERNS, t):
        return "significant"
    if _guarded_match(FATIGUE_PATTERNS, t):
        return "tired"
    return None


def is_medical_safety(text: str) -> bool:
    """True for a dizziness / non-severe medical disclosure."""
    if not text or not text.strip():
        return False
    return _guarded_match(MEDICAL_SAFETY_PATTERNS, text.strip())


def is_severe_emergency(text: str) -> bool:
    if not text or not text.strip():
        return False
    return _guarded_match(SEVERE_EMERGENCY_PATTERNS, text.strip())


def is_hindi_emergency(text: str) -> bool:
    return bool(
        text
        and re.search(
            r"(?:आपातकालीन|इमरजेंसी).*(?:मदद|सहायता)|(?:मदद|सहायता).*(?:आपातकालीन|इमरजेंसी)",
            text,
        )
    )


def is_companionship_request(text: str) -> bool:
    """True for an explicit request to talk more, share a fact/story or discuss
    a topic. Ordinary chit-chat is still GENERAL_CONVERSATION."""
    if not text or not text.strip():
        return False
    return _any(COMPANIONSHIP_PATTERNS, text.strip())


def is_destination_query(text: str) -> bool:
    """True when the driver is asking about remaining distance/ETA."""
    if not text or not text.strip():
        return False
    return _any(DESTINATION_PATTERNS, text.strip())


def classify_intent(text: str) -> str:
    """Deterministic classification — the safety backstop. Priority order:
    EMERGENCY > MEDICAL_SAFETY > FATIGUE_DISCLOSURE > ROUTE_REQUEST >
    SAFETY_QUERY > MUSIC_REQUEST > LANGUAGE_SWITCH > RESUME_JOURNEY >
    CANCEL_STOP > START_NAVIGATION / ROUTE_PREVIEW / DEMO_DRIVE >
    DESTINATION_CHANGE > PLACE_SELECTION > PLACE_SEARCH >
    STOP_HERE > DESTINATION_QUERY > COMPANIONSHIP > GENERAL_CONVERSATION."""
    if not text or not text.strip():
        return "GENERAL_CONVERSATION"
    t = text.strip()
    # Severe medical symptoms and explicit calls for help always win.
    if _guarded_match(SEVERE_EMERGENCY_PATTERNS, t):
        return "EMERGENCY"
    # Dizziness is a medical-safety response, never a cafe/rest-stop search.
    if _guarded_match(MEDICAL_SAFETY_PATTERNS, t):
        return "MEDICAL_SAFETY"
    if _guarded_match(EMERGENCY_PATTERNS, t):
        return "EMERGENCY"
    if _guarded_match(FATIGUE_PATTERNS, t):
        return "FATIGUE_DISCLOSURE"
    if _any(TALK_WHILE_PATTERNS, t):
        return "COMPANIONSHIP"
    if _any(STOP_PLACE_PATTERNS, t):
        return "PLACE_SEARCH"
    if _any(ROUTE_PATTERNS, t):
        return "ROUTE_REQUEST"
    if _any(SAFETY_PATTERNS, t):
        return "SAFETY_QUERY"
    if _any(MUSIC_PATTERNS, t):
        return "MUSIC_REQUEST"
    if _any(LANGUAGE_PATTERNS, t) or target_language_for(t):
        return "LANGUAGE_SWITCH"
    if _any(RESUME_JOURNEY_PATTERNS, t):
        return "RESUME_JOURNEY"
    if _any(CANCEL_STOP_PATTERNS, t):
        return "CANCEL_STOP"
    command = journey_command(t)
    if command:
        return command
    if _any(DESTINATION_CHANGE_PATTERNS, t):
        return "DESTINATION_CHANGE"
    if _any(PLACE_SELECTION_PATTERNS, t):
        return "PLACE_SELECTION"
    if _any(PLACE_PATTERNS, t):
        return "PLACE_SEARCH"
    if _any(STOP_HERE_PATTERNS, t):
        return "STOP_HERE"
    if is_destination_query(t):
        return "DESTINATION_QUERY"
    if _any(COMPANIONSHIP_PATTERNS, t):
        return "COMPANIONSHIP"
    return "GENERAL_CONVERSATION"


def is_place_search(text: str) -> bool:
    """True when the utterance asks for a live place/business discovery.

    Checked independently of the safety priority so a fatigued driver who
    says "I'm tired, find me a coffee shop" keeps FATIGUE_DISCLOSURE as the
    intent while still getting the place search.
    """
    if not text or not text.strip():
        return False
    return _any(PLACE_PATTERNS, text.strip()) or _any(STOP_PLACE_PATTERNS, text.strip())


def is_place_selection(text: str) -> bool:
    """True when the utterance looks like choosing a previously listed place."""
    if not text or not text.strip():
        return False
    return _any(PLACE_SELECTION_PATTERNS, text.strip())


def is_location_identification_request(text: str) -> bool:
    """True for questions that ask what is at the driver's current position."""
    return bool(
        re.search(
            r"\b(?:what(?:'s| is) (?:this|that) place|what place is this|"
            r"identify (?:this|that) place|where am i)\b",
            (text or "").strip(),
            flags=re.I,
        )
    )


def is_resume_journey(text: str) -> bool:
    if not text or not text.strip():
        return False
    return _any(RESUME_JOURNEY_PATTERNS, text.strip())


def is_cancel_stop(text: str) -> bool:
    if not text or not text.strip():
        return False
    return _any(CANCEL_STOP_PATTERNS, text.strip())


def merge_intent(model_intent: str | None, text: str) -> str:
    """Safety/deterministic rules always win over the model.

    A deterministic match that is not GENERAL_CONVERSATION is authoritative
    (safety-critical categories and explicit place/destination requests);
    the model can only refine general conversation into a semantic intent.
    """
    deterministic = classify_intent(text)
    if deterministic != "GENERAL_CONVERSATION":
        return deterministic
    if model_intent and model_intent in {
        "EMERGENCY",
        "MEDICAL_SAFETY",
        "FATIGUE_DISCLOSURE",
        "SAFETY_QUERY",
        "ROUTE_REQUEST",
        "MUSIC_REQUEST",
        "LANGUAGE_SWITCH",
        "PLACE_SEARCH",
        "PLACE_SELECTION",
        "RESUME_JOURNEY",
        "CANCEL_STOP",
        "STOP_HERE",
        "DESTINATION_CHANGE",
        "DESTINATION_QUERY",
        "COMPANIONSHIP",
        *JOURNEY_COMMANDS,
        "GENERAL_CONVERSATION",
    }:
        return model_intent
    return deterministic
