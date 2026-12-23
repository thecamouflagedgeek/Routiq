"""Traffic conditions for the safety engine.

Live traffic comes from the TomTom routing response itself
(``summary.trafficLengthInSeconds`` — the delay caused by congestion), so we
never spend extra API calls or hit the free tier's ~1 req/s burst limit.
Without it the engine treats traffic as neutral; it is never made up.

Values are 0 (gridlocked) .. 100 (free flow).
"""
from __future__ import annotations


def traffic_condition_from_routing(travel_time_s: float, traffic_delay_s: float) -> float | None:
    """0-100 free-flow condition derived from routing traffic delay."""
    if traffic_delay_s is None or traffic_delay_s <= 0 or travel_time_s <= traffic_delay_s:
        return None
    free = travel_time_s - traffic_delay_s
    ratio = traffic_delay_s / free
    condition = 100.0 - ratio * 140.0  # +25% delay -> ~65, +50% -> ~30
    return max(8.0, min(100.0, condition))
