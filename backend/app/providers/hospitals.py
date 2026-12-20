"""Hospital provider.

Uses a bundled dataset of real hospitals (LA + NYC metro). For locations far
from the dataset we generate deterministic demo hospitals so the emergency
feature works anywhere. Hospitals are ranked by *road ETA* (live OSRM when
reachable, else a seeded estimate) — never by raw distance alone.
"""
from __future__ import annotations

<<<<<<< Updated upstream
import asyncio
import hashlib
import json
from pathlib import Path
=======
import re
>>>>>>> Stashed changes

from app.config import settings
from app.models import Hospital
from app.providers.base import Point
from app.providers.routing import get_duration_min, haversine_km

_DATASET: list[dict] = json.loads(
    (Path(__file__).parent.parent / "data" / "hospitals.json").read_text(encoding="utf-8")
)

DEMO_PREFIXES = ["City General Hospital", "St. Mary's Medical Center", "Riverside Health",
                 "Mercy Hospital", "Sunrise Medical Center", "Northside Hospital"]


def _hash01(*parts: object) -> float:
    raw = "|".join(str(p) for p in parts).encode()
    return int(hashlib.md5(raw).hexdigest()[:8], 16) / 0xFFFFFFFF


# Single-specialty facilities that cannot treat a crash victim. They stay in the
# list, but only after every general hospital.
_SPECIALTY = re.compile(
    r"\b(eye|netralaya|optical|ophthalm\w*|dental|dentist\w*|skin|derma\w*|hair|cosmetic|"
    r"fertility|ivf|maternity|nursing home|veterinary|animal|pet|ayurved\w*|homoeopath\w*|"
    r"homeopath\w*|physiotherapy|psychiatr\w*|rehab\w*|de-?addiction)\b",
    re.IGNORECASE,
)


def is_specialty(name: str) -> bool:
    """True when the name says the facility is not a general/trauma hospital."""
    return bool(_SPECIALTY.search(name or ""))


_HOSPITAL = re.compile(r"hospital|medical (college|cent)|trauma|health cent|nursing home|infirmary|aiims|रुग्णालय|अस्पताल|हॉस्पिटल", re.I)
_NOT_EMERGENCY = re.compile(r"\b(lab(orator(y|ies))?|patholog\w*|diagnostics?|clinic|dispensary|blood bank|pharmacy|imaging|scans?)\b", re.I)


def emergency_rank(name: str) -> int:
    """0 for places that look like a general hospital, 1 for everything else.

    Map data files labs, clinics and single doctors under "hospital" too, and
    sending a crash victim to one of those costs time."""
    general = bool(_HOSPITAL.search(name)) and not _NOT_EMERGENCY.search(name) and not is_specialty(name)
    return 0 if general else 1


class HospitalProvider:
    name = "hospitals"

    def _candidates(self, point: Point, limit: int) -> list[dict]:
        lat, lon = point
        near = [h for h in _DATASET if haversine_km((lat, lon), (h["lat"], h["lon"])) < 60]
        base = near if near else self._generate_demo(point)
        base = sorted(base, key=lambda h: haversine_km((lat, lon), (h["lat"], h["lon"])))
        return base[: max(limit, 8)]

    def _generate_demo(self, point: Point, count: int = 8) -> list[dict]:
        lat, lon = point
        out = []
        for i in range(count):
            bearing = 2 * 3.14159 * _hash01("bear", i, point)
            dist = 0.004 + _hash01("dist", i, point) * 0.05  # 0.4 .. 5.5 km
            hlat = lat + dist * 0.9 * _hash01("hlat", i, point)
            hlon = lon + dist * 0.9 * _hash01("hlon", i, point)
            out.append({
                "id": f"demo-hosp-{i}",
                "name": DEMO_PREFIXES[int(_hash01("n", i, point) * len(DEMO_PREFIXES))],
                "address": "Demo location (no hospital dataset nearby)",
                "lat": round(hlat, 6),
                "lon": round(hlon, 6),
                "phone": "",
            })
        return out

    async def hospitals_near(self, point: Point, limit: int | None = None) -> list[Hospital]:
        limit = limit or settings.hospital_limit
        candidates = self._candidates(point, limit)

        async def eta(h: dict) -> tuple[float, str]:
            return await get_duration_min((h["lat"], h["lon"]), point)

<<<<<<< Updated upstream
        etas = await asyncio.gather(*(eta(h) for h in candidates[:limit]))
=======
        # Try Geoapify first if configured.
        if settings.has_geoapify:
            from app.providers.geoapify import GeoapifyProvider, GeoapifyProviderError
            geo = GeoapifyProvider()
            try:
                # Fetch a generous candidate set (Places returns relevance-
                # ordered results, so asking for exactly the ETA-candidate
                # count would silently drop the nearest hospitals — the
                # wrong-location bug). The distance sort + trim below picks
                # the true nearest `hospital_eta_candidates`.
                candidates = await geo.find_hospitals(point, radius)
            except GeoapifyProviderError as exc:
                if require_geoapify:
                    raise HospitalProviderUnavailable("HOSPITAL_PROVIDER_UNAVAILABLE") from exc
                candidates = await query_hospitals(point, radius)
            Log.info("hospitals", f"geoapify returned {len(candidates)} candidates")
        else:
            candidates = await query_hospitals(point, radius)
            Log.info("hospitals", f"overpass returned {len(candidates)} candidates")

        if require_geoapify and not candidates:
            raise NoHospitalsFound(f"No hospitals found within {radius:g} km.")
        
        # Straight-line distance only picks *candidates*; final ranking is road ETA.
        candidates.sort(key=lambda h: (emergency_rank(h["name"]), haversine_km((h["lat"], h["lon"]), point)))
        candidates = candidates[: settings.hospital_eta_candidates]

        # PERFORMANCE FIX: Use batch route matrix — ONE call for all hospitals
        # Geoapify Route Matrix if configured, else OSRM /table
        if settings.has_geoapify:
            from app.providers.geoapify import GeoapifyProvider
            geo = GeoapifyProvider()
            destinations = [(h["lat"], h["lon"]) for h in candidates]
            etas = await geo.route_matrix(point, destinations)
            Log.info("hospitals", "used geoapify route matrix for ETAs")
        else:
            destinations = [(h["lat"], h["lon"]) for h in candidates]
            etas = await get_osrm_durations_batch(point, destinations)
            Log.info("hospitals", "used osrm /table for ETAs")
>>>>>>> Stashed changes

        hospitals: list[Hospital] = []
        for h, (eta_min, eta_source) in zip(candidates[:limit], etas):
            distance = haversine_km((h["lat"], h["lon"]), point)
            hospitals.append(Hospital(
                id=h["id"],
                name=h["name"],
                address=h.get("address", ""),
                lat=h["lat"],
                lon=h["lon"],
                distance_km=round(distance, 2),
<<<<<<< Updated upstream
                eta_min=round(max(1.0, eta_min), 1),
                phone=h.get("phone", ""),
                source="demo" if h["id"].startswith("demo-") else "live",
                eta_source=eta_source,
            ))
        hospitals.sort(key=lambda h: (h.eta_min, h.distance_km))
        return hospitals
=======
                eta_min=round(eta_min, 1) if eta_min is not None else None,
                phone=str(h.get("phone") or ""),  # Geoapify sometimes sends a number
                source="live",
                eta_source="live" if eta_min is not None else "unavailable",
            ))

        # General hospitals first, then fastest reachable (road ETA), then unroutable ones by
        # distance so the user still sees what exists nearby.
        hospitals.sort(
            key=lambda h: (
                emergency_rank(h.name),
                h.eta_min is None,
                h.eta_min if h.eta_min is not None else float("inf"),
                h.distance_km,
            )
        )
        return hospitals[:limit]
>>>>>>> Stashed changes
