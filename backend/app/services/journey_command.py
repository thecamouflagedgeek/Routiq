"""Spoken requests to start a trip, preview its route or run the demo drive.

The app carries these out itself: it has the GPS fix, the map and the demo. It
reads the usual wordings on its own (frontend/src/lib/journeyCommand.ts, which
these rules mirror). What reaches the server is named here, so it is never
mistaken for small talk or a place search, and handed back as an action.

"Take me to X" is left out on purpose. During a journey it may mean a stop or a
new destination, which place_selection.py and journey.py settle.
"""
from __future__ import annotations

import re

START_NAVIGATION = "START_NAVIGATION"
ROUTE_PREVIEW = "ROUTE_PREVIEW"
DEMO_DRIVE = "DEMO_DRIVE"
JOURNEY_COMMANDS = (START_NAVIGATION, ROUTE_PREVIEW, DEMO_DRIVE)

_NOUN = r"(?:routes?|journey|trip|way|directions)"
_DEMO = re.compile(
    r"\b(?:d[aeiou]*h?m+[aeiou]+|demmo|devo|memo|nemo|them ?o|the mo(?:re)?|test|practi[cs]e|trial)"
    r"\s+(?:drives?|dry|dri|ride|mode|dive)\b|"
    r"\b(?:demo|demonstration|simulated|simulation|simulate)\b"
    r"|\bhow (?:does )?(?:the |this |your )?navigation (?:work|works|looks)\b|डेमो", re.I)
_PREVIEW = re.compile(
    rf"\bpreview\b|प्रीव्यू|\b(?:show|see|view|look at|display)(?:\s+(?:me|us))?"
    rf"(?:\s+(?:the|my|our|a|all|full|whole|entire|available|possible|planned|other|alternative))*\s+{_NOUN}\b"
    r"|\b(?:how|what)\b.*\b(?:route|journey|trip|drive)\b.*\blooks?\b"
    r"|\bwhat\s+(?:are\s+)?(?:the\s+|my\s+)?(?:available\s+|possible\s+)?routes\b", re.I)
_NOT_PREVIEW = re.compile(
    r"\b(?:traffic|hazards?|risks?|risky|safe|safer|safety|danger\w*|weather|potholes?|history|memor\w+|photos?"
    r"|different|better|another|(?:alternative|other) route)\b", re.I)
_START = re.compile(
    r"\b(?:start|begin|commence|launch|activate)\s+(?:(?:the|my|our|a|this|live|real)\s+)*"
    r"(?:navigation|navigating|navigate|journey|trip|drive|driving|ride|route|guidance|directions|travel)\b"
    r"|^(?:(?:please|okay|ok|now|so|yes|alright|just|can you|could you|let'?s|i want to)\s+)*(?:start|begin|commence)"
    r"(?:\s+(?:it|now|please|moving|going|driving|off|right away))*(?=\W*$|\s+(?:from|to|towards)\b)"
    r"|(?:नेविगेशन|सफ़?र|यात्रा)\s*(?:शुरू|चालू)", re.I)
_REFUSED = re.compile(
    r"^(?:(?:please|can you|could you)\s+)*(?:stop|end|cancel|exit|quit|pause|close|resume|continue|report)\b"
    r"|\b(?:don'?t|do not|never|not)\s+(?:\w+\s+){0,2}?(?:start|begin|show)\b|मत|नहीं", re.I)
_ASKING = re.compile(r"^(?:when|why|how long|how far|what time|should i|is it|did|have)\b", re.I)
_OTHER_DEMO = re.compile(r"\b(?:emergency|accident|sleep|alarm)\b", re.I)


def journey_command(text: str | None) -> str | None:
    """Which of the three was asked for, or None."""
    said = re.sub(r"\s+", " ", (text or "").replace("\u2019", "'")).strip()
    if not said or _REFUSED.search(said):
        return None
    if _DEMO.search(said):
        return None if _OTHER_DEMO.search(said) else DEMO_DRIVE
    if _PREVIEW.search(said) and not _NOT_PREVIEW.search(said):
        return ROUTE_PREVIEW
    if _START.search(said) and not _ASKING.search(said):
        return START_NAVIGATION
    return None


def command_action(intent: str, text: str) -> dict:
    """What the app should do. Nothing is started, or claimed to be, by the server."""
    plain = {START_NAVIGATION: "start navigation", ROUTE_PREVIEW: "show me the route preview", DEMO_DRIVE: "start a demo drive"}
    # The driver's own words name the place; the model only recognised the wish.
    return {"type": "journey_command", "command": intent, "say": text if journey_command(text) == intent else plain[intent]}


def journey_reply(intent: str, language: str | None) -> str:
    """For a client that cannot carry the command out."""
    if (language or "").lower().startswith("hi"):
        return "यह मैप स्क्रीन पर होता है। वहाँ रास्ता चुनकर फिर से कहिए।"
    return {
        START_NAVIGATION: "Navigation starts from the map. Choose a destination there and ask me again.",
        ROUTE_PREVIEW: "The route preview is on the map. Choose a destination there and ask me again.",
        DEMO_DRIVE: "The demo drive runs on the map. Open it there and ask me again.",
    }[intent]
