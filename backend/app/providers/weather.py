"""Weather conditions for the safety engine (OpenWeather when keyed).

Returns a normalized dict, or None without a key or a live answer: weather is
never made up. Rain/fog/night make lighting and road
quality worse; snow/rain make surfaces slippery. This is a modifier on top
of the deterministic layers — never a whole new weight.
"""
from __future__ import annotations

import time
from datetime import datetime, timezone

import httpx

from app.config import settings
from app.providers.base import Point

_WEATHER_CACHE: dict[tuple[float, float], dict | None] = {}


_fetched = {}


async def get_weather(point: Point) -> dict | None:
    lat, lon = point
    key = (round(lat, 2), round(lon, 2))
    if key in _WEATHER_CACHE and time.monotonic() - _fetched.get(key, -600) < 600:
        return _WEATHER_CACHE[key]

    if settings.has_weather:
        try:
            async with httpx.AsyncClient(timeout=settings.tomtom_timeout) as client:
                resp = await client.get(
                    settings.openweather_url,
                    params={"lat": lat, "lon": lon, "appid": settings.weather_api_key, "units": "metric"},
                )
                resp.raise_for_status()
                data = resp.json()
            if not data.get("weather") or "temp" not in data.get("main", {}):
                return None
            now = datetime.now(timezone.utc).timestamp() + (data.get("timezone") or 0)
            sunrise = data.get("sys", {}).get("sunrise") or 0
            sunset = data.get("sys", {}).get("sunset") or 0
            main = (data.get("weather") or [{}])[0].get("main", "Clear")
            result = {
                "main": main,
                "description": (data.get("weather") or [{}])[0].get("description", ""),
                "temp_c": round(data.get("main", {}).get("temp", 20), 1),
                "visibility_m": data.get("visibility"),
                "wind_ms": round(data.get("wind", {}).get("speed", 0), 1),
                "clouds_pct": data.get("clouds", {}).get("all", 0),
                "is_night": bool(sunrise and sunset and (now < sunrise or now > sunset)),
                "source": "live",
            }
            result["observed_at"] = data.get("dt")
            _fetched[key] = time.monotonic()
            _WEATHER_CACHE[key] = result
            return result
        except Exception:
            pass

    return None


def weather_modifiers(weather: dict | None) -> dict[str, float]:
    """Returns lighting/quality/traffic penalties (0..40) from conditions."""
    out = {"lighting": 0.0, "road_quality": 0.0, "traffic": 0.0}
    if not weather:
        return out
    main = weather.get("main", "")
    if weather.get("is_night"):
        out["lighting"] += 14
    if main in ("Rain", "Drizzle", "Thunderstorm", "Snow"):
        out["lighting"] += 10
        out["road_quality"] += 14
        out["traffic"] += 10
    if main == "Snow":
        out["road_quality"] += 10
        out["traffic"] += 6
    if main in ("Fog", "Mist", "Haze", "Smoke"):
        out["lighting"] += 18
        out["traffic"] += 8
    return out
