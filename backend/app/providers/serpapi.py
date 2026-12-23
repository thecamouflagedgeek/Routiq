"""SerpApi provider — live business / place discovery for the driving assistant.

One focused Google Maps search per driver request (no retries, no loops).
The API key stays in backend configuration and is never returned or logged.
"""
from __future__ import annotations

from typing import Any

import httpx

from app.config import settings
from app.services.http import Log


class SerpApiError(RuntimeError):
    """SerpApi could not complete the live search."""

    def __init__(
        self, message: str, status: int | None = None, code: str = "provider_error"
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code


def _as_float(value: Any) -> float | None:
    try:
        if value is None or value == "":
            return None
        return float(value)
    except (TypeError, ValueError):
        return None


def _drive_through_state(raw: dict[str, Any]) -> bool | None:
    """Drive-through availability when the provider actually states it.

    Returns True/False only when a field or listed service option confirms it.
    None means the detail could not be verified — callers must say so.
    """
    explicit = raw.get("drive_through")
    if isinstance(explicit, bool):
        return explicit
    texts: list[str] = []
    for field in ("service_options", "extensions", "description", "type", "types", "highlights"):
        value = raw.get(field)
        if isinstance(value, str):
            texts.append(value)
        elif isinstance(value, list):
            texts.extend(str(v) for v in value)
    joined = " ".join(texts).lower()
    if "drive-through" in joined or "drive through" in joined or "drive-thru" in joined:
        return True
    return None


def _open_state(raw: dict[str, Any]) -> bool | None:
    for field in ("open_now", "open_state"):
        value = raw.get(field)
        if isinstance(value, bool):
            return value
    hours = raw.get("hours")
    if isinstance(hours, str):
        lowered = hours.lower()
        if "open" in lowered and "closed" not in lowered:
            return True
        if "closed" in lowered:
            return False
    operating = raw.get("operating_hours")
    if isinstance(operating, dict):
        for value in operating.values():
            if isinstance(value, str):
                lowered = value.lower()
                if "open" in lowered and "closed" not in lowered:
                    return True
                if "closed" in lowered:
                    return False
    return None


def _emergency_state(raw: dict[str, Any]) -> bool | None:
    """True only when the provider explicitly lists emergency services.

    None means the provider did not state it; callers must not claim the
    facility has no emergency care.
    """
    for field in ("emergency_confirmed", "emergency_services", "emergency_room"):
        value = raw.get(field)
        if isinstance(value, bool):
            return value
    texts: list[str] = []
    for field in ("type", "types", "service_options", "extensions", "highlights"):
        value = raw.get(field)
        if isinstance(value, str):
            texts.append(value)
        elif isinstance(value, list):
            texts.extend(str(v) for v in value)
    joined = " ".join(texts).lower()
    if (
        "emergency room" in joined
        or "emergency department" in joined
        or "emergency care" in joined
        or "trauma center" in joined
        or "trauma centre" in joined
        or "casualty" in joined
    ):
        return True
    return None


def parse_local_results(data: dict[str, Any]) -> list[dict[str, Any]]:
    """Normalize SerpApi google_maps local_results into a flat list."""
    raw_results = data.get("local_results")
    if raw_results is None:
        place_result = data.get("place_results")
        raw_results = [place_result] if isinstance(place_result, dict) else []
    if isinstance(raw_results, dict):
        # Some SerpApi responses wrap results in a single object.
        raw_results = [raw_results]
    if not isinstance(raw_results, list):
        raw_results = []
    places: list[dict[str, Any]] = []
    for raw in raw_results:
        if not isinstance(raw, dict):
            continue
        title = (raw.get("title") or raw.get("name") or "").strip()
        if not title:
            continue
        coords = raw.get("gps_coordinates") or {}
        lat = _as_float(coords.get("latitude") if isinstance(coords, dict) else None)
        lon = _as_float(coords.get("longitude") if isinstance(coords, dict) else None)
        rating = _as_float(raw.get("rating"))
        reviews = raw.get("reviews")
        places.append(
            {
                "title": title,
                "address": (raw.get("address") or "").strip(),
                "lat": lat,
                "lon": lon,
                "rating": rating,
                "review_count": int(reviews) if isinstance(reviews, (int, float)) else None,
                "types": list(raw.get("types") or ([raw.get("type")] if raw.get("type") else [])),
                "open_now": _open_state(raw),
                "drive_through": _drive_through_state(raw),
                "phone": raw.get("phone") or "",
                "website": raw.get("website") or "",
                "place_id": raw.get("place_id") or "",
                "emergency_confirmed": _emergency_state(raw),
            }
        )
    return places


class SerpApiProvider:
    name = "serpapi"

    @property
    def available(self) -> bool:
        return settings.has_serpapi

    async def search(
        self,
        query: str,
        *,
        lat: float | None = None,
        lon: float | None = None,
        language: str = "en-IN",
        limit: int = 8,
    ) -> list[dict[str, Any]]:
        """Run exactly ONE Google Maps search request. Raises SerpApiError."""
        if not self.available:
            raise SerpApiError("SerpApi is not configured")
        if not query.strip():
            raise SerpApiError("Empty search query")

        params: dict[str, Any] = {
            "engine": "google_maps",
            "q": query.strip(),
            "type": "search",
            "hl": (language or "en-IN").split("-")[0] or "en",
            "api_key": settings.serpapi_api_key,
        }
        if lat is not None and lon is not None:
            params["ll"] = f"@{lat:.6f},{lon:.6f},14z"

        try:
            transport = httpx.AsyncHTTPTransport(retries=0)
            async with httpx.AsyncClient(timeout=settings.serpapi_timeout, transport=transport) as client:
                resp = await client.get(settings.serpapi_url, params=params)
        except Exception as exc:  # noqa: BLE001 — fail soft with a safe error
            Log.warn("serpapi", f"search failed ({type(exc).__name__})")
            raise SerpApiError("SerpApi request failed") from exc

        if resp.status_code >= 400:
            Log.warn("serpapi", f"search failed (HTTP {resp.status_code})")
            raise SerpApiError(
                f"SerpApi returned HTTP {resp.status_code}",
                status=resp.status_code,
                code="provider_error",
            )

        try:
            data = resp.json()
        except ValueError as exc:
            raise SerpApiError(
                "SerpApi returned invalid JSON",
                status=resp.status_code,
                code="invalid_response",
            ) from exc

        if not isinstance(data, dict):
            raise SerpApiError(
                "SerpApi returned an invalid response",
                status=resp.status_code,
                code="invalid_response",
            )

        # SerpApi can return HTTP 200 with a provider-level error payload.
        if data.get("error"):
            Log.warn("serpapi", "search returned a provider-level error")
            raise SerpApiError(
                str(data.get("error")), status=resp.status_code, code="provider_error"
            )

        raw_local = data.get("local_results")
        raw_place = data.get("place_results")
        if raw_local is not None and not isinstance(raw_local, (list, dict)):
            raise SerpApiError(
                "SerpApi returned malformed local results",
                status=resp.status_code,
                code="invalid_response",
            )
        if raw_place is not None and not isinstance(raw_place, dict):
            raise SerpApiError(
                "SerpApi returned malformed place results",
                status=resp.status_code,
                code="invalid_response",
            )

        has_container = raw_local is not None or raw_place is not None
        if not has_container:
            metadata = data.get("search_metadata")
            if not isinstance(metadata, dict) or not metadata.get("status"):
                raise SerpApiError(
                    "SerpApi returned an incomplete response",
                    status=resp.status_code,
                    code="invalid_response",
                )
            Log.info("serpapi", "live search returned 0 places")
            return []

        places = parse_local_results(data)
        if not places and has_container:
            raw_items = (
                raw_local
                if isinstance(raw_local, list)
                else [raw_local]
                if isinstance(raw_local, dict)
                else [raw_place]
                if isinstance(raw_place, dict)
                else []
            )
            if raw_items:
                raise SerpApiError(
                    "SerpApi returned unreadable place results",
                    status=resp.status_code,
                    code="invalid_response",
                )
        Log.info("serpapi", f"live search returned {len(places)} places")
        return places[: max(1, min(limit, 20))]


serpapi_provider = SerpApiProvider()
