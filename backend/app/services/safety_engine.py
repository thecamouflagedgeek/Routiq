"""The safety scoring engine.

Every segment gets a 0-100 score from five explainable factors:

    hazards      (real user reports + real dataset records near the segment)
    lighting     (no lighting data exists in the datasets -> neutral baseline)
    accidents    (REAL Mumbai risk datasets: high-risk corridors, blackspot
                  junctions, pedestrian hit-and-run blackspots)
    road_quality (no surface data exists in the datasets -> neutral baseline)
    traffic      (live TomTom flow when keyed, neutral otherwise)

The ``accidents`` factor is driven entirely by the real CSV datasets loaded
by RiskDataService — the old hash-based "accident-history density layer" is
gone. Factors with no dataset coverage (lighting, road surface) use an honest
neutral baseline instead of fabricated reasons; user-submitted hazards are
real data and still adjust their factors. Demo hazards are excluded from the
scoring path. 100 = safest, 0 = highest risk.
"""
from __future__ import annotations


from app.config import (
    RECOMMENDATIONS,
    SafetyWeights,
    settings,
    risk_color_for,
    risk_level_for,
)
from app.models import HAZARD_LABELS, FactorExplanation, Hazard, RiskLocationMatch, Segment
from app.providers.base import Point
from app.providers.hazards import HazardService
from app.providers.weather import weather_modifiers
from app.services.risk_data import (
    HIGH_RISK_CORRIDOR,
    RiskDataService,
    RiskMatch,
)

SEVERITY_PENALTY = {"low": 10, "medium": 18, "high": 34, "critical": 46}
TYPE_PENALTY = {
    "signal_failure": 1.5,
    "pothole": 1.2,
    "poor_lighting": 0.8,
    "accident": 1.6,
    "road_blockage": 1.7,
    "construction": 0.9,
    "flooding": 1.8,
    "dangerous_intersection": 1.2,
    "congestion": 0.6,
    "sharp_turn": 1.0,
    "poor_road": 1.1,
    "low_visibility": 1.0,
    "other": 1.0,
}

DARK_TYPES = {"poor_lighting", "low_visibility"}
SURFACE_TYPES = {"pothole", "poor_road"}

# Neutral baseline for factors the real datasets carry no information about.
# "No data" is treated as neither safe nor unsafe, so the score is dominated
# by real evidence rather than fabricated reasons.
NEUTRAL_BASELINE = 75.0

def _midpoint(geometry: list[list[float]]) -> Point:
    n = len(geometry)
    return (geometry[n // 2][0], geometry[n // 2][1])


def _grid_cell(point: Point, scale: float) -> tuple[float, float]:
    return (round(point[0] * scale) / scale, round(point[1] * scale) / scale)


def _hazard_penalty(hazards: list[Hazard]) -> float:
    total = 0.0
    for h in hazards:
        sev = SEVERITY_PENALTY.get(h.severity, 10)
        typ = TYPE_PENALTY.get(h.type, 1.0)
        proximity = 1.0
        if h.distance_m is not None:
            proximity = max(0.0, 1.0 - h.distance_m / settings.hazard_radius_m)
        total += sev * typ * (0.5 + 0.5 * proximity)
    return total


def civic_penalty(h: Hazard, weather, vehicle, driver_state):
    """Unvalidated screening heuristic. Confidence already includes time decay."""
    proximity = max(0, 1 - h.distance_m / settings.civic_corridor_m)
    factor = 1.0
    reasons = []
    if vehicle in ("motorcycle", "bicycle") and h.type in SURFACE_TYPES:
        factor *= 1.3
        reasons.append("two wheels")
    if weather and weather.get("source") == "live":
        if weather.get("is_night") and h.type in DARK_TYPES | {"signal_failure"}:
            factor *= 1.35
            reasons.append("night")
        if weather.get("main") in ("Rain", "Thunderstorm", "Drizzle") and h.type in SURFACE_TYPES | {"flooding"}:
            factor *= 1.25
            reasons.append("rain")
    if driver_state in ("ATTENTION", "ELEVATED", "HIGH_CONCERN"):
        factor *= 1.15
        reasons.append("driver fatigue")
    base = SEVERITY_PENALTY[h.severity] * TYPE_PENALTY.get(h.type, 1)
    return base * proximity * (h.confidence or 0) * factor * settings.civic_weight, reasons


def _clamp(value: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return max(lo, min(hi, value))


class SafetyEngine:
    def __init__(self, weights: SafetyWeights | None = None,
                 risk_data: RiskDataService | None = None):
        self.weights = weights or settings.safety_weights
        self.hazards = HazardService()
        self.risk_data = risk_data or RiskDataService()

    # ------------------------------------------------------------------ API
    async def score_route_async(self, geometry: list[list[float]],
                                segments_geo: list[list[list[float]]],
                                weights: SafetyWeights | None = None,
                                weather: dict | None = None,
                                route_traffic: float | None = None, *, vehicle=None, driver_state=None, reports=None) -> list[Segment]:
        if reports is None:
            reports = self.hazards.user_hazards()
        w = weights or self.weights
        traffic_live = route_traffic is not None
        out: list[Segment] = []
        from_km = 0.0
        for idx, seg in enumerate(segments_geo):
            scored = await self.score_segment(
                idx, seg, w, traffic=route_traffic,
                weather=weather, traffic_live=traffic_live, reports=reports,
                vehicle=vehicle, driver_state=driver_state)
            to_km = from_km + self._length_km(seg)
            if scored.name == f"Stretch {idx + 1}":
                # Unnamed road: say where it is on the route instead.
                scored.name = f"Km {from_km:.1f} to {to_km:.1f}"
            from_km = to_km
            out.append(scored)
        return out

    # ------------------------------------------------------------- one segment
    async def score_segment(self, idx: int, geometry: list[list[float]],
                            weights: SafetyWeights | None = None,
                            traffic: float | None = None,
                            weather: dict | None = None,
                            traffic_live: bool = False, *, vehicle=None, driver_state=None, reports=None) -> Segment:
        w = weights or self.weights
        mid = _midpoint(geometry)

        # -- REAL dataset evidence (only applies inside Greater Mumbai) --------
        matches = self.risk_data.near_segment(geometry, settings.risk_match_radius_m)
        dataset_hazards = self.risk_data.matches_as_hazards(matches)
        user_hazards = self.hazards.corridor(geometry, reports)
        hazards = dataset_hazards + user_hazards
        wx = weather_modifiers(weather)

        # -- factor: hazards --------------------------------------------------
        hazard_score = max(0.0, 100.0 - _hazard_penalty(dataset_hazards))
        civic_details = []
        for h in user_hazards:
            penalty, reasons = civic_penalty(h, weather, vehicle, driver_state)
            applied = min(hazard_score, penalty)
            hazard_score -= applied
            h.risk_points = round(applied * w.hazards, 2)
            context = ", " + ", ".join(reasons) if reasons else ""
            civic_details.append(FactorExplanation(
                factor="Civic Pulse", score=round(100 - applied, 1), impact=h.risk_points,
                detail=f"{HAZARD_LABELS[h.type]} · {h.status} community report, {h.severity}, "
                       f"{h.distance_m:g} m from route, {h.confidence:.0%} estimated confidence{context}. "
                       f"Estimated penalty {h.risk_points:g} points (unvalidated)."))
        # -- factor: lighting ---------------------------------------------------
        # The datasets contain no lighting data -> honest neutral baseline.
        # User-reported poor lighting and real weather (night/rain) still apply.
        lighting = NEUTRAL_BASELINE
        lighting -= wx["lighting"]
        lighting = _clamp(lighting)
        # -- factor: accidents (REAL dataset-driven) ----------------------------
        accidents = 100.0 - self.risk_data.segment_penalty(matches)
        accidents = _clamp(accidents)
        # -- factor: road quality ------------------------------------------------
        # The datasets contain no surface data -> honest neutral baseline.
        # User-reported potholes and real weather still apply.
        quality = NEUTRAL_BASELINE
        quality -= wx["road_quality"]
        quality = _clamp(quality)
        # -- factor: traffic ------------------------------------------------------
        # No live feed -> the same honest neutral baseline as lighting and surface.
        if traffic is None:
            traffic = NEUTRAL_BASELINE
        traffic -= wx["traffic"]
        traffic = _clamp(traffic)

        factors = {
            "hazards": round(hazard_score, 1),
            "lighting": round(lighting, 1),
            "accidents": round(accidents, 1),
            "road_quality": round(quality, 1),
            "traffic": round(traffic, 1),
        }
        score = sum(factors[k] * getattr(w, k) for k in factors)
        score = round(score, 0)
        risk = risk_level_for(score)

        baseline = dict(factors)
        if user_hazards:
            baseline["hazards"] = round(max(0, 100 - _hazard_penalty(dataset_hazards)), 1)
        explanation = civic_details + self._explain(baseline, dataset_hazards, w, matches, traffic_live)
        name = self._name(idx, matches)
        risk_locations = [self._match_model(m) for m in matches]

        return Segment(
            id=idx,
            name=name,
            geometry=geometry,
            start=geometry[0],
            end=geometry[-1],
            distance_km=round(self._length_km(geometry), 2),
            safety_score=round(score, 0),
            risk_level=risk,
            risk_color=risk_color_for(score),
            factors=factors,
            explanation=explanation,
            recommendation=RECOMMENDATIONS[risk],
            hazards=hazards,
            risk_locations=risk_locations,
        )

    @staticmethod
    def _match_model(m: RiskMatch) -> RiskLocationMatch:
        loc = m.location
        return RiskLocationMatch(
            id=loc.id,
            source=loc.source,
            type=loc.type,
            name=loc.name,
            latitude=loc.latitude or 0.0,
            longitude=loc.longitude or 0.0,
            distance_m=m.distance_m,
            risk_score=loc.risk_score,
            risk_level=loc.risk_level,
            accident_count=loc.accident_count,
            period=loc.period,
            detail=loc.detail,
        )

    # ------------------------------------------------------------- explanation
    def _explain(self, factors: dict[str, float], hazards: list[Hazard],
                 w: SafetyWeights, matches: list[RiskMatch],
                 traffic_live: bool) -> list[FactorExplanation]:
        labels = {
            "hazards": "Reported hazards",
            "lighting": "Lighting conditions",
            "accidents": "Accident history",
            "road_quality": "Road surface quality",
            "traffic": "Traffic / braking conditions",
        }
        dataset_summary = self.risk_data.summary(matches, settings.risk_match_radius_m)
        user_accident = any(h.type == "accident" for h in hazards if h.source == "user")
        details = {
            "hazards": lambda: self._hazard_detail(hazards),
            "lighting": lambda: ("Poor lighting or visibility reported by a user nearby" if any(
                h.type in DARK_TYPES and h.source == "user" for h in hazards)
                else "No lighting data in source datasets — treated as neutral"),
            "accidents": lambda: (
                ("User-reported accident nearby; " if user_accident else "") + dataset_summary),
            "road_quality": lambda: ("Surface problems reported by users on this segment" if any(
                h.type in SURFACE_TYPES and h.source == "user" for h in hazards)
                else "No road surface data in source datasets — treated as neutral"),
            "traffic": lambda: self._traffic_detail(factors["traffic"], traffic_live),
        }

        items: list[FactorExplanation] = []
        for key in ["hazards", "lighting", "accidents", "road_quality", "traffic"]:
            score = factors[key]
            impact = round((100.0 - score) * getattr(w, key))
            items.append(FactorExplanation(
                factor=labels[key],
                score=score,
                impact=impact,
                detail=details[key](),
            ))
        items.sort(key=lambda i: -i.impact)
        # only factors that actually drag the score down are "why" items
        return [i for i in items if i.impact >= 1]

    @staticmethod
    def _traffic_detail(traffic_score: float, traffic_live: bool) -> str:
        if not traffic_live:
            return "No live traffic data — treated as neutral"
        if traffic_score >= 80:
            flow = "Light traffic flow"
        elif traffic_score >= 55:
            flow = "Moderate traffic flow"
        else:
            flow = "Heavy traffic flow"
        return f"{flow} (live routing data)"

    @staticmethod
    def _hazard_detail(hazards: list[Hazard]) -> str:
        if not hazards:
            return "No hazards reported on this segment"
        names = sorted({h.description for h in hazards[:2]})
        extra = " + more" if len(hazards) > 2 else ""
        return ", ".join(names) + extra

    # ------------------------------------------------------------------ misc
    @staticmethod
    def _length_km(geometry: list[list[float]]) -> float:
        from app.providers.routing import polyline_length_km
        return polyline_length_km(geometry)

    @staticmethod
    def _name(idx: int, matches: list[RiskMatch]) -> str:
        # Only a real corridor gives a real road name; never invent one.
        for m in matches:
            if m.location.source == HIGH_RISK_CORRIDOR:
                return m.location.name
        return f"Stretch {idx + 1}"


def overall_score(segments: list[Segment]) -> tuple[float, str, str]:
    """Distance-weighted route score so long segments matter more."""
    total_km = sum(s.distance_km for s in segments) or 1.0
    score = sum(s.safety_score * s.distance_km for s in segments) / total_km
    return round(score, 0), risk_level_for(score), risk_color_for(score)
