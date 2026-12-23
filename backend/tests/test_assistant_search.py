"""Mock-based tests for the SerpApi assistant search integration.

No real network calls are made here. Live provider verification is done by
scripts/smoke_providers.py (one request per provider).
"""
from __future__ import annotations

import time
import unittest
from unittest.mock import AsyncMock, patch

from app.config import settings
from app.models import PlaceSearchRequest
from app.providers.serpapi import SerpApiError, parse_local_results
from app.services.assistant_search import (
    build_search_query,
    fallback_place_params,
    rank_results,
    run_assistant_search,
)
from app.services.intent import classify_intent, is_place_search, merge_intent


class IntentPriorityTests(unittest.TestCase):
    def test_coffee_example_keeps_fatigue_priority(self):
        text = "I'm tired. Find me a coffee shop on my route that's open now and has a drive-through."
        self.assertEqual(classify_intent(text), "FATIGUE_DISCLOSURE")
        self.assertEqual(merge_intent("PLACE_SEARCH", text), "FATIGUE_DISCLOSURE")
        # ...while still being recognized as a place request.
        self.assertTrue(is_place_search(text))

    def test_plain_place_request_is_place_search(self):
        text = "Find me a coffee shop open now with a drive-through"
        self.assertEqual(classify_intent(text), "PLACE_SEARCH")
        self.assertTrue(is_place_search(text))

    def test_emergency_is_never_overridden_by_place_search(self):
        text = "I crashed. Find me a coffee shop nearby"
        self.assertEqual(classify_intent(text), "EMERGENCY")
        self.assertEqual(merge_intent("PLACE_SEARCH", text), "EMERGENCY")

    def test_normal_navigation_is_not_place_search(self):
        text = "Take me to Bandra West"
        self.assertFalse(is_place_search(text))
        self.assertEqual(classify_intent(text), "GENERAL_CONVERSATION")


class SerpParsingTests(unittest.TestCase):
    def test_parse_local_results_marks_unverified_drive_through(self):
        data = {
            "local_results": [
                {
                    "title": "Blue Tokai Coffee",
                    "address": "Bandra West",
                    "rating": 4.6,
                    "reviews": 210,
                    "gps_coordinates": {"latitude": 19.06, "longitude": 72.83},
                    "hours": "Open ⋅ Closes 11 pm",
                },
                {
                    "title": "Drive Thru Cafe",
                    "address": "Andheri",
                    "rating": 4.1,
                    "service_options": ["Drive-through"],
                    "open_now": True,
                    "gps_coordinates": {"latitude": 19.11, "longitude": 72.87},
                },
            ]
        }
        places = parse_local_results(data)
        self.assertEqual(len(places), 2)
        self.assertIsNone(places[0]["drive_through"])
        self.assertTrue(places[0]["open_now"])
        self.assertTrue(places[1]["drive_through"])
        self.assertTrue(places[1]["open_now"])


class RankingTests(unittest.TestCase):
    def _params(self):
        return {
            "place_type": "coffee shop",
            "open_now": True,
            "drive_through": True,
            "along_route": True,
            "location_hint": "",
        }

    def test_ranking_prefers_open_verified_drive_through_near_route(self):
        places = [
            {"title": "Far Unverified", "lat": 19.20, "lon": 72.90, "rating": 4.8, "open_now": True, "drive_through": None},
            {"title": "Close Verified", "lat": 19.06, "lon": 72.83, "rating": 4.4, "open_now": True, "drive_through": True},
            {"title": "Closed", "lat": 19.06, "lon": 72.83, "rating": 4.9, "open_now": False, "drive_through": True},
        ]
        route = [[19.05, 72.82], [19.07, 72.84]]
        ranked = rank_results(places, params=self._params(), reference=(19.05, 72.82), route_geometry=route)
        self.assertEqual(ranked[0].title, "Close Verified")
        self.assertIsNotNone(ranked[0].route_detour_km)
        far = next(r for r in ranked if r.title == "Far Unverified")
        self.assertIn("Drive-through not verified", far.notes)

    def test_fallback_params_for_coffee_example(self):
        p = fallback_place_params(
            "I'm tired. Find me a coffee shop on my route that's open now and has a drive-through."
        )
        self.assertEqual(p["place_type"], "coffee shop")
        self.assertTrue(p["open_now"])
        self.assertTrue(p["drive_through"])
        self.assertTrue(p["along_route"])

    def test_query_is_single_focused_search(self):
        q = build_search_query(self._params(), "Bandra West")
        self.assertIn("coffee shop", q)
        self.assertIn("Bandra West", q)
        self.assertIn("open now", q)
        self.assertIn("drive through", q)


class AssistantSearchMockTests(unittest.IsolatedAsyncioTestCase):
    async def test_search_uses_one_serp_call_and_reports_unverified(self):
        calls = {"serp": 0}

        async def fake_serp(*args, **kwargs):
            calls["serp"] += 1
            return [
                {
                    "title": "Blue Tokai Coffee",
                    "address": "Bandra West",
                    "lat": 19.06,
                    "lon": 72.83,
                    "rating": 4.6,
                    "review_count": 210,
                    "types": ["Coffee shop"],
                    "open_now": True,
                    "drive_through": None,
                    "phone": "",
                    "website": "",
                    "place_id": "",
                }
            ]

        with patch.object(settings, "serpapi_api_key", "test-key"), \
             patch("app.services.assistant_search.groq_service.extract_place_search", return_value=None), \
             patch("app.services.assistant_search.serpapi_provider.search", side_effect=fake_serp):
            res = await run_assistant_search(
                PlaceSearchRequest(
                    query="I'm tired. Find me a coffee shop on my route that's open now and has a drive-through.",
                    lat=19.05,
                    lon=72.82,
                    route_geometry=[[19.05, 72.82], [19.07, 72.84]],
                )
            )
        self.assertEqual(calls["serp"], 1)
        self.assertEqual(len(res.results), 1)
        self.assertIsNone(res.results[0].drive_through)
        self.assertIn("could not verify drive-through", res.recommendation)
        self.assertIn("not confirmed", " ".join(res.notes).lower())

    async def test_missing_serp_key_returns_clear_error(self):
        with patch.object(settings, "serpapi_api_key", ""), \
             patch("app.services.assistant_search.groq_service.extract_place_search", return_value=None):
            res = await run_assistant_search(PlaceSearchRequest(query="Find me a coffee shop"))
        self.assertIsNotNone(res.error)
        self.assertEqual(res.results, [])

    async def test_provider_level_error_is_not_reported_as_success(self):
        with patch.object(settings, "serpapi_api_key", "test-key"), \
             patch("app.services.assistant_search.groq_service.extract_place_search", return_value=None), \
             patch(
                 "app.services.assistant_search.serpapi_provider.search",
                 side_effect=SerpApiError("Invalid API key"),
             ):
            res = await run_assistant_search(PlaceSearchRequest(query="Find me a coffee shop", lat=19.05, lon=72.82))
        self.assertEqual(res.results, [])
        self.assertIn("Invalid API key", res.error or "")

    async def test_explicit_area_overrides_current_gps(self):
        serp = AsyncMock(return_value=[])
        geo = AsyncMock(return_value={"name": "Bandra West", "lat": 19.06, "lon": 72.83})
        with patch.object(settings, "serpapi_api_key", "test-key"), \
             patch.object(settings, "geoapify_api_key", "geo-key"), \
             patch("app.services.assistant_search.groq_service.extract_place_search", return_value=None), \
             patch("app.services.assistant_search.GeoapifyProvider.geocode", geo), \
             patch("app.services.assistant_search.serpapi_provider.search", serp):
            await run_assistant_search(
                PlaceSearchRequest(
                    query="Find cafes near Bandra West",
                    lat=19.10,
                    lon=72.90,
                    gps_status="available",
                )
            )
        geo.assert_awaited_once_with("Bandra West")
        self.assertEqual(serp.await_args.kwargs["lat"], 19.06)
        self.assertEqual(serp.await_args.kwargs["lon"], 72.83)

    async def test_old_gps_is_searched_around_never_the_route_origin(self):
        serp = AsyncMock(return_value=[])
        with patch.object(settings, "serpapi_api_key", "test-key"), \
             patch("app.services.assistant_search.groq_service.extract_place_search", return_value=None), \
             patch("app.services.assistant_search.serpapi_provider.search", serp):
            result = await run_assistant_search(
                PlaceSearchRequest(
                    query="Suggest cafes nearby",
                    lat=19.10,
                    lon=72.90,
                    gps_status="available",
                    location_timestamp=time.time() * 1000 - 60000,
                    route_start=[19.0, 72.8],
                    route_end=[18.5, 73.8],
                )
            )
        self.assertNotEqual(result.error_code, "location_stale")
        self.assertIn("19.1", str(serp.await_args))
        self.assertNotIn("72.8,", str(serp.await_args))

    async def test_near_destination_uses_destination_not_current_gps(self):
        serp = AsyncMock(return_value=[])
        with patch.object(settings, "serpapi_api_key", "test-key"), \
             patch("app.services.assistant_search.groq_service.extract_place_search", return_value=None), \
             patch("app.services.assistant_search.serpapi_provider.search", serp):
            await run_assistant_search(
                PlaceSearchRequest(
                    query="Find cafes near my destination",
                    lat=19.10,
                    lon=72.90,
                    route_start=[19.0, 72.8],
                    route_end=[18.5, 73.8],
                    destination="Pune",
                    gps_status="available",
                )
            )
        self.assertEqual(serp.await_args.kwargs["lat"], 18.5)
        self.assertEqual(serp.await_args.kwargs["lon"], 73.8)

    async def test_exact_place_keeps_business_name_and_does_not_parse_category(self):
        serp = AsyncMock(return_value=[])
        extract = AsyncMock()
        with patch.object(settings, "serpapi_api_key", "test-key"), \
             patch("app.services.assistant_search.groq_service.extract_place_search", extract), \
             patch("app.services.assistant_search.serpapi_provider.search", serp):
            await run_assistant_search(
                PlaceSearchRequest(
                    query="Third Wave Coffee, Borivali",
                    lat=19.10,
                    lon=72.90,
                    gps_status="available",
                    exact_place=True,
                )
            )
        extract.assert_not_awaited()
        self.assertEqual(serp.await_args.args[0], "Third Wave Coffee, Borivali")
        self.assertEqual(serp.await_args.kwargs["lat"], 19.10)
        self.assertEqual(serp.await_args.kwargs["lon"], 72.90)

    async def test_route_search_without_route_geometry_does_not_search_nearby(self):
        serp = AsyncMock(return_value=[])
        with patch.object(settings, "serpapi_api_key", "test-key"), \
             patch("app.services.assistant_search.groq_service.extract_place_search", return_value=None), \
             patch("app.services.assistant_search.serpapi_provider.search", serp):
            result = await run_assistant_search(
                PlaceSearchRequest(query="Find restaurants on my route", lat=19.1, lon=72.9)
            )
        self.assertEqual(result.error_code, "route_context_unavailable")
        serp.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
