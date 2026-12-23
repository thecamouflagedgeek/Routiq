"""Emergency request priority and backend hand-off contract tests.

The backend only returns an 'emergency' action with simulated_call=True. It
never dials, sends SMS or contacts emergency services; frontend tests cover the
simulated calling UI. All providers are mocked.
"""
from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from app.main import fatigue_chat
from app.models import FatigueChatRequest
from app.services.intent import classify_intent


class EmergencyIntentTests(unittest.TestCase):
    def test_explicit_emergency_requests_are_emergency(self):
        for text in [
            "Routiq, contact somebody immediately.",
            "Please contact somebody immediately.",
            "I need emergency help.",
            "Please call for help.",
            "Call 112.",
            "I'm having a medical emergency.",
            "I need immediate assistance.",
            "Help me now, please.",
        ]:
            with self.subTest(text=text):
                self.assertEqual(classify_intent(text), "EMERGENCY")

    def test_severe_medical_symptoms_are_emergency(self):
        for text in [
            "I'm having chest pain",
            "I can't breathe",
            "I think I'm having a stroke",
            "I'm bleeding heavily",
            "I'm having a seizure",
        ]:
            with self.subTest(text=text):
                self.assertEqual(classify_intent(text), "EMERGENCY")

    def test_negated_and_hypothetical_emergencies_are_not_disclosures(self):
        for text in [
            "I'm not having an emergency",
            "There is no emergency",
            "What if I called 112?",
            "If someone had chest pain, what would you do?",
            "No accident happened",
        ]:
            with self.subTest(text=text):
                self.assertEqual(classify_intent(text), "GENERAL_CONVERSATION")


class EmergencyHandoffTests(unittest.IsolatedAsyncioTestCase):
    async def _emergency(self, text: str, language: str = "en-IN"):
        search = AsyncMock()
        groq = AsyncMock()
        with patch("app.main.run_assistant_search", search), patch(
            "app.main.groq_service.generate_response", groq
        ), patch("app.main.search_nearby_hospitals", AsyncMock()) as hospital:
            res = await fatigue_chat(
                FatigueChatRequest(
                    intent="driver_initiated",
                    driver_text=text,
                    language=language,
                    lat=19.05,
                    lon=72.87,
                    gps_status="available",
                )
            )
        search.assert_not_awaited()
        groq.assert_not_awaited()
        hospital.assert_not_awaited()
        return res

    async def test_emergency_request_returns_immediate_simulated_action(self):
        for text in [
            "Routiq, contact somebody immediately.",
            "Call 112.",
            "I need emergency help.",
            "I'm having a medical emergency.",
            "I need immediate assistance.",
        ]:
            with self.subTest(text=text):
                res = await self._emergency(text)
                self.assertEqual(res.intent, "EMERGENCY")
                self.assertEqual(res.source, "scripted")
                self.assertIn("Activating emergency assistance", res.reply)
                self.assertEqual(res.action["type"], "emergency")
                self.assertTrue(res.action["simulated_call"])
                self.assertEqual(res.action["emergency_number"], "112")
                # No dialing URL, SMS or real-call field is present.
                self.assertNotIn("tel:", str(res.action).lower())
                self.assertNotIn("sms", str(res.action).lower())

    async def test_repeated_emergency_phrases_each_return_a_safe_handoff_contract(self):
        first = await self._emergency("Call 112.")
        second = await self._emergency("Call 112.")
        self.assertEqual(first.action, second.action)
        self.assertEqual(first.action["type"], "emergency")
        self.assertTrue(first.action["simulated_call"])

    async def test_emergency_in_hindi_gives_hindi_acknowledgement(self):
        res = await self._emergency("मुझे आपातकालीन मदद चाहिए", "hi-IN")
        self.assertEqual(res.intent, "EMERGENCY")
        self.assertIn("आपातकालीन", res.reply)
        self.assertEqual(res.action["type"], "emergency")


if __name__ == "__main__":
    unittest.main()
