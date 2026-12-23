"""Dizziness, verified hospital discovery and hospital routing tests.

Every external provider is mocked: no SerpApi, OSRM or Groq calls are made.
"""
from __future__ import annotations

import unittest
import uuid
from unittest.mock import AsyncMock, patch

from app.config import settings
from app.main import fatigue_chat, journeys
from app.models import (
    AssistantSearchResponse,
    FatigueChatRequest,
    JourneyState,
    PlaceResult,
    RouteResponse,
)
from app.providers.serpapi import serpapi_provider
from app.services.intent import (
    classify_intent,
    fatigue_severity,
    is_medical_safety,
    is_place_search,
)
from app.services.medical_safety import search_nearby_hospitals

CURRENT = (19.05, 72.87)
NEAR = (19.06, 72.88)
FAR = (19.20, 72.90)
ORIGINAL_END = [18.5204, 73.8567]


def make_route(start, end, distance_km: float = 4.2) -> RouteResponse:
    return RouteResponse(
        source="demo",
        provider="mock",
        start=list(start),
        end=list(end),
        distance_km=distance_km,
        duration_min=9.0,
        geometry=[[start[0], start[1]], [end[0], end[1]]],
        segments=[],
        overall_score=80,
        overall_risk="SAFE",
        overall_color="green",
        hazards=[],
        computed_at="2026-01-01T00:00:00Z",
    )


class FakeCalculator:
    def __init__(self) -> None:
        self.calls: list[tuple[tuple[float, float], tuple[float, float]]] = []

    async def __call__(self, start, end):
        self.calls.append((tuple(start), tuple(end)))
        return make_route(start, end)


class DizzinessIntentTests(unittest.TestCase):
    def test_dizziness_is_medical_safety_not_place_search_or_fatigue(self):
        for text in [
            "Hey Routiq, I'm feeling dizzy right now.",
            "I'm dizzy and need a hospital.",
            "I feel light-headed",
            "Mujhe chakkar aa raha hai",
        ]:
            with self.subTest(text=text):
                self.assertTrue(is_medical_safety(text))
                self.assertEqual(classify_intent(text), "MEDICAL_SAFETY")
                self.assertNotEqual(classify_intent(text), "FATIGUE_DISCLOSURE")
                self.assertNotEqual(classify_intent(text), "PLACE_SEARCH")

    def test_severe_medical_symptoms_with_dizziness_become_emergency(self):
        for text in [
            "I'm dizzy and having chest pain",
            "I feel dizzy and can't breathe",
            "I'm dizzy and bleeding heavily",
            "I'm having a stroke",
        ]:
            with self.subTest(text=text):
                self.assertEqual(classify_intent(text), "EMERGENCY")

    def test_negated_and_hypothetical_dizziness_is_not_a_disclosure(self):
        for text in [
            "I'm not dizzy",
            "I am not feeling dizzy",
            "What if I felt dizzy?",
            "If I were dizzy, what would you do?",
        ]:
            with self.subTest(text=text):
                self.assertFalse(is_medical_safety(text))
                self.assertEqual(classify_intent(text), "GENERAL_CONVERSATION")

    def test_ordinary_tiredness_keeps_existing_fatigue_flow(self):
        self.assertEqual(
            classify_intent("I'm a little tired. Can you suggest a break?"),
            "FATIGUE_DISCLOSURE",
        )
        self.assertEqual(fatigue_severity("I'm a little tired"), "tired")
        self.assertEqual(
            classify_intent("I'm feeling sleepy. Can you tell me something interesting?"),
            "FATIGUE_DISCLOSURE",
        )


class HospitalSearchTests(unittest.IsolatedAsyncioTestCase):
    async def test_search_uses_gps_filters_non_medical_and_never_invents_fields(self):
        provider_results = [
            {
                "title": "Cafe Coffee Day",
                "address": "Corner",
                "lat": 19.051,
                "lon": 72.871,
                "types": ["cafe"],
                "rating": 4.9,
            },
            {
                "title": "Dental Clinic",
                "address": "Nearby",
                "lat": 19.052,
                "lon": 72.872,
                "types": ["dentist"],
            },
            {
                "title": "Near Hospital",
                "address": "1 Hospital Road",
                "lat": NEAR[0],
                "lon": NEAR[1],
                "types": ["hospital"],
                "rating": 4.4,
            },
            {
                "title": "Far Emergency Hospital",
                "address": "Outer Ring Road",
                "lat": FAR[0],
                "lon": FAR[1],
                "types": ["hospital"],
                "emergency_confirmed": True,
                "rating": 4.8,
            },
        ]
        search = AsyncMock(return_value=provider_results)
        eta = AsyncMock(return_value=[7.5, 20.0])
        with patch.object(settings, "serpapi_api_key", "test-key"), patch.object(
            serpapi_provider, "search", search
        ), patch(
            "app.services.medical_safety.get_osrm_durations_batch", eta
        ):
            results, error = await search_nearby_hospitals(CURRENT, limit=3)

        self.assertIsNone(error)
        self.assertEqual(
            [r.title for r in results], ["Near Hospital", "Far Emergency Hospital"]
        )
        self.assertEqual([r.title for r in results], ["Near Hospital", "Far Emergency Hospital"])
        self.assertNotIn("Cafe Coffee Day", [r.title for r in results])
        self.assertNotIn("Dental Clinic", [r.title for r in results])
        search.assert_awaited_once()
        self.assertEqual(search.await_args.kwargs["lat"], CURRENT[0])
        self.assertEqual(search.await_args.kwargs["lon"], CURRENT[1])
        near = results[0]
        self.assertEqual(near.address, "1 Hospital Road")
        self.assertEqual(near.rating, 4.4)
        self.assertEqual(near.eta_min, 7.5)
        self.assertIsNotNone(near.distance_km)
        self.assertLess(near.distance_km, 2.0)
        self.assertIsNone(near.emergency_confirmed)  # provider did not claim it
        self.assertTrue(results[1].emergency_confirmed)

    async def test_only_non_medical_provider_results_returns_no_hospitals(self):
        search = AsyncMock(
            return_value=[
                {"title": "Cafe Coffee Day", "lat": 19.05, "lon": 72.87, "types": ["cafe"]},
                {"title": "Dental Care", "lat": 19.05, "lon": 72.87, "types": ["dentist"]},
            ]
        )
        with patch.object(settings, "serpapi_api_key", "test-key"), patch.object(
            serpapi_provider, "search", search
        ):
            results, error = await search_nearby_hospitals(CURRENT)
        self.assertEqual(results, [])
        self.assertEqual(error, "no_results")

    async def test_dizziness_discovers_hospitals_without_navigating_and_keeps_original(self):
        session_id = f"dizzy-{uuid.uuid4().hex[:8]}"
        calculator = FakeCalculator()
        original = JourneyState(
            session_id=session_id,
            original_destination="Pune Station",
            original_destination_coordinates=ORIGINAL_END,
        )
        provider_results = [
            {"title": "Cafe Coffee Day", "lat": 19.051, "lon": 72.871, "types": ["cafe"]},
            {
                "title": "Near Hospital",
                "address": "1 Hospital Road",
                "lat": NEAR[0],
                "lon": NEAR[1],
                "types": ["hospital"],
                "rating": 4.4,
            },
            {
                "title": "Far Emergency Hospital",
                "address": "Outer Ring Road",
                "lat": FAR[0],
                "lon": FAR[1],
                "types": ["hospital"],
                "emergency_confirmed": True,
                "rating": 4.8,
            },
        ]
        search = AsyncMock(return_value=provider_results)
        eta = AsyncMock(return_value=[7.5, 20.0])
        try:
            with patch.object(settings, "serpapi_api_key", "test-key"), patch.object(
                serpapi_provider, "search", search
            ), patch(
                "app.services.medical_safety.get_osrm_durations_batch", eta
            ), patch.object(
                journeys, "route_calculator", calculator
            ), patch(
                "app.main.run_assistant_search", AsyncMock()
            ) as place_search:
                res = await fatigue_chat(
                    FatigueChatRequest(
                        intent="driver_initiated",
                        session_id=session_id,
                        driver_text="Hey Routiq, I'm feeling dizzy right now.",
                        language="en-IN",
                        lat=CURRENT[0],
                        lon=CURRENT[1],
                        gps_status="available",
                        journey=original,
                    )
                )
            self.assertEqual(res.intent, "MEDICAL_SAFETY")
            self.assertEqual(res.source, "scripted")
            self.assertEqual(res.action["type"], "medical_safety")
            self.assertEqual(res.action["search"]["query"], "hospitals")
            titles = [r["title"] for r in res.action["search"]["results"]]
            self.assertEqual(titles, ["Near Hospital", "Far Emergency Hospital"])
            self.assertNotIn("Cafe Coffee Day", res.reply)
            lower = res.reply.lower()
            self.assertTrue(
                res.reply.startswith(
                    "Please slow down carefully, pull over somewhere safe and legal, and stop driving. "
                    "I'll help you find medical assistance."
                )
            )
            self.assertIn("when you are safely stopped", lower)
            self.assertIn("i have not started navigation", lower)
            self.assertIn("near hospital", lower)
            self.assertIn("1 hospital road", lower)
            self.assertIn("rated 4.4", lower)
            self.assertIn("7.5 minutes by road", lower)
            self.assertIn("ask a passenger", lower)
            # Discovery alone never calculates or activates a route.
            self.assertEqual(calculator.calls, [])
            self.assertIsNone(res.journey_route)
            self.assertEqual(res.journey_action, "none")
            self.assertEqual(
                res.journey.medical_safety_state, "awaiting_safe_stop_confirmation"
            )
            self.assertFalse(res.journey.safe_stop_confirmed)
            self.assertFalse(res.action["navigation_unlocked"])
            self.assertTrue(res.action["requires_safe_stop_confirmation"])
            self.assertEqual(
                [h.title for h in res.journey.medical_safety_hospitals],
                ["Near Hospital", "Far Emergency Hospital"],
            )
            self.assertIsNone(res.journey.temporary_destination)
            self.assertEqual(res.journey.original_destination, "Pune Station")
            self.assertEqual(res.journey.original_destination_coordinates, ORIGINAL_END)
            place_search.assert_not_awaited()
        finally:
            journeys._states.pop(session_id, None)

    async def test_gps_unavailable_is_honest_and_does_not_invent_hospitals(self):
        search = AsyncMock()
        with patch("app.main.search_nearby_hospitals", search):
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="I'm feeling dizzy",
                    language="en-IN",
                    lat=CURRENT[0],
                    lon=CURRENT[1],
                    gps_status="denied",
                )
            )
        search.assert_not_awaited()
        self.assertEqual(res.intent, "MEDICAL_SAFETY")
        self.assertIn("don't have a valid current gps location", res.reply.lower())
        self.assertIn("112", res.reply)
        self.assertEqual(res.action["search"]["results"], [])
        self.assertEqual(res.action["search"]["error_code"], "location_unavailable")
        self.assertNotIn("City Hospital", res.reply)

    async def test_provider_failure_returns_honest_message_and_no_fake_results(self):
        search = AsyncMock(side_effect=RuntimeError("provider down"))
        with patch("app.main.search_nearby_hospitals", search):
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="I'm dizzy and need a hospital",
                    language="en-IN",
                    lat=CURRENT[0],
                    lon=CURRENT[1],
                    gps_status="available",
                )
            )
        self.assertEqual(res.intent, "MEDICAL_SAFETY")
        self.assertEqual(res.action["search"]["results"], [])
        self.assertEqual(res.action["search"]["error_code"], "provider_error")
        self.assertIn("couldn't check live verified hospital results", res.reply.lower())
        self.assertIn("pull over", res.reply.lower())

    async def test_severe_medical_and_fatigue_priorities_are_preserved(self):
        search = AsyncMock()
        with patch("app.main.search_nearby_hospitals", search), patch(
            "app.main.run_assistant_search", AsyncMock()
        ) as place_search:
            emergency = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="I'm dizzy and having chest pain",
                    language="en-IN",
                    lat=CURRENT[0],
                    lon=CURRENT[1],
                    gps_status="available",
                )
            )
            severe_fatigue = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="I'm very sleepy and can't keep my eyes open",
                    language="en-IN",
                )
            )
        search.assert_not_awaited()
        place_search.assert_not_awaited()
        self.assertEqual(emergency.intent, "EMERGENCY")
        self.assertEqual(emergency.action["type"], "emergency")
        self.assertEqual(severe_fatigue.intent, "FATIGUE_DISCLOSURE")
        self.assertEqual(severe_fatigue.action["severity"], "severe")

    async def test_ordinary_tiredness_still_uses_rest_stop_flow(self):
        search = AsyncMock(
            return_value=AssistantSearchResponse(
                query="rest stop", recommendation="I found a rest stop 2 km ahead."
            )
        )
        with patch("app.main.run_assistant_search", search), patch(
            "app.main.search_nearby_hospitals", AsyncMock()
        ) as hospital_search:
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="I'm a little tired. Can you suggest a break?",
                    language="en-IN",
                    lat=CURRENT[0],
                    lon=CURRENT[1],
                    gps_status="available",
                )
            )
        hospital_search.assert_not_awaited()
        search.assert_awaited_once()
        self.assertEqual(res.intent, "FATIGUE_DISCLOSURE")
        self.assertEqual(res.action["type"], "place_search")
        self.assertEqual(res.action["fatigue_severity"], "tired")
        self.assertIn("rest stop", res.reply.lower())


if __name__ == "__main__":
    unittest.main()
