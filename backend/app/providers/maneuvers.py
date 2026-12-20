"""One vocabulary for turns, whichever routing provider they came from.

Every step points at the place on the route geometry where it happens
(`index`), so the app can measure the distance to it. Nothing here invents a
turn: an unknown provider type becomes a plain "continue".
"""
from __future__ import annotations

from app.providers.base import Point

_GEOAPIFY = {
    "startat": "depart", "startatright": "depart", "startatleft": "depart",
    "destinationreached": "arrive", "destinationreachedright": "arrive", "destinationreachedleft": "arrive",
    "left": "left", "right": "right",
    "slightleft": "slight-left", "slightright": "slight-right",
    "sharpleft": "sharp-left", "sharpright": "sharp-right",
    "turnaroundleft": "uturn-left", "turnaroundright": "uturn-right",
    "stayleft": "slight-left", "stayright": "slight-right", "staystraight": "straight",
    "onrampleft": "slight-left", "onrampright": "slight-right", "onrampstraight": "straight",
    "rampleft": "slight-left", "rampright": "slight-right", "rampstraight": "straight",
    "exitleft": "slight-left", "exitright": "slight-right",
    "offrampleft": "slight-left", "offrampright": "slight-right",
    "merge": "merge", "mergeleft": "merge", "mergeright": "merge",
    "roundaboutenter": "roundabout", "roundaboutexit": "roundabout-exit",
    "gostraight": "straight", "straight": "straight",
    "ferryenter": "ferry", "ferryexit": "straight",
}

_OSRM_MODIFIER = {
    "left": "left", "right": "right", "sharp left": "sharp-left", "sharp right": "sharp-right",
    "slight left": "slight-left", "slight right": "slight-right", "straight": "straight", "uturn": "uturn-right",
}


def geoapify_maneuver(kind: str) -> str:
    key = "".join(c for c in kind.lower() if c.isalpha())
    return _GEOAPIFY.get(key, "continue")


def osrm_maneuver(maneuver: dict, driving_side: str = "right") -> str:
    kind = maneuver.get("type", "")
    modifier = maneuver.get("modifier", "")
    if kind in ("depart", "arrive"):
        return kind
    if kind in ("roundabout", "rotary"):
        return "roundabout"
    if kind in ("exit roundabout", "exit rotary"):
        return "roundabout-exit"
    if kind == "merge":
        return "merge"
    if modifier == "uturn":
        # Traffic keeps left in India, so a U-turn there swings to the right.
        return "uturn-right" if driving_side == "left" else "uturn-left"
    return _OSRM_MODIFIER.get(modifier, "continue")


def join_legs(legs: list[tuple[list[list[float]], list[dict]]]) -> tuple[list[list[float]], list[dict]]:
    """Merge per-leg geometry and steps. An arrival before the last leg is a stop."""
    geometry: list[list[float]] = []
    steps: list[dict] = []
    for number, (points, leg_steps) in enumerate(legs):
        shared = bool(geometry and points and geometry[-1] == points[0])
        offset = len(geometry) - (1 if shared else 0)
        geometry.extend(points[1:] if shared else points)
        for step in leg_steps:
            step = {**step, "index": step["index"] + offset}
            if step["maneuver"] == "arrive" and number < len(legs) - 1:
                step["maneuver"] = "waypoint"
                step["instruction"] = "You have reached your stop."
            steps.append(step)
    return geometry, steps


def waypoint_index(steps: list[dict]) -> int | None:
    return next((s["index"] for s in steps if s["maneuver"] == "waypoint"), None)


def without_waypoint(steps: list[dict]) -> list[dict]:
    """Drop a shaping point the driver should never hear about."""
    out: list[dict] = []
    skip_depart = False
    for step in steps:
        if step["maneuver"] == "waypoint":
            skip_depart = True
            continue
        if skip_depart and step["maneuver"] == "depart":
            # Its stretch still has to be driven: add it to the step before.
            if out:
                out[-1] = {**out[-1],
                           "distance_m": out[-1]["distance_m"] + step["distance_m"],
                           "duration_s": out[-1]["duration_s"] + step["duration_s"]}
            skip_depart = False
            continue
        out.append(step)
    return out


def waypoints_path(points: list[Point]) -> str:
    """OSRM wants lon,lat pairs."""
    return ";".join(f"{lon},{lat}" for lat, lon in points)
