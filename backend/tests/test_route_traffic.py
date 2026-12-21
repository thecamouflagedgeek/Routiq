"""Mock-based tests for traffic-source classification in route responses.

No provider calls are made: providers are replaced with AsyncMock objects.
"""
from __future__ import annotations

import asyncio
import unittest
from unittest.mock import AsyncMock, patch

from app.config import settings
from app.main import hazards_svc, safety, score_route
from app.providers.routing import _route, get_route, get_route_options, traffic_source_for

START = (19.0760, 72.8777)
END = (19.0178, 72.8478)
GEOMETRY = [[19.076, 72.8777], [19.05, 72.86], [19.0178, 72.8478]]


class TrafficSourceClassificationTests(unittest.TestCase):
    def test_provider_classification(self):
        self.assertEqual(traffic_source_for("tomtom", 71.0), "live")
        self.assertEqual(traffic_source_for("tomtom", None), "none")
        self.assertEqual(traffic_source_for("geoapify"), "approximated")
        self.assertEqual(traffic_source_for("osrm"), "none")
        self.assertEqual(traffic_source_for("demo"), "none")

    def test_route_dict_carries_traffic_source(self):
        live = _route("tomtom", GEOMETRY, 1.2, 4.5, [], traffic=64.0)
        approx = _route("geoapify", GEOMETRY, 1.2, 4.5, [])
        plain = _route("osrm", GEOMETRY, 1.2, 4.5, [])
        self.assertEqual(live["traffic_source"], "live")
        self.assertEqual(approx["traffic_source"], "approximated")
        self.assertEqual(plain["traffic_source"], "none")


class RouteProviderTrafficTests(unittest.TestCase):
    def test_tomtom_live_traffic_is_marked_live(self):
        with patch.object(settings, "geoapify_api_key", ""), patch.object(settings, "routing_api_key", "test"), \
                patch("app.providers.routing.TomTomRoutingProvider.route",
                      new=AsyncMock(return_value=(GEOMETRY, 7.5, 68.0))):
            result = asyncio.run(get_route(START, END))
        self.assertEqual(result["provider"], "tomtom")
        self.assertEqual(result["traffic"], 68.0)
        self.assertEqual(result["traffic_source"], "live")

    def test_geoapify_route_is_marked_approximated(self):
        with patch.object(settings, "geoapify_api_key", "test"), \
                patch("app.providers.geoapify.GeoapifyProvider.navigate",
                      new=AsyncMock(return_value=(GEOMETRY, 1.2, 4.5, []))):
            result = asyncio.run(get_route(START, END))
        self.assertEqual(result["provider"], "geoapify")
        self.assertEqual(result["traffic_source"], "approximated")

    def test_provider_failure_falls_back_to_demo_without_traffic_claim(self):
        with patch.object(settings, "geoapify_api_key", ""), patch.object(settings, "routing_api_key", ""), \
                patch("app.providers.routing.OsrmRoutingProvider.navigate", new=AsyncMock(return_value=[])):
            result = asyncio.run(get_route(START, END))
        self.assertEqual(result["source"], "demo")
        self.assertEqual(result["traffic_source"], "none")

    def test_route_options_without_live_traffic_are_marked_none(self):
        with patch.object(settings, "geoapify_api_key", ""), \
                patch("app.providers.routing.OsrmRoutingProvider.navigate",
                      new=AsyncMock(return_value=[(GEOMETRY, 1.2, 4.5, [])])):
            options = asyncio.run(get_route_options(START, END))
        self.assertEqual(len(options), 1)
        self.assertEqual(options[0]["traffic_source"], "none")

    def test_score_route_exposes_traffic_source_on_response(self):
        found = _route("tomtom", GEOMETRY, 1.2, 4.5, [], traffic=64.0)
        with patch("app.main.get_weather", new=AsyncMock(return_value=None)), \
                patch.object(safety, "score_route_async", new=AsyncMock(return_value=[])), \
                patch.object(hazards_svc, "all_hazards", return_value=[]):
            response = asyncio.run(score_route(found, START, END))
        self.assertIsNotNone(response)
        self.assertEqual(response.traffic_source, "live")


if __name__ == "__main__":
    unittest.main()
