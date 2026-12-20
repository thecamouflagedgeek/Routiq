"""Road warnings: what drivers can report, and what the accident records say."""
import pytest
from pydantic import ValidationError

from app.models import Hazard, HazardIn
from app.services.assist import fallback
from app.services.risk_data import RiskDataService
from app.services.safety_engine import _hazard_penalty

NEW_TYPES = ["congestion", "sharp_turn", "poor_road", "low_visibility", "other"]


@pytest.mark.parametrize("kind", NEW_TYPES)
def test_new_types_can_be_reported(kind):
    assert HazardIn(type=kind, severity="critical", lat=19.1, lon=72.8).type == kind


def test_unknown_severity_is_refused():
    with pytest.raises(ValidationError):
        HazardIn(type="pothole", severity="extreme", lat=19.1, lon=72.8)


def test_worse_hazards_cost_more():
    cost = [_hazard_penalty([Hazard(id="x", type="pothole", severity=s, lat=19.1, lon=72.8)])
            for s in ("low", "medium", "high", "critical")]
    assert cost == sorted(cost) and len(set(cost)) == 4


def test_records_carry_their_evidence():
    found = RiskDataService().hazards_near((19.1226, 72.8389), 8000)
    assert found
    assert all(h.source == "dataset" for h in found)
    assert any(h.detail for h in found)


@pytest.mark.parametrize("text", ["find somewhere to eat", "a coffee shop nearby", "I'm hungry"])
def test_food_is_understood_without_the_model(text):
    assert fallback(text) == ("nearby", {"category": "food"})
