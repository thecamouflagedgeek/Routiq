"""Without a live provider the app says so instead of inventing data."""
import asyncio

import pytest
from fastapi.testclient import TestClient

from app import main
from app.providers import weather
from app.services.safety_engine import NEUTRAL_BASELINE

LINE = [[19.05, 72.83], [19.06, 72.84], [19.07, 72.85]]


@pytest.fixture
def client():
    return TestClient(main.app)


def live_route(**extra):
    return {"geometry": LINE, "distance_km": 3.0, "duration_min": 9.0, "steps": [],
            "source": "live", "provider": "osrm", "traffic": None, **extra}


def test_no_weather_without_a_key(monkeypatch):
    monkeypatch.setattr(weather.settings, "weather_api_key", "")
    assert asyncio.run(weather.get_weather((19.0, 72.8))) is None


def test_route_has_no_invented_weather_hazards_or_traffic(monkeypatch):
    async def found(*_):
        return live_route()
    monkeypatch.setattr(main, "get_route", found)
    monkeypatch.setattr(weather.settings, "weather_api_key", "")
    route = asyncio.run(main.build_route_response((19.05, 72.83), (19.07, 72.85)))
    assert route.weather is None
    assert all(h.source != "demo" for h in route.hazards)
    assert {s.factors["traffic"] for s in route.segments} == {NEUTRAL_BASELINE}


def test_live_traffic_reaches_the_score(monkeypatch):
    async def found(*_):
        return live_route(traffic=30.0)
    monkeypatch.setattr(main, "get_route", found)
    route = asyncio.run(main.build_route_response((19.05, 72.83), (19.07, 72.85)))
    assert {s.factors["traffic"] for s in route.segments} == {30.0}


def test_no_route_instead_of_an_invented_one(monkeypatch, client):
    async def found(*_):
        return live_route(source="demo", provider="demo")
    monkeypatch.setattr(main, "get_route", found)
    answer = client.get("/api/route", params={"start_lat": 19.05, "start_lon": 72.83, "end_lat": 19.07, "end_lon": 72.85})
    assert answer.status_code == 502


def test_safety_settings_cannot_be_changed_from_outside(client):
    assert client.post("/api/config", json={"hazards": 1.0}).status_code == 405
