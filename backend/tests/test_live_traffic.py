"""Live traffic is shown only for a road the provider really answered for."""
import asyncio

import pytest
from fastapi.testclient import TestClient

from app import main
from app.services import live_traffic as lt

ROAD = [[19.00 + i * 0.001, 72.83] for i in range(101)]  # about 11.1 km north
FAR = [[lat, lon + 0.03] for lat, lon in ROAD]


def google(minutes=30, usual="29–52 min", lon=72.83, distance=11132):
    steps = [{"distance": 2783, "gps_coordinates": {"latitude": 19.0 + i * 0.025, "longitude": lon}} for i in range(4)]
    return {"travel_mode": "Driving", "distance": distance, "duration": minutes * 60,
            "typical_duration_range": usual, "trips": [{"details": steps}]}


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    lt._cache.clear()
    main._traffic_limiter._hits.clear()
    for key in ("traffic_api_key", "routing_api_key", "serpapi_api_key"):
        monkeypatch.setattr(lt.settings, key, "")


@pytest.mark.parametrize("text, expected", [
    ("29–52 min", (29, 52)), ("55 min – 1 hr 40 min", (55, 100)), ("1 hr 5 min–2 hr", (65, 120)),
    ("1–2 hr", (60, 120)), ("", None), (None, None), ("30 min", None),
])
def test_usual_range(text, expected):
    assert lt.usual_range(text) == expected


@pytest.mark.parametrize("minutes, level", [(28, "light"), (40, "moderate"), (50, "heavy"), (90, "heavy")])
def test_level_is_measured_against_the_usual_time(minutes, level):
    [reading] = lt.match_google([google(minutes)], [ROAD])
    assert reading.duration_min == minutes and reading.usual_min == [29, 52]
    assert [p.level for p in reading.pieces] == [level]


def test_only_the_same_road_gets_a_reading():
    assert lt.match_google([google(lon=72.86)], [ROAD]) == [None]
    assert lt.match_google([google(distance=14000)], [ROAD]) == [None]
    first, second = lt.match_google([google(20), google(45, lon=72.86)], [FAR, ROAD])
    assert (first.duration_min, second.duration_min) == (45, 20)


def test_no_colour_without_a_usual_range():
    [reading] = lt.match_google([google(usual=None)], [ROAD])
    assert reading.duration_min == 30 and reading.pieces == []


def test_tomtom_sections_become_coloured_stretches():
    points = [{"latitude": a, "longitude": b} for a, b in ROAD]
    reading = lt.parse_tomtom({
        "summary": {"travelTimeInSeconds": 1500}, "legs": [{"points": points}],
        "sections": [{"sectionType": "TRAFFIC", "startPointIndex": 20, "endPointIndex": 40, "magnitudeOfDelay": 3},
                     {"sectionType": "TRAFFIC", "startPointIndex": 40, "endPointIndex": 50, "magnitudeOfDelay": 1},
                     {"sectionType": "TRAFFIC", "startPointIndex": 70, "endPointIndex": 80, "magnitudeOfDelay": 4,
                      "simpleCategory": "ROAD_WORK", "delayInSeconds": 0}],
    })
    assert reading.duration_min == 25
    assert [p.level for p in reading.pieces] == ["light", "heavy", "moderate", "light"]
    assert all(a.geometry[-1] == b.geometry[0] for a, b in zip(reading.pieces, reading.pieces[1:]))


def test_endpoint_without_a_provider_says_so():
    answer = TestClient(main.app).post("/api/route/traffic", json={"routes": [ROAD]})
    assert answer.status_code == 503


def test_lookups_are_shared(monkeypatch):
    monkeypatch.setattr(lt.settings, "serpapi_api_key", "test")
    calls = []

    class Reply:
        def raise_for_status(self): ...
        def json(self): return {"directions": [google()]}

    async def get(self, url, params):
        calls.append(params)
        await asyncio.sleep(0)
        return Reply()
    monkeypatch.setattr(lt.httpx.AsyncClient, "get", get)

    async def both():
        return await asyncio.gather(lt.live_traffic([ROAD]), lt.live_traffic([ROAD, FAR]))
    one, two = asyncio.run(both())
    assert len(calls) == 1 and calls[0]["no_cache"] == "true"
    assert one.source == "google" and one.routes[0].duration_min == 30
    assert two.routes[1] is None


@pytest.mark.parametrize("routes", [[], [[[19, 72]]], [[[99, 72], [19, 72]]], [ROAD] * 4])
def test_bad_routes_are_refused(routes):
    assert TestClient(main.app).post("/api/route/traffic", json={"routes": routes}).status_code == 422


def option(line, minutes):
    return {"geometry": line}, lt.RouteTraffic(duration_min=minutes)


def test_traffic_offers_other_roads_than_safety():
    quick, safe = option(FAR, 20), option(ROAD, 25)
    assert lt.pick([safe, quick], [ROAD]) == [quick]
    # The quickest road is never hidden, even when safety shows it too.
    assert lt.pick([safe, quick], [FAR]) == [quick, safe]
    assert lt.pick([], [ROAD]) == []


def test_follow_adds_places_until_the_road_matches(monkeypatch):
    asked = []

    async def router(points):
        asked.append(points)
        return {"geometry": FAR if len(points) > 2 else ROAD}
    monkeypatch.setattr(lt, "route_through", router)
    places = [(19.0 + i * 0.02, 72.86, 1.0) for i in range(5)]
    found = asyncio.run(lt.follow((19.0, 72.83), (19.1, 72.83), places, 11132))
    assert found["geometry"] is FAR and [len(p) for p in asked] == [2, 3]


def test_follow_gives_up_on_a_road_it_cannot_reach(monkeypatch):
    async def router(_):
        return {"geometry": ROAD}
    monkeypatch.setattr(lt, "route_through", router)
    places = [(19.0 + i * 0.02, 72.86, 1.0) for i in range(5)]
    assert asyncio.run(lt.follow((19.0, 72.83), (19.1, 72.83), places, 11132)) is None


def test_traffic_routes_without_a_provider_says_so():
    answer = TestClient(main.app).post("/api/route/traffic/routes", json={"start": [19, 72.8], "end": [19.1, 72.8]})
    assert answer.status_code == 503


def test_traffic_is_never_drawn_off_the_road():
    detour = ROAD[:41] + [[lat, lon + 0.005] for lat, lon in ROAD[41:51]] + ROAD[51:]
    reading = lt.RouteTraffic(duration_min=20, pieces=[lt.TrafficPiece(level="heavy", distance_km=11, geometry=detour)])
    kept, share = lt.on_road(reading, ROAD)
    assert [p.level for p in kept.pieces] == ["heavy", "heavy"] and 0.7 < share < 0.95
    assert all(lt._off_road_m(*point, ROAD) < 1 for p in kept.pieces for point in p.geometry)
