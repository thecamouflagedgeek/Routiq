"""Natural-language place-search tests (deterministic, no real network)."""
from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from app.config import settings
from app.main import fatigue_chat
from app.models import AssistantSearchResponse, FatigueChatRequest, PlaceResult, PlaceSearchRequest
from app.providers.serpapi import SerpApiError, parse_local_results, serpapi_provider
from app.services.assistant_search import (
    build_recommendation,
    build_search_query,
    fallback_place_params,
    run_assistant_search,
)
from app.services.intent import classify_intent, fatigue_severity, is_place_search


class NaturalLanguagePlaceIntentTests(unittest.TestCase):
    def test_natural_fatigue_disclosures_are_severity_aware(self):
        self.assertEqual(fatigue_severity("I'm feeling a little tired"), "tired")
        self.assertEqual(fatigue_severity("I'm really drowsy"), "significant")
        self.assertEqual(fatigue_severity("I'm exhausted"), "significant")
        self.assertEqual(fatigue_severity("I can't keep my eyes open"), "severe")
        self.assertIsNone(fatigue_severity("Can you just talk to me?"))
    def test_exact_utterance_is_place_search(self):
        text = "Suggest me some nearby cafes."
        self.assertEqual(classify_intent(text), "PLACE_SEARCH")
        self.assertTrue(is_place_search(text))

    def test_natural_place_variants(self):
        variants = [
            "Can you recommend a good cafe around here?",
            "Any good cafes?",
            "Find me restaurants on the way",
            "Any food places nearby?",
            "Where can I get petrol on my route?",
            "Suggest a petrol pump along the route",
            "Find a rest stop near my destination",
            "Is there a rest area on the way?",
            "Any cafes near destination?",
            "I'm hungry, where can I eat?",
            "Cafés near Bandra West open now",
            "Do you have any cafes nearby?",
            "Take me to a restaurant",
        ]
        for text in variants:
            with self.subTest(text=text):
                self.assertEqual(classify_intent(text), "PLACE_SEARCH")
                self.assertTrue(is_place_search(text))

    def test_non_requests_do_not_become_place_search(self):
        for text in ["I love coffee", "I had some good food yesterday", "Take me to Bandra West"]:
            with self.subTest(text=text):
                self.assertFalse(is_place_search(text))
                self.assertNotEqual(classify_intent(text), "PLACE_SEARCH")

    def test_safety_priority_preserved(self):
        self.assertEqual(classify_intent("I crashed. Find me a coffee shop nearby"), "EMERGENCY")
        self.assertEqual(
            classify_intent("I'm tired. Find me a coffee shop on my route"),
            "FATIGUE_DISCLOSURE",
        )
        self.assertTrue(is_place_search("I'm tired. Find me a coffee shop on my route"))


class NaturalLanguageParamExtractionTests(unittest.TestCase):
    def test_exact_utterance_extracts_coffee_shop_and_nearby(self):
        p = fallback_place_params("Suggest me some nearby cafes.")
        self.assertEqual(p["place_type"], "coffee shop")
        self.assertFalse(p["along_route"])
        self.assertFalse(p["near_destination"])
        self.assertTrue(p["nearby"])
        self.assertEqual(p["location_hint"], "")
        self.assertEqual(build_search_query(p), "coffee shop")

    def test_food_and_petrol_variants(self):
        self.assertEqual(fallback_place_params("Find me restaurants on the way")["place_type"], "restaurant")
        self.assertTrue(fallback_place_params("Find me restaurants on the way")["along_route"])
        self.assertEqual(fallback_place_params("Any food places nearby?")["place_type"], "restaurant")
        self.assertEqual(fallback_place_params("Where can I get petrol on my route?")["place_type"], "petrol pump")
        self.assertEqual(fallback_place_params("Suggest a petrol pump along the route")["place_type"], "petrol pump")

    def test_rest_stop_and_near_destination(self):
        p = fallback_place_params("Find a rest stop near my destination")
        self.assertEqual(p["place_type"], "rest stop")
        self.assertTrue(p["near_destination"])
        self.assertFalse(p["along_route"])
        self.assertTrue(fallback_place_params("Is there a rest area on the way?")["along_route"])

    def test_named_area_hint_and_modifiers(self):
        p = fallback_place_params("Cafes near Bandra West open now with a drive-through")
        self.assertEqual(p["place_type"], "coffee shop")
        self.assertEqual(p["location_hint"], "Bandra West")
        self.assertTrue(p["open_now"])
        self.assertTrue(p["drive_through"])

    def test_near_destination_cafes_is_destination_scoped(self):
        p = fallback_place_params("Any cafes near destination?")
        self.assertEqual(p["place_type"], "coffee shop")
        self.assertTrue(p["near_destination"])
        self.assertFalse(p["along_route"])


class SerpApiResponseValidationTests(unittest.IsolatedAsyncioTestCase):
    class _FakeResponse:
        def __init__(self, payload, status=200):
            self._payload = payload
            self.status_code = status

        def json(self):
            if isinstance(self._payload, Exception):
                raise self._payload
            return self._payload

    def _client(self, response):
        class FakeClient:
            def __init__(self, *args, **kwargs):
                self.params = None

            async def __aenter__(self):
                return self

            async def __aexit__(self, *args):
                return False

            async def get(self, url, params=None):
                self.params = params
                return response

        return FakeClient

    async def _search(self, payload):
        response = self._FakeResponse(payload)
        with patch.object(settings, "serpapi_api_key", "test-key"), patch(
            "app.providers.serpapi.httpx.AsyncClient", self._client(response)
        ):
            return await serpapi_provider.search("coffee shop", lat=19.05, lon=72.82)

    async def test_valid_no_results_returns_empty_list(self):
        places = await self._search({"search_metadata": {"status": "Success"}})
        self.assertEqual(places, [])
        places = await self._search({"local_results": []})
        self.assertEqual(places, [])

    async def test_place_results_single_object_is_parsed(self):
        places = await self._search(
            {"place_results": {"title": "Blue Tokai", "gps_coordinates": {"latitude": 19.06, "longitude": 72.83}}}
        )
        self.assertEqual(len(places), 1)
        self.assertEqual(places[0]["title"], "Blue Tokai")

    async def test_incomplete_response_raises_invalid_code(self):
        with self.assertRaises(SerpApiError) as ctx:
            await self._search({"unexpected": "payload"})
        self.assertEqual(ctx.exception.code, "invalid_response")

    async def test_malformed_result_items_raise_invalid_code(self):
        with self.assertRaises(SerpApiError) as ctx:
            await self._search({"local_results": [{"address": "no title"}]})
        self.assertEqual(ctx.exception.code, "invalid_response")

    async def test_invalid_json_raises_invalid_code(self):
        response = self._FakeResponse(ValueError("bad json"))
        with patch.object(settings, "serpapi_api_key", "test-key"), patch(
            "app.providers.serpapi.httpx.AsyncClient", self._client(response)
        ):
            with self.assertRaises(SerpApiError) as ctx:
                await serpapi_provider.search("coffee shop")
        self.assertEqual(ctx.exception.code, "invalid_response")

    async def test_provider_error_payload_raises_provider_code(self):
        with self.assertRaises(SerpApiError) as ctx:
            await self._search({"error": "Invalid API key"})
        self.assertEqual(ctx.exception.code, "provider_error")


class LiveSearchFlowMockTests(unittest.IsolatedAsyncioTestCase):
    def _places(self):
        return [
            {
                "title": "Blue Tokai Coffee",
                "address": "Bandra West, Mumbai",
                "lat": 19.060,
                "lon": 72.830,
                "rating": 4.6,
                "review_count": 210,
                "types": ["Coffee shop"],
                "open_now": True,
                "drive_through": None,
            }
        ]

    async def test_exact_utterance_searches_clean_query_at_gps(self):
        serp = AsyncMock(return_value=self._places())
        geocode = AsyncMock()
        with patch.object(settings, "serpapi_api_key", "test-key"), patch(
            "app.services.assistant_search.groq_service.extract_place_search", return_value=None
        ), patch("app.services.assistant_search.serpapi_provider.search", serp), patch(
            "app.services.assistant_search.GeoapifyProvider.geocode", geocode
        ):
            res = await run_assistant_search(
                PlaceSearchRequest(
                    query="Suggest me some nearby cafes.",
                    language="en-IN",
                    lat=19.0760,
                    lon=72.8777,
                    route_start=[19.0760, 72.8777],
                    route_end=[18.5204, 73.8567],
                    route_geometry=[[19.0760, 72.8777], [19.0500, 72.8500], [18.5204, 73.8567]],
                    gps_status="available",
                )
            )
        serp.assert_awaited_once()
        args, kwargs = serp.call_args
        self.assertEqual(args[0], "coffee shop")
        self.assertEqual(kwargs["lat"], 19.0760)
        self.assertEqual(kwargs["lon"], 72.8777)
        geocode.assert_not_awaited()
        self.assertIsNone(res.error_code)
        self.assertEqual(res.params["place_type"], "coffee shop")
        self.assertEqual(len(res.results), 1)
        # Nearby search is ranked by GPS distance, not route detour.
        self.assertIsNone(res.results[0].route_detour_km)
        self.assertIsNotNone(res.results[0].distance_km)
        rec = res.recommendation
        self.assertIn("Blue Tokai Coffee", rec)
        self.assertIn("4.6 stars", rec)
        self.assertIn("Bandra West, Mumbai", rec)
        self.assertIn("open now", rec)
        self.assertIn("km away", rec)

    async def test_route_search_uses_ahead_geometry_not_literal_on_route_query(self):
        serp = AsyncMock(return_value=self._places())
        with patch.object(settings, "serpapi_api_key", "test-key"), patch(
            "app.services.assistant_search.groq_service.extract_place_search", return_value=None
        ), patch("app.services.assistant_search.serpapi_provider.search", serp):
            res = await run_assistant_search(
                PlaceSearchRequest(
                    query="Suggest cafes on my route",
                    lat=19.0700,
                    lon=72.8700,
                    route_geometry=[[19.0760, 72.8777], [19.0500, 72.8500], [18.5204, 73.8567]],
                    gps_status="available",
                )
            )
        args, kwargs = serp.call_args
        self.assertEqual(args[0], "coffee shop")
        self.assertNotIn("on route", args[0])
        self.assertEqual(kwargs["lat"], 19.0700)
        self.assertEqual(kwargs["lon"], 72.8700)
        self.assertTrue(res.params["along_route"])
        self.assertIsNotNone(res.results[0].route_detour_km)
        self.assertIn("detour from your route", res.recommendation)

    async def test_near_destination_uses_route_end_and_destination_label(self):
        serp = AsyncMock(return_value=self._places())
        geocode = AsyncMock()
        with patch.object(settings, "serpapi_api_key", "test-key"), patch(
            "app.services.assistant_search.groq_service.extract_place_search", return_value=None
        ), patch("app.services.assistant_search.serpapi_provider.search", serp), patch(
            "app.services.assistant_search.GeoapifyProvider.geocode", geocode
        ):
            res = await run_assistant_search(
                PlaceSearchRequest(
                    query="Find a rest stop near my destination",
                    lat=19.0760,
                    lon=72.8777,
                    route_start=[19.0760, 72.8777],
                    route_end=[18.5204, 73.8567],
                    destination="Pune",
                    gps_status="available",
                )
            )
        args, kwargs = serp.call_args
        self.assertIn("rest stop", args[0])
        self.assertIn("near Pune", args[0])
        self.assertAlmostEqual(kwargs["lat"], 18.5204)
        self.assertAlmostEqual(kwargs["lon"], 73.8567)
        geocode.assert_not_awaited()
        self.assertTrue(res.params["near_destination"])

    async def test_named_area_overrides_gps_with_geocoding(self):
        serp = AsyncMock(return_value=self._places())
        geocode = AsyncMock(return_value={"name": "Bandra West", "lat": 19.06, "lon": 72.83})
        with patch.object(settings, "serpapi_api_key", "test-key"), patch(
            "app.services.assistant_search.groq_service.extract_place_search", return_value=None
        ), patch("app.services.assistant_search.serpapi_provider.search", serp), patch(
            "app.services.assistant_search.GeoapifyProvider.geocode", geocode
        ):
            res = await run_assistant_search(
                PlaceSearchRequest(
                    query="Suggest cafes near Bandra West",
                    lat=19.0760,
                    lon=72.8777,
                    gps_status="available",
                )
            )
        geocode.assert_awaited_once_with("Bandra West")
        args, kwargs = serp.call_args
        self.assertIn("near Bandra West", args[0])
        self.assertEqual(kwargs["lat"], 19.06)
        self.assertEqual(kwargs["lon"], 72.83)
        self.assertIsNone(res.error_code)

    async def test_permission_denied_is_distinct_failure_without_serp_call(self):
        serp = AsyncMock()
        with patch.object(settings, "serpapi_api_key", "test-key"), patch(
            "app.services.assistant_search.groq_service.extract_place_search", return_value=None
        ), patch("app.services.assistant_search.serpapi_provider.search", serp):
            res = await run_assistant_search(
                PlaceSearchRequest(query="Suggest me some nearby cafes.", gps_status="denied")
            )
        serp.assert_not_awaited()
        self.assertEqual(res.error_code, "location_permission_denied")
        self.assertIn("permission", res.recommendation.lower())

    async def test_gps_timeout_is_distinct_from_permission_denied(self):
        serp = AsyncMock()
        with patch.object(settings, "serpapi_api_key", "test-key"), patch(
            "app.services.assistant_search.groq_service.extract_place_search", return_value=None
        ), patch("app.services.assistant_search.serpapi_provider.search", serp):
            res = await run_assistant_search(
                PlaceSearchRequest(query="Suggest me some nearby cafes.", gps_status="timeout")
            )
        serp.assert_not_awaited()
        self.assertEqual(res.error_code, "location_unavailable")
        self.assertIn("location", res.recommendation.lower())
        self.assertNotIn("permission", res.recommendation.lower())

    async def test_no_results_is_distinct(self):
        serp = AsyncMock(return_value=[])
        with patch.object(settings, "serpapi_api_key", "test-key"), patch(
            "app.services.assistant_search.groq_service.extract_place_search", return_value=None
        ), patch("app.services.assistant_search.serpapi_provider.search", serp):
            res = await run_assistant_search(
                PlaceSearchRequest(query="Suggest me some nearby cafes.", lat=19.05, lon=72.82)
            )
        self.assertEqual(res.results, [])
        self.assertEqual(res.error_code, "no_results")
        self.assertIn("couldn't find a coffee shop", res.recommendation)

    async def test_invalid_provider_response_is_distinct_from_no_results(self):
        serp = AsyncMock(side_effect=SerpApiError("bad payload", code="invalid_response"))
        with patch.object(settings, "serpapi_api_key", "test-key"), patch(
            "app.services.assistant_search.groq_service.extract_place_search", return_value=None
        ), patch("app.services.assistant_search.serpapi_provider.search", serp):
            res = await run_assistant_search(
                PlaceSearchRequest(query="Suggest me some nearby cafes.", lat=19.05, lon=72.82)
            )
        self.assertEqual(res.error_code, "invalid_response")
        self.assertIn("incomplete response", res.recommendation.lower())
        self.assertEqual(res.results, [])

    async def test_provider_failure_is_distinct(self):
        serp = AsyncMock(side_effect=SerpApiError("HTTP 500", code="provider_error"))
        with patch.object(settings, "serpapi_api_key", "test-key"), patch(
            "app.services.assistant_search.groq_service.extract_place_search", return_value=None
        ), patch("app.services.assistant_search.serpapi_provider.search", serp):
            res = await run_assistant_search(
                PlaceSearchRequest(query="Suggest me some nearby cafes.", lat=19.05, lon=72.82)
            )
        self.assertEqual(res.error_code, "provider_error")
        self.assertIn("couldn't reach live place search", res.recommendation.lower())

    async def test_unsupported_category_does_not_call_serpapi(self):
        serp = AsyncMock()
        with patch.object(settings, "serpapi_api_key", "test-key"), patch(
            "app.services.assistant_search.groq_service.extract_place_search", return_value=None
        ), patch("app.services.assistant_search.serpapi_provider.search", serp):
            res = await run_assistant_search(
                PlaceSearchRequest(query="Suggest me something nearby", lat=19.05, lon=72.82)
            )
        serp.assert_not_awaited()
        self.assertEqual(res.error_code, "unsupported_category")
        self.assertIn("cafes", res.recommendation.lower())


class RecommendationHonestyTests(unittest.TestCase):
    def _result(self, open_now):
        return PlaceResult(
            title="Blue Tokai Coffee",
            address="Bandra West",
            rating=4.6,
            open_now=open_now,
            distance_km=1.2,
        )

    def test_unverified_open_status_is_not_fabricated(self):
        rec = build_recommendation([self._result(None)], {"place_type": "coffee shop"})
        self.assertIn("Blue Tokai Coffee", rec)
        self.assertIn("4.6 stars", rec)
        self.assertIn("1.2 km away", rec)
        self.assertNotIn("open", rec.lower())
        self.assertNotIn("closed", rec.lower())

    def test_unverified_open_status_is_called_out_when_requested(self):
        rec = build_recommendation(
            [self._result(None)], {"place_type": "coffee shop", "open_now": True}
        )
        self.assertIn("could not confirm whether it is open", rec.lower())

    def test_verified_open_and_closed_are_spoken(self):
        self.assertIn("open now", build_recommendation([self._result(True)], {}))
        self.assertIn("closed right now", build_recommendation([self._result(False)], {}))


class FatigueChatPlaceFlowTests(unittest.IsolatedAsyncioTestCase):
    async def test_exact_utterance_end_to_end_through_chat(self):
        captured = {}

        async def fake_serp(query, **kwargs):
            captured["query"] = query
            captured.update(kwargs)
            return [
                {
                    "title": "Blue Tokai Coffee",
                    "address": "Bandra West, Mumbai",
                    "lat": 19.060,
                    "lon": 72.830,
                    "rating": 4.6,
                    "review_count": 210,
                    "types": ["Coffee shop"],
                    "open_now": True,
                    "drive_through": None,
                }
            ]

        generate = AsyncMock(return_value="generic AI failure?")
        with patch.object(settings, "serpapi_api_key", "test-key"), patch(
            "app.services.assistant_search.groq_service.extract_place_search", return_value=None
        ), patch("app.services.assistant_search.serpapi_provider.search", side_effect=fake_serp), patch(
            "app.main.groq_service.generate_response", generate
        ):
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="Suggest me some nearby cafes.",
                    language="en-IN",
                    road_context={
                        "lat": 19.0760,
                        "lon": 72.8777,
                        "gps_status": "available",
                        "route_start": [19.0760, 72.8777],
                        "route_end": [18.5204, 73.8567],
                        "route_geometry": [[19.0760, 72.8777], [18.5204, 73.8567]],
                    },
                )
            )
        self.assertEqual(res.intent, "PLACE_SEARCH")
        self.assertEqual(res.action["type"], "place_search")
        self.assertEqual(captured["query"], "coffee shop")
        self.assertEqual(captured["lat"], 19.0760)
        self.assertEqual(captured["lon"], 72.8777)
        self.assertIn("Blue Tokai Coffee", res.reply)
        self.assertIn("4.6 stars", res.reply)
        self.assertIn("Bandra West, Mumbai", res.reply)
        self.assertIn("open now", res.reply)
        generate.assert_not_awaited()

    async def test_route_specific_chat_passes_route_context(self):
        search = AsyncMock(
            return_value=AssistantSearchResponse(
                query="rest stop",
                recommendation="I found a rest stop 2 km ahead.",
                results=[],
            )
        )
        with patch("app.main.run_assistant_search", search), patch(
            "app.main.groq_service.generate_response", AsyncMock(return_value=None)
        ):
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="Find me a rest stop near my destination",
                    language="en-IN",
                    road_context={
                        "lat": 19.0760,
                        "lon": 72.8777,
                        "route_end": [18.5204, 73.8567],
                        "destination": "Pune",
                        "gps_status": "available",
                    },
                )
            )
        sent = search.await_args.args[0]
        self.assertEqual(sent.route_end, [18.5204, 73.8567])
        self.assertEqual(sent.destination, "Pune")
        self.assertEqual(sent.gps_status, "available")
        self.assertEqual(res.action["type"], "place_search")

    async def test_permission_denied_flows_back_as_specific_spoken_reply(self):
        serp = AsyncMock()
        with patch.object(settings, "serpapi_api_key", "test-key"), patch(
            "app.services.assistant_search.groq_service.extract_place_search", return_value=None
        ), patch("app.services.assistant_search.serpapi_provider.search", serp):
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="Suggest me some nearby cafes.",
                    language="en-IN",
                    road_context={"gps_status": "denied"},
                )
            )
        serp.assert_not_awaited()
        self.assertIn("location permission", res.reply.lower())
        self.assertNotIn("i'm here", res.reply.lower())
        self.assertEqual(res.action["type"], "place_search")
        self.assertEqual(res.action["search"]["error_code"], "location_permission_denied")

    async def test_unexpected_search_exception_is_place_specific_not_generic(self):
        with patch(
            "app.main.run_assistant_search", AsyncMock(side_effect=RuntimeError("boom"))
        ), patch("app.main.groq_service.generate_response", AsyncMock(return_value="generic AI")):
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="Suggest me some nearby cafes.",
                    language="en-IN",
                    road_context={"lat": 19.0760, "lon": 72.8777},
                )
            )
        self.assertIn("live place search", res.reply.lower())
        self.assertNotIn("generic ai", res.reply.lower())
        self.assertEqual(res.action["type"], "place_search")

    async def test_severe_fatigue_skips_place_network_lookup(self):
        search = AsyncMock()
        with patch("app.main.run_assistant_search", search):
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="I can't keep my eyes open. Suggest nearby cafes.",
                    language="en-IN",
                    road_context={"lat": 19.0760, "lon": 72.8777},
                )
            )
        search.assert_not_awaited()
        self.assertEqual(res.intent, "FATIGUE_DISCLOSURE")
        self.assertIn("pull over", res.reply.lower())
        self.assertEqual(res.action["type"], "fatigue_check")


if __name__ == "__main__":
    unittest.main()
