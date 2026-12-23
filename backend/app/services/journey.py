"""Temporary-stop and journey-resumption state.

This is the single source of truth for the "original journey vs. temporary
stop" distinction. A place selection can only ever mutate the temporary block
(`temporary_destination` / `temporary_route` / `active_route`); the original
destination and original route are preserved. Resuming always recalculates a
fresh route from the driver's latest GPS position — old geometry is never
restored blindly.

The service is deliberately free of provider calls: routing and geocoding are
injected so the flow can be unit-tested with fakes, and so the chat layer uses
the same route pipeline as the rest of the backend.
"""
from __future__ import annotations

import threading
from typing import Awaitable, Callable, Optional, Tuple

from app.models import (
    JourneyState,
    JourneyUpdateResponse,
    PlaceResult,
    RouteResponse,
    RouteSnapshot,
)
from app.services.place_selection import (
    extract_named_destination,
    is_pure_selection_reference,
    resolve_place_selection,
    short_place_name,
)
from app.providers.routing import haversine_km

Point = Tuple[float, float]
RouteCalculator = Callable[[Point, Point], Awaitable[Optional[RouteResponse]]]
Geocoder = Callable[[str], Awaitable[Optional[Point]]]

GPS_UNAVAILABLE_REPLY = (
    "I can't update navigation without your current GPS location. "
    "Please turn location on and try again — your original journey is saved."
)
ROUTE_FAILED_TEMP_REPLY = (
    "I found the place, but I couldn't calculate a route to it right now. "
    "Your original journey is unchanged and I haven't switched navigation."
)
ROUTE_FAILED_RESUME_REPLY = (
    "I couldn't calculate a fresh route to your original destination right now. "
    "Your original destination is still saved, and I haven't changed your navigation. Please try again."
)
ORIGINAL_MISSING_REPLY = (
    "I don't have your original destination saved, so I can't resume the original journey. "
    "Tell me where you originally wanted to go — I won't guess."
)
SAFE_STOP_CONFIRMATION_REQUIRED_REPLY = (
    "Please confirm you are safely stopped before I start navigation. "
    "Say 'I've pulled over' when you are safe."
)


def _medical_safety_locked(state: JourneyState) -> bool:
    """Navigation is locked while a dizziness disclosure awaits an explicit
    safe-stop confirmation. GPS alone never unlocks it."""
    return bool(
        not state.safe_stop_confirmed
        and state.medical_safety_state
        in (
            "dizziness_detected",
            "safety_instructions_issued",
            "awaiting_safe_stop_confirmation",
        )
    )


def _utcnow() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat()


def _as_snapshot(route: Optional[RouteResponse]) -> Optional[RouteSnapshot]:
    if route is None or isinstance(route, RouteSnapshot):
        return route
    return RouteSnapshot.from_response(route)


def _has_original(state: JourneyState) -> bool:
    return bool(
        state.original_destination
        or state.original_destination_coordinates
        or state.original_route
    )


def _original_coordinates(state: JourneyState) -> Optional[Point]:
    coords = state.original_destination_coordinates
    if coords and len(coords) >= 2:
        try:
            return float(coords[0]), float(coords[1])
        except (TypeError, ValueError):
            pass
    if state.original_route and len(state.original_route.end) >= 2:
        try:
            return float(state.original_route.end[0]), float(state.original_route.end[1])
        except (TypeError, ValueError):
            pass
    return None


def _original_label(state: JourneyState) -> str:
    return state.original_destination or "your original destination"


class JourneyService:
    def __init__(
        self,
        route_calculator: RouteCalculator,
        geocoder: Optional[Geocoder] = None,
        arrival_threshold_m: float = 150.0,
    ) -> None:
        self.route_calculator = route_calculator
        self.geocoder = geocoder
        self.arrival_threshold_m = arrival_threshold_m
        self._states: dict[str, JourneyState] = {}
        self._lock = threading.RLock()

    # ------------------------------------------------------------------ store
    def _save_locked(self, state: JourneyState) -> JourneyState:
        state.updated_at = _utcnow()
        self._states[state.session_id] = state
        return state

    def create(self, session_id: str) -> JourneyState:
        with self._lock:
            state = JourneyState(session_id=session_id)
            return self._save_locked(state)

    def get(self, session_id: str) -> Optional[JourneyState]:
        with self._lock:
            state = self._states.get(session_id)
            return state.model_copy(deep=True) if state else None

    def restore(self, session_id: str, snapshot: JourneyState) -> JourneyState:
        """Restore a journey from a client snapshot (new/restarted backend)."""
        with self._lock:
            snapshot.session_id = session_id
            return self._save_locked(snapshot)

    def save(self, state: JourneyState) -> JourneyState:
        with self._lock:
            return self._save_locked(state)

    def clear(self, session_id: Optional[str] = None) -> None:
        with self._lock:
            if session_id is None:
                self._states.clear()
            else:
                self._states.pop(session_id, None)

    # --------------------------------------------------------------- original
    def capture_original(
        self,
        state: JourneyState,
        destination: Optional[str],
        route: Optional[RouteSnapshot],
        coordinates: Optional[Point],
    ) -> JourneyState:
        """Preserve the original journey. Never called by a place selection."""
        with self._lock:
            if _has_original(state):
                return state
            route = _as_snapshot(route)
            state.original_destination = destination or None
            state.original_destination_coordinates = list(coordinates) if coordinates else None
            if route is not None:
                state.original_route = route
            if state.active_route is None and route is not None:
                # The active route before any temporary stop is the original.
                state.active_route = route
                state.journey_status = "original"
                state.stop_status = "not_active"
            return self._save_locked(state)

    def apply_search(
        self,
        state: JourneyState,
        results: list[PlaceResult],
        query: str,
    ) -> JourneyState:
        """Store the latest search results as selection context."""
        with self._lock:
            if results:
                state.search_context = list(results)
                state.search_context_query = query
                state.search_context_at = _utcnow()
                # A fresh search supersedes any pending permanent proposal.
                state.pending_permanent_change = None
                state.pending_stop_candidate = None
                state.expected_response = "place_selection"
            return self._save_locked(state)

    # ---------------------------------------------------------------- helpers
    def _response(
        self,
        action: str,
        reply: str,
        state: JourneyState,
        route_response: Optional[RouteResponse] = None,
        *,
        arrived: bool = False,
        error_code: Optional[str] = None,
    ) -> JourneyUpdateResponse:
        return JourneyUpdateResponse(
            reply=reply,
            state=state,
            action=action,
            route=state.active_route,
            route_response=route_response,
            arrived=arrived,
            error_code=error_code,
            original_destination_preserved=_has_original(state),
        )

    def _install_temp(
        self,
        state: JourneyState,
        place: PlaceResult,
        route_response: RouteResponse,
    ) -> None:
        temp_route = RouteSnapshot.from_response(route_response)
        state.temporary_destination = place
        state.temporary_route = temp_route
        state.active_route = temp_route
        state.journey_status = "visiting_stop"
        state.stop_status = "en_route"
        state.pending_stop_candidate = None
        state.expected_response = "ordinary_conversation"
        state.updated_at = _utcnow()

    def _end_temp_and_resume(
        self,
        state: JourneyState,
        route_response: RouteResponse,
        *,
        resume_original: bool = True,
    ) -> None:
        fresh = RouteSnapshot.from_response(route_response)
        if resume_original:
            # The original route is refreshed from the current GPS position;
            # the old geometry is never reactivated blindly.
            state.original_route = fresh
            if state.original_destination_coordinates is None:
                state.original_destination_coordinates = list(fresh.end)
            state.active_route = fresh
            state.temporary_destination = None
            state.temporary_route = None
            state.stop_status = "ended"
            state.journey_status = "original"
            state.pending_stop_candidate = None
            state.expected_response = "ordinary_conversation"
        else:
            state.active_route = fresh

    # --------------------------------------------------------------- selection
    async def preview_route_to(
        self,
        place: PlaceResult,
        current: Optional[Point],
        route_calculator: Optional[RouteCalculator] = None,
    ) -> Optional[RouteResponse]:
        """Calculate a route preview without mutating navigation state.

        Used after the driver has confirmed they are safely stopped. The
        preview is offered for selection; it never installs a temporary stop,
        never changes the active route and never touches the original journey.
        """
        calc = route_calculator or self.route_calculator
        if current is None or place.lat is None or place.lon is None:
            return None
        try:
            return await calc(current, (float(place.lat), float(place.lon)))
        except Exception:  # noqa: BLE001 — a failed preview never invents data
            return None

    async def select_place(
        self,
        state: JourneyState,
        place: PlaceResult,
        current: Optional[Point],
        route_calculator: Optional[RouteCalculator] = None,
    ) -> JourneyUpdateResponse:
        """Route to one already-verified place as a temporary stop.

        Used by medical-safety hospital guidance and by spoken place selection.
        Only the temporary block changes; the original journey is preserved.
        """
        calc = route_calculator or self.route_calculator
        if _medical_safety_locked(state):
            return self._response(
                "none",
                SAFE_STOP_CONFIRMATION_REQUIRED_REPLY,
                state,
                error_code="safe_stop_confirmation_required",
            )
        if current is None:
            return self._response("none", GPS_UNAVAILABLE_REPLY, state, error_code="gps_unavailable")
        if place.lat is None or place.lon is None:
            return self._response(
                "none",
                "That place is missing its map coordinates, so I can't navigate there. "
                "Please choose another place.",
                state,
                error_code="incomplete_coordinates",
            )
        route_response = await calc(current, (float(place.lat), float(place.lon)))
        if route_response is None:
            reply = ROUTE_FAILED_TEMP_REPLY
            if state.temporary_destination is not None:
                reply += (
                    " I've kept your previous stop, "
                    f"{short_place_name(state.temporary_destination.title)}, saved."
                )
            return self._response(
                "none",
                reply,
                state,
                error_code="route_calculation_failed",
            )
        self._install_temp(state, place, route_response)
        state.pending_permanent_change = None
        label = _original_label(state)
        reply = (
            f"Sure. I've updated your destination to "
            f"{short_place_name(place.title)}. It's approximately "
            f"{route_response.distance_km:g} km away. "
            f"I've kept your original destination, {label}, saved."
        )
        return self._response("select_place", reply, state, route_response)

    async def select(
        self,
        state: JourneyState,
        text: str,
        current: Optional[Point],
        route_calculator: Optional[RouteCalculator] = None,
    ) -> JourneyUpdateResponse:
        """Resolve a spoken selection against the latest real search results.

        Never invents a place: ambiguous/unmatched/incomplete selections get a
        short clarification and leave the original and temporary state intact.
        An unmatched named destination is treated as a *proposed permanent*
        destination and requires confirmation before replacing anything.
        """
        calc = route_calculator or self.route_calculator
        if current is None:
            return self._response("none", GPS_UNAVAILABLE_REPLY, state, error_code="gps_unavailable")
        if not state.search_context:
            # Without a real list, a named place cannot be a selection of
            # returned results. Propose it as a permanent destination instead
            # of inventing a temporary stop or replacing the original.
            named = extract_named_destination(text)
            if named:
                state.pending_permanent_change = named
                return self._response(
                    "change_destination",
                    f"I don't have a recent list of places to choose from. "
                    f"If you want '{named}' to be your permanent destination, "
                    f"say yes and I'll update your original journey. Say cancel to keep your current plan.",
                    state,
                    error_code="permanent_change_confirmation",
                )
            return self._response(
                "none",
                "I don't have a recent list of places to choose from. "
                "Ask me to find cafes, restaurants, or a rest stop nearby first.",
                state,
                error_code="no_search_context",
            )

        context = {"results": [p.model_dump() for p in state.search_context]}
        outcome = resolve_place_selection(text, context)
        if outcome.status == "selected" and outcome.place is not None:
            place = PlaceResult(**outcome.place)
            return await self.select_place(state, place, current, calc)

        if outcome.status == "incomplete_coordinates":
            return self._response("none", outcome.reply, state, error_code="incomplete_coordinates")
        if outcome.status == "ambiguous":
            return self._response("none", outcome.reply, state, error_code="ambiguous_selection")
        if outcome.status == "no_context":
            return self._response("none", outcome.reply, state, error_code="no_search_context")

        # not_found
        if is_pure_selection_reference(text):
            return self._response("none", outcome.reply, state, error_code="selection_not_found")
        named = extract_named_destination(text)
        if named:
            # Propose a permanent destination, never silently replace.
            state.pending_permanent_change = named
            return self._response(
                "change_destination",
                f"I couldn't find '{named}' in the places I just listed. "
                f"If you want to make it your permanent destination instead of a stop, "
                f"say yes and I'll update your original journey. Say cancel to keep your current plan.",
                state,
                error_code="permanent_change_confirmation",
            )
        return self._response("none", outcome.reply, state, error_code="selection_not_found")

    # ------------------------------------------------------------------ resume
    async def resume(
        self,
        state: JourneyState,
        current: Optional[Point],
        route_calculator: Optional[RouteCalculator] = None,
    ) -> JourneyUpdateResponse:
        """End the temporary stop and recalculate the ORIGINAL route live."""
        calc = route_calculator or self.route_calculator
        if not _has_original(state):
            return self._response("none", ORIGINAL_MISSING_REPLY, state, error_code="original_missing")
        if current is None:
            return self._response("none", GPS_UNAVAILABLE_REPLY, state, error_code="gps_unavailable")
        original_coords = _original_coordinates(state)
        if original_coords is None:
            return self._response("none", ORIGINAL_MISSING_REPLY, state, error_code="original_missing")

        route_response = await calc(current, original_coords)
        if route_response is None:
            return self._response("none", ROUTE_FAILED_RESUME_REPLY, state, error_code="route_calculation_failed")

        had_temp = state.temporary_destination is not None
        self._end_temp_and_resume(state, route_response, resume_original=True)
        label = state.original_destination or "your original destination"
        reply = (
            f"Done. I've resumed your original journey to {label}. It's approximately "
            f"{route_response.distance_km:g} km from your current location."
        )
        if had_temp:
            reply += " Your break is over."
        return self._response("resume_journey", reply, state, route_response)

    async def cancel_temp(
        self,
        state: JourneyState,
        current: Optional[Point],
        route_calculator: Optional[RouteCalculator] = None,
    ) -> JourneyUpdateResponse:
        """Cancel a temporary stop and return to the original journey."""
        calc = route_calculator or self.route_calculator
        if state.temporary_destination is None and state.stop_status != "arrived":
            return self._response(
                "none",
                "There's no temporary stop to cancel. You're still on your original journey.",
                state,
            )
        if not _has_original(state):
            return self._response("none", ORIGINAL_MISSING_REPLY, state, error_code="original_missing")
        if current is None:
            return self._response("none", GPS_UNAVAILABLE_REPLY, state, error_code="gps_unavailable")
        original_coords = _original_coordinates(state)
        if original_coords is None:
            return self._response("none", ORIGINAL_MISSING_REPLY, state, error_code="original_missing")
        route_response = await calc(current, original_coords)
        if route_response is None:
            return self._response(
                "none",
                "I couldn't recalculate your original route, so I've kept the stop active. "
                "Your original destination is still saved. Please try again.",
                state,
                error_code="route_calculation_failed",
            )
        self._end_temp_and_resume(state, route_response, resume_original=True)
        label = state.original_destination or "your original destination"
        reply = (
            f"Stopped the temporary stop. I've resumed your original journey to {label}. "
            f"It's approximately {route_response.distance_km:g} km away."
        )
        return self._response("cancel_temp", reply, state, route_response)

    # ---------------------------------------------------------------- arrival
    def check_arrival(
        self,
        state: JourneyState,
        current: Optional[Point],
        threshold_m: Optional[float] = None,
    ) -> Tuple[bool, str]:
        """Detect arrival at the temporary stop from live coordinates.

        Returns (newly_arrived, spoken_reply). Arrival is transition-based so
        the manager does not repeat the announcement on every poll.
        """
        threshold = self.arrival_threshold_m if threshold_m is None else threshold_m
        if current is None:
            return False, ""
        if state.temporary_destination is None or state.journey_status != "visiting_stop":
            return False, ""
        if state.stop_status == "ended":
            return False, ""
        place = state.temporary_destination
        if place.lat is None or place.lon is None:
            return False, ""
        distance_m = haversine_km(current, (float(place.lat), float(place.lon))) * 1000.0
        if distance_m > threshold:
            return False, ""
        if state.stop_status == "arrived":
            return False, ""
        state.stop_status = "arrived"
        state.expected_response = "journey_resume_confirmation"
        state.updated_at = _utcnow()
        name = short_place_name(place.title)
        return True, (
            f"We've arrived at {name}. Enjoy your break. "
            f"Ready to continue to your original destination?"
        )

    # ------------------------------------------------------------ permanent change
    def prepare_permanent_change(
        self, state: JourneyState, text: str
    ) -> JourneyUpdateResponse:
        """Propose a permanent destination change. Does NOT replace anything."""
        named = extract_named_destination(text) or state.pending_permanent_change
        if not named:
            return self._response(
                "none",
                "Where would you like to go? Tell me the new permanent destination.",
                state,
                error_code="destination_needed",
            )
        state.pending_permanent_change = named
        state.pending_stop_candidate = None
        state.expected_response = "destination_confirmation"
        return self._response(
            "change_destination",
            f"I can change your original destination to {named}. "
            f"This replaces your original journey. Say yes to confirm, "
            f"or say cancel to keep your current plan.",
            state,
            error_code="permanent_change_confirmation",
        )

    def cancel_pending_change(self, state: JourneyState) -> JourneyUpdateResponse:
        """Drop a pending permanent-destination proposal without touching it."""
        with self._lock:
            state.pending_permanent_change = None
            state.pending_stop_candidate = None
            state.expected_response = "ordinary_conversation"
            return self._response(
                "none",
                "Cancelled. Your original journey is unchanged.",
                state,
            )

    async def confirm_permanent_change(
        self,
        state: JourneyState,
        current: Optional[Point],
        route_calculator: Optional[RouteCalculator] = None,
        geocoder: Optional[Geocoder] = None,
    ) -> JourneyUpdateResponse:
        calc = route_calculator or self.route_calculator
        geo = geocoder or self.geocoder
        if not state.pending_permanent_change:
            return self._response(
                "none",
                "There's no pending destination change. What's the new destination?",
                state,
            )
        if current is None:
            return self._response("none", GPS_UNAVAILABLE_REPLY, state, error_code="gps_unavailable")
        name = state.pending_permanent_change
        coords: Optional[Point] = None
        if geo is not None:
            try:
                coords = await geo(name)
            except Exception:
                coords = None
        if coords is None:
            return self._response(
                "none",
                f"I couldn't find '{name}' on the map. Please give a more specific location "
                f"or coordinates. Your original destination is unchanged.",
                state,
                error_code="geocode_failed",
            )
        route_response = await calc(current, coords)
        if route_response is None:
            return self._response(
                "none",
                f"I couldn't calculate a route to {name}, so your original destination is unchanged. Please try again.",
                state,
                error_code="route_calculation_failed",
            )
        fresh = RouteSnapshot.from_response(route_response)
        temp = state.temporary_destination
        temp_en_route = temp is not None and state.stop_status == "en_route"
        state.original_destination = name
        state.original_destination_coordinates = list(coords)
        state.original_route = fresh
        state.pending_permanent_change = None
        state.pending_stop_candidate = None
        state.expected_response = "ordinary_conversation"
        if temp_en_route:
            # The stop is still in progress; keep navigating to it, but the
            # original destination is now the newly confirmed one.
            state.active_route = state.temporary_route
            state.journey_status = "visiting_stop"
            reply = (
                f"Done. Your original destination is now {name}. "
                f"I'm still navigating to {short_place_name(temp.title or 'your stop')} "
                f"for your stop. Say resume when you want to continue to the new original destination."
            )
        else:
            # No active stop (or the stop was already reached/completed): the
            # new original destination becomes the active navigation.
            state.temporary_destination = None
            state.temporary_route = None
            state.active_route = fresh
            state.stop_status = "ended" if temp is not None else "not_active"
            state.journey_status = "original"
            reply = (
                f"Done. I've changed your original destination to {name}. "
                f"It's approximately {fresh.distance_km:g} km away."
            )
        return self._response("change_destination", reply, state, route_response)