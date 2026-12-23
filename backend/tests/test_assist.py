import asyncio
import json

import pytest

from app.services import assist


def test_silent_clip_is_not_a_provider_error(monkeypatch):
    import io
    from fastapi import UploadFile
    from app import main
    from app.services import sarvam

    class SilentResponse:
        status_code = 200

        def raise_for_status(self):
            pass

        def json(self):
            return {"transcript": "  "}

    async def silence(*args, **kwargs):
        return SilentResponse()

    monkeypatch.setattr(sarvam.SarvamService, "available", property(lambda _: True))
    monkeypatch.setattr(sarvam, "request_with_retry", silence)
    result = asyncio.run(main.fatigue_transcribe(UploadFile(io.BytesIO(b"audio")), "auto"))
    assert result.source == "sarvam" and not result.fallback and not result.transcript


def test_failed_livekit_connection_backs_off(monkeypatch):
    from app import main
    attempts = []

    async def unavailable():
        attempts.append(1)
        raise ConnectionError()

    monkeypatch.setattr(type(assist.settings), "has_livekit", property(lambda _: True))
    monkeypatch.setattr(main, "recommendation_room", unavailable)
    monkeypatch.setattr(main, "_assist_room_retry_at", 0)
    assert asyncio.run(main.assist_room()) is None
    assert asyncio.run(main.assist_room()) is None
    assert len(attempts) == 1


@pytest.fixture
def tools(monkeypatch):
    def select(name, **args):
        async def complete(*_args, **_kwargs):
            return {"tool_calls": [{"function": {"name": name, "arguments": json.dumps(args)}}]}

        monkeypatch.setattr(assist.groq_service, "completion", complete)
    return select


def ask(text, **kwargs):
    return asyncio.run(assist.recommend(assist.Turn(text=text, journey={}, **kwargs)))


def test_missing_gps(tools):
    tools("nearby", category="hospital", navigate=True)
    result = ask("Take me to the nearest hospital")
    assert not result["proposal"] and not result["places"]
    assert "GPS" in result["reply"]


def test_previous_reorders_and_only_proposes(tools):
    tools("previous")
    places = [{"name": "First", "lat": 19.2, "lon": 72.81, "drive_min": 2},
              {"name": "Second", "lat": 19.1, "lon": 72.81}]
    result = ask("Which one is closer?", gps=(19.11, 72.8), previous=places)
    assert result["places"][0]["name"] == "Second"
    assert result["proposal"] is None
    assert "drive_min" not in result["places"][1]
    route = ask("Take me there", gps=(19.11, 72.8), previous=result["places"])
    assert route["proposal"]["name"] == "Second"
    assert "yes or no" in route["reply"]


def test_no_demo_weather(monkeypatch):
    async def weather(_point):
        return {"source": "demo", "main": "Rain"}
    monkeypatch.setattr(assist, "get_weather", weather)
    result = asyncio.run(assist.conditions(assist.Turn(text="weather", gps=(19, 72), journey={})))
    assert result["weather"] is None


def test_emergency_filter(monkeypatch, tools):
    async def search(*_args):
        return [{"name": "Unverified", "lat": 19, "lon": 72},
                {"name": "Listed", "lat": 19.1, "lon": 72, "emergency_listed": True}]

    async def matrix(*_args):
        return [None]

    monkeypatch.setattr(assist.GeoapifyProvider, "find_places", search)
    monkeypatch.setattr(assist, "get_osrm_durations_batch", matrix)
    monkeypatch.setattr(assist.settings, "geoapify_api_key", "test")
    tools("nearby", category="hospital", navigate=True)
    result = ask("Take me to an emergency department", gps=(19, 72))
    assert [p["name"] for p in result["places"]] == ["Listed"]
    assert result["proposal"]["drive_min"] is None


def test_unsafe_claim_suppressed(monkeypatch, tools):
    async def claim(*_args, **_kwargs):
        return "The road is safe."
    monkeypatch.setattr(assist.groq_service, "_chat", claim)
    tools("road")
    assert "couldn't verify" in ask("How is the road ahead?")["reply"]


def test_only_explicit_directions_can_propose_a_place(monkeypatch, tools):
    async def lookup(*_args):
        return [{"name": "Test hospital", "lat": 19, "lon": 72, "straight_km": 1}]

    monkeypatch.setattr(assist, "nearby", lookup)
    tools("nearby", category="hospital", navigate=True)
    for question in ("Where is the nearest hospital?", "Don't take me to the hospital"):
        result = ask(question, gps=(19, 72))
        assert result["proposal"] is None
        assert "Test hospital" in result["reply"]
    result = ask("मुझे अस्पताल ले चलो", gps=(19, 72), language="hi-IN")
    assert result["proposal"]["name"] == "Test hospital"
    assert "हाँ" in result["reply"]


def test_no_demo_alternatives(monkeypatch, tools):
    from app import main

    async def options(*args, **kwargs):
        assert kwargs["live_only"]
        return []

    monkeypatch.setattr(main, "scored_alternatives", options)
    tools("alternatives")
    result = ask("Suggest a less demanding route", gps=(19, 72), destination=(19.1, 72))
    assert result["proposal"] is None
    assert "couldn't verify" in result["reply"]
