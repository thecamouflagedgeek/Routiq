"""Spoken journey requests and company for a driver who still has to stop.

Everything is mocked; no external calls are made.
"""
from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from app.main import fatigue_chat
from app.models import FatigueChatRequest
from app.services.companion import supportive_opening, supportive_reply
from app.services.intent import classify_intent, is_place_search, merge_intent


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


if __name__ == "__main__":
    unittest.main()
