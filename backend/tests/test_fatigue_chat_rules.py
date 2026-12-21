"""Deterministic Sleep Drive conversation-rule tests (no network)."""
from __future__ import annotations

import unittest
import time
from unittest.mock import AsyncMock, patch

from app.main import _destination_reply, _fatigue_reply, fatigue_chat
from app.models import (
    AssistantSearchResponse,
    FatigueChatRequest,
    FatigueChatResponse,
    JourneyState,
    PlaceResult,
)
from app.providers.geocoding import GeocodeResult
from app.services.assist import Turn, recommend
from app.services.assistant_search import place_query_text
from app.services.intent import (
    classify_intent,
    fatigue_severity,
    is_destination_query,
    is_place_search,
)


class FatigueIntentRuleTests(unittest.TestCase):
    def test_mild_and_severe_fatigue_are_distinguished(self):
        self.assertEqual(classify_intent("I'm starting to feel tired"), "FATIGUE_DISCLOSURE")
        self.assertEqual(fatigue_severity("I'm starting to feel tired"), "tired")
        self.assertEqual(fatigue_severity("I feel sleepy and can't concentrate"), "severe")
        self.assertEqual(fatigue_severity("I'm fine, just listening to music"), None)

    def test_emergency_beats_fatigue_and_place(self):
        self.assertEqual(classify_intent("I crashed, I'm tired, find coffee"), "EMERGENCY")

    def test_destination_query_classified(self):
        self.assertTrue(is_destination_query("How far am I from my destination?"))
        self.assertEqual(classify_intent("How far am I from my destination?"), "DESTINATION_QUERY")
        self.assertEqual(classify_intent("What's the ETA?"), "DESTINATION_QUERY")

    def test_break_request_is_fatigue_and_place_signal(self):
        self.assertEqual(classify_intent("I need to take a break"), "FATIGUE_DISCLOSURE")
        self.assertEqual(fatigue_severity("I need to take a break"), "tired")
        self.assertTrue(is_place_search("I need to take a break"))

    def test_plain_place_requests(self):
        self.assertEqual(classify_intent("Find me a coffee shop near me"), "PLACE_SEARCH")
        self.assertEqual(classify_intent("Find a rest stop on my route"), "PLACE_SEARCH")


class PlaceQueryTextTests(unittest.TestCase):
    def test_generic_break_normalizes_to_rest_stop(self):
        self.assertEqual(place_query_text("I need to take a break"), "rest stop")
        self.assertEqual(place_query_text("I'm tired"), "rest stop on my route")

    def test_route_rest_stop_keeps_route_hint(self):
        self.assertEqual(
            place_query_text("Find me a rest stop on my route"),
            "rest stop on my route",
        )

    def test_named_category_keeps_full_original_query(self):
        text = "Find me a coffee shop open now with a drive-through"
        self.assertEqual(place_query_text(text), text)


class DestinationReplyTests(unittest.TestCase):
    def test_uses_remaining_distance_and_time(self):
        req = FatigueChatRequest(
            driver_text="How far am I from my destination?",
            road_context={
                "destination": "Pune",
                "remaining_km": 42.4,
                "remaining_min": 50,
            },
        )
        reply = _destination_reply(req)
        self.assertIn("42.4 km", reply)
        self.assertIn("Pune", reply)
        self.assertIn("50 minutes", reply)

    def test_derives_remaining_from_progress(self):
        req = FatigueChatRequest(
            road_context={
                "destination": "Lonavala",
                "distance_km": 100,
                "duration_min": 60,
                "progress": 0.4,
            }
        )
        reply = _destination_reply(req)
        self.assertIn("60.0 km", reply)
        self.assertIn("36 minutes", reply)

    def test_no_route_context_is_honest(self):
        reply = _destination_reply(FatigueChatRequest())
        self.assertIn("don't have an active route", reply)


class FatigueChatFlowTests(unittest.IsolatedAsyncioTestCase):
    async def test_current_place_identification_uses_fresh_gps_and_discloses_accuracy(self):
        reverse_geocode = AsyncMock(
            return_value=GeocodeResult(
                name="Bandra West",
                latitude=19.05,
                longitude=72.82,
                formattedAddress="Bandra West, Mumbai",
            )
        )
        with patch("app.main.geocode_svc.reverse_geocode", reverse_geocode):
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="What's this place?",
                    lat=19.05,
                    lon=72.82,
                    gps_status="available",
                    location_accuracy_m=28,
                    location_timestamp=time.time() * 1000,
                )
            )
        reverse_geocode.assert_awaited_once_with(19.05, 72.82)
        self.assertIn("near Bandra West, Mumbai", res.reply)
        self.assertIn("28 m accuracy", res.reply)

    async def test_assist_place_turn_uses_shared_chat_and_preserves_context(self):
        place = PlaceResult(
            title="Blue Tokai Coffee",
            lat=19.06,
            lon=72.83,
            address="Bandra West",
        )
        state = JourneyState(session_id="assist-session")
        fatigue_response = FatigueChatResponse(
            reply="I found Blue Tokai Coffee.",
            source="scripted",
            action={"type": "place_search", "search": {"results": [place.model_dump()]}},
            journey=state,
        )
        chat = AsyncMock(return_value=fatigue_response)
        turn = Turn(
            text="Suggest me some nearby cafes.",
            session_id="assist-session",
            gps=(19.05, 72.82),
            gps_status="available",
            location_accuracy_m=25,
            location_timestamp=time.time() * 1000,
            route_start=(19.0, 72.8),
            route_end=(18.5, 73.8),
            route_geometry=[(19.0, 72.8), (18.5, 73.8)],
            destination_name="Pune",
            journey={},
        )
        with patch("app.main.fatigue_chat", chat):
            result = await recommend(turn)
        request = chat.await_args.args[0]
        self.assertEqual(request.lat, 19.05)
        self.assertEqual(request.lon, 72.82)
        self.assertEqual(request.gps_status, "available")
        self.assertEqual(request.location_accuracy_m, 25)
        self.assertEqual(request.route_geometry, [[19.0, 72.8], [18.5, 73.8]])
        self.assertEqual(request.destination, "Pune")
        self.assertEqual(result["places"][0]["name"], "Blue Tokai Coffee")
        self.assertEqual(result["journey"]["session_id"], "assist-session")

    async def test_severe_fatigue_replies_pull_over_and_skips_search(self):
        search = AsyncMock()
        with patch("app.main.run_assistant_search", search):
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="I feel sleepy and can't concentrate",
                    language="en-IN",
                )
            )
        search.assert_not_awaited()
        self.assertEqual(res.intent, "FATIGUE_DISCLOSURE")
        self.assertEqual(res.source, "scripted")
        self.assertIn("pull over", res.reply.lower())
        self.assertEqual(res.action["type"], "fatigue_check")
        self.assertEqual(res.action["severity"], "severe")

    async def test_tired_break_searches_rest_stop_and_appends_recommendation(self):
        search = AsyncMock(
            return_value=AssistantSearchResponse(
                query="rest stop",
                recommendation="I found a rest stop 2 km ahead.",
            )
        )
        with patch("app.main.run_assistant_search", search):
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="I need to take a break",
                    language="en-IN",
                    road_context={"lat": 19.05, "lon": 72.82},
                )
            )
        search.assert_awaited_once()
        sent_req = search.await_args.args[0]
        self.assertEqual(sent_req.query, "rest stop")
        self.assertEqual(sent_req.lat, 19.05)
        self.assertIn("I found a rest stop 2 km ahead.", res.reply)
        self.assertEqual(res.source, "scripted")
        self.assertEqual(res.action["type"], "place_search")
        self.assertEqual(res.action["fatigue_severity"], "tired")

    async def test_tired_with_named_coffee_shop_keeps_original_query(self):
        search = AsyncMock(
            return_value=AssistantSearchResponse(
                query="coffee",
                recommendation="I found Blue Tokai Coffee.",
            )
        )
        with patch("app.main.run_assistant_search", search):
            await fatigue_chat(
                FatigueChatRequest(
                    intent="reply",
                    driver_text="I'm tired. Find me a coffee shop open now near me.",
                    language="en-IN",
                )
            )
        sent_req = search.await_args.args[0]
        self.assertIn("coffee shop", sent_req.query.lower())

    async def test_destination_query_uses_route_context_without_search(self):
        search = AsyncMock()
        with patch("app.main.run_assistant_search", search):
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="How far am I from my destination?",
                    language="en-IN",
                    road_context={
                        "destination": "Pune",
                        "remaining_km": 12.5,
                        "remaining_min": 18,
                    },
                )
            )
        search.assert_not_awaited()
        self.assertEqual(res.intent, "DESTINATION_QUERY")
        self.assertEqual(res.source, "scripted")
        self.assertIn("12.5 km", res.reply)
        self.assertIn("18 minutes", res.reply)

    async def test_plain_place_request_uses_search_result(self):
        search = AsyncMock(
            return_value=AssistantSearchResponse(
                query="coffee shop",
                recommendation="I found Blue Tokai Coffee open now.",
            )
        )
        with patch("app.main.run_assistant_search", search), patch(
            "app.main.groq_service.generate_response",
            AsyncMock(return_value=None),
        ):
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="Find me a coffee shop near me",
                    language="en-IN",
                    road_context={"lat": 19.05, "lon": 72.82},
                )
            )
        search.assert_awaited_once()
        self.assertIn("Blue Tokai Coffee", res.reply)
        self.assertEqual(res.action["type"], "place_search")

    async def test_emergency_never_triggers_search(self):
        search = AsyncMock()
        with patch("app.main.run_assistant_search", search), patch(
            "app.main.groq_service.generate_response",
            AsyncMock(return_value=None),
        ):
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="I crashed, help me, find coffee",
                    language="en-IN",
                )
            )
        search.assert_not_awaited()
        self.assertEqual(res.intent, "EMERGENCY")
        self.assertEqual(res.action["type"], "emergency")

    async def test_scripted_fatigue_reply_is_deterministic(self):
        self.assertIn("stop driving", _fatigue_reply("severe").lower())
        self.assertIn("plan a break", _fatigue_reply("tired").lower())


if __name__ == "__main__":
    unittest.main()
