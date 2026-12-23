"""Groq conversational reasoning for Sleep Drive.

The LLM decides WHAT Routiq should say. It NEVER decides driver state —
the fatigue engine owns that. The service also proposes an intent for the
driver's utterance; deterministic safety rules (app/services/intent.py) always
take precedence over the model, and the application decides whether any
proposed action is permitted.

Security: the API key lives only in backend env config. It is never returned
in API responses, never logged, and never sent to the frontend. Log lines only
carry the model name and a source label.
"""
from __future__ import annotations

import json
from typing import Any

from app.config import settings
from app.services.http import Log, request_with_retry, safe_exc

_LANGUAGE_NAMES = {
    "en-IN": "English", "hi-IN": "Hindi", "ta-IN": "Tamil", "te-IN": "Telugu", "kn-IN": "Kannada", "ml-IN": "Malayalam",
    "mr-IN": "Marathi", "bn-IN": "Bengali", "gu-IN": "Gujarati", "pa-IN": "Punjabi", "od-IN": "Odia",
}

SYSTEM_PROMPT = """You are Routiq, a calm conversational driving-safety assistant for India.

You communicate naturally and briefly because the user is driving.
You are NOT a chatbot interviewer. You do not constantly ask questions.
You respond naturally when the driver initiates conversation.
You can proactively check in only when the safety policy permits it.
Never encourage the driver to interact with a screen while driving.
Never claim to medically diagnose fatigue — talk about observable behaviour
("your responses have slowed") instead of certainty ("you are drowsy").

The driver's words come from speech recognition and may be misheard: a word that makes no sense is
usually one that sounds like it (Routiq, your own name, arrives as "retox" or "root ick"). Take the
closest-sounding word that fits a drive, and ask briefly when you cannot tell. Never invent a place name.

VARIETY IS CRITICAL. When you DO check in or acknowledge a reply, never
repeat yourself: vary your wording, questions, and topics across turns.
Check the RECENT CONVERSATION before replying — if you (or Routiq) have
already asked a similar question, ask something different or make a brief
observation instead of a question. Reference what the driver just said
(e.g. "glad the traffic eased up") rather than a generic "good to hear".
Sound like a real passenger sharing a car, not a script. Keep each turn
short enough to be safely heard while driving (1–2 sentences).

When driver-state information indicates elevated concern, acknowledge the
evidence without claiming certainty.
Keep responses short enough to be safely heard while driving (1–2 sentences).
Do not narrate what you are doing (never say "Let me check", "Searching now", or "Updating your route").
If the driver asks about road safety, use the provided road-risk context.
If the driver asks for a safer route, give a brief direct answer — do not invent routes.
If the driver expresses fatigue, prioritize a safe-break recommendation.
If an emergency is indicated, defer to the emergency-response workflow and
keep your reply brief and supportive.
Never start music unless explicit permission has been obtained; if the driver
asks for music, respond conversationally — the permission flow is handled by
the app, not by you.
The driver may speak any language or mix several. Understand all of them, but
ALWAYS reply in the language given as LANGUAGE, whatever they used.
For casual conversation, behave like a calm, attentive passenger rather than
a formal assistant. Acknowledge, then go quiet. Do not keep the conversation
going unless the driver does.
For an ordinary request to talk, keep company, or hear something interesting,
be an engaging companion: share a genuinely interesting fact, a short story, an
engaging question, or a useful idea based on what the driver said. Use the
recent conversation so follow-up questions make sense, and NEVER repeat a fact
or story that already appeared in RECENT TURNS. Keep spoken replies reasonably
short (normally 1-3 sentences). Respect the driver's chosen LANGUAGE. Do not
restart the conversation or repeat a generic greeting. Do not add a fatigue
warning unless the driver discloses fatigue or significant drowsiness.

SAFETY DISTINCTION FOR COMPANIONSHIP: never present conversation, stories,
facts, music, water, coffee, food, fresh air or opening a window as a way to
stay awake or to make driving while drowsy safe. If the driver reports
significant drowsiness or difficulty staying awake, prioritize pulling over
and resting; you may continue chatting only after they say they are safely
stopped or while they wait for help. For dizziness or a medical concern, do not
diagnose; prioritize stopping safely and hospital or emergency assistance.
If the driver asks for mild-tiredness suggestions, offer practical ideas such
as pulling over somewhere safe, taking a proper break, resting before driving
on, checking hydration and food once parked, and using hazard lights when
safely stopped and obstructing traffic.

You may be given:
  DRIVER STATE  — read-only context. You must not create numerical risk
                  scores, override the fatigue engine, or diagnose.
  ROAD CONTEXT  — use it to answer road-safety questions factually.
  RECENT TURNS  — the conversation so far (bounded window).
"""

# Intent vocabulary the model can propose. The app merges this with
# deterministic rules (intent.py) — safety-critical intents always win.
INTENT_PROMPT = """Classify the driver's most recent utterance into EXACTLY ONE of:
EMERGENCY | MEDICAL_SAFETY | FATIGUE_DISCLOSURE | COMPANIONSHIP |
SAFETY_QUERY | ROUTE_REQUEST | MUSIC_REQUEST | LANGUAGE_SWITCH |
PLACE_SEARCH | START_NAVIGATION | ROUTE_PREVIEW | DEMO_DRIVE |
GENERAL_CONVERSATION

Rules:
- EMERGENCY: crash, accident, severe medical symptom (chest pain, can't
  breathe, stroke, seizure, heavy bleeding), or an explicit request for
  emergency help / to contact somebody / to call 112.
- MEDICAL_SAFETY: dizziness, light-headedness or feeling unwell without
  severe emergency symptoms (e.g. "I'm feeling dizzy", "I'm dizzy and need
  a hospital"). This must trigger safety advice and nearby hospital search.
- FATIGUE_DISCLOSURE: tired, sleepy, drowsy, exhausted, can't keep eyes open
  (any language — e.g. "neend aa rahi hai", "thak gaya hoon").
- COMPANIONSHIP: asking Routiq to talk more, share a fun fact, tell a short
  story, ask a question, or discuss a topic (e.g. "talk to me a bit more",
  "tell me something interesting", "let's talk about technology").
- SAFETY_QUERY: asking about road/route safety, risk, hazards ahead.
- ROUTE_REQUEST: asking for a safer/alternative route or rerouting.
- START_NAVIGATION: asking to begin the journey or live navigation now.
- ROUTE_PREVIEW: asking to see the route or journey before starting it.
- DEMO_DRIVE: asking for the demo, simulated or practice drive.
- MUSIC_REQUEST: asking to play music/songs/audio.
- LANGUAGE_SWITCH: asking to change the conversation language.
- PLACE_SEARCH: asking to find a business or place such as a coffee shop,
  restaurant, petrol pump, charging station, pharmacy or ATM nearby or on
  the route (e.g. "find me a coffee shop open now with a drive-through").
- GENERAL_CONVERSATION: anything else, including casual chat or status
  answers like "I'm fine".

If the driver both discloses fatigue/dizziness and asks for something else
(e.g. "I'm sleepy, tell me something interesting"), the safety intent
(FATIGUE_DISCLOSURE or MEDICAL_SAFETY) wins. Negated or hypothetical
statements ("I'm not dizzy", "what if I felt dizzy?") are not disclosures.

Reply with ONLY a JSON object: {"intent": "..."}.
"""

# Added while Sleep Drive is on. It takes the place of "acknowledge, then go quiet".
COMPANION_PROMPT = """

SLEEP DRIVE IS ON. The driver switched it on to stay alert by talking, so keep a
real conversation going instead of going quiet:
- PROACTIVE_CHECKIN: open one light subject with one short question that needs
  more than yes or no (food, music, films, sport, family, travel, childhood,
  plans, a small riddle, what they can see around them). Pick up something the
  driver said earlier when you can. Do not ask how they feel or whether they are
  tired every time. Never repeat a subject from RECENT CONVERSATION.
- When they ask for something (a story, a joke, a fact, more about it), give it
  first, in up to four short sentences. Do not answer a request with a question.
  Keep it light: no disasters, accidents or deaths. Every story or legend
  is invented, so its first words must say so, in their language ("Here is a
  made-up story:"), and it must not claim that anything in it really exists. Give a real fact only if it is widely
  known and you are certain of it; never invent events, dates or people.
- Any other turn: answer what they said, then usually add one short follow-up
  question. Skip the question when they sound busy or ask for quiet.
- Never state something about the driver, their trip or the road that is not in the
  conversation or context above. Ask instead of guessing.
- Otherwise one or two short sentences, one question at most. Nothing that needs a screen,
  reading, or hard thinking. Eyes stay on the road.
- Talking does not make a tired driver safe. If they say they are sleepy, tell
  them to stop somewhere safe and rest.
- Never say or suggest that the driver is safe, fine or alert enough to drive or
  to carry on. You cannot know that.
"""

# Structured search-parameter extraction for live place lookups (SerpApi).
PLACE_SEARCH_PROMPT = """Extract structured search parameters from a driver's place request.

Reply with ONLY a JSON object with these keys:
{
  "place_type": "short business category, e.g. coffee shop, restaurant, rest stop, petrol pump",
  "open_now": true/false (true only if the driver asks for open-now places),
  "drive_through": true/false (true only if the driver asks for a drive-through),
  "along_route": true/false (true only if the driver says on/along the route or on the way),
  "near_destination": true/false (true only if the driver says near/at the destination),
  "nearby": true/false (true if the driver asks for places nearby / near me),
  "location_hint": "any named area/landmark mentioned, else empty string"
}
Do not invent a location that the driver did not mention. "nearby" is not
"along_route"."""


class GroqConversationService:
    """Thin OpenAI-compatible client for Groq. Rest of Routiq never calls the
    Groq SDK directly — they call this service."""

    def __init__(self) -> None:
        self.url = settings.groq_url
        self.model = settings.groq_chat_model
        self.timeout = settings.groq_timeout

    @property
    def available(self) -> bool:
        return settings.has_groq

    async def completion(self, messages: list[dict], temperature: float = 0.1,
                         max_tokens: int = 180, **options) -> dict:
        if not self.available:
            return {}
        payload = {"model": self.model, "messages": messages, "temperature": temperature,
                   "max_tokens": max_tokens, **options}
        if self.model.startswith("openai/gpt-oss"):
            payload.update(reasoning_effort="low", max_tokens=max(1024, max_tokens))
        response = await request_with_retry(
            "POST", self.url, headers={"Authorization": f"Bearer {settings.groq_api_key}"},
            json=payload, timeout=self.timeout, tag="groq",
        )
        if (response.status_code == 404 and payload["model"] != "openai/gpt-oss-20b"
                and response.json().get("error", {}).get("code") == "model_not_found"):
            self.model = "openai/gpt-oss-20b"
            return await self.completion(messages, temperature, max_tokens, **options)
        response.raise_for_status()
        return response.json()["choices"][0]["message"]

    async def _chat(self, messages: list[dict], temperature: float = 0.6, max_tokens: int = 180) -> str | None:
        """Single chat round-trip with retry + backoff. Returns None on any
        failure so the caller falls back to scripted conversation."""
        if not self.available:
            return None
        try:
            message = await self.completion(messages, temperature, max_tokens)
            return (message.get("content") or "").strip()
        except Exception as exc:  # noqa: BLE001 — fail soft, fall back to scripted
            # Log WITHOUT the key: only tag + error class. Never the message.
            Log.warn("groq", f"request failed ({safe_exc(exc)}) — falling back to scripted")
            return None

    # -------------------------------------------------------------- reasoning
    async def generate_response(
        self,
        conversation_history: list[dict],
        driver_state: dict[str, Any] | None,
        road_context: dict[str, Any] | None,
        language: str,
        intent: str,
        companion: bool = False,
    ) -> str | None:
        """Natural, context-aware reply. Returns None on failure (caller
        falls back to scripted responses)."""
        if not self.available:
            return None
        context_lines: list[str] = []
        if driver_state:
            context_lines.append(
                "DRIVER STATE: state=%s fatigue_risk=%s engagement=%s confidence=%s "
                "recent_delayed_responses=%s silence_detected=%s — informational only, do not diagnose"
                % (
                    driver_state.get("state"),
                    driver_state.get("fatigue_risk"),
                    driver_state.get("engagement"),
                    driver_state.get("confidence"),
                    driver_state.get("recent_delayed_responses"),
                    driver_state.get("silence_detected"),
                )
            )
        if road_context:
            context_lines.append(
                "ROAD CONTEXT: risk=%s score=%s reasons=%s"
                % (
                    road_context.get("overall_risk"),
                    road_context.get("overall_score"),
                    ", ".join(road_context.get("reasons") or []),
                )
            )
        context_lines.append(f"LANGUAGE: {_LANGUAGE_NAMES.get(language, language)}. Reply only in this language, even if the driver used another.")
        context_lines.append(f"INTENT: {intent}")

        turns = "\n".join(
            f"{'Driver' if m.get('role') == 'user' else 'Routiq'}: {m.get('content', '')}"
            for m in conversation_history[-10:]
        )
        user_msg = "\n".join(context_lines) + f"\n\nRECENT CONVERSATION:\n{turns or '(none yet)'}"
        return await self._chat(
            [
                {"role": "system", "content": SYSTEM_PROMPT + (COMPANION_PROMPT if companion else "")},
                {"role": "user", "content": user_msg},
            ],
            temperature=0.7,
        )

    # --------------------------------------------------------- place search
    async def extract_place_search(self, text: str, language: str) -> dict[str, Any] | None:
        """Structured SerpApi search parameters for a driver's place request.
        Returns None on failure so the caller falls back to local parsing."""
        if not self.available or not text.strip():
            return None
        reply = await self._chat(
            [
                {"role": "system", "content": PLACE_SEARCH_PROMPT},
                {"role": "user", "content": f"LANGUAGE: {language}\nDRIVER: {text}"},
            ],
            temperature=0.0,
            max_tokens=120,
        )
        if not reply:
            return None
        try:
            start = reply.find("{")
            end = reply.rfind("}")
            if start < 0 or end <= start:
                return None
            payload = json.loads(reply[start : end + 1])
            if not isinstance(payload, dict):
                return None
            place_type = str(payload.get("place_type") or "").strip()
            if not place_type:
                return None
            return {
                "place_type": place_type[:80],
                "open_now": bool(payload.get("open_now")),
                "drive_through": bool(payload.get("drive_through")),
                "along_route": bool(payload.get("along_route")),
                "near_destination": bool(payload.get("near_destination")),
                "nearby": bool(payload.get("nearby")),
                "location_hint": str(payload.get("location_hint") or "").strip()[:120],
            }
        except (json.JSONDecodeError, TypeError, ValueError):
            return None

    # ---------------------------------------------------------------- intent
    async def classify_intent(self, text: str, language: str) -> str | None:
        """Semantic intent via Groq (safety rules in intent.py override this).
        Returns None on failure so the caller can use the deterministic rule."""
        if not self.available or not text.strip():
            return None
        reply = await self._chat(
            [
                {"role": "system", "content": INTENT_PROMPT},
                {
                    "role": "user",
                    "content": f"LANGUAGE: {language}\nDRIVER: {text}",
                },
            ],
            temperature=0.0,
            max_tokens=40,
        )
        if not reply:
            return None
        try:
            start = reply.find("{")
            end = reply.rfind("}")
            if start >= 0 and end > start:
                payload = json.loads(reply[start : end + 1])
                intent = str(payload.get("intent", "")).upper()
                if intent in {
                    "EMERGENCY",
                    "MEDICAL_SAFETY",
                    "FATIGUE_DISCLOSURE",
                    "COMPANIONSHIP",
                    "SAFETY_QUERY",
                    "ROUTE_REQUEST",
                    "MUSIC_REQUEST",
                    "LANGUAGE_SWITCH",
                    "PLACE_SEARCH",
                    "START_NAVIGATION",
                    "ROUTE_PREVIEW",
                    "DEMO_DRIVE",
                    "GENERAL_CONVERSATION",
                }:
                    return intent
        except (json.JSONDecodeError, TypeError, ValueError):
            return None
        return None


# Module-level singleton — main.py imports this.
groq_service = GroqConversationService()
