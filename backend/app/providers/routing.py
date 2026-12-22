"""Routing providers: OSRM (live, no key required) + deterministic demo fallback."""
from __future__ import annotations

import asyncio
import hashlib
import math
from typing import Literal

import httpx

from app.config import settings
from app.providers.base import Point
from app.providers.maneuvers import join_legs, osrm_maneuver, waypoint_index, waypoints_path, without_waypoint
from app.providers.traffic import traffic_condition_from_routing


def _hash01(*parts: object) -> float:
    raw = "|".join(str(p) for p in parts).encode()
    return int(hashlib.md5(raw).hexdigest()[:8], 16) / 0xFFFFFFFF


class TomTomRoutingProvider:
    """Live routing via the TomTom Routing API (traffic-aware).
    Used when ROUTING_API_KEY is configured; otherwise OSRM/demo."""

    name = "tomtom"

    def __init__(self) -> None:
        self._key = settings.routing_api_key
        self._timeout = settings.tomtom_timeout

    async def route(self, start: Point, end: Point) -> tuple[list[list[float]], float, float | None] | None:
        """Returns (geometry, duration_min, traffic_condition_0_100) or None.
        Traffic comes from the routing response's own delay — no extra calls."""
        url = (
            f"{settings.tomtom_url}/routing/1/calculateRoute/"
            f"{start[0]},{start[1]}:{end[0]},{end[1]}/json"
            f"?key={self._key}&traffic=true&routeType=fastest&computeTravelTimeFor=all"
        )
        try:
            async with httpx.AsyncClient(timeout=self._timeout) as client:
                resp = await client.get(url)
                resp.raise_for_status()
                data = resp.json()
            route = data["routes"][0]
            pts: list[list[float]] = []
            for leg in route["legs"]:
                for p in leg["points"]:
                    pts.append([p["latitude"], p["longitude"]])
            if len(pts) < 2:
                return None
            summary = route["summary"]
            duration = summary["travelTimeInSeconds"] / 60.0
            traffic = traffic_condition_from_routing(
                summary["travelTimeInSeconds"], summary.get("trafficLengthInSeconds", 0))
            return pts, duration, traffic
        except Exception:
            return None


class OsrmRoutingProvider:
    name = "osrm"

    def __init__(self) -> None:
        self._base = settings.osrm_url
        self._timeout = settings.osrm_timeout

    async def route(self, start: Point, end: Point) -> tuple[list[list[float]], float, float | None] | None:
        """Returns (geometry, duration_min, traffic) or None (no traffic info)."""
        result = await self.route_with_steps(start, end, with_geometry=True)
        if result is None:
            return None
        geometry, _distance, duration, _steps = result
        return geometry, duration, None

    async def duration(self, start: Point, end: Point) -> float | None:
        """Road travel time in minutes, or None when no valid route exists.
        No fabricated fallback — callers decide how to surface unavailability."""
        url = (
            f"{self._base}/route/v1/driving/{start[1]},{start[0]};{end[1]},{end[0]}"
            "?overview=false&geometries=geojson&steps=false&alternatives=false"
        )
        try:
            async with httpx.AsyncClient(timeout=self._timeout) as client:
                resp = await client.get(url)
                resp.raise_for_status()
                data = resp.json()
            if not data.get("routes"):
                return None
            return data["routes"][0]["duration"] / 60.0
        except Exception:
            return None

    async def durations_matrix(
        self, source: Point, destinations: list[Point]
    ) -> list[float | None]:
        """Road travel times (minutes) from one source to multiple destinations.
        
        Uses OSRM /table (matrix) endpoint — ONE call for all destinations
        instead of N separate /route calls. Returns a list aligned with
        destinations: [duration_min_0, duration_min_1, ...] where None means
        no valid route exists for that destination.
        
        This is the correct way to rank hospitals by ETA — 10-20x faster than
        calling /route in a loop."""
        if not destinations:
            return []
        
        # Build coordinate string: source;dest1;dest2;...
        coords = f"{source[1]},{source[0]}"
        for dest in destinations:
            coords += f";{dest[1]},{dest[0]}"
        
        # sources=0 means only the first coordinate (index 0) is a source
        # destinations=1;2;3;... means all others are destinations
        dest_indices = ";".join(str(i) for i in range(1, len(destinations) + 1))
        url = (
            f"{self._base}/table/v1/driving/{coords}"
            f"?sources=0&destinations={dest_indices}"
        )
        
        try:
            async with httpx.AsyncClient(timeout=self._timeout) as client:
                resp = await client.get(url)
                resp.raise_for_status()
                data = resp.json()
            
            # Response structure: {"durations": [[dur_to_dest0, dur_to_dest1, ...]]}
            # We want the first (and only) row since we have one source
            if not data.get("durations") or not data["durations"]:
                return [None] * len(destinations)
            
            durations_row = data["durations"][0]
            result: list[float | None] = []
            for dur in durations_row:
                # OSRM returns null for unreachable destinations
                if dur is None:
                    result.append(None)
                else:
                    result.append(dur / 60.0)  # seconds -> minutes
            
            return result
        except Exception:
            # Network failure or timeout — return all None so callers can
            # fall back to straight-line distance ranking
            return [None] * len(destinations)

    async def route_with_alternatives(
        self, start: Point, end: Point, max_routes: int = 3
    ) -> list[dict] | None:
        """Up to N real alternative routes from OSRM (alternatives=true).

        Returns a list of {"geometry", "distance_km", "duration_min",
        "source", "provider"} dicts sorted by duration (fastest first), or
        None when OSRM has no valid route at all. OSRM may return fewer than
        max_routes — callers pad with demo variants if needed.
        """
        url = (
            f"{self._base}/route/v1/driving/{start[1]},{start[0]};{end[1]},{end[0]}"
            f"?overview=full&geometries=geojson&steps=false&alternatives=true"
        )
        try:
            async with httpx.AsyncClient(timeout=self._timeout) as client:
                resp = await client.get(url)
                resp.raise_for_status()
                data = resp.json()
            routes = data.get("routes") or []
            if not routes:
                return None
            out: list[dict] = []
            for route in routes[:max_routes]:
                coords = route["geometry"]["coordinates"]  # [[lon, lat], ...]
                geometry = [[lat, lon] for lon, lat in coords]
                if len(geometry) < 2:
                    continue
                out.append({
                    "geometry": geometry,
                    "distance_km": round(route.get("distance", 0) / 1000.0, 2),
                    "duration_min": round(route.get("duration", 0) / 60.0, 1),
                    "source": "live",
                    "provider": "osrm",
                })
            return out or None
        except Exception:
            return None

    async def route_with_steps(
        self, start: Point, end: Point, with_geometry: bool = True
    ) -> tuple[list[list[float]], float, float, list[dict]] | None:
        """Full OSRM route: (geometry, distance_km, duration_min, steps).

        Steps come straight from OSRM maneuvers (real turn instructions) —
        we never invent them. Returns None when no valid route exists.
        """
        routes = await self.navigate([start, end])
        if not routes:
            return None
        geometry, distance_km, duration_min, steps = routes[0]
        return (geometry if with_geometry else []), distance_km, duration_min, steps

    async def navigate(
        self, points: list[Point], alternatives: int = 0
    ) -> list[tuple[list[list[float]], float, float, list[dict]]]:
        """Routes through all points, best first; empty when there are none."""
        url = (
            f"{self._base}/route/v1/driving/{waypoints_path(points)}"
            f"?overview=false&geometries=geojson&steps=true&alternatives={alternatives or 'false'}"
        )
        try:
            async with httpx.AsyncClient(timeout=self._timeout) as client:
                resp = await client.get(url)
                resp.raise_for_status()
                data = resp.json()
            return [_parse_osrm(route) for route in data.get("routes") or []]
        except Exception:
            return []


def _parse_osrm(route: dict) -> tuple[list[list[float]], float, float, list[dict]]:
    legs = []
    for leg in route.get("legs", []):
        line: list[list[float]] = []
        steps: list[dict] = []
        for step in leg.get("steps", []):
            points = [[lat, lon] for lon, lat in step["geometry"]["coordinates"]]
            if line and points and line[-1] == points[0]:
                points = points[1:]
                index = len(line) - 1
            else:
                index = len(line)
            line.extend(points)
            name = (step.get("name") or "").strip()
            maneuver = step.get("maneuver") or {}
            steps.append({
                "instruction": _instruction_for(maneuver, name),
                "maneuver": osrm_maneuver(maneuver, step.get("driving_side", "right")),
                "name": name,
                "index": min(index, max(0, len(line) - 1)),
                "distance_m": int(round(step.get("distance") or 0)),
                "duration_s": float(step.get("duration") or 0),
            })
        # The arrival repeats the last point.
        while len(line) > 2 and line[-1] == line[-2]:
            line.pop()
        for step in steps:
            step["index"] = min(step["index"], len(line) - 1)
        legs.append((line, steps))
    geometry, steps = join_legs(legs)
    return geometry, route.get("distance", 0) / 1000.0, route["duration"] / 60.0, steps


class DemoRoutingProvider:
    """Synthetic but deterministic route: a gently curving polyline between
    two points with a couple of turn-like deviations. Looks like a real road
    route on the map without needing any API. `variant` shifts the curve so
    alternative-looking demo routes can be generated for the same endpoints."""

    name = "demo"

    def __init__(self, variant: int = 0) -> None:
        self.variant = variant

    async def route(self, start: Point, end: Point) -> list[list[float]]:
        lat1, lon1 = start
        lat2, lon2 = end
        v = self.variant

        total_km = haversine_km(start, end)
        n = max(14, min(80, int(total_km / 0.22)))

        bearing = math.atan2(
            (lon2 - lon1) * math.cos(math.radians((lat1 + lat2) / 2)),
            lat2 - lat1,
        )
        perp = bearing + math.pi / 2
        amplitude = max(0.0006, min(0.006, total_km * (0.0009 + v * 0.00022)))
        # different curve phases / frequencies per variant
        freq = 2.4 + v * 0.8
        phase = v * 1.9
        humps = 1.0 + v

        pts: list[list[float]] = []
        for i in range(n + 1):
            t = i / n
            lat = lat1 + (lat2 - lat1) * t
            lon = lon1 + (lon2 - lon1) * t
            # curve: smooth sine hump + a couple of alternating deviations
            turn = math.sin(math.pi * t * freq + phase)
            hump = math.sin(math.pi * t * humps)
            direction = 1.0 if _hash01("dir", i // 6, v, start, end) < 0.5 else -1.0
            offset = direction * amplitude * hump * (0.55 + 0.45 * turn)
            lat += offset * math.sin(perp)
            lon += offset * math.cos(perp)
            # organic micro-jitter
            lat += (_hash01("jlat", i, v, start, end) - 0.5) * 0.0004
            lon += (_hash01("jlon", i, v, start, end) - 0.5) * 0.0004
            pts.append([round(lat, 6), round(lon, 6)])
        return pts


def haversine_km(a: Point, b: Point) -> float:
    R = 6371.0
    la1, lo1 = math.radians(a[0]), math.radians(a[1])
    la2, lo2 = math.radians(b[0]), math.radians(b[1])
    dla, dlo = la2 - la1, lo2 - lo1
    h = math.sin(dla / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin(dlo / 2) ** 2
    return 2 * R * math.asin(math.sqrt(h))


def polyline_length_km(pts: list[list[float]]) -> float:
    return sum(haversine_km((pts[i][0], pts[i][1]), (pts[i + 1][0], pts[i + 1][1]))
               for i in range(len(pts) - 1))


TrafficSource = Literal["live", "approximated", "none"]


def traffic_source_for(provider: str, traffic: float | None = None) -> TrafficSource:
    """Classify the route time data: live traffic, approximated traffic or none."""
    if traffic is not None:
        return "live"
    if (provider or "").lower() == "geoapify":
        return "approximated"
    return "none"


def _route(provider: str, geometry, distance_km, duration_min, steps, *, source="live", traffic=None) -> dict:
    return {"geometry": geometry, "distance_km": distance_km, "duration_min": duration_min,
            "steps": steps, "source": source, "provider": provider, "traffic": traffic,
            "traffic_source": traffic_source_for(provider, traffic)}


async def get_route(start: Point, end: Point, via: Point | None = None) -> dict:
    """Try live routing (Geoapify when keyed, else TomTom, else OSRM), then the
    deterministic demo route. `via` is a stop on the way.

    `steps` is empty when the provider gives no turns (TomTom, demo): the app
    then says so instead of guessing.

    Geoapify is used with traffic=approximated so journey ETAs reflect
    congestion-aware speeds instead of free-flow speed limits (the old OSRM
    behaviour showed e.g. 16.5 min for Bandra->Kandivali vs ~45-70 min real
    travel time)."""
    points = [start, via, end] if via else [start, end]
    if settings.has_geoapify:
        from app.providers.geoapify import GeoapifyProvider
        result = await GeoapifyProvider().navigate(points)
        if result and len(result[0]) >= 2:
            return _route("geoapify", *result)
    if settings.has_routing and not via:
        result = await TomTomRoutingProvider().route(start, end)
        if result and len(result[0]) >= 2:
            geo, duration, traffic = result
            return _route("tomtom", geo, polyline_length_km(geo), duration, [], traffic=traffic)
    routes = await OsrmRoutingProvider().navigate(points)
    if routes and len(routes[0][0]) >= 2:
        return _route("osrm", *routes[0])
    demo = DemoRoutingProvider()
    geo: list[list[float]] = []
    for a, b in zip(points, points[1:]):
        geo.extend(await demo.route(a, b))
    km = polyline_length_km(geo)
    return _route("demo", geo, km, km / 40.0 * 60.0, [], source="demo")


async def route_through(points: list[Point]) -> dict | None:
    """A live route shaped by the points in between, which the driver never hears about."""
    result = None
    provider = "osrm"
    if settings.has_geoapify:
        from app.providers.geoapify import GeoapifyProvider
        provider = "geoapify"
        result = await GeoapifyProvider().navigate(points)
    if not result:
        provider = "osrm"
        result = next(iter(await OsrmRoutingProvider().navigate(points)), None)
    if not result or len(result[0]) < 2:
        return None
    geometry, km, minutes, steps = result
    if any(s["maneuver"] == "waypoint" and doubles_back(geometry, s["index"]) for s in steps):
        return None
    return _route(provider, geometry, km, minutes, without_waypoint(steps))


def same_road(a: list[list[float]], b: list[list[float]], within_m: float = 60.0) -> bool:
    """True when nearly all of `a` runs along `b`."""
    k = math.cos(math.radians(a[0][0])) * 111320
    flat = [(p[1] * k, p[0] * 111320) for p in b]
    sample = a[:: max(1, len(a) // 60)]
    near = 0
    for lat, lon in sample:
        x, y = lon * k, lat * 111320
        for (ax, ay), (bx, by) in zip(flat, flat[1:]):
            dx, dy = bx - ax, by - ay
            length = dx * dx + dy * dy
            t = max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / length)) if length else 0.0
            if math.hypot(x - ax - t * dx, y - ay - t * dy) <= within_m:
                near += 1
                break
    return near / len(sample) > 0.88


def _bearing(a: list[float], b: list[float]) -> float:
    return math.degrees(math.atan2((b[1] - a[1]) * math.cos(math.radians(a[0])), b[0] - a[0]))


def doubles_back(geometry: list[list[float]], index: int) -> bool:
    if not 0 < index < len(geometry) - 1:
        return True
    turn = abs(_bearing(geometry[index - 1], geometry[index]) - _bearing(geometry[index], geometry[index + 1])) % 360
    return min(turn, 360 - turn) > 100


async def get_route_options(start: Point, end: Point, limit: int = 3) -> list[dict]:
    """Different live routes, fastest first, with times from one provider so
    they can be compared. May hold a single route; never padded with demos."""
    osrm = OsrmRoutingProvider()
    if not settings.has_geoapify:
        found = [_route("osrm", *r) for r in await osrm.navigate([start, end], alternatives=3)]
    else:
        from app.providers.geoapify import GeoapifyProvider
        geoapify = GeoapifyProvider()

        async def along(shape: list[list[float]]):
            """Geoapify has no alternatives of its own, so follow OSRM's road
            through its midpoint to get a comparable time and its turns."""
            middle = shape[len(shape) // 2]
            result = await geoapify.navigate([start, (middle[0], middle[1]), end])
            if not result:
                return None
            geometry, km, minutes, steps = result
            stop = waypoint_index(steps)
            if stop is None or doubles_back(geometry, stop):
                return None
            return geometry, km, minutes, without_waypoint(steps)

        async def shapes():
            others = await osrm.navigate([start, end], alternatives=3)
            return await asyncio.gather(*(along(r[0]) for r in others[:3]))

        best, simple, others = await asyncio.gather(
            geoapify.navigate([start, end]),
            geoapify.navigate([start, end], "less_maneuvers"),
            shapes(),
        )
        found = [_route("geoapify", *r) for r in (best, simple, *others) if r]
    options: list[dict] = []
    for option in found:
        if len(option["geometry"]) < 2:
            continue
        if options and option["duration_min"] > options[0]["duration_min"] * 1.6:
            continue
        if any(same_road(option["geometry"], kept["geometry"]) for kept in options):
            continue
        options.append(option)
    # The first one is the route the app already shows, so it stays first.
    return options[:1] + sorted(options[1:], key=lambda r: r["duration_min"])[: limit - 1]


_TURN_MODIFIERS = {
    "left": "Turn left",
    "right": "Turn right",
    "sharp left": "Turn sharp left",
    "sharp right": "Turn sharp right",
    "slight left": "Merge slightly left",
    "slight right": "Merge slightly right",
    "straight": "Continue straight",
    "uturn": "Make a U-turn",
}


def _instruction_for(maneuver: dict, name: str) -> str:
    """Build a human-readable instruction from a real OSRM maneuver.
    Falls back to a generic continuation — never invents a turn."""
    mtype = maneuver.get("type", "")
    modifier = maneuver.get("modifier", "")
    turn = _TURN_MODIFIERS.get(modifier, "")
    onto = f" onto {name}" if name else ""
    if mtype == "depart":
        if modifier:
            return f"Head {modifier}"
        bearing_after = maneuver.get("bearing_after")
        if bearing_after is not None:
            return f"Head {_direction_name(float(bearing_after))}"
        return "Head to the route"
    if mtype == "arrive":
        return "Arrive at destination"
    if mtype in ("turn", "end of road"):
        return f"{turn or 'Turn'}{onto}" if turn else f"Continue{onto}"
    if mtype == "roundabout turn":
        return f"At the roundabout, {turn.lower() or 'turn'}{onto}"
    if mtype in ("roundabout", "rotary"):
        return "Enter the roundabout"
    if mtype in ("exit roundabout", "exit rotary"):
        return f"Exit the roundabout{onto}"
    if mtype in ("merge", "fork", "on ramp", "off ramp"):
        return f"{turn or 'Merge'}{onto}" if turn else f"Keep going{onto}"
    if mtype in ("new name", "continue", "notification", "use lane"):
        return f"Continue{onto}"
    return "Continue"


def _direction_name(bearing: float) -> str:
    dirs = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"]
    return dirs[int(((bearing % 360) + 22.5) // 45) % 8]


async def get_osrm_duration_min(start: Point, end: Point) -> float | None:
    """Live road travel time in minutes for ranking hospitals.

    Uses TomTom when configured (existing live hierarchy), else OSRM.
    Returns None when no live routing provider produced a valid route —
    callers must NOT substitute a fabricated ETA."""
    if settings.has_routing:
        tom = TomTomRoutingProvider()
        result = await tom.route(start, end)
        if result and result[1] is not None:
            return result[1]
    osrm = OsrmRoutingProvider()
    return await osrm.duration(start, end)


async def get_osrm_durations_batch(
    source: Point, destinations: list[Point]
) -> list[float | None]:
    """Batch road travel times for ranking multiple destinations at once.
    
    Uses OSRM /table endpoint — ONE call for all destinations. This is the
    correct way to rank hospitals: 10-20x faster than N separate /route calls.
    TomTom is skipped for batch queries (its Matrix API needs separate config).
    
    Returns a list aligned with destinations where None = no valid route."""
    osrm = OsrmRoutingProvider()
    return await osrm.durations_matrix(source, destinations)


async def get_route_alternatives(start: Point, end: Point, max_alts: int = 3, *, live_only: bool = False) -> list[dict]:
    """Real route alternatives for the ride bottom sheet (fastest first).

    Tries live routing (TomTom single route, then OSRM alternatives=true) and
    pads up to `max_alts` with deterministic demo variants so the UI always
    has a few selectable options. Each dict: {"geometry", "distance_km",
    "duration_min", "source", "provider"}.
    """
    out: list[dict] = []

    if settings.has_routing:
        tom = TomTomRoutingProvider()
        result = await tom.route(start, end)
        if result and len(result[0]) >= 2:
            geo, duration, traffic = result
            out.append({
                "geometry": geo,
                "distance_km": round(polyline_length_km(geo), 2),
                "duration_min": round(duration, 1),
                "source": "live",
                "provider": "tomtom",
                "traffic_source": traffic_source_for("tomtom", traffic),
            })
    if not out or live_only:
        osrm = OsrmRoutingProvider()
        alt = await osrm.route_with_alternatives(start, end, max_alts)
        if alt:
            for candidate in alt:
                candidate.setdefault("traffic_source", traffic_source_for(candidate.get("provider", "osrm")))
                if not any(candidate["geometry"] == r["geometry"] for r in out):
                    out.append(candidate)
    if live_only:
        return sorted(out, key=lambda r: r["duration_min"])[:max_alts]

    # Pad with deterministic demo variants until we have max_alts options.
    while len(out) < max_alts:
        demo = DemoRoutingProvider(variant=len(out))
        geo = await demo.route(start, end)
        km = polyline_length_km(geo)
        speed_kmh = max(24.0, 44.0 - len(out) * 8.0)
        out.append({
            "geometry": geo,
            "distance_km": round(km, 2),
            "duration_min": round(km / speed_kmh * 60.0, 1),
            "source": "demo",
            "provider": "demo",
            "traffic_source": "none",
        })

    out.sort(key=lambda r: r["duration_min"])
    return out[:max_alts]


async def get_emergency_route(
    start: Point, end: Point
) -> dict | None:
    """Full navigation route from the driver to the selected hospital.

    Returns {"source", "provider", "distance_km", "duration_min",
    "geometry", "steps"}. Uses Geoapify when configured (fastest), then
    OSRM. It never fabricates an emergency route."""
    
    # Try Geoapify first if configured
    if settings.has_geoapify:
        from app.providers.geoapify import GeoapifyProvider
        geo = GeoapifyProvider()
        result = await geo.route_with_steps(start, end)
        if result and len(result[0]) >= 2:
            geometry, distance_km, duration_min, steps = result
            return {
                "source": "live",
                "provider": "geoapify",
                "distance_km": round(distance_km, 2),
                "duration_min": round(duration_min, 1),
                "geometry": geometry,
                "steps": steps,
            }
    
    # Fall back to OSRM
    osrm = OsrmRoutingProvider()
    result = await osrm.route_with_steps(start, end, with_geometry=True)
    if result and len(result[0]) >= 2:
        geometry, distance_km, duration_min, steps = result
        return {
            "source": "live",
            "provider": "osrm",
            "distance_km": round(distance_km, 2),
            "duration_min": round(duration_min, 1),
            "geometry": geometry,
            "steps": steps,
        }
    
    return None

