"""Deterministic intent classification for Sleep Drive.

Safety-critical transitions are decided by RULES, never by the LLM. If the
driver says "I think I'm falling asleep" or "I've crashed", those MUST map to
FATIGUE_DISCLOSURE / EMERGENCY regardless of what a model proposes.

Priority order (highest wins):
    EMERGENCY > FATIGUE_DISCLOSURE > ROUTE_REQUEST > SAFETY_QUERY
    > MUSIC_REQUEST > LANGUAGE_SWITCH > PLACE_SEARCH > GENERAL_CONVERSATION

The Groq model proposes a semantic intent; this module overrides it when a
deterministic safety pattern matches, and provides the fallback when the
model is unavailable.
"""
from __future__ import annotations

import re

# ── EMERGENCY ──────────────────────────────────────────────────────────────
EMERGENCY_PATTERNS = [
    r"\bcrashe?d?\b",
    r"\baccident\b",
    r"\bhelp\b",
    r"\bemergency\b",
    r"\bambulance\b",
    r"\b(bleeding|blood)\b",
    r"\b(medical|doctor|hospital)\b.*\b(need|now|quick)",
    r"\b(urgent|serious)\b.*\b(help|problem)",
    # Hindi
    r"\b(help karo|madad karo|bachao)\b",
    r"\b(accident ho gaya|accident ho gaya hai)\b",
    r"\b(emergency hai)\b",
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


def _any(patterns: list[str], text: str) -> bool:
    lowered = text.lower()
    return any(re.search(p, lowered) for p in patterns)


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
    no fatigue phrase is present.
    """
    if not text or not text.strip():
        return None
    t = text.strip()
    if _any(SEVERE_FATIGUE_PATTERNS, t):
        return "severe"
    if _any(SIGNIFICANT_FATIGUE_PATTERNS, t):
        return "significant"
    if _any(FATIGUE_PATTERNS, t):
        return "tired"
    return None


def is_destination_query(text: str) -> bool:
    """True when the driver is asking about remaining distance/ETA."""
    if not text or not text.strip():
        return False
    return _any(DESTINATION_PATTERNS, text.strip())


def classify_intent(text: str) -> str:
    """Deterministic classification — the safety backstop. Priority order:
    EMERGENCY > FATIGUE_DISCLOSURE > ROUTE_REQUEST > SAFETY_QUERY >
    MUSIC_REQUEST > LANGUAGE_SWITCH > RESUME_JOURNEY > CANCEL_STOP >
    DESTINATION_CHANGE > PLACE_SELECTION > PLACE_SEARCH > DESTINATION_QUERY >
    GENERAL_CONVERSATION."""
    if not text or not text.strip():
        return "GENERAL_CONVERSATION"
    t = text.strip()
    if _any(EMERGENCY_PATTERNS, t):
        return "EMERGENCY"
    if _any(FATIGUE_PATTERNS, t):
        return "FATIGUE_DISCLOSURE"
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
    return "GENERAL_CONVERSATION"


def is_place_search(text: str) -> bool:
    """True when the utterance asks for a live place/business discovery.

    Checked independently of the safety priority so a fatigued driver who
    says "I'm tired, find me a coffee shop" keeps FATIGUE_DISCLOSURE as the
    intent while still getting the place search.
    """
    if not text or not text.strip():
        return False
    return _any(PLACE_PATTERNS, text.strip())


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
        "GENERAL_CONVERSATION",
    }:
        return model_intent
    return deterministic
