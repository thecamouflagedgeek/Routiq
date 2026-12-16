"""Mock-based tests for temporary stops, journey resumption, and arrival.

No provider calls, no live GPS, no backend server. Routing/geocoding are
injected fakes so every assertion is deterministic.
"""
from __future__ import annotations

import asyncio
import unittest
from unittest.mock import AsyncMock, patch

from app.main import ArrivalRequest, fatigue_chat, journey_arrival, journeys
from app.models import (
    AssistantSearchResponse,
    FatigueChatRequest,
    PlaceResult,
    RouteResponse,
    RouteSnapshot,
)
from app.services.journey import JourneyService
from app.services.intent import classify_intent

START = (19.0760, 72.8777)
PUNE_END = (18.5204, 73.8567)
CURRENT = (19.1000, 72.9000)
NEW_CURRENT = (19.2000, 72.9500)


def make_place(
    title: str,
    lat: float | None,
    lon: float | None,
    *,
    rating: float | None = 4.5,
    open_now: bool | None = True,
) -> PlaceResult:
    return PlaceResult(
        title=title,
        address=f"{title} address",
        lat=lat,
        lon=lon,
        rating=rating,
        open_now=open_now,
    )


BLUE = make_place("Blue Tokai Coffee", 19.060, 72.830, rating=4.6)
CAFE = make_place("Cafe Coffee Day", 19.070, 72.840, rating=4.2)
THIRD = make_place("Third Wave Coffee", 19.080, 72.850, rating=4.8, open_now=False)
PLACES = [BLUE, CAFE, THIRD]


def make_route(start, end, distance_km: float = 12.5) -> RouteResponse:
    geometry = [
        [start[0], start[1]],
        [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2],
        [end[0], end[1]],
    ]
    return RouteResponse(
        source="demo",
        provider="demo",
        start=list(start),
        end=list(end),
        distance_km=distance_km,
        duration_min=25.0,
        geometry=geometry,
        segments=[],
        overall_score=80,
        overall_risk="SAFE",
        overall_color="green",
        hazards=[],
        computed_at="2026-01-01T00:00:00Z",
    )


ORIGINAL_SNAPSHOT = RouteSnapshot.from_response(make_route(START, PUNE_END))


class FakeCalculator:
    def __init__(self, fail: bool = False) -> None:
        self.calls: list[tuple[tuple[float, float], tuple[float, float]]] = []
        self.fail = fail

    async def __call__(self, start, end):
        self.calls.append((tuple(start), tuple(end)))
        if self.fail:
            return None
        return make_route(start, end)


class FakeGeocoder:
    def __init__(self, mapping: dict[str, tuple[float, float]] | None = None) -> None:
        self.mapping = mapping or {}
        self.calls: list[str] = []

    async def __call__(self, query: str):
        self.calls.append(query)
        return self.mapping.get(query)


def make_service(calculator=None, geocoder=None) -> JourneyService:
    return JourneyService(
        route_calculator=calculator or FakeCalculator(),
        geocoder=geocoder,
    )


def seed(service: JourneyService, session: str = "s1", places=None, original_route=None):
    state = service.create(session)
    route = original_route or make_route(START, PUNE_END)
    state = service.capture_original(state, "Pune", route, PUNE_END)
    state = service.apply_search(state, places or PLACES, "coffee shop")
    return state


class TemporaryDestinationPreservationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.calculator = FakeCalculator()
        self.service = make_service(self.calculator)
        self.state = seed(self.service)

    def test_select_by_name_preserves_original_destination_and_route(self) -> None:
        result = asyncio.run(
            self.service.select(self.state, "Take me to Blue Tokai", CURRENT)
        )
        self.assertEqual(result.action, "select_place")
        self.assertIsNotNone(result.state.temporary_destination)
        self.assertEqual(result.state.temporary_destination.title, "Blue Tokai Coffee")
        self.assertEqual(result.state.original_destination, "Pune")
        self.assertEqual(result.state.original_route, ORIGINAL_SNAPSHOT)
        self.assertEqual(result.state.original_destination_coordinates, list(PUNE_END))
        self.assertEqual(result.state.active_route.end, [19.060, 72.830])
        self.assertEqual(result.state.journey_status, "visiting_stop")
        self.assertEqual(result.state.stop_status, "en_route")
        self.assertTrue(result.original_destination_preserved)
        self.assertEqual(
            self.calculator.calls[-1], (CURRENT, (19.060, 72.830))
        )

    def test_select_by_position_preserves_original(self) -> None:
        first = asyncio.run(
            self.service.select(self.state, "Take me to Blue Tokai", CURRENT)
        )
        result = asyncio.run(self.service.select(first.state, "the second one", CURRENT))
        self.assertEqual(result.state.temporary_destination.title, "Cafe Coffee Day")
        self.assertEqual(result.state.original_destination, "Pune")
        self.assertEqual(result.state.original_route, ORIGINAL_SNAPSHOT)
        self.assertEqual(result.state.active_route.end, [19.070, 72.840])

    def test_multiple_temporary_stops_never_overwrite_original(self) -> None:
        first = asyncio.run(
            self.service.select(self.state, "Take me to Blue Tokai", CURRENT)
        )
        second = asyncio.run(
            self.service.select(first.state, "Third Wave Coffee", CURRENT)
        )
        self.assertEqual(second.state.temporary_destination.title, "Third Wave Coffee")
        self.assertEqual(second.state.original_destination, "Pune")
        self.assertEqual(second.state.original_route, ORIGINAL_SNAPSHOT)
        self.assertEqual(second.state.active_route.end, [19.080, 72.850])
        # Only the temporary block changed; the original route is untouched.
        self.assertNotEqual(
            second.state.active_route, second.state.original_route
        )

    def test_ambiguous_selection_changes_nothing(self) -> None:
        ambiguous = [
            make_place("Blue Tokai Coffee", 19.060, 72.830),
            make_place("Blue Tokai Cafe", 19.061, 72.831),
        ]
        state = seed(self.service, "s-ambiguous", ambiguous)
        result = asyncio.run(self.service.select(state, "Blue Tokai", CURRENT))
        self.assertEqual(result.error_code, "ambiguous_selection")
        self.assertIsNone(result.state.temporary_destination)
        self.assertEqual(result.state.original_destination, "Pune")
        self.assertEqual(result.state.active_route.end, [18.5204, 73.8567])

    def test_incomplete_coordinates_do_not_switch(self) -> None:
        incomplete = [
            make_place("Ghost Cafe", None, None),
            BLUE,
        ]
        state = seed(self.service, "s-incomplete", incomplete)
        result = asyncio.run(self.service.select(state, "Ghost Cafe", CURRENT))
        self.assertEqual(result.error_code, "incomplete_coordinates")
        self.assertIsNone(result.state.temporary_destination)
        self.assertEqual(result.state.original_destination, "Pune")

    def test_selection_without_context_does_not_invent_a_place(self) -> None:
        state = self.service.create("s-nocontext")
        state = self.service.capture_original(state, "Pune", None, PUNE_END)
        result = asyncio.run(self.service.select(state, "Take me to Blue Tokai", CURRENT))
        self.assertEqual(result.error_code, "permanent_change_confirmation")
        self.assertEqual(result.state.pending_permanent_change, "Blue Tokai")
        self.assertIsNone(result.state.temporary_destination)
        self.assertEqual(result.state.original_destination, "Pune")

    def test_selection_without_context_and_no_name_asks_for_list(self) -> None:
        state = self.service.create("s-nocontext2")
        state = self.service.capture_original(state, "Pune", None, PUNE_END)
        result = asyncio.run(self.service.select(state, "the second one", CURRENT))
        self.assertEqual(result.error_code, "no_search_context")
        self.assertIsNone(result.state.temporary_destination)
        self.assertEqual(result.state.original_destination, "Pune")

    def test_route_failure_keeps_original_and_previous_stop(self) -> None:
        first = asyncio.run(
            self.service.select(self.state, "Take me to Blue Tokai", CURRENT)
        )
        self.calculator.fail = True
        result = asyncio.run(
            self.service.select(first.state, "Third Wave Coffee", CURRENT)
        )
        self.assertEqual(result.error_code, "route_calculation_failed")
        self.assertEqual(result.state.temporary_destination.title, "Blue Tokai Coffee")
        self.assertEqual(result.state.original_destination, "Pune")
        self.assertEqual(result.state.active_route.end, [19.060, 72.830])

    def test_gps_unavailable_does_not_switch(self) -> None:
        result = asyncio.run(
            self.service.select(self.state, "Take me to Blue Tokai", None)
        )
        self.assertEqual(result.error_code, "gps_unavailable")
        self.assertIsNone(result.state.temporary_destination)
        self.assertEqual(result.state.original_destination, "Pune")
        self.assertEqual(self.calculator.calls, [])


class ResumeTests(unittest.TestCase):
    def setUp(self) -> None:
        self.calculator = FakeCalculator()
        self.service = make_service(self.calculator)
        self.state = seed(self.service)
        selected = asyncio.run(
            self.service.select(self.state, "Take me to Blue Tokai", CURRENT)
        )
        self.visiting = selected.state

    def test_resume_recalculates_original_from_latest_gps(self) -> None:
        result = asyncio.run(self.service.resume(self.visiting, NEW_CURRENT))
        self.assertEqual(result.action, "resume_journey")
        self.assertEqual(
            self.calculator.calls[-1], (NEW_CURRENT, PUNE_END)
        )
        self.assertIsNone(result.state.temporary_destination)
        self.assertIsNone(result.state.temporary_route)
        self.assertEqual(result.state.stop_status, "ended")
        self.assertEqual(result.state.journey_status, "original")
        self.assertEqual(result.state.original_destination, "Pune")
        self.assertEqual(result.state.active_route.start, list(NEW_CURRENT))
        self.assertEqual(result.state.active_route.end, list(PUNE_END))
        # Fresh geometry, not the old original geometry.
        self.assertEqual(
            result.state.active_route.geometry[0], list(NEW_CURRENT)
        )
        self.assertEqual(
            result.state.original_route, result.state.active_route
        )

    def test_resume_without_original_does_not_guess(self) -> None:
        service = make_service(self.calculator)
        state = service.create("s-no-original")
        state = service.apply_search(state, PLACES, "coffee shop")
        selected = asyncio.run(
            service.select(state, "Take me to Blue Tokai", CURRENT)
        )
        self.calculator.calls.clear()
        result = asyncio.run(service.resume(selected.state, NEW_CURRENT))
        self.assertEqual(result.error_code, "original_missing")
        self.assertIn("don't have your original", result.reply.lower())
        self.assertEqual(self.calculator.calls, [])
        # The temporary stop is preserved; nothing is guessed.
        self.assertEqual(
            result.state.temporary_destination.title, "Blue Tokai Coffee"
        )

    def test_resume_with_gps_unavailable_keeps_stop(self) -> None:
        calls_before = len(self.calculator.calls)
        result = asyncio.run(self.service.resume(self.visiting, None))
        self.assertEqual(result.error_code, "gps_unavailable")
        self.assertEqual(len(self.calculator.calls), calls_before)
        self.assertEqual(
            result.state.temporary_destination.title, "Blue Tokai Coffee"
        )
        self.assertEqual(result.state.original_destination, "Pune")

    def test_resume_route_failure_preserves_original_and_stop(self) -> None:
        self.calculator.fail = True
        calls_before = len(self.calculator.calls)
        result = asyncio.run(self.service.resume(self.visiting, NEW_CURRENT))
        self.assertEqual(result.error_code, "route_calculation_failed")
        self.assertEqual(len(self.calculator.calls), calls_before + 1)
        self.assertEqual(
            result.state.temporary_destination.title, "Blue Tokai Coffee"
        )
        self.assertEqual(result.state.original_destination, "Pune")
        self.assertEqual(result.state.active_route.end, [19.060, 72.830])


class ArrivalTests(unittest.TestCase):
    def setUp(self) -> None:
        self.calculator = FakeCalculator()
        self.service = make_service(self.calculator)
        self.state = seed(self.service)
        selected = asyncio.run(
            self.service.select(self.state, "Take me to Blue Tokai", CURRENT)
        )
        self.visiting = selected.state

    def test_arrival_within_threshold_marks_arrived_once(self) -> None:
        arrived, reply = self.service.check_arrival(
            self.visiting, (19.0605, 72.8305)
        )
        self.assertTrue(arrived)
        self.assertIn("We've arrived at Blue Tokai", reply)
        self.assertEqual(self.visiting.stop_status, "arrived")
        # Transition-based: repeated polls must not re-announce.
        arrived_again, reply_again = self.service.check_arrival(
            self.visiting, (19.0605, 72.8305)
        )
        self.assertFalse(arrived_again)
        self.assertEqual(reply_again, "")

    def test_arrival_outside_threshold_does_not_mark_arrived(self) -> None:
        arrived, reply = self.service.check_arrival(
            self.visiting, (19.2000, 72.9000)
        )
        self.assertFalse(arrived)
        self.assertEqual(reply, "")
        self.assertEqual(self.visiting.stop_status, "en_route")

    def test_arrival_then_resume_restores_original(self) -> None:
        arrived, _ = self.service.check_arrival(
            self.visiting, (19.0605, 72.8305)
        )
        self.assertTrue(arrived)
        result = asyncio.run(self.service.resume(self.visiting, NEW_CURRENT))
        self.assertEqual(result.action, "resume_journey")
        self.assertIsNone(result.state.temporary_destination)
        self.assertEqual(result.state.active_route.start, list(NEW_CURRENT))
        self.assertEqual(result.state.active_route.end, list(PUNE_END))
        self.assertEqual(result.state.original_destination, "Pune")


class CancelAndPermanentChangeTests(unittest.TestCase):
    def setUp(self) -> None:
        self.calculator = FakeCalculator()
        self.geocoder = FakeGeocoder({"Mumbai": (19.0750, 72.8295)})
        self.service = make_service(self.calculator, geocoder=self.geocoder)
        self.state = seed(self.service)

    def _visiting(self):
        selected = asyncio.run(
            self.service.select(self.state, "Take me to Blue Tokai", CURRENT)
        )
        return selected.state

    def test_cancel_temp_restores_original_from_current_gps(self) -> None:
        result = asyncio.run(self.service.cancel_temp(self._visiting(), NEW_CURRENT))
        self.assertEqual(result.action, "cancel_temp")
        self.assertIsNone(result.state.temporary_destination)
        self.assertEqual(result.state.stop_status, "ended")
        self.assertEqual(result.state.journey_status, "original")
        self.assertEqual(result.state.original_destination, "Pune")
        self.assertEqual(result.state.active_route.start, list(NEW_CURRENT))
        self.assertEqual(result.state.active_route.end, list(PUNE_END))
        self.assertEqual(self.calculator.calls[-1], (NEW_CURRENT, PUNE_END))

    def test_cancel_without_original_asks_and_keeps_stop(self) -> None:
        service = make_service(self.calculator)
        state = service.create("s-cancel-no-original")
        state = service.apply_search(state, PLACES, "coffee shop")
        selected = asyncio.run(
            service.select(state, "Take me to Blue Tokai", CURRENT)
        )
        result = asyncio.run(service.cancel_temp(selected.state, NEW_CURRENT))
        self.assertEqual(result.error_code, "original_missing")
        self.assertEqual(
            result.state.temporary_destination.title, "Blue Tokai Coffee"
        )

    def test_permanent_change_requires_confirmation_and_replaces_original(self) -> None:
        prepared = self.service.prepare_permanent_change(self.state, "Change my destination to Mumbai")
        self.assertEqual(prepared.action, "change_destination")
        self.assertEqual(prepared.state.original_destination, "Pune")
        self.assertEqual(prepared.state.pending_permanent_change, "Mumbai")
        # Nothing was replaced yet.
        self.assertEqual(prepared.state.active_route.end, [18.5204, 73.8567])

        confirmed = asyncio.run(
            self.service.confirm_permanent_change(prepared.state, NEW_CURRENT)
        )
        self.assertEqual(confirmed.action, "change_destination")
        self.assertEqual(confirmed.state.original_destination, "Mumbai")
        self.assertEqual(
            confirmed.state.original_destination_coordinates, [19.0750, 72.8295]
        )
        self.assertIsNone(confirmed.state.pending_permanent_change)
        self.assertEqual(confirmed.state.active_route.start, list(NEW_CURRENT))
        self.assertEqual(confirmed.state.active_route.end, [19.0750, 72.8295])
        self.assertIsNone(confirmed.state.temporary_destination)

    def test_permanent_change_geocode_failure_keeps_original(self) -> None:
        prepared = self.service.prepare_permanent_change(self.state, "Go to Atlantis")
        result = asyncio.run(
            self.service.confirm_permanent_change(prepared.state, NEW_CURRENT)
        )
        self.assertEqual(result.error_code, "geocode_failed")
        self.assertEqual(result.state.original_destination, "Pune")
        self.assertEqual(result.state.active_route.end, [18.5204, 73.8567])

    def test_unmatched_named_destination_after_search_becomes_pending(self) -> None:
        result = asyncio.run(
            self.service.select(self.state, "Take me to Mumbai", CURRENT)
        )
        self.assertEqual(result.error_code, "permanent_change_confirmation")
        self.assertEqual(result.state.pending_permanent_change, "Mumbai")
        self.assertEqual(result.state.original_destination, "Pune")
        self.assertIsNone(result.state.temporary_destination)


class IntentClassificationTests(unittest.TestCase):
    def test_cancel_stop_is_not_destination_change(self) -> None:
        self.assertEqual(classify_intent("Cancel the cafe stop"), "CANCEL_STOP")
        self.assertEqual(classify_intent("Cancel my stop"), "CANCEL_STOP")
        self.assertEqual(classify_intent("The stop is cancelled"), "CANCEL_STOP")
        self.assertEqual(
            classify_intent("Change my destination to Mumbai"), "DESTINATION_CHANGE"
        )
        self.assertNotEqual(classify_intent("Cancel my journey"), "CANCEL_STOP")


class ChatJourneyIntegrationTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.calculator = FakeCalculator()
        self.original_calc = journeys.route_calculator
        self.original_geocoder = journeys.geocoder
        journeys.route_calculator = self.calculator
        journeys.geocoder = FakeGeocoder({"Mumbai": (19.0750, 72.8295)})
        journeys.clear()
        self.search = AsyncMock(
            return_value=AssistantSearchResponse(
                query="coffee shop",
                recommendation=(
                    "I found three cafes nearby: Blue Tokai Coffee, "
                    "Cafe Coffee Day and Third Wave Coffee. "
                    "Blue Tokai Coffee is approximately 2 km away."
                ),
                results=PLACES,
            )
        )
        self.groq = AsyncMock(return_value=None)
        self.classify = AsyncMock(return_value="GENERAL_CONVERSATION")
        self._patchers = [
            patch("app.main.run_assistant_search", self.search),
            patch("app.main.groq_service.generate_response", self.groq),
            patch("app.main.groq_service.classify_intent", self.classify),
        ]
        for patcher in self._patchers:
            patcher.start()

    def tearDown(self) -> None:
        for patcher in self._patchers:
            patcher.stop()
        journeys.route_calculator = self.original_calc
        journeys.geocoder = self.original_geocoder
        journeys.clear()

    def _request(
        self,
        session: str,
        text: str,
        *,
        current: tuple[float, float] | None = (19.0760, 72.8777),
        gps_status: str = "available",
        with_original_route: bool = False,
    ) -> FatigueChatRequest:
        context: dict = {"gps_status": gps_status}
        if current is not None:
            context["lat"] = current[0]
            context["lon"] = current[1]
        if with_original_route:
            context.update(
                {
                    "route_start": list(START),
                    "route_end": list(PUNE_END),
                    "route_geometry": [list(START), list(PUNE_END)],
                    "distance_km": 120.0,
                    "duration_min": 150.0,
                    "destination": "Pune",
                    "overall_score": 80,
                    "overall_risk": "SAFE",
                    "overall_color": "green",
                }
            )
        return FatigueChatRequest(
            session_id=session,
            intent="driver_initiated",
            driver_text=text,
            language="en-IN",
            road_context=context,
        )

    async def test_search_select_multiple_then_resume(self) -> None:
        first = await fatigue_chat(
            self._request("chat-1", "Suggest me some nearby cafes.", with_original_route=True)
        )
        self.assertEqual(first.intent, "PLACE_SEARCH")
        self.assertIn("Blue Tokai", first.reply)
        self.assertEqual(first.journey.original_destination, "Pune")
        self.assertEqual(len(first.journey.search_context), 3)

        second = await fatigue_chat(
            self._request(
                "chat-1", "Take me to Blue Tokai.", current=(19.1000, 72.9000)
            )
        )
        self.assertEqual(second.journey_action, "select_place")
        self.assertEqual(second.journey.temporary_destination.title, "Blue Tokai Coffee")
        self.assertEqual(second.journey.original_destination, "Pune")
        self.assertEqual(second.journey.active_route.end, [19.060, 72.830])
        self.assertEqual(
            self.calculator.calls[-1], ((19.1000, 72.9000), (19.060, 72.830))
        )

        third = await fatigue_chat(
            self._request(
                "chat-1", "Take me to the second one", current=(19.1000, 72.9000)
            )
        )
        self.assertEqual(third.journey.temporary_destination.title, "Cafe Coffee Day")
        self.assertEqual(third.journey.original_destination, "Pune")
        # Selection must not trigger another live search.
        self.assertEqual(self.search.await_count, 1)

        fourth = await fatigue_chat(
            self._request(
                "chat-1", "Resume my journey", current=(19.2000, 72.9500)
            )
        )
        self.assertEqual(fourth.journey_action, "resume_journey")
        self.assertIsNone(fourth.journey.temporary_destination)
        self.assertEqual(fourth.journey.original_destination, "Pune")
        self.assertEqual(fourth.journey.active_route.start, [19.2000, 72.9500])
        self.assertEqual(fourth.journey.active_route.end, list(PUNE_END))
        self.assertEqual(
            self.calculator.calls[-1], ((19.2000, 72.9500), PUNE_END)
        )

    async def test_lets_go_to_named_place_selects_without_new_search(self) -> None:
        await fatigue_chat(
            self._request("chat-2", "Suggest me some nearby cafes.", with_original_route=True)
        )
        result = await fatigue_chat(
            self._request(
                "chat-2", "Let's go to Blue Tokai.", current=(19.1000, 72.9000)
            )
        )
        self.assertEqual(result.journey_action, "select_place")
        self.assertEqual(result.journey.temporary_destination.title, "Blue Tokai Coffee")
        self.assertEqual(result.journey.original_destination, "Pune")
        self.assertEqual(self.search.await_count, 1)

    async def test_chat_cancel_stop_returns_to_original(self) -> None:
        await fatigue_chat(
            self._request(
                "chat-cancel",
                "Suggest me some nearby cafes.",
                with_original_route=True,
            )
        )
        selected = await fatigue_chat(
            self._request(
                "chat-cancel",
                "Take me to Blue Tokai.",
                current=(19.1000, 72.9000),
            )
        )
        self.assertEqual(selected.journey_action, "select_place")

        result = await fatigue_chat(
            self._request(
                "chat-cancel",
                "Cancel the cafe stop.",
                current=(19.2000, 72.9500),
            )
        )
        self.assertEqual(result.journey_action, "cancel_temp")
        self.assertIsNone(result.journey.temporary_destination)
        self.assertEqual(result.journey.stop_status, "ended")
        self.assertEqual(result.journey.original_destination, "Pune")
        self.assertIsNone(result.journey.pending_permanent_change)
        self.assertEqual(result.journey.active_route.end, list(PUNE_END))
        self.assertEqual(
            self.calculator.calls[-1], ((19.2000, 72.9500), PUNE_END)
        )

    async def test_gps_denied_does_not_switch_destination(self) -> None:
        await fatigue_chat(
            self._request("chat-3", "Suggest me some nearby cafes.", with_original_route=True)
        )
        result = await fatigue_chat(
            self._request(
                "chat-3",
                "Take me to Blue Tokai.",
                current=None,
                gps_status="denied",
            )
        )
        self.assertEqual(result.journey_action, "none")
        self.assertIn("GPS", result.reply)
        self.assertIsNone(result.journey.temporary_destination)
        self.assertEqual(result.journey.original_destination, "Pune")
        self.assertEqual(self.calculator.calls, [])

    async def test_route_failure_does_not_replace_original_or_stop(self) -> None:
        await fatigue_chat(
            self._request("chat-4", "Suggest me some nearby cafes.", with_original_route=True)
        )
        await fatigue_chat(
            self._request(
                "chat-4", "Take me to Blue Tokai.", current=(19.1000, 72.9000)
            )
        )
        self.calculator.fail = True
        result = await fatigue_chat(
            self._request(
                "chat-4", "Take me to the third one", current=(19.1000, 72.9000)
            )
        )
        self.assertEqual(result.journey_action, "none")
        self.assertEqual(result.journey.temporary_destination.title, "Blue Tokai Coffee")
        self.assertEqual(result.journey.original_destination, "Pune")
        self.assertEqual(result.journey.active_route.end, [19.060, 72.830])

    async def test_arrival_endpoint_then_resume(self) -> None:
        await fatigue_chat(
            self._request("chat-5", "Suggest me some nearby cafes.", with_original_route=True)
        )
        await fatigue_chat(
            self._request(
                "chat-5", "Take me to Blue Tokai.", current=(19.1000, 72.9000)
            )
        )
        arrived = await journey_arrival(
            ArrivalRequest(
                session_id="chat-5",
                lat=19.0605,
                lon=72.8305,
                gps_status="available",
            )
        )
        self.assertTrue(arrived.arrived)
        self.assertIn("We've arrived", arrived.reply)
        self.assertEqual(arrived.state.stop_status, "arrived")

        again = await journey_arrival(
            ArrivalRequest(
                session_id="chat-5",
                lat=19.0605,
                lon=72.8305,
                gps_status="available",
            )
        )
        self.assertFalse(again.arrived)
        self.assertIn("already at", again.reply.lower())

        resumed = await fatigue_chat(
            self._request(
                "chat-5", "Resume my journey", current=(19.2000, 72.9500)
            )
        )
        self.assertEqual(resumed.journey_action, "resume_journey")
        self.assertIsNone(resumed.journey.temporary_destination)
        self.assertEqual(resumed.journey.active_route.start, [19.2000, 72.9500])
        self.assertEqual(resumed.journey.active_route.end, list(PUNE_END))

    async def test_resume_without_original_asks_and_keeps_stop(self) -> None:
        # No original route in context -> backend must not invent one.
        await fatigue_chat(
            self._request("chat-6", "Suggest me some nearby cafes.", with_original_route=False)
        )
        selected = await fatigue_chat(
            self._request(
                "chat-6", "Take me to Blue Tokai.", current=(19.1000, 72.9000)
            )
        )
        self.assertEqual(selected.journey_action, "select_place")
        self.assertIsNone(selected.journey.original_destination)
        resumed = await fatigue_chat(
            self._request(
                "chat-6", "Resume my journey", current=(19.2000, 72.9500)
            )
        )
        self.assertEqual(resumed.journey_action, "none")
        self.assertIn("don't have your original", resumed.reply.lower())
        self.assertEqual(
            resumed.journey.temporary_destination.title, "Blue Tokai Coffee"
        )

    async def test_permanent_change_confirmation_replaces_original(self) -> None:
        await fatigue_chat(
            self._request("chat-7", "Suggest me some nearby cafes.", with_original_route=True)
        )
        prepared = await fatigue_chat(
            self._request(
                "chat-7", "Take me to Mumbai.", current=(19.1000, 72.9000)
            )
        )
        self.assertEqual(prepared.journey_action, "change_destination")
        self.assertEqual(prepared.journey.original_destination, "Pune")
        self.assertEqual(prepared.journey.pending_permanent_change, "Mumbai")

        confirmed = await fatigue_chat(
            self._request("chat-7", "yes", current=(19.2000, 72.9500))
        )
        self.assertEqual(confirmed.journey.original_destination, "Mumbai")
        self.assertIsNone(confirmed.journey.pending_permanent_change)
        self.assertEqual(confirmed.journey.active_route.end, [19.0750, 72.8295])
        self.assertEqual(confirmed.journey.active_route.start, [19.2000, 72.9500])


if __name__ == "__main__":
    unittest.main()