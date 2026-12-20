"""Turn data must come from the provider and stay aligned with the geometry."""
import asyncio

from app.providers import routing
from app.providers.maneuvers import geoapify_maneuver, join_legs, osrm_maneuver, without_waypoint


def step(maneuver, index, distance=100, duration=10.0):
    return {"maneuver": maneuver, "instruction": maneuver, "name": "", "index": index,
            "distance_m": distance, "duration_s": duration}


def test_maneuver_names():
    assert geoapify_maneuver("SlightLeft") == "slight-left"
    assert geoapify_maneuver("TurnAroundRight") == "uturn-right"
    assert geoapify_maneuver("SomethingNew") == "continue"
    assert osrm_maneuver({"type": "turn", "modifier": "sharp right"}) == "sharp-right"
    assert osrm_maneuver({"type": "roundabout", "modifier": "left"}) == "roundabout"
    assert osrm_maneuver({"type": "continue", "modifier": "uturn"}, "left") == "uturn-right"


def test_stop_keeps_indices_on_the_joined_line():
    first = ([[0, 0], [0, 1], [0, 2]], [step("depart", 0), step("arrive", 2)])
    second = ([[0, 2], [1, 2], [2, 2]], [step("depart", 0), step("left", 1), step("arrive", 2)])
    geometry, steps = join_legs([first, second])
    assert len(geometry) == 5
    assert [(s["maneuver"], s["index"]) for s in steps] == [
        ("depart", 0), ("waypoint", 2), ("depart", 2), ("left", 3), ("arrive", 4)]
    assert geometry[3] == [1, 2]


def test_shaping_point_is_hidden_but_its_time_is_kept():
    steps = [step("depart", 0), step("waypoint", 2, 0, 0), step("depart", 2), step("arrive", 4, 0, 0)]
    out = without_waypoint(steps)
    assert [s["maneuver"] for s in out] == ["depart", "arrive"]
    assert out[0]["distance_m"] == 200 and out[0]["duration_s"] == 20


def test_osrm_steps_line_up_with_geometry():
    route = {"distance": 300, "duration": 60, "legs": [{"steps": [
        {"geometry": {"coordinates": [[0, 0], [1, 0]]}, "distance": 100, "duration": 20, "name": "A", "maneuver": {"type": "depart"}},
        {"geometry": {"coordinates": [[1, 0], [1, 1], [1, 2]]}, "distance": 200, "duration": 40, "name": "B", "maneuver": {"type": "turn", "modifier": "left"}},
        {"geometry": {"coordinates": [[1, 2], [1, 2]]}, "distance": 0, "duration": 0, "name": "B", "maneuver": {"type": "arrive"}},
    ]}]}
    geometry, km, minutes, steps = routing._parse_osrm(route)
    assert geometry == [[0, 0], [0, 1], [1, 1], [2, 1]]
    assert [s["index"] for s in steps] == [0, 1, 3]
    assert (km, minutes) == (0.3, 1.0)


def test_demo_route_has_no_turns(monkeypatch):
    async def nothing(*_args, **_kwargs):
        return []
    monkeypatch.setattr(type(routing.settings), "has_geoapify", False)
    monkeypatch.setattr(type(routing.settings), "has_routing", False)
    monkeypatch.setattr(routing.OsrmRoutingProvider, "navigate", nothing)
    found = asyncio.run(routing.get_route((19.0, 72.8), (19.1, 72.9)))
    assert found["source"] == "demo" and found["steps"] == []


def test_same_road_detection():
    line = [[19.0 + i * 0.001, 72.8] for i in range(30)]
    shifted = [[lat, lon + 0.01] for lat, lon in line]
    assert routing._same_road(line, line[::3])
    assert not routing._same_road(line, shifted)


def test_route_endpoint_passes_the_stop_on(monkeypatch):
    from fastapi.testclient import TestClient
    from app import main

    seen = []

    async def build(start, end, via=None):
        seen.append(via)
        return None

    monkeypatch.setattr(main, "build_route_response", build)
    client = TestClient(main.app)
    ends = {"start_lat": 19.05, "start_lon": 72.83, "end_lat": 19.18, "end_lon": 72.84}
    assert client.get("/api/route", params=ends).status_code == 502
    assert client.get("/api/route", params={**ends, "via_lat": 19.1, "via_lon": 72.82}).status_code == 502
    assert seen == [None, (19.1, 72.82)]
