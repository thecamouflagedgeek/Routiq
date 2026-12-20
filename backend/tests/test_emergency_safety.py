"""Emergency number and hospital suitability — wrong answers here cost lives."""
import asyncio

import pytest

from app.providers import geoapify
from app.providers.hospitals import HospitalProvider, emergency_rank, is_specialty
from app.services.emergency import emergency_number_for


@pytest.mark.parametrize("point,number", [
    ((19.10, 72.85), "112"),    # Mumbai
    ((28.61, 77.21), "112"),    # Delhi
    ((40.71, -74.00), "911"),   # New York
    ((21.31, -157.86), "911"),  # Honolulu
    ((51.50, -0.12), "999"),    # London
    ((48.85, 2.35), "112"),     # Paris
    ((-33.87, 151.21), "000"),  # Sydney
    ((-1.29, 36.82), "112"),    # Nairobi: unknown regions must not get 911
])
def test_emergency_number(point, number):
    assert emergency_number_for(point)[0] == number


@pytest.mark.parametrize("name,specialty", [
    ("Parle Eye Hospital", True),
    ("Smile Dental Hospital", True),
    ("Cooper Hospital", False),
    ("Nanavati Max Super Speciality Hospital", False),
    ("Petit Hospital", False),
])
def test_specialty_detection(name, specialty):
    assert is_specialty(name) is specialty


@pytest.mark.parametrize("name,rank", [
    ("V N Shirodkar Hospital", 0),
    ("KEM Hospital", 0),
    ("Dr.Satish G.Desai", 1),
    ("Vivek Pathology Laboratory", 1),
    ("City Hospital Diagnostic Clinic", 1),
    ("Parle Eye Hospital", 1),
])
def test_real_hospitals_rank_first(name, rank):
    assert emergency_rank(name) == rank


def test_numeric_phone_does_not_break_hospital_search(monkeypatch):
    async def find(self, point, radius):
        return [{"id": "a", "name": "City Hospital", "lat": 19.1, "lon": 72.85, "phone": 2226267500}]

    async def matrix(self, point, destinations):
        return [4.0]

    monkeypatch.setattr(geoapify.GeoapifyProvider, "find_hospitals", find)
    monkeypatch.setattr(geoapify.GeoapifyProvider, "route_matrix", matrix)
    monkeypatch.setattr("app.providers.hospitals.settings", _geoapify_settings())
    found = asyncio.run(HospitalProvider().hospitals_near((19.1, 72.85)))
    assert [h.phone for h in found] == ["2226267500"]


def _geoapify_settings():
    from types import SimpleNamespace

    return SimpleNamespace(has_geoapify=True, hospital_limit=5, hospital_search_radius_km=15, hospital_eta_candidates=10)
