import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from app.main import app
from app.services.sarvam import classify_stt_error, sarvam_service


class SttErrorClassificationTest(unittest.TestCase):
    def test_classify_stt_error_http_statuses(self) -> None:
        cases = [
            (400, "invalid_request"),
            (401, "auth_error"),
            (403, "auth_error"),
            (404, "not_found"),
            (429, "rate_limited"),
            (500, "provider_error"),
            (502, "provider_error"),
        ]
        for status, expected_code in cases:
            code, http_status, _message = classify_stt_error(None, status)
            self.assertEqual(code, expected_code)
            self.assertEqual(http_status, status)

    def test_classify_stt_error_timeout_and_network(self) -> None:
        code, status, _ = classify_stt_error(httpx.ReadTimeout("timed out"))
        self.assertEqual(code, "timeout")
        self.assertIsNone(status)

        code, status, _ = classify_stt_error(httpx.ConnectError("refused"))
        self.assertEqual(code, "network_error")
        self.assertIsNone(status)

    def test_transcribe_endpoint_returns_sanitized_provider_error_metadata(self) -> None:
        client = TestClient(app)

        async def fake_transcribe(_audio: bytes, language_hint: str = "auto"):
            sarvam_service.last_stt_error = {
                "error_code": "auth_error",
                "http_status": 401,
                "message": "Sarvam STT authentication failed (HTTP 401)",
            }
            return None

        with patch.object(sarvam_service, "transcribe", side_effect=fake_transcribe):
            resp = client.post(
                "/api/fatigue/audio/transcribe",
                files={"file": ("speech.wav", b"RIFF0000WAVE", "audio/wav")},
                data={"language_hint": "en-IN"},
            )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["source"], "browser")
        self.assertTrue(body["fallback"])
        self.assertEqual(body["error_code"], "auth_error")
        self.assertEqual(body["http_status"], 401)
        self.assertEqual(body["fallback_reason"], "SARVAM_AUTH_ERROR")


if __name__ == "__main__":
    unittest.main()
