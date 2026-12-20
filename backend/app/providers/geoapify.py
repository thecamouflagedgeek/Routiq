"""Geoapify provider — Places + Route Matrix + Routing.

Fast, reliable alternative to public OSRM/Overpass with a generous free tier.
When GEOAPIFY_API_KEY is configured, this replaces:
- Overpass for hospital discovery (Places API)
- OSRM /table for ETA ranking (Route Matrix API)
- OSRM /route for navigation (Routing API)
"""
from __future__ import annotations

import httpx

from app.config import settings
from app.providers.base import Point
from app.providers.maneuvers import geoapify_maneuver, join_legs
from app.services.http import Log


class GeoapifyProviderError(RuntimeError):
    """Geoapify could not complete a live provider request."""


class GeoapifyProvider:
    """Geoapify Places + Routing + Matrix."""

    name = "geoapify"

    def __init__(self) -> None:
        self._key = settings.geoapify_api_key
        self._base = settings.geoapify_url
        self._timeout = settings.geoapify_timeout

    async def geocode(self, text: str) -> dict | None:
        """Resolve free text to coordinates via Geoapify Geocoding API.

        Used only when the assistant needs geographic context that SerpApi
        results or the driver's route do not already provide.
        """
        if not self._key or not text.strip():
            return None
        url = f"{self._base}/v1/geocode/search"
        params = {"text": text.strip(), "limit": 1, "apiKey": self._key}
        try:
            async with httpx.AsyncClient(timeout=self._timeout) as client:
                resp = await client.get(url, params=params)
                resp.raise_for_status()
                data = resp.json()
            features = data.get("features") or []
            if not features:
                return None
            feature = features[0]
            props = feature.get("properties") or {}
            coords = (feature.get("geometry") or {}).get("coordinates") or []
            if len(coords) < 2:
                return None
            return {
                "name": props.get("name") or props.get("address_line1") or text.strip(),
                "formatted": props.get("formatted") or text.strip(),
                "lat": round(float(coords[1]), 6),
                "lon": round(float(coords[0]), 6),
            }
        except Exception as exc:  # noqa: BLE001 — enrichment is optional
            Log.warn("geoapify", f"geocode failed ({type(exc).__name__})")
            return None

    async def find_hospitals(
        self, point: Point, radius_km: float, limit: int = 50
    ) -> list[dict]:
        return await self.find_places(point, radius_km, limit, "healthcare.hospital")

    async def find_places(self, point: Point, radius_km: float, limit: int, categories: str) -> list[dict]:
        """Find places using Geoapify Places API.
        
        Returns list of dicts with: id, name, address, lat, lon, phone.
        Much faster than Overpass and doesn't rate-limit.

        CRITICAL: the Places API returns results in relevance order, NOT by
        distance from the circle centre. Without bias/sort, requesting a small
        limit (e.g. 12) silently drops the nearest hospitals and keeps only
        far-away ones — which showed up as "wrong-location" suggestions. We
        therefore (a) ask Geoapify to sort by distance via bias=proximity +
        sort=distance, and (b) fetch a generous candidate set so the caller's
        own straight-line distance sort always has the truly-nearest hospitals
        to work with."""
        lat, lon = point
        radius_m = int(radius_km * 1000)
        
        # Geoapify uses circle filter: center point + radius (lon,lat order),
        # and bias=proximity + sort=distance for nearest-first ordering.
        url = (
            f"{self._base}/v2/places"
            f"?categories={categories}"
            f"&filter=circle:{lon},{lat},{radius_m}"
            f"&bias=proximity:{lon},{lat}"
            f"&sort=distance"
            f"&limit={max(1, min(limit, 50))}"
            f"&apiKey={self._key}"
        )
        
        try:
            async with httpx.AsyncClient(timeout=self._timeout) as client:
                resp = await client.get(url)
                resp.raise_for_status()
                data = resp.json()
            
            features = data.get("features") or []
            places: list[dict] = []
            
            for feature in features:
                props = feature.get("properties") or {}
                geom = feature.get("geometry") or {}
                coords = geom.get("coordinates") or []
                
                if len(coords) < 2:
                    continue
                
                # Geoapify returns [lon, lat]
                lon_h, lat_h = coords[0], coords[1]
                
                # A missing name is genuinely missing: do not turn an address
                # into a made-up hospital name.
                name = (props.get("name") or "").strip() or ("Hospital" if categories == "healthcare.hospital" else props.get("formatted") or "Unnamed location")
                address = (props.get("formatted") or "").strip()
                contact = props.get("contact") or {}
                phone = contact.get("phone", "") if isinstance(contact, dict) else ""

                raw = (props.get("datasource") or {}).get("raw") or {}
                places.append({
                    "emergency_listed": True if raw.get("emergency") == "yes" else None,
                    "id": str(props.get("place_id") or f"geoapify-{len(places)}"),
                    "name": name,
                    "address": address,
                    "lat": round(lat_h, 6),
                    "lon": round(lon_h, 6),
                    "phone": phone,
                })
            
            Log.info("geoapify", f"found {len(places)} places")
            return places
            
        except Exception as exc:
            Log.warn("geoapify", f"places query failed: {type(exc).__name__}")
            raise GeoapifyProviderError("Geoapify Places is unavailable") from exc

    async def route_matrix(
        self, source: Point, destinations: list[Point]
    ) -> list[float | None]:
        """Calculate travel times from one source to multiple destinations.
        
        Uses Geoapify Route Matrix API — ONE call for all destinations.
        Returns list of durations in minutes (None = unreachable)."""
        if not destinations:
            return []
        
        # Build request body
        sources = [{"location": [source[1], source[0]]}]  # [lon, lat]
        targets = [{"location": [d[1], d[0]]} for d in destinations]
        
        url = f"{self._base}/v1/routematrix?apiKey={self._key}"
        payload = {
            "mode": "drive",
            "sources": sources,
            "targets": targets,
            # Congestion-aware speed model instead of free-flow speed limits —
            # free-flow times are unrealistically short in Mumbai traffic.
            "traffic": "approximated",
        }
        
        try:
            async with httpx.AsyncClient(timeout=self._timeout) as client:
                resp = await client.post(url, json=payload)
                resp.raise_for_status()
                data = resp.json()
            
            # Response: {"sources_to_targets": [[dur0, dur1, ...], ...]}
            matrix = data.get("sources_to_targets") or [[]]
            if not matrix or not matrix[0]:
                return [None] * len(destinations)
            
            # First row = from our single source to all targets
            row = matrix[0]
            result: list[float | None] = []
            for cell in row:
                # Geoapify returns matrix cells as {"time": seconds,
                # "distance": meters}; accept a numeric cell too for
                # backwards-compatible deployments.
                dur = cell.get("time") if isinstance(cell, dict) else cell
                if not isinstance(dur, (int, float)) or dur < 0:
                    result.append(None)
                else:
                    result.append(dur / 60.0)  # seconds -> minutes

            # Preserve source/target alignment even when an upstream response
            # omits an unreachable target.
            return (result + [None] * len(destinations))[:len(destinations)]
            
        except Exception as exc:
            Log.warn("geoapify", f"route matrix failed: {type(exc).__name__}: {exc}")
            return [None] * len(destinations)

    async def route_with_steps(
        self, start: Point, end: Point
    ) -> tuple[list[list[float]], float, float, list[dict]] | None:
        """Returns (geometry, distance_km, duration_min, steps) or None."""
        return await self.navigate([start, end])

    async def navigate(
        self, points: list[Point], route_type: str = "balanced"
    ) -> tuple[list[list[float]], float, float, list[dict]] | None:
        """Route through all points, with turn-by-turn steps.

        traffic=approximated: free-flow ETAs are unrealistically short
        (e.g. 16.5 min Bandra->Kandivali vs ~45-70 min real time)."""
        params = {
            "waypoints": "|".join(f"{lat},{lon}" for lat, lon in points),
            "mode": "drive",
            "type": route_type,
            "traffic": "approximated",
            "details": "instruction_details",
            "apiKey": self._key,
        }
        try:
            async with httpx.AsyncClient(timeout=self._timeout) as client:
                resp = await client.get(f"{self._base}/v1/routing", params=params)
                resp.raise_for_status()
                data = resp.json()
            features = data.get("features") or []
            if not features:
                return None
            props = features[0].get("properties") or {}
            lines = (features[0].get("geometry") or {}).get("coordinates") or []
            if not lines:
                return None
            if not isinstance(lines[0][0], list):
                lines = [lines]  # single LineString

            legs = []
            for line, leg in zip(lines, props.get("legs") or []):
                steps = []
                for step in leg.get("steps") or []:
                    info = step.get("instruction") or {}
                    steps.append({
                        "instruction": info.get("text") or "Continue",
                        "maneuver": geoapify_maneuver(info.get("type") or ""),
                        "name": (info.get("streets") or [""])[0],
                        "index": int(step.get("from_index", 0)),
                        "distance_m": int(step.get("distance", 0)),
                        "duration_s": float(step.get("time", 0)),
                    })
                legs.append(([[lat, lon] for lon, lat in line], steps))
            if not legs:
                return None
            geometry, steps = join_legs(legs)
            return geometry, props.get("distance", 0) / 1000.0, props.get("time", 0) / 60.0, steps
        except Exception as exc:
            Log.warn("geoapify", f"routing failed: {type(exc).__name__}")
            return None
