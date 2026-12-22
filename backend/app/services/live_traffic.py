"""Live traffic for routes the driver is already looking at.

Asked for only when the driver opens the traffic view, because the Google
lookup has a small monthly allowance.

* TomTom (TRAFFIC_API_KEY) follows our exact road and says which stretches are
  slow.
* Google Maps through SerpApi gives one current time per route and the usual
  range for it, but not where the delay is. The whole route then gets one level.

A route without a trustworthy reading stays None; nothing is estimated here.
"""
from __future__ import annotations

import asyncio
import math
import re
import time
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable

import httpx

from app.config import settings
from app.models import RouteTraffic, TrafficPiece, TrafficResponse
from app.providers.base import Point
from app.providers.routing import route_through, same_road
from app.services.http import Log

Line = list[list[float]]
Option = tuple[dict, RouteTraffic]  # a route as the router gave it, and its traffic now
CACHE_SECONDS = 300
MATCH_METERS = 100.0
MIN_SHARED = 0.75
MAX_LENGTH_GAP = 0.08
MIN_FOLLOWED = 0.95
MAX_VIA = 5
MAX_ROUTES = 3
ON_ROAD_METERS = 60.0
MIN_ON_ROAD = 0.85

_cache: dict[tuple, tuple[float, str, Any]] = {}
_lock = asyncio.Lock()


async def _remember(key: tuple, ask: Callable[[], Awaitable[Any]]) -> tuple[str, Any]:
    """When it was asked, and the answer. Two requests at once cost one lookup."""
    async with _lock:
        now = time.monotonic()
        for old in [k for k, (at, *_) in _cache.items() if now - at > CACHE_SECONDS]:
            del _cache[old]
        if key not in _cache:
            answer = await ask()
            _cache[key] = (now, datetime.now(timezone.utc).isoformat(), answer)
        return _cache[key][1:]


def _length_m(line: Line) -> float:
    return sum(
        math.hypot((b[0] - a[0]) * 111320, (b[1] - a[1]) * 111320 * math.cos(math.radians(a[0])))
        for a, b in zip(line, line[1:])
    )


def _off_road_m(lat: float, lon: float, line: Line) -> float:
    """Distance from a point to the closest place on the line."""
    k = math.cos(math.radians(lat)) * 111320
    best = math.inf
    for a, b in zip(line, line[1:]):
        ax, ay = (a[1] - lon) * k, (a[0] - lat) * 111320
        dx, dy = (b[1] - a[1]) * k, (b[0] - a[0]) * 111320
        length = dx * dx + dy * dy
        t = max(0.0, min(1.0, -(ax * dx + ay * dy) / length)) if length else 0.0
        best = min(best, math.hypot(ax + t * dx, ay + t * dy))
    return best


# ------------------------------------------------------------------ Google
def usual_range(text: object) -> tuple[int, int] | None:
    """'29–52 min' or '55 min – 1 hr 40 min' in minutes."""
    parts = re.split(r"\s*[–—-]\s*", str(text or "").strip())
    if len(parts) != 2:
        return None

    def minutes(part: str) -> tuple[int, bool] | None:
        hours = re.search(r"(\d+)\s*(?:hr|hour|h)\b", part)
        mins = re.search(r"(\d+)\s*min", part)
        if hours or mins:
            return (int(hours[1]) * 60 if hours else 0) + (int(mins[1]) if mins else 0), True
        bare = re.fullmatch(r"\d+", part)
        return (int(part), False) if bare else None

    low, high = minutes(parts[0]), minutes(parts[1])
    if not low or not high or not high[1]:
        return None
    first = low[0] * 60 if not low[1] and "min" not in parts[1] else low[0]
    return (first, high[0]) if 0 < first <= high[0] else None


def _level_against_usual(minutes: float, usual: tuple[int, int]) -> str:
    low, high = usual
    third = (high - low) / 3
    if minutes <= low + third:
        return "light"
    return "moderate" if minutes <= high - third else "heavy"


def _google_steps(direction: dict) -> list[tuple[dict, float]]:
    """Where each step starts, and how long it is."""
    return [
        (at, float(step.get("distance") or 0))
        for trip in direction.get("trips") or [] for step in trip.get("details") or []
        if (at := step.get("gps_coordinates") or {}).get("latitude") is not None and at.get("longitude") is not None
    ]


def _similar_length(length_m: float, line: Line) -> bool:
    ours = _length_m(line)
    return bool(ours) and abs(length_m - ours) / ours <= MAX_LENGTH_GAP


def _shared(direction: dict, line: Line) -> float | None:
    """How much of Google's route starts its steps on our road; None if it is another road."""
    if not _similar_length(float(direction.get("distance") or 0), line):
        return None
    steps = _google_steps(direction)
    total = sum(weight for _, weight in steps)
    on = sum(w for at, w in steps if _off_road_m(at["latitude"], at["longitude"], line) <= MATCH_METERS)
    share = on / total if total else 0.0
    return share if share >= MIN_SHARED else None


def _google_reading(direction: dict, line: Line) -> RouteTraffic:
    minutes = direction["duration"] / 60.0
    usual = usual_range(direction.get("typical_duration_range"))
    return RouteTraffic(
        duration_min=round(minutes, 1),
        usual_min=list(usual) if usual else None,
        pieces=[TrafficPiece(
            level=_level_against_usual(minutes, usual), geometry=line,
            distance_km=round(_length_m(line) / 1000, 2),
        )] if usual else [],
    )


async def follow(start: Point, end: Point, places: list[tuple[float, float, float]], length_m: float) -> dict | None:
    """Our own route, with turns, along a road described only by places on it.

    Starts with the plain route and adds the place it misses by most, until it
    runs along nearly all of them. Gives up rather than return another road.
    """
    total = sum(w for *_, w in places)
    via: set[int] = set()
    while total and len(via) <= MAX_VIA:
        found = await route_through([start, *(places[i][:2] for i in sorted(via)), end])
        if not found:
            return None
        off = [_off_road_m(lat, lon, found["geometry"]) for lat, lon, _ in places]
        on = sum(w for (*_, w), far in zip(places, off) if far <= MATCH_METERS)
        if on / total >= MIN_FOLLOWED and _similar_length(length_m, found["geometry"]):
            return found
        missed = [i for i, far in enumerate(off) if far > MATCH_METERS and i not in via]
        if not missed:
            return None
        via.add(max(missed, key=off.__getitem__))
    return None


def match_google(directions: list[dict], lines: list[Line]) -> list[RouteTraffic | None]:
    """Give each of our routes the Google route that follows the same road."""
    pairs = sorted(
        ((share, i, j) for i, line in enumerate(lines) for j, d in enumerate(directions)
         if (share := _shared(d, line)) is not None),
        reverse=True,
    )
    found: list[RouteTraffic | None] = [None] * len(lines)
    used: set[int] = set()
    for _, i, j in pairs:
        if found[i] or j in used:
            continue
        used.add(j)
        found[i] = _google_reading(directions[j], lines[i])
    return found


async def _google_directions(start: Point, end: Point) -> tuple[str, list[dict]]:
    """One lookup covers every road between two places, so it is kept by its ends."""
    async def ask() -> list[dict]:
        async with httpx.AsyncClient(timeout=settings.serpapi_timeout * 2) as client:
            resp = await client.get(settings.serpapi_url, params={
                "engine": "google_maps_directions",
                "start_coords": f"{start[0]:.6f},{start[1]:.6f}",
                "end_coords": f"{end[0]:.6f},{end[1]:.6f}",
                "travel_mode": "0",
                "hl": "en",
                "gl": "in",
                "distance_unit": "0",
                # SerpApi otherwise repeats an answer for up to an hour.
                "no_cache": "true",
                "api_key": settings.serpapi_api_key,
            })
        resp.raise_for_status()
        data = resp.json()
        if data.get("error"):
            raise RuntimeError("provider error")
        return [d for d in data.get("directions") or [] if d.get("travel_mode") == "Driving" and d.get("duration")]

    return await _remember(("google", *(round(c, 3) for c in (*start, *end))), ask)


async def _google(lines: list[Line], start: Point, end: Point) -> tuple[str, list[RouteTraffic | None]]:
    at, directions = await _google_directions(start, end)
    return at, match_google(directions, lines)


async def _google_routes(start: Point, end: Point) -> tuple[str, list[Option]]:
    at, directions = await _google_directions(start, end)

    async def one(direction: dict) -> Option | None:
        places = [(p["latitude"], p["longitude"], w) for p, w in _google_steps(direction)]
        found = await follow(start, end, places, float(direction.get("distance") or 0))
        return (found, _google_reading(direction, found["geometry"])) if found else None

    return at, [o for o in await asyncio.gather(*(one(d) for d in directions[:MAX_ROUTES])) if o]


# ------------------------------------------------------------------ TomTom
_TOMTOM_LEVEL = {0: "moderate", 1: "moderate", 2: "heavy", 3: "heavy", 4: "heavy"}


def parse_tomtom(route: dict) -> RouteTraffic | None:
    line = [[p["latitude"], p["longitude"]] for leg in route.get("legs") or [] for p in leg.get("points") or []]
    if len(line) < 2:
        return None
    levels = ["light"] * (len(line) - 1)
    for section in route.get("sections") or []:
        if section.get("sectionType") != "TRAFFIC":
            continue
        # Roadworks are listed even when they slow nobody down.
        if section.get("delayInSeconds") == 0 and section.get("simpleCategory") != "ROAD_CLOSURE":
            continue
        level = _TOMTOM_LEVEL.get(section.get("magnitudeOfDelay"), "moderate")
        for i in range(max(0, section["startPointIndex"]), min(len(levels), section["endPointIndex"])):
            levels[i] = level
    pieces: list[TrafficPiece] = []
    first = 0
    for i in range(1, len(levels) + 1):
        if i == len(levels) or levels[i] != levels[first]:
            part = line[first:i + 1]
            pieces.append(TrafficPiece(level=levels[first], geometry=part, distance_km=round(_length_m(part) / 1000, 2)))
            first = i
    return RouteTraffic(duration_min=round(route["summary"]["travelTimeInSeconds"] / 60.0, 1), pieces=pieces)


def on_road(reading: RouteTraffic, line: Line) -> tuple[RouteTraffic, float]:
    """The reading without any stretch that leaves our road, and the share that stayed.

    TomTom may take a parallel street. Its traffic must not be drawn there.
    """
    pieces: list[TrafficPiece] = []
    total = 0.0
    for piece in reading.pieces:
        total += _length_m(piece.geometry)
        near = [_off_road_m(lat, lon, line) <= ON_ROAD_METERS for lat, lon in piece.geometry]
        run: Line = []
        for point, ok in [*zip(piece.geometry, near), (None, False)]:
            if ok:
                run.append(point)
                continue
            if len(run) > 1:
                pieces.append(TrafficPiece(level=piece.level, geometry=run, distance_km=round(_length_m(run) / 1000, 2)))
            run = []
    share = sum(_length_m(p.geometry) for p in pieces) / total if total else 0.0
    return reading.model_copy(update={"pieces": pieces}), share


async def _tomtom_along(client: httpx.AsyncClient, line: Line) -> RouteTraffic | None:
    """Traffic on exactly this road."""
    step = max(1, len(line) // 400)
    points = line[::step] + ([line[-1]] if (len(line) - 1) % step else [])
    ends = ":".join(f"{p[0]:.6f},{p[1]:.6f}" for p in (line[0], line[-1]))
    try:
        resp = await client.post(
            f"{settings.tomtom_url}/routing/1/calculateRoute/{ends}/json",
            params={"key": settings.traffic_api_key or settings.routing_api_key, "traffic": "true", "sectionType": "traffic"},
            json={"supportingPoints": [{"latitude": p[0], "longitude": p[1]} for p in points]},
        )
        resp.raise_for_status()
        routes = resp.json().get("routes") or []
        return parse_tomtom(routes[0]) if routes else None
    except Exception as exc:  # noqa: BLE001 — the message may hold the key
        Log.warn("traffic", f"tomtom failed ({type(exc).__name__})")
        return None


async def _tomtom(lines: list[Line], start: Point, end: Point) -> tuple[str, list[RouteTraffic | None]]:
    async def ask() -> list[RouteTraffic | None]:
        async with httpx.AsyncClient(timeout=settings.tomtom_timeout * 2) as client:
            found = await asyncio.gather(*(_tomtom_along(client, line) for line in lines))
        checked = [on_road(r, line) if r else (None, 0.0) for r, line in zip(found, lines)]
        readings = [r if share >= MIN_ON_ROAD else None for r, share in checked]
        if not any(readings):
            raise RuntimeError("no readings")
        return readings

    ends = (tuple(round(c, 5) for p in (l[0], l[len(l) // 2], l[-1]) for c in p) for l in lines)
    return await _remember(("tomtom", *ends), ask)


async def _tomtom_routes(start: Point, end: Point) -> tuple[str, list[Option]]:
    async def ask() -> list[Option]:
        async with httpx.AsyncClient(timeout=settings.tomtom_timeout * 2) as client:
            resp = await client.get(
                f"{settings.tomtom_url}/routing/1/calculateRoute/{start[0]:.6f},{start[1]:.6f}:{end[0]:.6f},{end[1]:.6f}/json",
                params={"key": settings.traffic_api_key or settings.routing_api_key, "traffic": "true",
                        "sectionType": "traffic", "maxAlternatives": MAX_ROUTES - 1},
            )
        resp.raise_for_status()

        async def one(raw: dict) -> Option | None:
            reading = parse_tomtom(raw)
            if not reading:
                return None
            line = [p for piece in reading.pieces for p in piece.geometry]
            places = [(p[0], p[1], 1.0) for p in line[:: max(1, len(line) // 40)]]
            found = await follow(start, end, places, _length_m(line))
            if not found:
                return None
            # Measured again on the road the driver gets. TomTom sometimes detours
            # while following it; then its first answer may fit better.
            async with httpx.AsyncClient(timeout=settings.tomtom_timeout * 2) as client:
                again = await _tomtom_along(client, found["geometry"])
            choices = [on_road(r, found["geometry"]) for r in (again, reading) if r]
            best, share = max(choices, key=lambda c: c[1])
            return (found, best) if share >= MIN_ON_ROAD else None

        options = [o for o in await asyncio.gather(*(one(r) for r in resp.json().get("routes") or [])) if o]
        if not options:
            raise RuntimeError("no routes")
        return options

    return await _remember(("tomtom-routes", *(round(c, 4) for c in (*start, *end))), ask)


# ------------------------------------------------------------------ service
def _providers(tomtom, google) -> list[tuple]:
    return [p for p, on in ((("tomtom", tomtom), settings.has_traffic), (("google", google), settings.has_serpapi)) if on]


async def live_traffic(lines: list[Line], start: Point | None = None, end: Point | None = None) -> TrafficResponse | None:
    """A reading per route, or None when no provider could answer."""
    start, end = start or tuple(lines[0][0]), end or tuple(lines[0][-1])
    for name, ask in _providers(_tomtom, _google):
        try:
            checked_at, readings = await ask(lines, start, end)
        except Exception as exc:  # noqa: BLE001 — the message may hold the key
            Log.warn("traffic", f"{name} failed ({type(exc).__name__})")
            continue
        return TrafficResponse(source=name, checked_at=checked_at, routes=readings)
    return None


def pick(options: list[Option], shown: list[Line]) -> list[Option]:
    """Quickest first. A road the safety view already offers stays only when it
    beats every other road, because hiding the quickest one would mislead."""
    ranked: list[Option] = []
    for option in sorted(options, key=lambda o: o[1].duration_min):
        if not any(same_road(option[0]["geometry"], kept[0]["geometry"]) for kept in ranked):
            ranked.append(option)
    fresh = [o for o in ranked if not any(same_road(o[0]["geometry"], line) for line in shown)]
    return ranked[:1] + [o for o in fresh if o is not ranked[0]] if ranked else []


async def traffic_routes(start: Point, end: Point, shown: list[Line]) -> tuple[str, str, list[Option], list[RouteTraffic | None]] | None:
    """The quickest roads now, and what traffic does to the routes already shown."""
    for name, ask, read in ((n, a, r) for (n, a), (_, r) in zip(
            _providers(_tomtom_routes, _google_routes), _providers(_tomtom, _google))):
        try:
            checked_at, options = await ask(start, end)
            if not options:
                continue
        except Exception as exc:  # noqa: BLE001 — the message may hold the key
            Log.warn("traffic", f"{name} routes failed ({type(exc).__name__})")
            continue
        try:
            known = (await read(shown, start, end))[1] if shown else []
        except Exception:  # noqa: BLE001 — these times are a bonus
            known = [None] * len(shown)
        return name, checked_at, pick(options, shown), known
    return None
