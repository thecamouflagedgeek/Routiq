"""Mocked tests for conversation context, place selection, and named destinations."""

from __future__ import annotations

import os
import sys
import unittest
from unittest.mock import AsyncMock, patch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app.main import fatigue_chat, journeys  # noqa: E402
from app.models import (  # noqa: E402
    AssistantSearchResponse,
    FatigueChatRequest,
    PlaceResult,
    RouteResponse,
)


def _route(start: tuple[float, float], end: tuple[float, float], distance_km: float = 2.4) -> RouteResponse:
    return RouteResponse(
        start=list(start),
        end=list(end),
        geometry=[list(start), list(end)],
        distance_km=distance_km,
        duration_min=round(distance_km * 2.5, 1),
        overall_score=0.22,
        overall_risk="LOW",
        overall_color="#22c55e",
        segments=[],
        source="demo",
        provider="mock",
    )


def _place(title: str, lat: float, lon: float) -> PlaceResult:
    return PlaceResult(
        title=title,
        address=title,
        category="Cafe",
        rating=4.5,
        lat=lat,
        lon=lon,
        open_state="Open now",
        source="mock_serpapi",
    )


class VoiceOverhaulBackendTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self._orig_calc = journeys.route_calculator
        journeys.route_calculator = AsyncMock(
            side_effect=lambda start, end: _route(start, end, 2.8)
        )
        self._patches = [
            patch("app.main.groq_service.classify_intent", AsyncMock(return_value="GENERAL_CONVERSATION")),
            patch("app.main.groq_service.generate_response", AsyncMock(return_value="All good here.")),
        ]
        for p in self._patches:
            p.start()

    def tearDown(self) -> None:
        for p in reversed(self._patches):
            p.stop()
        journeys.route_calculator = self._orig_calc

    def _req(self, session_id: str, text: str, current=(19.1, 72.9)) -> FatigueChatRequest:
        return FatigueChatRequest(
            intent="driver_initiated",
            session_id=session_id,
            driver_text=text,
            language="en-IN",
            lat=current[0],
            lon=current[1],
            destination="Pune",
            route_start=[19.0, 72.8],
            route_end=[18.5204, 73.8567],
            route_geometry=[[19.0, 72.8], [18.5204, 73.8567]],
            gps_status="available",
            road_context={
                "lat": current[0],
                "lon": current[1],
                "gps_status": "available",
                "destination": "Pune",
                "route_start": [19.0, 72.8],
                "route_end": [18.5204, 73.8567],
                "route_geometry": [[19.0, 72.8], [18.5204, 73.8567]],
                "distance_km": 120.0,
                "duration_min": 150.0,
            },
        )

    async def test_option_number_one_and_second_one_resolve_and_preserve_original(self) -> None:
        search_res = AssistantSearchResponse(
            query="cafes",
            recommendation="1. Blue Tokai. 2. Third Wave Coffee.",
            results=[
                _place("Blue Tokai Coffee", 19.11, 72.91),
                _place("Third Wave Coffee, Bandra", 19.06, 72.83),
            ],
            source="mock",
        )
        with patch("app.main.run_assistant_search", AsyncMock(return_value=search_res)):
            r1 = await fatigue_chat(self._req("vo-1", "Suggest me some nearby cafes."))
            self.assertEqual(r1.journey.expected_response, "place_selection")

            r2 = await fatigue_chat(self._req("vo-1", "Option number one"))
            self.assertEqual(r2.journey_action, "select_place")
            self.assertEqual(r2.journey.temporary_destination.title, "Blue Tokai Coffee")
            self.assertEqual(r2.journey.original_destination, "Pune")

            r3 = await fatigue_chat(self._req("vo-1", "the second one"))
            self.assertEqual(r3.journey_action, "select_place")
            self.assertEqual(r3.journey.temporary_destination.title, "Third Wave Coffee, Bandra")
            self.assertEqual(r3.journey.original_destination, "Pune")

    async def test_bare_business_name_selects_from_recent_search(self) -> None:
        search_res = AssistantSearchResponse(
            query="cafes",
            recommendation="Blue Tokai Coffee is nearby.",
            results=[_place("Blue Tokai Coffee", 19.11, 72.91)],
            source="mock",
        )
        search = AsyncMock(return_value=search_res)
        with patch("app.main.run_assistant_search", search):
            await fatigue_chat(self._req("vo-bare-name", "Suggest me some nearby cafes."))
            selected = await fatigue_chat(
                self._req("vo-bare-name", "Blue Tokai Coffee")
            )
        self.assertEqual(search.await_count, 1)
        self.assertEqual(selected.journey_action, "select_place")
        self.assertEqual(selected.journey.temporary_destination.title, "Blue Tokai Coffee")
        self.assertEqual(selected.journey.original_destination, "Pune")

    async def test_named_place_with_no_active_search_verifies_and_installs_temp_stop(self) -> None:
        borivali = _place("Third Wave Coffee, Borivali West", 19.23, 72.85)
        search_res = AssistantSearchResponse(
            query="Third Wave Coffee Borivali",
            recommendation="1. Third Wave Coffee, Borivali West.",
            results=[borivali],
            source="mock",
        )
        mock_search = AsyncMock(return_value=search_res)
        with patch("app.main.run_assistant_search", mock_search):
            res = await fatigue_chat(self._req("vo-2", "Can I go to Third Wave Coffee Borivali?"))
            self.assertEqual(mock_search.await_count, 1)
            self.assertEqual(res.journey_action, "select_place")
            self.assertEqual(res.journey.temporary_destination.title, "Third Wave Coffee, Borivali West")
            self.assertEqual(res.journey.original_destination, "Pune")
            self.assertEqual(res.journey.journey_status, "visiting_stop")

    async def test_take_me_to_named_place_disambiguates_stop_vs_permanent(self) -> None:
        borivali = _place("Third Wave Coffee, Borivali West", 19.23, 72.85)
        search_res = AssistantSearchResponse(
            query="Third Wave Coffee in Borivali",
            recommendation="1. Third Wave Coffee, Borivali West.",
            results=[borivali],
            source="mock",
        )
        with patch("app.main.run_assistant_search", AsyncMock(return_value=search_res)):
            ask = await fatigue_chat(self._req("vo-3", "Take me to Third Wave Coffee in Borivali"))
            self.assertEqual(ask.journey.expected_response, "destination_confirmation")
            self.assertIsNotNone(ask.journey.pending_stop_candidate)
            self.assertEqual(ask.journey.original_destination, "Pune")

            confirmed = await fatigue_chat(self._req("vo-3", "temporary stop"))
            self.assertEqual(confirmed.journey_action, "select_place")
            self.assertEqual(confirmed.journey.temporary_destination.title, "Third Wave Coffee, Borivali West")
            self.assertEqual(confirmed.journey.original_destination, "Pune")

    async def test_unknown_and_ambiguous_named_places(self) -> None:
        empty_res = AssistantSearchResponse(query="Nope Cafe", recommendation="", results=[], source="mock")
        with patch("app.main.run_assistant_search", AsyncMock(return_value=empty_res)):
            not_found = await fatigue_chat(self._req("vo-4", "Can I go to Nonexistent Cafe Mars?"))
            self.assertIn("couldn't find", not_found.reply.lower())
            self.assertIsNone(not_found.journey.temporary_destination)
            self.assertEqual(not_found.journey.original_destination, "Pune")

        ambig_res = AssistantSearchResponse(
            query="Third Wave Coffee",
            recommendation="1. Third Wave Coffee, Borivali West. 2. Third Wave Coffee, Borivali East.",
            results=[
                _place("Third Wave Coffee, Borivali West", 19.23, 72.85),
                _place("Third Wave Coffee, Borivali East", 19.24, 72.86),
            ],
            source="mock",
        )
        with patch("app.main.run_assistant_search", AsyncMock(return_value=ambig_res)):
            ambig = await fatigue_chat(self._req("vo-5", "Can I go to Third Wave Coffee?"))
            self.assertEqual(ambig.journey.expected_response, "place_selection")
            self.assertIsNone(ambig.journey.temporary_destination)
            self.assertIn("which", ambig.reply.lower())


if __name__ == "__main__":
    unittest.main()
