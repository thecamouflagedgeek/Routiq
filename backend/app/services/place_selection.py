"""Resolve a driver's spoken place selection against REAL search results.

The resolver is deliberately conservative: it only ever selects a place that
was returned by the latest SerpApi search context. It supports matching by
business name, list position ("second one"), rating, and focused pronoun
("let's go there"). Ambiguous or unmatched utterances ask a short
clarification instead of guessing.

No network calls happen here.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any, Literal


SelectionStatus = Literal[
    "selected",
    "ambiguous",
    "not_found",
    "incomplete_coordinates",
    "no_context",
]


@dataclass
class SelectionOutcome:
    status: SelectionStatus
    place: dict[str, Any] | None = None
    candidates: list[dict[str, Any]] = field(default_factory=list)
    reply: str = ""


_POSITION_WORDS: dict[str, int | None] = {
    "first": 0,
    "1st": 0,
    "one": 0,
    "1": 0,
    "second": 1,
    "2nd": 1,
    "two": 1,
    "2": 1,
    "third": 2,
    "3rd": 2,
    "three": 2,
    "3": 2,
    "fourth": 3,
    "4th": 3,
    "four": 3,
    "4": 3,
    "fifth": 4,
    "5th": 4,
    "five": 4,
    "5": 4,
    "last": None,
}

_STOPWORDS = {
    "a", "an", "the", "to", "at", "in", "on", "of", "and", "or", "for",
    "please", "okay", "ok", "yes", "yeah", "sure", "alright", "lets", "let",
    "us", "go", "going", "take", "me", "drive", "navigate", "head",
    "towards", "with", "i", "want", "wanna", "would", "like", "visit",
    "that", "this", "there", "here", "one", "place", "option", "number",
    "select", "choose", "cafe", "café", "coffee", "shop", "restaurant",
    "stop", "store", "business", "nearest", "closest", "it", "my", "our",
    "im", "am", "are", "we", "can", "could", "will", "now", "just",
    "let's", "that's", "what's", "yep", "yup", "fine", "cool", "great",
    "take", "taking", "set", "make", "update", "change", "actually",
    "maybe", "um", "uh", "hey", "routiq", "please",
}


def _norm(text: str) -> str:
    return re.sub(
        r"\s+",
        " ",
        (text or "")
        .strip()
        .lower()
        .replace("\u2019", "'")
        .replace("\u2018", "'")
        .replace("\u2013", "-")
        .replace("\u2014", "-"),
    )


def short_place_name(title: str, limit: int = 64) -> str:
    """Readable business name for speech: drops Google's "| Branch" suffix."""
    raw = str(title or "Place").strip()
    name = re.split(r"\s*[|–—]\s*", raw, maxsplit=1)[0].strip()
    if not name:
        name = raw
    if len(name) > limit:
        name = name[:limit].rsplit(" ", 1)[0].strip()
    return name or "Place"


def _valid_coord(value: Any) -> bool:
    try:
        v = float(value)
    except (TypeError, ValueError):
        return False
    return math.isfinite(v)


def has_valid_coordinates(place: dict[str, Any]) -> bool:
    return _valid_coord(place.get("lat")) and _valid_coord(place.get("lon"))


def _candidate_names(candidates: list[dict[str, Any]], max_items: int = 3) -> str:
    names = [short_place_name(str(c.get("title") or "Place")) for c in candidates[:max_items]]
    if len(names) <= 1:
        return "".join(names)
    if len(names) == 2:
        return f"{names[0]} or {names[1]}"
    return f"{', '.join(names[:-1])}, or {names[-1]}"


def _result_list(context: Any) -> tuple[list[dict[str, Any]], int | None]:
    if not isinstance(context, dict):
        return [], None
    results = context.get("results")
    if not isinstance(results, list):
        return [], None
    candidates: list[dict[str, Any]] = []
    for item in results:
        if isinstance(item, dict) and str(item.get("title") or "").strip():
            candidates.append(item)
    focused = context.get("focused_index")
    if not isinstance(focused, int) or focused < 0 or focused >= len(candidates):
        focused = None
    return candidates, focused


def _significant_tokens(text: str) -> list[str]:
    raw = re.findall(r"[a-z0-9][a-z0-9'&-]*", _norm(text))
    return [t for t in raw if t not in _STOPWORDS and len(t) > 1]


def _title_tokens(title: str) -> set[str]:
    raw = re.findall(r"[a-z0-9][a-z0-9'&-]*", _norm(title))
    return {t for t in raw if t not in _STOPWORDS and len(t) > 1}


_ORDINAL = r"(?:first|1st|one|1|second|2nd|two|2|third|3rd|three|3|fourth|4th|four|4|fifth|5th|five|5|last|\d+)"


_LETTERS = {"a": 0, "ay": 0, "eh": 0, "b": 1, "be": 1, "bee": 1, "c": 2, "see": 2, "sea": 2, "d": 3, "dee": 3, "e": 4}
_LETTER = re.compile(
    r"\b(?:option|choice|number)\s+(ay|eh|be|bee|see|sea|dee|[a-e])(?=\s*(?:$|[.,!?]|please\b|now\b))"
    r"|^\s*(?:(?:pick|choose|select|go with|take me to)\s+)?([a-e])\s*[.!?]*$")


def _position_index(text: str, total: int) -> tuple[bool, int | None]:
    t = _norm(text)
    letter = _LETTER.search(t)
    if letter:
        return True, _LETTERS[letter.group(1) or letter.group(2)]
    patterns = [
        rf"\b(?:number|option|place|choice)\s*(?:#|number)?\s*{_ORDINAL}(?=\s*(?:$|[.,!?]|one\b|place\b|option\b|cafe\b|restaurant\b|stop\b|please\b|now\b))",
        rf"\b(?:the|go with|choose|select|take me to|let'?s go to|let us go to)\s+{_ORDINAL}(?:\s+(?:one|place|option|cafe|restaurant|stop))?(?=\s*(?:$|[.,!?]|please\b|now\b))",
        rf"^\s*{_ORDINAL}(?:\s+(?:one|place|option|cafe|restaurant|stop))?\s*[.!?]*$",
    ]
    for pattern in patterns:
        m = re.search(pattern, t)
        if not m:
            continue
        word = re.search(_ORDINAL, m.group(0)).group(0)  # type: ignore[union-attr]
        if word == "last":
            return True, total - 1 if total else None
        if word.isdigit():
            return True, int(word) - 1
        idx = _POSITION_WORDS.get(word)
        return True, idx
    return False, None


def _rating_match(text: str, candidates: list[dict[str, Any]]) -> list[dict[str, Any]]:
    m = re.search(r"\b([1-5](?:\.\d)?)\s*(?:star|stars|rating)\b", _norm(text))
    if not m:
        return []
    wanted = float(m.group(1))
    matches = []
    for c in candidates:
        rating = c.get("rating")
        if isinstance(rating, (int, float)) and abs(float(rating) - wanted) <= 0.11:
            matches.append(c)
    return matches


def _name_matches(text: str, candidates: list[dict[str, Any]]) -> list[tuple[float, dict[str, Any]]]:
    spoken = _significant_tokens(text)
    if not spoken:
        return []
    scored: list[tuple[float, dict[str, Any]]] = []
    for c in candidates:
        title = str(c.get("title") or "")
        name = short_place_name(title)
        title_tokens = _title_tokens(title)
        name_tokens = _title_tokens(name)
        title_norm = _norm(title)
        name_norm = _norm(name)

        score = 0.0
        if name_norm and name_norm in _norm(text):
            score += 10.0 + len(name_tokens)
        elif title_norm and title_norm in _norm(text):
            score += 10.0 + len(title_tokens)

        # Require meaningful token overlap; a lone generic token ("coffee")
        # should still count so multiple coffee shops become ambiguous.
        matched = [tok for tok in spoken if tok in title_tokens or tok in name_tokens]
        if matched:
            unique = set(matched)
            # Prefer matching distinctive tokens; matching the full spoken
            # phrase is stronger than one incidental word.
            score += len(unique) * 2.0
            if len(unique) == len(set(spoken)):
                score += 3.0
            if len(unique) >= 2:
                score += 1.0
        if score > 0:
            scored.append((score, c))
    scored.sort(key=lambda item: item[0], reverse=True)
    return scored


def _pronoun_reference(text: str) -> bool:
    t = _norm(text)
    return bool(
        re.search(
            r"\b(?:there|that one|this one|that place|this place|that cafe|this cafe|"
            r"that restaurant|this restaurant|that shop|this shop|it)\b",
            t,
        )
    )


def resolve_place_selection(text: str, context: Any) -> SelectionOutcome:
    """Resolve `text` against the latest search context's real results."""
    candidates, focused = _result_list(context)
    if not candidates:
        return SelectionOutcome(
            status="no_context",
            reply=(
                "I don't have a recent list of places. Ask me to find cafes, "
                "restaurants, or a rest stop nearby first."
            ),
        )

    # 1. Explicit list position ("second one", "option 3", "the last one").
    has_pos, pos_index = _position_index(text, len(candidates))
    if has_pos:
        if pos_index is not None and 0 <= pos_index < len(candidates):
            chosen = candidates[pos_index]
            return _select(chosen, candidates)
        return SelectionOutcome(
            status="not_found",
            candidates=candidates,
            reply=(
                f"I only found {len(candidates)} place"
                f"{'s' if len(candidates) != 1 else ''}: "
                f"{_candidate_names(candidates)}. Which one would you like?"
            ),
        )

    # 2. Rating-based selection ("the one rated 4.6").
    rating_hits = _rating_match(text, candidates)
    if len(rating_hits) == 1:
        return _select(rating_hits[0], candidates)
    if len(rating_hits) > 1:
        return _ambiguous(rating_hits, candidates)

    # 3. Name match against actual returned titles.
    matches = _name_matches(text, candidates)
    if matches:
        top_score = matches[0][0]
        top = [c for score, c in matches if abs(score - top_score) < 0.001]
        if len(top) == 1:
            return _select(top[0], candidates)
        return _ambiguous(top, candidates)

    # 4. Grounded pronoun ("let's go there") resolves to the highlighted
    #    candidate when the previous reply clearly focused one place.
    spoken = _significant_tokens(text)
    if _pronoun_reference(text) and not spoken:
        if len(candidates) == 1:
            return _select(candidates[0], candidates)
        if focused is not None:
            return _select(candidates[focused], candidates)
        return _ambiguous(candidates[:3], candidates)

    # 5. A bare affirmative after a highlighted recommendation ("okay",
    #    "sure") is still context-grounded, but only if the reply focused one.
    if focused is not None and re.fullmatch(
        r"(?:yes|yeah|yep|sure|okay|ok|alright|sounds good|please do|do it)[.!]*",
        _norm(text),
    ):
        return _select(candidates[focused], candidates)

    return SelectionOutcome(
        status="not_found",
        candidates=candidates,
        reply=(
            "I couldn't match that to one of the places I found. "
            f"The options are {_candidate_names(candidates)}. "
            "You can say the name or the number."
        ),
    )


def is_place_name_selection(text: str, context: Any) -> bool:
    """Recognize a short, direct business-name reply without matching casual mentions."""
    candidates, _ = _result_list(context)
    normalized = _norm(text).strip(" .,!?:;")
    if not normalized or len(normalized.split()) > 6:
        return False
    spoken = set(_significant_tokens(normalized))
    for candidate in candidates:
        title = _norm(short_place_name(str(candidate.get("title") or "")))
        if title and (
            normalized == title
            or re.fullmatch(rf"(?:please\s+)?{re.escape(title)}(?:\s+please)?", normalized)
            or (len(spoken) >= 2 and spoken.issubset(_title_tokens(title)))
        ):
            return True
    return False


def _ambiguous(
    matches: list[dict[str, Any]], all_candidates: list[dict[str, Any]]
) -> SelectionOutcome:
    # De-duplicate while preserving order.
    unique: list[dict[str, Any]] = []
    for m in matches:
        if m not in unique:
            unique.append(m)
    if len(unique) == 1:
        return _select(unique[0], all_candidates)
    return SelectionOutcome(
        status="ambiguous",
        candidates=unique,
        reply=(
            f"I found more than one match: {_candidate_names(unique)}. "
            "Which one would you like?"
        ),
    )


def _select(chosen: dict[str, Any], candidates: list[dict[str, Any]]) -> SelectionOutcome:
    name = short_place_name(str(chosen.get("title") or "Place"))
    if not has_valid_coordinates(chosen):
        return SelectionOutcome(
            status="incomplete_coordinates",
            candidates=candidates,
            reply=(
                f"I found {name}, but its map location is incomplete, so I can't "
                "navigate there. Please choose another place."
            ),
        )
    return SelectionOutcome(
        status="selected",
        place=dict(chosen),
        candidates=candidates,
        reply=f"Okay, setting {name} as a temporary stop. I'll keep your original destination saved.",
    )


# ── Journey command helpers (deterministic, no network) ──────────────────
_CANCEL_TEMP_RE = re.compile(
    r"\b(?:cancel|skip|forget|drop)\b.*\b(?:cafe|stop|place|detour|restaurant|break)\b"
    r"|\bnever\s*mind\b"
    r"|\bchanged?\s+my\s+mind\b"
    r"|\bactually,?\s+(?:forget|cancel)\s+(?:that|it|this)\b",
    re.I,
)


def is_cancel_temporary_request(text: str) -> bool:
    return bool(_CANCEL_TEMP_RE.search(text or ""))


def extract_destination_change(text: str) -> str:
    """Extract a named new permanent destination from an explicit change
    request. Returns an empty string when the driver did not name one."""
    raw = re.sub(r"\s+", " ", (text or "").strip())
    if not raw:
        return ""
    patterns = [
        r"\b(?:change|set|make|update|replace)\b[^.?!]{0,40}?\b(?:destination|journey|trip)\b[^.?!]{0,20}?\bto\b\s*(.+)$",
        r"\bnew\s+(?:permanent\s+)?destination\b(?:\s*(?:is|to|as))?\s*[:,-]?\s*(.+)$",
        r"\b(?:destination|journey|trip)\b\s*(?:is|to|as)\b\s*(.+)$",
    ]
    for pattern in patterns:
        match = re.search(pattern, raw, flags=re.I)
        if not match:
            continue
        value = match.group(1).strip(" .,!?;:-")
        value = re.sub(r"^(?:to|is|at)\s+", "", value, flags=re.I)
        value = re.sub(r"\s+(?:please|now)$", "", value, flags=re.I)
        value = value.strip(" .,!?;:-")
        if value and value.lower() not in {"it", "there", "somewhere", "a place", "my destination"}:
            return value[:80]
    return ""


_GENERIC_DESTINATION_NAMES = {
    "there",
    "here",
    "it",
    "that",
    "this",
    "somewhere",
    "anywhere",
    "a place",
    "the place",
    "one",
    "first",
    "second",
    "third",
    "fourth",
    "fifth",
    "last",
    "my destination",
    "the destination",
    "original destination",
}


def _clean_named_destination(value: str) -> str:
    value = re.sub(r"^\s*(?:to|towards|visit)\s+", "", value or "", flags=re.I)
    value = re.split(
        r"\b(?:please|now|just|right now|today|tomorrow|open now)\b",
        value or "",
        flags=re.I,
    )[0]
    return value.strip(" .,!?;:")[:120]


def _has_named_place(text: str) -> bool:
    # Significant tokens exclude verbs/pronouns/category words, so a bare
    # "that cafe" / "the second one" is not treated as a named place.
    return any(token not in _PLACE_REFERENCE_WORDS for token in _significant_tokens(text))


_PLACE_REFERENCE_WORDS = {
    "there",
    "here",
    "it",
    "that",
    "this",
    "one",
    "place",
    "option",
    "number",
    "cafe",
    "café",
    "coffee",
    "shop",
    "restaurant",
    "stop",
    "store",
    "business",
    "location",
    "first",
    "second",
    "third",
    "fourth",
    "fifth",
    "last",
    "nearest",
    "closest",
    "good",
    "best",
    "popular",
    "nearby",
    "petrol",
    "pump",
    "bunk",
    "fuel",
    "gas",
    "station",
    "diesel",
    "hospital",
    "clinic",
    "pharmacy",
    "chemist",
    "medical",
    "atm",
    "charging",
    "charger",
    "tea",
    "chai",
    "rest",
    "break",
    "parking",
    "hotel",
    "washroom",
    "toilet",
    "attraction",
    "sightseeing",
    "visit",
    "thing",
    "things",
}


def is_pure_selection_reference(text: str) -> bool:
    """True when the utterance only points at a previously listed place
    ("the second one", "that cafe", "go there") and names no new place."""
    t = _norm(text)
    if not t:
        return False
    if _position_index(t, 100)[0]:
        return True
    if _pronoun_reference(t) and not _has_named_place(t):
        return True
    if re.fullmatch(
        rf"\s*{_ORDINAL}\s*(?:one|place|option|cafe|restaurant|stop)?\s*[.!?]*\s*",
        t,
    ):
        return True
    return False


def is_stop_detour_request(text: str) -> bool:
    """True when the driver explicitly asks for a stop/detour rather than a
    permanent destination change (e.g. 'Can I go to Third Wave Coffee Borivali?')."""
    t = _norm(text)
    if not t:
        return False
    return bool(
        re.search(
            r"\b(?:can i go to|can we go to|could we go to|can i stop at|can we stop at|"
            r"stop at|stop by|drop by|detour to|pit stop at|on the way)\b",
            t,
        )
    )


def extract_named_destination(text: str) -> str:
    """Extract a named place from a destination-style utterance.

    Returns an empty string for pure list references ("the second one",
    "that cafe", "there") and for ambiguous category-only requests
    ("take me to a restaurant").
    """
    raw = re.sub(r"\s+", " ", (text or "").strip())
    if not raw:
        return ""
    explicit = extract_destination_change(text)
    if explicit:
        return _clean_named_destination(explicit)

    patterns = [
        r"\b(?:i want to visit|i'd like to visit|can i go to|can we go to|can i stop at|can we stop at|stop at|stop by|drop by|detour to|let'?s go to|take me to|take me|drive me to|drive me|navigate to|navigate|head to|head|go to|go)\s+(.+)$",
        r"\b(?:i want to go|i'd like to go)\b[^\n]{0,40}?\b(?:to|towards)\s+(.+)$",
    ]
    for pattern in patterns:
        match = re.search(pattern, raw, flags=re.I)
        if not match:
            continue
        value = _clean_named_destination(match.group(1))
        if not value:
            continue
        lowered = value.lower()
        if lowered in _GENERIC_DESTINATION_NAMES:
            continue
        if is_pure_selection_reference(value):
            continue
        if not _has_named_place(value):
            continue
        return value
    return ""


_AFFIRMATIVE_RE = re.compile(
    r"\b(?:yes|yep|yeah|sure|okay|ok|do it|do that|confirm|confirmed|correct|"
    r"right|make it|go ahead|please do|that'?s right|absolutely|perfect)\b",
    re.I,
)
_NEGATIVE_RE = re.compile(
    r"\b(?:no|nope|nah|cancel|never ?mind|don'?t (?:change|do)|keep (?:it|the|my)|"
    r"forget it|stop it|not that)\b",
    re.I,
)


def is_affirmative(text: str) -> bool:
    """Deterministic yes/confirm detector for pending destination changes."""
    t = (text or "").strip().lower()
    if not t:
        return False
    if _NEGATIVE_RE.search(t):
        return False
    return bool(_AFFIRMATIVE_RE.search(t))


def is_negative(text: str) -> bool:
    t = (text or "").strip().lower()
    if not t:
        return False
    return bool(_NEGATIVE_RE.search(t))
