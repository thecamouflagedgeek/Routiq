"""Mandatory dizziness safety gate regression tests.

Every external provider is mocked: no Groq, SerpApi, OSRM or emergency call is
made. These tests prove that hospital discovery never unlocks navigation until
the driver explicitly confirms they are safely stopped, and that severe
symptoms prioritise the simulated emergency hand-off instead.
"""
from __future__ import annotations

import unittest
import uuid
from contextlib import ExitStack
from unittest.mock import AsyncMock, patch

from app.config import settings
from app.main import fatigue_chat, journeys
from app.models import (
    AssistantSearchResponse,
    FatigueChatRequest,
    JourneyState,
    PlaceResult,
    RouteResponse,
    RouteSnapshot,
)
from app.providers.serpapi import serpapi_provider
from app.services.intent import (
    classify_intent,
    is_hospital_navigation_request,
    is_safe_stop_confirmation,
)
from app.services.medical_safety import (
    DIZZINESS_PULL_OVER_INSTRUCTION,
    medical_safety_navigation_unlocked,
    next_medical_safety_state,
)

CURRENT = (19.05, 72.87)
NEAR = (19.06, 72.88)
FAR = (19.20, 72.90)
ORIGINAL_END = [18.5204, 73.8567]

HOSPITALS = [
    PlaceResult(
        title="Near Hospital",
        address="1 Hospital Road",
        lat=NEAR[0],
        lon=NEAR[1],
        types=["hospital"],
        distance_km=1.5,
        rating=4.4,
        emergency_confirmed=None,
        eta_min=7.5,
    ),
    PlaceResult(
        title="Far Emergency Hospital",
        address="Outer Ring Road",
        lat=FAR[0],
        lon=FAR[1],
        types=["hospital"],
        distance_km=17.0,
        rating=4.8,
        emergency_confirmed=True,
        eta_min=20.0,
    ),
]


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


class MedicalSafetyStateMachineTests(unittest.TestCase):
    def test_only_explicit_non_negated_safe_stop_confirms_the_gate(self):
        for text in [
            "I've pulled over.",
            "I'm safely parked.",
            "The car is stopped.",
            "I have parked safely",
            "हमने गाड़ी रोक दी है",
        ]:
            with self.subTest(text=text):
                self.assertTrue(is_safe_stop_confirmation(text))

        for text in [
            "I'm still driving",
            "I haven't pulled over",
            "I'm not safely parked",
            "The car is not stopped",
            "I'm stopped at a red light",
            "stopped in traffic",
            "What if I said I've pulled over?",
            "I'm dizzy",
            "",
        ]:
            with self.subTest(text=text):
                self.assertFalse(is_safe_stop_confirmation(text))

    def test_explicit_state_machine_distinguishes_every_required_stage(self):
        state = "none"
        self.assertEqual(next_medical_safety_state(state, "dizziness"), "dizziness_detected")
        state = next_medical_safety_state(state, "dizziness")
        state = next_medical_safety_state(state, "instructions_issued")
        self.assertEqual(state, "safety_instructions_issued")
        state = next_medical_safety_state(state, "await_confirmation")
        self.assertEqual(state, "awaiting_safe_stop_confirmation")
        # Route readiness cannot skip safe-stop confirmation.
        self.assertEqual(next_medical_safety_state(state, "route_ready"), state)
        state = next_medical_safety_state(state, "safe_stop_confirmed")
        self.assertEqual(state, "safely_stopped")
        state = next_medical_safety_state(state, "hospital_results")
        self.assertEqual(state, "hospital_results_available")
        state = next_medical_safety_state(state, "route_ready")
        self.assertEqual(state, "hospital_route_ready")
        # Emergency always wins from any state.
        self.assertEqual(
            next_medical_safety_state(state, "emergency"), "emergency_required"
        )
        self.assertEqual(
            next_medical_safety_state("none", "emergency"), "emergency_required"
        )

    def test_navigation_unlocked_requires_confirmation_and_ready_preview(self):
        base = JourneyState(session_id="s")
        base.safe_stop_confirmed = True
        base.medical_safety_state = "awaiting_safe_stop_confirmation"
        self.assertFalse(medical_safety_navigation_unlocked(base))

        base.medical_safety_state = "hospital_route_ready"
        base.safe_stop_confirmed = False
        self.assertFalse(medical_safety_navigation_unlocked(base))

        base.safe_stop_confirmed = True
        self.assertTrue(medical_safety_navigation_unlocked(base))

    def test_hospital_navigation_request_detection(self):
        self.assertTrue(is_hospital_navigation_request("Take me to the first hospital"))
        self.assertTrue(is_hospital_navigation_request("Navigate to Near Hospital"))
        self.assertFalse(is_hospital_navigation_request("Find a cafe nearby"))
        self.assertFalse(is_hospital_navigation_request("I've pulled over"))


class SafetyGateChatTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self._ids: list[str] = []

    def tearDown(self) -> None:
        for sid in self._ids:
            journeys._states.pop(sid, None)

    def sid(self) -> str:
        sid = f"gate-{uuid.uuid4().hex[:8]}"
        self._ids.append(sid)
        return sid

    def original_journey(self, sid: str) -> JourneyState:
        route = RouteSnapshot(
            start=list(CURRENT),
            end=ORIGINAL_END,
            geometry=[list(CURRENT), ORIGINAL_END],
            distance_km=148.0,
            duration_min=210.0,
            overall_score=82.0,
            overall_risk="SAFE",
            overall_color="green",
            source="live",
            provider="osrm",
            computed_at="2026-01-01T00:00:00Z",
        )
        return JourneyState(
            session_id=sid,
            original_destination="Pune Station",
            original_destination_coordinates=ORIGINAL_END,
            original_route=route,
            active_route=route,
            journey_status="original",
            stop_status="not_active",
        )

    def patch_env(
        self,
        *,
        search=None,
        calculator=None,
        place_search=None,
        groq_reply=None,
        groq_classify=None,
    ):
        stack = ExitStack()
        search = search or AsyncMock(return_value=(list(HOSPITALS), None))
        calculator = calculator or FakeCalculator()
        place_search = place_search or AsyncMock(
            return_value=AssistantSearchResponse(query="", recommendation="")
        )
        groq_reply = groq_reply or AsyncMock(return_value=None)
        groq_classify = groq_classify or AsyncMock(return_value=None)
        stack.enter_context(patch("app.main.search_nearby_hospitals", search))
        stack.enter_context(patch.object(journeys, "route_calculator", calculator))
        stack.enter_context(patch("app.main.run_assistant_search", place_search))
        stack.enter_context(patch("app.main.groq_service.generate_response", groq_reply))
        stack.enter_context(patch("app.main.groq_service.classify_intent", groq_classify))
        return stack, search, calculator, place_search, groq_reply, groq_classify

    async def chat(
        self,
        sid: str,
        text: str,
        *,
        journey: JourneyState | None = None,
        lat: float | None = CURRENT[0],
        lon: float | None = CURRENT[1],
        gps_status: str = "available",
        context: dict | None = None,
        intent: str = "driver_initiated",
    ):
        return await fatigue_chat(
            FatigueChatRequest(
                intent=intent,
                session_id=sid,
                driver_text=text,
                language="en-IN",
                road_context=context,
                journey=journey,
                lat=lat,
                lon=lon,
                gps_status=gps_status,
            )
        )

    # 1. Dizziness immediately generates pull-over instructions.
    async def test_dizziness_immediately_gives_exact_instruction_and_awaits_confirmation(self):
        sid = self.sid()
        stack, search, calculator, place_search, groq_reply, _ = self.patch_env()
        with stack:
            res = await self.chat(
                sid,
                "Hey Routiq, I'm feeling dizzy right now.",
                journey=self.original_journey(sid),
            )
        self.assertEqual(res.intent, "MEDICAL_SAFETY")
        self.assertEqual(res.source, "scripted")
        self.assertTrue(res.reply.startswith(DIZZINESS_PULL_OVER_INSTRUCTION))
        self.assertIn("When you are safely stopped", res.reply)
        self.assertIn("Near Hospital", res.reply)
        self.assertIn("1 Hospital Road", res.reply)
        self.assertIn("7.5 minutes by road", res.reply)
        self.assertIn("ask a passenger", res.reply.lower())
        self.assertNotIn("cafe", res.reply.lower())
        self.assertNotIn("petrol", res.reply.lower())
        self.assertNotIn("rest stop", res.reply.lower())

        self.assertEqual(res.action["type"], "medical_safety")
        self.assertEqual(res.action["state"], "awaiting_safe_stop_confirmation")
        self.assertFalse(res.action["navigation_unlocked"])
        self.assertTrue(res.action["requires_safe_stop_confirmation"])
        self.assertFalse(res.action["safe_stop_confirmed"])
        self.assertFalse(res.action["route_preview"])
        self.assertEqual(
            [h["title"] for h in res.action["hospitals"]],
            ["Near Hospital", "Far Emergency Hospital"],
        )
        self.assertEqual(res.journey.medical_safety_state, "awaiting_safe_stop_confirmation")
        self.assertFalse(res.journey.safe_stop_confirmed)
        self.assertEqual(res.journey.medical_safety_results_status, "available")
        self.assertEqual(
            [h.title for h in res.journey.medical_safety_hospitals],
            ["Near Hospital", "Far Emergency Hospital"],
        )
        search.assert_awaited_once()
        place_search.assert_not_awaited()
        groq_reply.assert_not_awaited()

    # 2 & 3. Discovery does not activate navigation; navigation is unavailable while awaiting.
    async def test_hospital_discovery_does_not_activate_navigation_while_awaiting(self):
        sid = self.sid()
        stack, search, calculator, place_search, groq_reply, _ = self.patch_env()
        with stack:
            dizzy = await self.chat(
                sid, "I'm feeling dizzy.", journey=self.original_journey(sid)
            )
            self.assertEqual(calculator.calls, [], "discovery must not calculate a route")
            self.assertIsNone(dizzy.journey_route)
            self.assertIsNone(dizzy.journey.temporary_destination)
            self.assertEqual(dizzy.journey_action, "none")
            self.assertEqual(dizzy.journey.active_route.end, ORIGINAL_END)
            self.assertEqual(dizzy.journey.original_route.distance_km, 148.0)

            for attempt in [
                "Take me to the first hospital",
                "Navigate to Near Hospital",
                "Find a cafe nearby",
                "Tell me something interesting",
                "Change destination to Goa",
            ]:
                blocked = await self.chat(sid, attempt)
                with self.subTest(attempt=attempt):
                    self.assertEqual(blocked.intent, "MEDICAL_SAFETY")
                    self.assertIn("confirm you are safely stopped", blocked.reply.lower())
                    self.assertEqual(blocked.action["type"], "medical_safety")
                    self.assertFalse(blocked.action["navigation_unlocked"])
                    self.assertTrue(blocked.action["requires_safe_stop_confirmation"])
                    self.assertIsNone(blocked.journey_route)
                    self.assertEqual(blocked.journey_action, "none")
                    self.assertEqual(
                        blocked.journey.medical_safety_state,
                        "awaiting_safe_stop_confirmation",
                    )
                    self.assertFalse(blocked.journey.safe_stop_confirmed)
                    self.assertIsNone(blocked.journey.temporary_destination)
                    self.assertEqual(blocked.journey.original_destination, "Pune Station")
                    self.assertEqual(blocked.journey.original_destination_coordinates, ORIGINAL_END)
                    self.assertEqual(blocked.journey.active_route.end, ORIGINAL_END)

            self.assertEqual(calculator.calls, [])
            search.assert_awaited_once()
            place_search.assert_not_awaited()
            groq_reply.assert_not_awaited()

            # Service-level defense: even a direct selection is refused.
            state = journeys.get(sid)
            self.assertIsNotNone(state)
            direct = await journeys.select_place(state, HOSPITALS[0], CURRENT)
            self.assertEqual(direct.action, "none")
            self.assertEqual(direct.error_code, "safe_stop_confirmation_required")
            self.assertIsNone(direct.state.temporary_destination)
            self.assertEqual(direct.state.original_destination, "Pune Station")
            self.assertEqual(calculator.calls, [])

    # 4. GPS coordinates and a zero-speed reading alone never confirm safety.
    async def test_gps_coordinates_and_zero_speed_do_not_satisfy_confirmation(self):
        sid = self.sid()
        stack, search, calculator, place_search, _, _ = self.patch_env()
        with stack:
            await self.chat(sid, "I'm feeling dizzy.", journey=self.original_journey(sid))
            stopped_context = {
                "lat": CURRENT[0],
                "lon": CURRENT[1],
                "speed": 0,
                "speed_kmh": 0,
                "gps_status": "available",
            }
            silent = await self.chat(
                sid, "", intent="reply", context=stopped_context
            )
            self.assertEqual(silent.journey.medical_safety_state, "awaiting_safe_stop_confirmation")
            self.assertFalse(silent.journey.safe_stop_confirmed)
            self.assertIsNone(silent.journey.temporary_destination)

            still_driving = await self.chat(
                sid, "I'm still driving", context=stopped_context
            )
            self.assertIn("confirm you are safely stopped", still_driving.reply.lower())
            self.assertEqual(
                still_driving.journey.medical_safety_state,
                "awaiting_safe_stop_confirmation",
            )
            self.assertFalse(still_driving.journey.safe_stop_confirmed)

            red_light = await self.chat(
                sid, "I'm stopped at a red light.", context=stopped_context
            )
            self.assertEqual(
                red_light.journey.medical_safety_state,
                "awaiting_safe_stop_confirmation",
            )
            self.assertFalse(red_light.journey.safe_stop_confirmed)
            self.assertIsNone(red_light.journey.temporary_destination)
            self.assertIsNone(red_light.journey_route)
            self.assertEqual(calculator.calls, [])
            search.assert_awaited_once()

    # 5. Explicit safe-stop confirmation unlocks hospital route presentation.
    async def test_safe_stop_confirmation_unlocks_route_ready_for_selection_only(self):
        for phrase in ["I've pulled over.", "I'm safely parked.", "The car is stopped."]:
            sid = self.sid()
            stack, search, calculator, _, _, _ = self.patch_env()
            with stack:
                await self.chat(
                    sid, "I'm feeling dizzy.", journey=self.original_journey(sid)
                )
                res = await self.chat(sid, phrase)
            with self.subTest(phrase=phrase):
                lower = res.reply.lower()
                self.assertIn("thank you for confirming you are safely stopped", lower)
                self.assertIn("hazard warning lights", lower)
                self.assertIn("near hospital", lower)
                self.assertIn("route from your current location", lower)
                self.assertIn("ask a passenger", lower)
                self.assertEqual(res.action["type"], "medical_safety")
                self.assertTrue(res.action["navigation_unlocked"])
                self.assertFalse(res.action["requires_safe_stop_confirmation"])
                self.assertTrue(res.action["route_preview"])
                self.assertEqual(res.action["state"], "hospital_route_ready")
                self.assertTrue(res.action["safe_stop_confirmed"])

                self.assertEqual(res.journey.medical_safety_state, "hospital_route_ready")
                self.assertTrue(res.journey.safe_stop_confirmed)
                self.assertEqual(res.journey.medical_safety_results_status, "available")
                self.assertEqual(res.journey.original_destination, "Pune Station")
                self.assertEqual(res.journey.original_destination_coordinates, ORIGINAL_END)
                self.assertEqual(res.journey.original_route.distance_km, 148.0)
                self.assertEqual(res.journey.journey_status, "original")
                self.assertEqual(res.journey.stop_status, "not_active")
                # Route is presented as a preview only; not installed automatically.
                self.assertIsNone(res.journey.temporary_destination)
                self.assertEqual(res.journey.active_route.end, ORIGINAL_END)
                self.assertEqual(res.journey_action, "none")
                self.assertIsNotNone(res.journey_route)
                self.assertEqual(res.journey_route.start, list(CURRENT))
                self.assertEqual(res.journey_route.end, list(NEAR))
                self.assertEqual(calculator.calls, [(CURRENT, NEAR)])
                search.assert_awaited_once()

    # 6. After confirmation the driver can choose or change verified hospital route.
    async def test_after_confirmation_driver_selects_verified_hospital_and_original_stays(self):
        sid = self.sid()
        stack, search, calculator, _, _, _ = self.patch_env()
        with stack:
            await self.chat(sid, "I'm feeling dizzy.", journey=self.original_journey(sid))
            await self.chat(sid, "I've pulled over.")
            choice = await self.chat(sid, "Take me to the second hospital.")
            self.assertEqual(choice.intent, "MEDICAL_SAFETY")
            self.assertEqual(choice.journey_action, "select_place")
            self.assertEqual(choice.action["type"], "medical_safety")
            self.assertTrue(choice.action["navigation_started"])
            self.assertEqual(choice.action["selected_hospital"]["title"], "Far Emergency Hospital")
            self.assertEqual(choice.journey.temporary_destination.title, "Far Emergency Hospital")
            self.assertEqual(choice.journey.journey_status, "visiting_stop")
            self.assertEqual(choice.journey.original_destination, "Pune Station")
            self.assertEqual(choice.journey.original_destination_coordinates, ORIGINAL_END)
            self.assertEqual(choice.journey.original_route.distance_km, 148.0)
            self.assertEqual(choice.journey.original_route.end, ORIGINAL_END)
            self.assertEqual(choice.journey_route.start, list(CURRENT))
            self.assertEqual(choice.journey_route.end, list(FAR))
            self.assertIn("kept your original destination", choice.reply)
            self.assertIn("ask a passenger", choice.reply.lower())

            other = await self.chat(sid, "Take me to Near Hospital.")
            self.assertEqual(other.journey_action, "select_place")
            self.assertEqual(other.journey.temporary_destination.title, "Near Hospital")
            self.assertEqual(other.journey.original_destination, "Pune Station")
            self.assertEqual(other.journey.original_route.distance_km, 148.0)
            self.assertEqual(other.journey.original_route.end, ORIGINAL_END)
            self.assertEqual(calculator.calls[-1], (CURRENT, NEAR))
            self.assertEqual(search.await_count, 1)

    # 7. Severe symptoms trigger Emergency Mode before any hospital navigation.
    async def test_severe_symptoms_trigger_emergency_before_hospital_search_or_navigation(self):
        for phrase in [
            "I'm dizzy and having chest pain",
            "I feel dizzy and can't breathe",
            "I'm about to faint",
            "I have severe weakness",
            "I'm having sudden numbness on one side",
        ]:
            sid = self.sid()
            stack, search, calculator, place_search, groq_reply, _ = self.patch_env()
            with stack:
                res = await self.chat(
                    sid, phrase, journey=self.original_journey(sid)
                )
            with self.subTest(phrase=phrase):
                self.assertEqual(classify_intent(phrase), "EMERGENCY")
                self.assertEqual(res.intent, "EMERGENCY")
                self.assertEqual(res.source, "scripted")
                self.assertEqual(res.action["type"], "emergency")
                self.assertTrue(res.action["simulated_call"])
                self.assertEqual(res.action["emergency_number"], "112")
                self.assertFalse(res.action["self_drive_recommended"])
                self.assertIn("stop safely", res.reply.lower())
                self.assertIn("activating emergency assistance", res.reply.lower())
                self.assertNotIn("hospital", res.reply.lower())
                self.assertNotIn("drive to", res.reply.lower())
                search.assert_not_awaited()
                place_search.assert_not_awaited()
                groq_reply.assert_not_awaited()
                self.assertEqual(calculator.calls, [])
                self.assertIsNone(res.journey_route)
                self.assertEqual(res.journey.medical_safety_state, "emergency_required")
                self.assertIsNone(res.journey.temporary_destination)
                self.assertEqual(res.journey.original_destination, "Pune Station")
                self.assertEqual(res.journey.original_destination_coordinates, ORIGINAL_END)
                self.assertEqual(res.journey.original_route.distance_km, 148.0)

    # 8. Emergency assistance never depends on hospital-search success.
    async def test_emergency_assistance_does_not_depend_on_hospital_search(self):
        sid = self.sid()
        failing = AsyncMock(side_effect=RuntimeError("hospital provider down"))
        stack, search, calculator, _, _, _ = self.patch_env(search=failing)
        with stack:
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    session_id=sid,
                    driver_text="I'm having chest pain",
                    language="en-IN",
                    gps_status="denied",
                    journey=self.original_journey(sid),
                )
            )
        self.assertEqual(res.intent, "EMERGENCY")
        self.assertEqual(res.action["type"], "emergency")
        self.assertTrue(res.action["simulated_call"])
        self.assertEqual(res.action["emergency_number"], "112")
        self.assertEqual(res.journey.medical_safety_state, "emergency_required")
        self.assertEqual(res.journey.medical_safety_hospitals, [])
        search.assert_not_awaited()
        self.assertEqual(calculator.calls, [])

        sid2 = self.sid()
        stack, search, calculator, _, _, _ = self.patch_env(search=failing)
        with stack:
            dizzy = await self.chat(
                sid2, "I'm feeling dizzy.", journey=self.original_journey(sid2)
            )
            self.assertEqual(dizzy.journey.medical_safety_state, "awaiting_safe_stop_confirmation")
            self.assertEqual(dizzy.action["search"]["results"], [])
            self.assertEqual(dizzy.action["search"]["error_code"], "provider_error")
            self.assertEqual(failing.await_count, 1)
            emergency = await self.chat(sid2, "I'm dizzy and can't breathe")
            self.assertEqual(emergency.intent, "EMERGENCY")
            self.assertEqual(emergency.action["type"], "emergency")
            self.assertTrue(emergency.action["simulated_call"])
            self.assertEqual(emergency.journey.medical_safety_state, "emergency_required")
            self.assertEqual(failing.await_count, 1)
            self.assertEqual(calculator.calls, [])
            self.assertIsNone(emergency.journey_route)
            self.assertIsNone(emergency.journey.temporary_destination)
            self.assertEqual(emergency.journey.original_destination, "Pune Station")

    # 9. Cafes, petrol pumps and ordinary rest stops are never suggested for dizziness.
    async def test_cafes_petrol_and_rest_stops_are_not_suggested_for_dizziness(self):
        sid = self.sid()
        provider_results = [
            {
                "title": "Cafe Coffee Day",
                "address": "Corner",
                "lat": 19.051,
                "lon": 72.871,
                "types": ["cafe"],
            },
            {
                "title": "Shell Petrol Pump",
                "address": "Main Road",
                "lat": 19.052,
                "lon": 72.872,
                "types": ["gas_station"],
            },
            {
                "title": "Highway Rest Stop",
                "address": "NH48",
                "lat": 19.053,
                "lon": 72.873,
                "types": ["rest_stop"],
            },
            {
                "title": "Near Hospital",
                "address": "1 Hospital Road",
                "lat": NEAR[0],
                "lon": NEAR[1],
                "types": ["hospital"],
                "rating": 4.4,
            },
        ]
        calculator = FakeCalculator()
        serp = AsyncMock(return_value=provider_results)
        eta = AsyncMock(return_value=[7.5])
        place_search = AsyncMock()
        with patch.object(settings, "serpapi_api_key", "test-key"), patch.object(
            serpapi_provider, "search", serp
        ), patch(
            "app.services.medical_safety.get_osrm_durations_batch", eta
        ), patch.object(
            journeys, "route_calculator", calculator
        ), patch(
            "app.main.run_assistant_search", place_search
        ), patch(
            "app.main.groq_service.generate_response", AsyncMock(return_value=None)
        ), patch(
            "app.main.groq_service.classify_intent", AsyncMock(return_value=None)
        ):
            res = await self.chat(
                sid, "I'm feeling dizzy.", journey=self.original_journey(sid)
            )
        self.assertEqual(
            [h.title for h in res.journey.medical_safety_hospitals], ["Near Hospital"]
        )
        self.assertEqual(
            [h["title"] for h in res.action["search"]["results"]], ["Near Hospital"]
        )
        lower = res.reply.lower()
        for unwanted in (
            "cafe",
            "coffee",
            "petrol",
            "fuel",
            "gas station",
            "rest stop",
            "rest area",
        ):
            self.assertNotIn(unwanted, lower)
        self.assertIn("near hospital", lower)
        place_search.assert_not_awaited()
        serp.assert_awaited_once()
        self.assertEqual(calculator.calls, [])

    # 10. Ordinary fatigue, companionship and normal place navigation are unaffected.
    async def test_ordinary_fatigue_companionship_and_place_navigation_unaffected(self):
        sid = self.sid()
        cafe = PlaceResult(
            title="Blue Tokai Coffee",
            address="Bandra",
            lat=19.06,
            lon=72.83,
            types=["cafe"],
            distance_km=0.8,
            rating=4.5,
        )
        search_response = AssistantSearchResponse(
            query="cafes",
            recommendation="I found Blue Tokai Coffee 0.8 km away.",
            results=[cafe],
        )
        place_search = AsyncMock(return_value=search_response)
        stack, search, calculator, place_search, groq_reply, _ = self.patch_env(
            place_search=place_search
        )
        with stack:
            fatigue = await self.chat(
                sid,
                "I'm a little tired. Can you suggest a break?",
                journey=self.original_journey(sid),
            )
            self.assertEqual(fatigue.intent, "FATIGUE_DISCLOSURE")
            self.assertEqual(fatigue.action["type"], "place_search")
            self.assertEqual(fatigue.action["fatigue_severity"], "tired")
            self.assertEqual(fatigue.journey.medical_safety_state, "none")
            self.assertFalse(fatigue.journey.safe_stop_confirmed)
            search.assert_not_awaited()
            place_search.assert_awaited_once()

            place_search.reset_mock()
            companion = await self.chat(sid, "Tell me something interesting.")
            self.assertEqual(companion.intent, "COMPANIONSHIP")
            self.assertTrue(companion.reply)
            self.assertEqual(companion.journey.medical_safety_state, "none")
            search.assert_not_awaited()
            place_search.assert_not_awaited()

            found = await self.chat(sid, "Find cafes nearby.")
            self.assertEqual(found.intent, "PLACE_SEARCH")
            self.assertEqual(found.action["type"], "place_search")
            self.assertEqual(found.journey.search_context[0].title, "Blue Tokai Coffee")

            selected = await self.chat(sid, "first one")
            self.assertEqual(selected.journey_action, "select_place")
            self.assertEqual(selected.journey.temporary_destination.title, "Blue Tokai Coffee")
            self.assertEqual(selected.journey.original_destination, "Pune Station")
            self.assertEqual(selected.journey.original_route.distance_km, 148.0)
            self.assertEqual(calculator.calls[-1], (CURRENT, (19.06, 72.83)))


if __name__ == "__main__":
    unittest.main()
