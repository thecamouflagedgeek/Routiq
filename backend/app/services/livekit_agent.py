"""LiveKit recommendation rooms use text streams between Sarvam STT and TTS."""
from __future__ import annotations

import asyncio
import json
import secrets
from app.config import settings
from app.services.assist import Turn, recommend
from app.services.livekit import livekit_service

_sessions = set()


async def recommendation_room():
    from livekit import rtc

    name = "assist-" + secrets.token_hex(16)
    room = rtc.Room()
    closed = asyncio.Event()
    current = None
    joined = asyncio.Event()

    async def answer(reader):
        request_id = None
        try:
            async with asyncio.timeout(30):
                data = json.loads(await reader.read_all())
                request_id = data["id"]
                result = await recommend(Turn.model_validate(data["turn"]))
        except Exception:
            result = {"error": "Recommendation unavailable"}
        if room.isconnected() and not closed.is_set():
            await room.local_participant.send_text(
                json.dumps({"id": request_id, **result}), topic="assist.reply",
                destination_identities=["driver"])

    def receive(reader, sender):
        nonlocal current
        if sender == "driver":
            if current:
                current.cancel()
            current = asyncio.create_task(answer(reader))

    async def cleanup():
        try:
            await asyncio.wait_for(joined.wait(), 30)
            await asyncio.wait_for(closed.wait(), 1800)
        except asyncio.TimeoutError:
            pass
        finally:
            if current:
                current.cancel()
                await asyncio.gather(current, return_exceptions=True)
            await room.disconnect()

    room.register_text_stream_handler("assist.turn", receive)
    room.on("participant_connected", lambda p: joined.set())
    room.on("participant_disconnected", lambda p: closed.set())
    room.on("disconnected", lambda *args: closed.set())
    try:
        await asyncio.wait_for(room.connect(settings.livekit_url,
            livekit_service.create_token("routiq", name)), 8)
    except BaseException:
        await room.disconnect()
        raise
    task = asyncio.create_task(cleanup())
    _sessions.add(task)
    task.add_done_callback(_sessions.discard)
    return {"token": livekit_service.create_token("driver", name), "url": settings.livekit_url}


def setup_agent() -> bool:
    """Recommendation rooms are created on demand."""
    return settings.has_livekit
