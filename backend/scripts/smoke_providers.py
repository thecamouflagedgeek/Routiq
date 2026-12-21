"""Provider smoke test — exactly ONE lightweight real request per provider.

Rules enforced here:
- No retries: httpx transport has retries=0 and each provider runs once.
- Providers without credentials are reported as skipped (no request made).
- Both HTTP status and provider-level error payloads are checked.
- LiveKit is verified with a read-only ListRooms call (no room is created);
  a locally generated token is NOT treated as proof of a server connection.
- Keys are never printed.

Usage (from backend/):
    python scripts/smoke_providers.py
"""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

# Make `app` importable and load backend/.env via app.config.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import httpx  # noqa: E402

from app.config import settings  # noqa: E402

TIMEOUT = 15.0


def _client() -> httpx.AsyncClient:
    # retries=0: any failure is final. We never repeat a smoke-test request.
    return httpx.AsyncClient(timeout=TIMEOUT, transport=httpx.AsyncHTTPTransport(retries=0))


def _safe_error(resp: httpx.Response) -> str:
    """Short provider error without echoing credentials or full bodies."""
    try:
        body = resp.json()
        if isinstance(body, dict):
            for key in ("error", "detail", "message"):
                val = body.get(key)
                if isinstance(val, dict):
                    val = val.get("message") or str(val)
                if val:
                    text = str(val)
                    text = text.replace(settings.serpapi_api_key, "***") if settings.serpapi_api_key else text
                    return text[:160]
    except ValueError:
        pass
    return f"HTTP {resp.status_code}"


async def check_groq() -> tuple[str, str, str]:
    if not settings.groq_api_key:
        return "skipped (GROQ_API_KEY not set)", "-", "not verified"
    async with _client() as c:
        r = await c.get(
            "https://api.groq.com/openai/v1/models",
            headers={"Authorization": f"Bearer {settings.groq_api_key}"},
        )
    if r.status_code != 200:
        return "GET /openai/v1/models", str(r.status_code), f"FAILED: {_safe_error(r)}"
    try:
        data = r.json()
    except ValueError:
        return "GET /openai/v1/models", str(r.status_code), "FAILED: invalid JSON"
    if not isinstance(data, dict) or data.get("error") or not isinstance(data.get("data"), list):
        return "GET /openai/v1/models", str(r.status_code), f"FAILED: {_safe_error(r)}"
    return "GET /openai/v1/models", str(r.status_code), f"verified ({len(data['data'])} models)"


async def check_sarvam() -> tuple[str, str, str]:
    if not settings.sarvam_api_key:
        return "skipped (SARVAM_API_KEY not set)", "-", "not verified"
    payload = {
        "text": "hi",
        "language_code": "en-IN",
        "speaker": settings.sarvam_tts_voice,
        "model": settings.sarvam_tts_model,
        "pace": 1.0,
        "speech_sample_rate": 24000,
    }
    async with _client() as c:
        r = await c.post(
            f"{settings.sarvam_url}/text-to-speech",
            headers={"api-subscription-key": settings.sarvam_api_key},
            json=payload,
        )
    if r.status_code != 200:
        return "POST /text-to-speech (text='hi')", str(r.status_code), f"FAILED: {_safe_error(r)}"
    try:
        data = r.json()
    except ValueError:
        return "POST /text-to-speech (text='hi')", str(r.status_code), "FAILED: invalid JSON"
    if not isinstance(data, dict) or not data.get("audios"):
        return "POST /text-to-speech (text='hi')", str(r.status_code), f"FAILED: {_safe_error(r)}"
    return "POST /text-to-speech (text='hi')", str(r.status_code), "verified (audio returned)"


async def check_livekit() -> tuple[str, str, str]:
    if not settings.has_livekit:
        return "skipped (LIVEKIT_URL/KEY/SECRET not set)", "-", "not verified"
    label = "RoomService/ListRooms (read-only)"
    try:
        from livekit.api import ListRoomsRequest, LiveKitAPI
    except ImportError:
        return label, "-", "FAILED: livekit-api package not installed"
    api = None
    try:
        api = LiveKitAPI(
            url=settings.livekit_url,
            api_key=settings.livekit_api_key,
            api_secret=settings.livekit_api_secret,
        )
        resp = await api.room.list_rooms(ListRoomsRequest())
        rooms = len(getattr(resp, "rooms", []) or [])
        return label, "200 (gRPC)", f"verified ({rooms} rooms listed)"
    except Exception as exc:  # noqa: BLE001 — report real failure once
        msg = f"{type(exc).__name__}: {str(exc)[:140]}".replace(settings.livekit_api_secret, "***")
        return label, "gRPC error", f"FAILED: {msg}"
    finally:
        if api is not None:
            try:
                await api.aclose()
            except Exception:  # noqa: BLE001
                pass


async def check_geoapify() -> tuple[str, str, str]:
    if not settings.geoapify_api_key:
        return "skipped (GEOAPIFY_API_KEY not set)", "-", "not verified"
    async with _client() as c:
        r = await c.get(
            "https://api.geoapify.com/v1/geocode/search",
            params={"text": "Mumbai", "limit": 1, "apiKey": settings.geoapify_api_key},
        )
    label = "GET /v1/geocode/search?text=Mumbai&limit=1"
    if r.status_code != 200:
        return label, str(r.status_code), f"FAILED: {_safe_error(r)}"
    try:
        data = r.json()
    except ValueError:
        return label, str(r.status_code), "FAILED: invalid JSON"
    if not isinstance(data, dict) or data.get("error") or not data.get("features"):
        return label, str(r.status_code), f"FAILED: {_safe_error(r)}"
    return label, str(r.status_code), "verified (geocode result returned)"


async def check_elevenlabs() -> tuple[str, str, str]:
    if not settings.elevenlabs_api_key:
        return "skipped (ELEVENLABS_API_KEY not set)", "-", "not verified"
    label = "GET /v1/user"
    async with _client() as c:
        r = await c.get(
            "https://api.elevenlabs.io/v1/user",
            headers={"xi-api-key": settings.elevenlabs_api_key},
        )
    if r.status_code != 200:
        return label, str(r.status_code), f"FAILED: {_safe_error(r)}"
    try:
        data = r.json()
    except ValueError:
        return label, str(r.status_code), "FAILED: invalid JSON"
    if not isinstance(data, dict) or data.get("detail") or data.get("error"):
        return label, str(r.status_code), f"FAILED: {_safe_error(r)}"
    return label, str(r.status_code), "verified (account info returned)"


async def check_serpapi() -> tuple[str, str, str]:
    if not settings.serpapi_api_key:
        return "skipped (SERPAPI_API_KEY not set)", "-", "not verified"
    label = "GET /account (key check, no search)"
    async with _client() as c:
        r = await c.get(
            "https://serpapi.com/account",
            params={"api_key": settings.serpapi_api_key},
        )
    if r.status_code != 200:
        return label, str(r.status_code), f"FAILED: {_safe_error(r)}"
    try:
        data = r.json()
    except ValueError:
        return label, str(r.status_code), "FAILED: invalid JSON"
    if not isinstance(data, dict) or data.get("error"):
        return label, str(r.status_code), f"FAILED: {_safe_error(r)}"
    return label, str(r.status_code), "verified (account info returned)"


async def main() -> int:
    checks = [
        ("Groq", check_groq),
        ("Sarvam", check_sarvam),
        ("LiveKit", check_livekit),
        ("Geoapify", check_geoapify),
        ("ElevenLabs", check_elevenlabs),
        ("SerpApi", check_serpapi),
    ]
    rows: list[tuple[str, str, str, str]] = []
    for name, fn in checks:
        try:
            req, status, result = await fn()
        except Exception as exc:  # noqa: BLE001 — one attempt only, then report
            req, status, result = "request", "-", f"FAILED: {type(exc).__name__}"
        rows.append((name, req, status, result))

    print("\nProvider | Request attempted | HTTP status | Result")
    print("-------- | ----------------- | ----------- | ------")
    for name, req, status, result in rows:
        print(f"{name} | {req} | {status} | {result}")

    failed = [r for r in rows if r[3].startswith("FAILED")]
    skipped = [r for r in rows if r[2] == "-"]
    print(f"\nSummary: {len(rows) - len(failed) - len(skipped)} verified, {len(skipped)} skipped, {len(failed)} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
