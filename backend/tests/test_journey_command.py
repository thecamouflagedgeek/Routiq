"""Spoken journey requests and company for a driver who still has to stop.

Everything is mocked; no external calls are made.
"""
from __future__ import annotations

import json
import time
import unittest
from unittest.mock import AsyncMock, patch

from app.main import fatigue_chat
from app.models import FatigueChatRequest, JourneyState, PlaceResult
from app.services.assist import Turn, recommend
from app.services.companion import supportive_opening, supportive_reply
from app.services.intent import classify_intent, is_place_search, merge_intent
from app.services.place_selection import resolve_place_selection


class JourneyIntentTests(unittest.TestCase):
    def test_the_three_journey_intents_are_distinct(self):
        cases = {
            "START_NAVIGATION": ["Begin my journey from my location to Bandra West", "Start navigation to Bandra West", "Let's begin the journey", "Start my trip"],
            "ROUTE_PREVIEW": ["Show me a preview of the route", "Can I see the route before starting?", "What does the route look like?", "Show me the available routes"],
            "DEMO_DRIVE": ["Demo drive to Bandra West", "Start a demo drive", "Let me see how the navigation works", "Show me a simulated drive"],
        }
        for intent, texts in cases.items():
            for text in texts:
                with self.subTest(text=text):
                    self.assertEqual(classify_intent(text), intent)

    def test_neighbouring_intents_keep_their_meaning(self):
        for text, intent in {
            "Find a safer route": "ROUTE_REQUEST",
            "Change destination to Goa": "DESTINATION_CHANGE",
            "Let's continue the journey": "RESUME_JOURNEY",
            "Take me to the second one": "PLACE_SELECTION",
            "Find a cafe nearby": "PLACE_SEARCH",
            "How far is the nearest safe place to stop?": "PLACE_SEARCH",
            "How far is the nearest suitable stopping point?": "PLACE_SEARCH",
            "Keep talking while I find somewhere to stop": "COMPANIONSHIP",
            "Start my trip, I'm feeling sleepy": "FATIGUE_DISCLOSURE",
            "I'm dizzy, start navigation": "MEDICAL_SAFETY",
        }.items():
            with self.subTest(text=text):
                self.assertEqual(classify_intent(text), intent)
        self.assertTrue(is_place_search("How far is the nearest safe place to stop?"))
        self.assertEqual(merge_intent("DEMO_DRIVE", "pretend we are going there"), "DEMO_DRIVE")


class ChatTests(unittest.IsolatedAsyncioTestCase):
    async def ask(self, text, history=(), model_intent=None):
        groq = AsyncMock(return_value="From the model.")
        with patch("app.main.groq_service.generate_response", groq), patch(
            "app.main.groq_service.classify_intent", AsyncMock(return_value=model_intent)
        ), patch("app.main.run_assistant_search", AsyncMock()) as search:
            res = await fatigue_chat(FatigueChatRequest(
                intent="driver_initiated", driver_text=text, language="en-IN",
                messages=[{"role": "user", "content": h} for h in history]))
        return res, groq, search

    async def test_a_journey_request_is_handed_back_to_the_app_not_started_here(self):
        res, groq, search = await self.ask("Demo drive to Bandra West")
        self.assertEqual(res.action, {"type": "journey_command", "command": "DEMO_DRIVE", "say": "Demo drive to Bandra West"})
        self.assertNotIn("starting", res.reply.lower())
        self.assertIsNone(res.journey_route)
        groq.assert_not_awaited()
        search.assert_not_awaited()
        res, _, _ = await self.ask("pretend we are going there", model_intent="DEMO_DRIVE")
        self.assertEqual(res.action["say"], "start a demo drive")

    async def test_a_sleepy_driver_gets_company_and_the_advice_to_stop(self):
        res, groq, _ = await self.ask("Can you share a fun fact?", history=["I'm feeling sleepy"])
        self.assertTrue(res.reply.startswith("Of course."))
        self.assertIn("pull over safely and rest", res.reply.lower())
        self.assertNotIn("?", res.reply)
        groq.assert_not_awaited()

    def test_fighting_sleep_gets_no_facts(self):
        severe = [{"role": "user", "content": "I can't stay awake"}]
        self.assertEqual(supportive_opening("Tell me a fun fact", severe, "en-IN"), "I'm here with you.")
        self.assertIn("understandable", supportive_opening("I'm getting a little nervous", [], "en-IN"))
        self.assertIn("सुरक्षित", supportive_reply("मुझसे बात करो", [], "hi-IN"))


class PickAndLocationTests(unittest.IsolatedAsyncioTestCase):
    PLACES = [
        {"title": "Third Wave Coffee", "lat": 19.11, "lon": 72.85},
        {"title": "Blue Tokai", "lat": 19.12, "lon": 72.86},
        {"title": "Subko", "lat": 19.13, "lon": 72.87},
    ]

    def test_letters_pick_from_the_list(self):
        for text, title in {
            "Option A": "Third Wave Coffee", "option b please": "Blue Tokai", "I'll take option see": "Subko",
            "B": "Blue Tokai", "Start navigation to option A": "Third Wave Coffee", "option 2": "Blue Tokai",
        }.items():
            with self.subTest(text=text):
                out = resolve_place_selection(text, {"results": self.PLACES})
                self.assertEqual((out.status, (out.place or {}).get("title")), ("selected", title))
        self.assertEqual(resolve_place_selection("option E", {"results": self.PLACES}).status, "not_found")
        self.assertEqual(classify_intent("option A"), "PLACE_SELECTION")
        self.assertNotEqual(classify_intent("is there an option a bit closer"), "PLACE_SELECTION")

    def test_a_full_list_of_places_can_be_sent_back_with_the_pick(self):
        places = [{"name": f"Cafe {n}", "lat": 19.1, "lon": 72.8} for n in range(10)]
        self.assertEqual(len(Turn(text="Option A", journey={}, previous=places).previous), 10)

    async def test_an_old_location_is_not_relabelled_as_live(self):
        chat = AsyncMock(side_effect=RuntimeError("seen"))
        turn = dict(text="Suggest me some cafes nearby", journey={}, session_id="s", gps=(19.1, 72.8))
        for given, sent in (("last_known", "last_known"), ("unknown", "available")):
            with patch("app.main.fatigue_chat", chat), self.assertRaises(RuntimeError):
                await recommend(Turn(gps_status=given, **turn))
            self.assertEqual(chat.await_args.args[0].gps_status, sent)

    async def test_a_pick_is_routed_from_the_last_known_location(self):
        for text in ("Option A", "Start navigation to option A"):
            calc = AsyncMock(return_value=None)
            state = JourneyState(session_id=f"pick-{text}", search_context=[PlaceResult(**p) for p in self.PLACES])
            with patch("app.main.journeys.route_calculator", calc):
                await fatigue_chat(FatigueChatRequest(
                    session_id=state.session_id, intent="driver_initiated", driver_text=text, language="en-IN",
                    journey=state, lat=19.1, lon=72.8, gps_status="last_known",
                    location_timestamp=(time.time() - 3600) * 1000))
            with self.subTest(text=text):
                calc.assert_awaited_once_with((19.1, 72.8), (19.11, 72.85))

    async def test_the_model_can_name_a_journey_wish_but_not_invent_one(self):
        def picks(command):
            return AsyncMock(return_value={"tool_calls": [{"function": {
                "name": "journey", "arguments": json.dumps({"command": command})}}]})
        turn = {"language": "en-IN", "journey": {}, "history": [], "previous": []}
        with patch("app.services.assist.groq_service.completion", picks("DEMO_DRIVE")):
            res = await recommend(Turn(text="could we go for a pretend one", **turn))
        self.assertEqual(res["action"]["say"], "start a demo drive")
        with patch("app.services.assist.groq_service.completion", picks("START_NAVIGATION")), patch(
            "app.services.assist.groq_service._chat", AsyncMock(return_value="Fine.")
        ):
            res = await recommend(Turn(text="what is the weather", **turn))
        self.assertNotIn("action", res)


if __name__ == "__main__":
    unittest.main()
