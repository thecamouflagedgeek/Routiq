"""Places to stop along a route: petrol pumps and car parks.

Looked up once when a route is chosen and kept by the phone, so the nearest
one is still known without internet. Nothing is guessed: no key, no answer or
no places simply means none are known.
"""
from __future__ import annotations

import asyncio
import math

import httpx

from app.config import settings
from app.models import RouteStop

# At most this many lookups for one route, however long it is.
MAX_LOOKUPS = 12
MIN_SPACING_M = 5000
MAX_RADIUS_M = 10000
# Farther from the road than this is a detour, not a stop.
OFF_ROUTE_M = 250
KINDS = ("service.vehicle.fuel", "parking.cars")


def _metres(a, b) -> float:
    lat = math.radians((a[0] + b[0]) / 2)
    return math.hypot((a[0] - b[0]) * 110570, (a[1] - b[1]) * 111320 * math.cos(lat))


def _cumulative(line) -> list[float]:
    out = [0.0]
    for a, b in zip(line, line[1:]):
        out.append(out[-1] + _metres(a, b))
    return out


def _at(line, cumulative, along):
    i = next((i for i in range(1, len(line)) if cumulative[i] >= along), len(line) - 1)
    a, b = line[i - 1], line[i]
    share = (along - cumulative[i - 1]) / max(0.001, cumulative[i] - cumulative[i - 1])
    return (a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share)


def place_on_route(point, line, cumulative) -> tuple[float, float]:
    """(metres along the route, metres away from it) of the closest spot."""
    best = (0.0, math.inf)
    kx, ky = 111320 * math.cos(math.radians(point[0])), 110570
    for i, (a, b) in enumerate(zip(line, line[1:])):
        ax, ay = (a[1] - point[1]) * kx, (a[0] - point[0]) * ky
        dx, dy = (b[1] - a[1]) * kx, (b[0] - a[0]) * ky
        size = dx * dx + dy * dy
        t = 0.0 if size == 0 else max(0.0, min(1.0, -(ax * dx + ay * dy) / size))
        off = math.hypot(ax + t * dx, ay + t * dy)
        if off < best[1]:
            best = (cumulative[i] + t * (cumulative[i + 1] - cumulative[i]), off)
    return best


async def stops_along(line: list[tuple[float, float]]) -> list[RouteStop] | None:
    """Stops in driving order, or None when they could not be looked up."""
    if not settings.geoapify_api_key or len(line) < 2:
        return None
    cumulative = _cumulative(line)
    total = cumulative[-1]
    lookups = max(1, min(MAX_LOOKUPS, math.ceil(total / MIN_SPACING_M)))
    spacing = total / lookups
    radius = int(min(MAX_RADIUS_M, spacing / 2 + 500))
    slots = asyncio.Semaphore(4)

    async with httpx.AsyncClient(timeout=8) as client:
        async def lookup(centre):
            async with slots:
                try:
                    answer = await client.get(f"{settings.geoapify_url}/v2/places", params={
                        "categories": ",".join(KINDS),
                        "filter": f"circle:{centre[1]:.5f},{centre[0]:.5f},{radius}",
                        "bias": f"proximity:{centre[1]:.5f},{centre[0]:.5f}",
                        "limit": 100, "apiKey": settings.geoapify_api_key,
                    })
                    answer.raise_for_status()
                    return answer.json().get("features") or []
                except (httpx.HTTPError, ValueError):
                    return None
        found = await asyncio.gather(*(lookup(_at(line, cumulative, spacing * (i + 0.5))) for i in range(lookups)))

    if all(part is None for part in found):
        return None
    stops: dict[str, RouteStop] = {}
    for feature in (f for part in found if part for f in part):
        props = feature.get("properties") or {}
        lat, lon = props.get("lat"), props.get("lon")
        if not isinstance(lat, (int, float)) or not isinstance(lon, (int, float)):
            continue
        kind = next((k for k in KINDS if k in (props.get("categories") or [])), None)
        if kind is None or any(c.startswith("access_limited") or c == "no_access" for c in props.get("categories") or []):
            continue
        along, off = place_on_route((lat, lon), line, cumulative)
        if off > OFF_ROUTE_M:
            continue
        name = (props.get("name") or "").strip()
        stops[str(props.get("place_id") or f"{lat},{lon}")] = RouteStop(
            name=name, kind="fuel" if kind.endswith("fuel") else "parking",
            lat=lat, lon=lon, along_m=round(along))
    return sorted(stops.values(), key=lambda s: s.along_m)
