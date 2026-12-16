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
    r"\b(sleepy|drowsy|dozy|drowsiness|dozing)\b",
    r"\b(falling|about to fall|gonna fall|going to fall)\b.*\b(asleep|sleep)\b",
    r"\bcan'?t (keep|hold) (my )?eyes open\b",
    r"\b(can'?t|cannot|can not|unable to)\s+(concentrate|focus|stay awake)\b",
    r"\b(losing|lost)\s+(my\s+)?(focus|concentration)\b",
    r"\beyes?\s+(are\s+|feel\s+)?(closing|dropping)\b",
    r"\bnodding off\b",
    r"\bexhausted\b",
    r"\bneend aa\b",
    r"\bnind aa\b",
    r"\baankh\w* band\b",
    r"\bsurukku\b|\bsirukku\b",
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
PLACE_PATTERNS = [
    r"\b(find|search|look(?:ing)? for|show|suggest|recommend|need|want|get me|take me to)\b.*\b(shop|store|restaurant|cafe|coffee|tea|fuel|petrol|diesel|charging|atm|pharmacy|medical|hospital|hotel|motel|parking|washroom|toilet|bakery|dhaba|food|snack|breakfast|lunch|dinner|drive.?through|rest stop|rest area|service area|lay-?by|truck stop)\b",
    r"\b(coffee shop|cafe|restaurant|petrol pump|fuel station|charging station|drive.?through|dhaba|pharmacy|atm)\b",
    r"\b(rest stop|rest area|service area|lay-?by|truck stop|place to rest|somewhere to (?:stop|rest))\b",
    r"\b(open now|nearby|near me|on my route|along my route|ahead on my route)\b",
    r"\b(take|need|want)\b.*\b(a\s+)?break\b",
    # Hindi / Hinglish
    r"\b(coffee|chai|khana|petrol|dawai|dukaan|hotel)\b.*\b(kahan|paas|aage|dhoondo|dikhao)\b",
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
    MUSIC_REQUEST > LANGUAGE_SWITCH > PLACE_SEARCH > DESTINATION_QUERY >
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
    if _any(PLACE_PATTERNS, t):
        return "PLACE_SEARCH"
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
        "DESTINATION_QUERY",
        "GENERAL_CONVERSATION",
    }:
        return model_intent
    return deterministic
