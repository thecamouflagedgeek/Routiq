"""Companionship and practical fatigue-suggestion regression tests.

Groq and place search are mocked; no external calls are made.
"""
from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from app.main import _fatigue_reply, fatigue_chat
from app.models import AssistantSearchResponse, FatigueChatRequest
from app.services.companion import (
    companionship_fallback,
    companionship_safety_reminder,
    recent_unresolved_fatigue,
)
from app.services.intent import classify_intent, is_companionship_request


class CompanionshipIntentTests(unittest.TestCase):
    def test_talk_more_fact_story_question_and_topic_requests(self):
        self.assertEqual(classify_intent("Can you talk to me a bit more?"), "COMPANIONSHIP")
        self.assertEqual(classify_intent("Tell me something interesting."), "COMPANIONSHIP")
        self.assertEqual(classify_intent("Share some fun facts."), "COMPANIONSHIP")
        self.assertEqual(classify_intent("Tell me a short story."), "COMPANIONSHIP")
        self.assertEqual(classify_intent("Ask me something interesting."), "COMPANIONSHIP")
        self.assertEqual(classify_intent("Let's talk about technology."), "COMPANIONSHIP")
        self.assertEqual(
            classify_intent("Can you tell me something about space?"), "COMPANIONSHIP"
        )
        self.assertTrue(is_companionship_request("Tell me another one"))

    def test_fatigue_wins_over_a_request_for_something_interesting(self):
        self.assertEqual(
            classify_intent("I'm feeling sleepy. Can you tell me something interesting?"),
            "FATIGUE_DISCLOSURE",
        )
        self.assertEqual(
            classify_intent("I'm a little tired. Can you suggest a break?"),
            "FATIGUE_DISCLOSURE",
        )

    def test_companionship_alone_is_not_emergency_or_sleep_drive(self):
        for text in [
            "Can you talk to me a bit more?",
            "Tell me something interesting.",
            "Tell me a short story.",
            "Can you tell me something about space?",
        ]:
            with self.subTest(text=text):
                self.assertNotEqual(classify_intent(text), "EMERGENCY")
                self.assertNotEqual(classify_intent(text), "MEDICAL_SAFETY")
                self.assertNotEqual(classify_intent(text), "FATIGUE_DISCLOSURE")


class CompanionshipFallbackTests(unittest.IsolatedAsyncioTestCase):
    async def test_talk_more_gives_an_engaging_reply_without_emergency_or_search(self):
        search = AsyncMock()
        groq = AsyncMock(return_value=None)
        with patch("app.main.groq_service.generate_response", groq), patch(
            "app.main.run_assistant_search", search
        ):
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="Routiq, can you talk to me a bit more?",
                    language="en-IN",
                )
            )
        search.assert_not_awaited()
        groq.assert_awaited_once()
        self.assertEqual(res.intent, "COMPANIONSHIP")
        self.assertIsNone(res.action)
        self.assertEqual(res.source, "scripted")
        self.assertTrue(res.reply)
        self.assertTrue(
            "interesting" in res.reply.lower() or "one more" in res.reply.lower()
        )
        self.assertNotIn("emergency assistance", res.reply.lower())
        self.assertNotIn("sleep drive", res.reply.lower())

    async def test_fun_fact_topic_story_and_question_are_appropriate(self):
        groq = AsyncMock(return_value=None)
        with patch("app.main.groq_service.generate_response", groq):
            fact = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="Share some fun facts.",
                    language="en-IN",
                )
            )
            space = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="Can you tell me something about space?",
                    language="en-IN",
                )
            )
            story = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="Tell me a short story.",
                    language="en-IN",
                )
            )
            question = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="Ask me something interesting.",
                    language="en-IN",
                )
            )
        self.assertIn("octopuses", fact.reply.lower())
        self.assertTrue(
            any(word in space.reply.lower() for word in ("jupiter", "venus", "stars", "sun", "moon"))
        )
        self.assertIn("story", story.reply.lower())
        self.assertIn("?", question.reply)
        for response in (fact, space, story, question):
            self.assertEqual(response.intent, "COMPANIONSHIP")
            self.assertIsNone(response.action)

    async def test_follow_up_retains_context_and_avoids_repeating_the_fact(self):
        groq = AsyncMock(return_value=None)
        history = [
            {"role": "user", "content": "Tell me something interesting."},
            {
                "role": "assistant",
                "content": "Octopuses have three hearts: two pump blood to the gills, and the third pumps it to the rest of the body.",
            },
        ]
        with patch("app.main.groq_service.generate_response", groq):
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="Tell me another one.",
                    messages=history,
                    language="en-IN",
                )
            )
        self.assertEqual(res.intent, "COMPANIONSHIP")
        self.assertTrue(res.reply)
        self.assertIn("one more", res.reply.lower())
        self.assertNotIn("octopuses", res.reply.lower())

    async def test_significant_drowsiness_prioritises_stopping_not_a_fun_fact(self):
        search = AsyncMock(return_value=AssistantSearchResponse(query="rest stop", recommendation=""))
        groq = AsyncMock(return_value=None)
        with patch("app.main.groq_service.generate_response", groq), patch(
            "app.main.run_assistant_search", search
        ):
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="I'm feeling sleepy and can't keep my eyes open. Tell me something interesting.",
                    language="en-IN",
                )
            )
        self.assertEqual(res.intent, "FATIGUE_DISCLOSURE")
        self.assertEqual(res.action["severity"], "severe")
        self.assertIn("pull over", res.reply.lower())
        self.assertNotIn("octopus", res.reply.lower())
        self.assertNotIn("interesting", res.reply.lower())
        groq.assert_not_awaited()
        search.assert_not_awaited()

    async def test_unresolved_fatigue_history_turns_talk_request_into_safety_reminder(self):
        history = [{"role": "user", "content": "I'm feeling sleepy"}]
        self.assertTrue(recent_unresolved_fatigue(history))
        groq = AsyncMock(return_value="Here is a fun fact about octopuses.")
        with patch("app.main.groq_service.generate_response", groq):
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="Can you talk to me a bit more?",
                    messages=history,
                    language="en-IN",
                )
            )
        groq.assert_not_awaited()
        self.assertIn("pull over safely and rest", res.reply.lower())
        self.assertIn("do not make driving while sleepy safe", res.reply.lower())
        self.assertNotIn("octopus", res.reply.lower())

    def test_once_safely_stopped_companionship_can_continue(self):
        history = [
            {"role": "user", "content": "I'm feeling sleepy"},
            {"role": "user", "content": "I have pulled over and parked safely"},
        ]
        self.assertFalse(recent_unresolved_fatigue(history))
        reply = companionship_fallback("Tell me something interesting", history, "en-IN")
        self.assertNotIn("pull over safely and rest", reply.lower())

    async def test_mild_tiredness_gets_practical_safety_conscious_advice(self):
        search = AsyncMock(
            return_value=AssistantSearchResponse(
                query="rest stop", recommendation="I found a rest stop 1 km ahead."
            )
        )
        with patch("app.main.run_assistant_search", search):
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text="I'm a little tired. Can you suggest a break?",
                    language="en-IN",
                    lat=19.05,
                    lon=72.87,
                    gps_status="available",
                )
            )
        self.assertEqual(res.intent, "FATIGUE_DISCLOSURE")
        self.assertEqual(res.action["fatigue_severity"], "tired")
        self.assertEqual(res.action["type"], "place_search")
        lower = res.reply.lower()
        self.assertIn("proper break", lower)
        self.assertIn("rest before you drive on", lower)
        self.assertIn("water", lower)
        self.assertIn("eaten", lower)
        self.assertIn("hazard warning lights", lower)
        self.assertIn("ask for assistance", lower)
        self.assertNotIn("diagnos", lower)
        self.assertNotIn("cures", lower)

    def test_hindi_companionship_and_safety_reminder_respect_language(self):
        reminder = companionship_safety_reminder("hi-IN")
        self.assertIn("सुरक्षित", reminder)
        reply = companionship_fallback("मुझे कुछ रोचक बताओ", [], "hi-IN")
        self.assertIn("रोचक", reply)

    def test_fatigue_wording_never_calls_water_or_chat_a_treatment(self):
        mild = _fatigue_reply("tired").lower()
        severe = _fatigue_reply("severe").lower()
        self.assertIn("hazard warning lights", mild)
        self.assertIn("ask for assistance", mild)
        self.assertIn("do not rely on coffee", severe)
        self.assertIn("call 112", severe)


if __name__ == "__main__":
    unittest.main()
