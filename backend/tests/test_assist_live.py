"""Opt in with ROUTIQ_LIVE_TEST=1. Uses configured providers and public Mumbai coordinates."""
import asyncio
import base64
import os
import io
import wave

import pytest

from app.main import route
from app.services.assist import Turn, recommend
from app.services.sarvam import sarvam_service


@pytest.mark.skipif(os.getenv("ROUTIQ_LIVE_TEST") != "1", reason="requires live providers")
def test_voice_roundtrip():
    async def run():
        start, end = (19.076, 72.8777), (19.186, 72.848)
        path = await route(*start, *end)
        history, previous = [], []
        failures = []
        for question, tool in [
            ("How is the road ahead?", "road"),
            ("Is this route advisable at night?", "road"),
            ("Where is the nearest hospital?", "nearby"),
            ("Which one is closer?", "previous"),
            ("Take me there.", "previous"),
            ("Find a suitable place to take a break.", "nearby"),
            ("Why is this road marked risky?", "road"),
            ("Suggest a less demanding route.", "alternatives"),
            ("Take me to the nearest hospital.", "nearby"),
            ("Stop listening.", None),
        ]:
            audio = await sarvam_service.synthesize(question, "en-IN")
            assert audio, question
            # Include the leading and trailing quiet captured by the browser VAD.
            stream = io.BytesIO()
            with wave.open(io.BytesIO(base64.b64decode(audio["audio_base64"])), "rb") as src:
                with wave.open(stream, "wb") as dest:
                    dest.setparams(src.getparams())
                    silence = bytes(src.getframerate() * src.getsampwidth() * src.getnchannels() // 2)
                    dest.writeframes(silence + src.readframes(src.getnframes()) + silence)
            stt = await sarvam_service.transcribe(stream.getvalue(), language_hint="en-IN" if history else "auto")
            text = stt["transcript"]
            print(text)
            if not tool:
                assert "stop listening" in text.lower()
                continue
            result = await recommend(Turn(text=text, gps=start, destination=end, history=history,
                previous=previous, journey={"source": path.source, "score": path.overall_score,
                "plannedSegments": [{"score": s.safety_score, "risk": s.risk_level,
                    "estimates": [e.model_dump() for e in s.explanation[:3]]} for s in path.segments[:2]]}))
            print(result["tools"], ascii(result["reply"]))
            if tool not in result["tools"]:
                failures.append((question, text, result["tools"]))
                continue
            if tool == "nearby":
                assert result["places"]
            if question.startswith("Where"):
                assert not result["proposal"]
            if question.startswith("Take"):
                assert result["proposal"] and "yes or no" in result["reply"]
            assert await sarvam_service.synthesize(result["reply"], "en-IN")
            history = (history + [text, result["reply"]])[-6:]
            previous = result["places"] or previous
        assert not failures, failures
    asyncio.run(run())

