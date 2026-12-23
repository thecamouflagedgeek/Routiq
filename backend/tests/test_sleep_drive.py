"""Sleep Drive: the phone judges, and stops are looked up, never invented."""
import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from app.main import app
from app.services import safe_stops

LINE = [(19.0, 73.0), (19.0, 73.1)]  # about 10.5 km due east


def place(name, lat, lon, *categories):
    return {"properties": {"name": name, "lat": lat, "lon": lon, "place_id": f"{lat},{lon}", "categories": list(categories)}}


class SleepDriveTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)

    def test_the_phones_judgement_replaces_the_servers(self):
        sid = self.client.post("/api/fatigue/session", json={}).json()["session_id"]
        event = {"session_id": sid, "event_type": "response_received", "latency_ms": 900}
        judged = {"state": "ELEVATED", "fatigue_risk": 0.5, "engagement": 0.5, "confidence": 0.8}
        state = self.client.post("/api/fatigue/event", json={**event, "assessed": judged}).json()
        self.assertEqual((state["state"], state["engagement"]), ("ELEVATED", 0.5))
        bad = self.client.post("/api/fatigue/event", json={**event, "assessed": {**judged, "engagement": 7}})
        self.assertEqual(bad.status_code, 422)

    def lookup(self, handler):
        real = httpx.AsyncClient
        make = lambda **kw: real(transport=httpx.MockTransport(handler), **kw)
        with patch.object(safe_stops.settings, "geoapify_api_key", "test"), patch.object(safe_stops.httpx, "AsyncClient", make):
            return self.client.post("/api/route/stops", json={"geometry": LINE})

    def test_stops_beside_the_route_in_driving_order(self):
        features = [
            place("Far pump", 19.0005, 73.08, "service.vehicle.fuel"),
            place("", 19.0, 73.02, "parking", "parking.cars"),
            place("Off the road", 19.02, 73.05, "service.vehicle.fuel"),
            place("Staff only", 19.0, 73.03, "parking.cars", "access_limited"),
        ]
        stops = self.lookup(lambda request: httpx.Response(200, json={"features": features})).json()
        self.assertEqual([(s["name"], s["kind"]) for s in stops], [("", "parking"), ("Far pump", "fuel")])
        self.assertAlmostEqual(stops[1]["along_m"], 8420, delta=60)

    def test_a_failed_lookup_is_not_reported_as_no_stops(self):
        self.assertEqual(self.lookup(lambda request: httpx.Response(500)).status_code, 503)
        with patch.object(safe_stops.settings, "geoapify_api_key", ""):
            self.assertEqual(self.client.post("/api/route/stops", json={"geometry": LINE}).status_code, 503)


if __name__ == "__main__":
    unittest.main()
