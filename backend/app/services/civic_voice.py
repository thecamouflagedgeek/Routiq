"""Prepare a Civic Pulse action. Only a subsequent confirmed HTTP write can persist it."""
import re

from app.config import settings
from app.models import HAZARD_LABELS
from app.providers.civic import valid_fix

REPORTS = {
    "pothole": r"\bpot[ -]?holes?\b|गड्ढ",
    "flooding": r"water[ -]?log|flood(ed|ing)?\b|standing water|पानी भर|जलभराव",
    "poor_lighting": r"street[ -]?lights?|road lights?|poor lighting|स्ट्रीट लाइट",
    "signal_failure": r"traffic (signal|light)s?|broken signal|सिग्नल",
    "poor_road": r"(damaged|broken|bad|cracked|rough) (road|pavement)|road.*(damaged|broken|cracked)|सड़क खराब|टूटी सड़क",
    "road_blockage": r"obstruction|blockage|blocked road|road.*blocked|fallen tree|debris|सड़क बंद",
    "accident": r"\b(accident|collision|crash)\b|दुर्घटना|एक्सीडेंट",
}


def report_road_hazard(turn, hazards):
    text = turn.text.lower().replace("’", "'").strip()
    dispute = re.search(r"\b(dispute|resolved|cleared|fixed|gone|no longer there|false report)\b|ठीक हो गया", text)
    confirm = re.search(r"\b(confirm|corroborate|still there|i see it too)\b|पुष्टि", text)
    category = next((k for k, pattern in REPORTS.items() if re.search(pattern, text)), None)
    if re.search(r"^(?:are|is|what|why|where|how|any|do|show|find|tell|avoid|when)\b|\b(no|without) (a )?(pothole|accident|obstruction)|\?$", text):
        return None
    if not category and not ((confirm or dispute) and re.search(r"hazard|report|warning|it too|खतर", text)):
        return None
    if not (confirm or dispute) and category in {"poor_lighting", "signal_failure"} and not re.search(
            r"\bout\b|not working|n't working|fail|broken|off|dark|poor|dead|खराब|बंद", text):
        return None
    if not confirm and not dispute and re.search(r"\b(ahead|on my route|near me|yesterday|yesterday's)\b", text):
        return None

    hi = turn.language.startswith("hi")
    def answer(reply, draft=None):
        return {"reply": reply, "tools": ["report_road_hazard"], "places": [],
                "proposal": None, "civic": draft}

    if (not turn.gps or turn.gps_status not in ("available", "unknown")
            or not valid_fix(turn.location_timestamp, turn.location_accuracy_m)):
        return answer("सटीक GPS नहीं मिला। रिपोर्ट नहीं भेजी।" if hi else
                      "I need a recent, accurate GPS fix. Nothing was submitted.")
    lat, lon = turn.gps
    position = dict(lat=lat, lon=lon, accuracy_m=turn.location_accuracy_m,
                    location_timestamp=turn.location_timestamp)
    if confirm or dispute:
        nearby = [h for h in hazards.all_hazards(turn.gps, settings.civic_vote_m, include_demo=False)
                  if not category or h.type == category]
        if not nearby:
            return answer("पास में ऐसी रिपोर्ट नहीं मिली।" if hi else "No matching active report nearby.")
        if len(nearby) > 1 and (not category or nearby[1].distance_m - nearby[0].distance_m < 15):
            return answer("कई रिपोर्ट हैं। मैप से चुनें।" if hi else "Several reports match. Select one on the map when parked.")
        h = nearby[0]
        action = "dispute" if dispute else "confirm"
        label = HAZARD_LABELS[h.type]
        return answer((f"{label} पर {action} भेजूँ?" if hi else
                       f"{action.capitalize()} the {label.lower()} report {h.distance_m:g} meters away?"),
                      {"id": h.id, "action": action, **position})

    severity = ("critical" if re.search(r"\bcritical\b|life.threatening|completely blocked|जानलेवा", text)
                else "high" if re.search(r"\bhigh\b|huge|large|deep|severe|major|dangerous|big|serious|बड़ा|गहरा", text)
                else "low" if re.search(r"\blow\b|small|minor|slight|tiny|छोटा", text) else "medium")
    label = HAZARD_LABELS[category].lower()
    # Keep the observation, not a verbatim transcript containing personal details.
    description = f"{label.capitalize()} reported here ({severity} severity)"
    if category == "poor_lighting" and "light" in text:
        description = "Streetlights not working"
    detail = re.search(r"\b(fallen tree|debris|standing water|completely blocked|deep|huge|cracked|broken|minor)\b", text)
    lane = re.search(r"\b(left|right|middle|center) (lane|side)\b", text)
    qualifiers = [match.group() for match in (detail, lane) if match]
    if qualifiers:
        description += " — " + ", ".join(qualifiers)
    return answer(f"यहाँ {severity} {label} की रिपोर्ट भेजूँ?" if hi else
                  f"Report {label} here with {severity} severity? Say yes or no.",
                  {"type": category, "severity": severity, "description": description, **position})

