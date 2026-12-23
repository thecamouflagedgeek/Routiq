"""Which voice speaks, and what happens when it cannot."""
import asyncio
from unittest.mock import AsyncMock, patch

from app import main


def _slow(*_):
    return asyncio.sleep(5, {"source": "elevenlabs"})


def _speak(language, eleven=True, sarvam=True):
    main._spoken.clear()
    said = lambda name, ok: AsyncMock(return_value={"source": name} if ok else None)
    with patch.object(main, "elevenlabs_service") as e, patch.object(main, "sarvam_service") as s:
        e.available = s.available = True
        s.translate = AsyncMock(return_value="नमस्ते")
        e.synthesize, s.synthesize = said("elevenlabs", eleven), said("sarvam", sarvam)
        result = asyncio.run(main._speech("hello", language))[1]
    return result and result["source"]


def test_each_language_gets_the_voice_that_is_clear_in_it():
    assert _speak("en-IN") == _speak("hi-IN") == "elevenlabs"
    assert _speak("ta-IN") == _speak("te-IN") == "sarvam"


def test_the_other_voice_takes_over():
    assert _speak("hi-IN", eleven=False) == "sarvam"
    assert _speak("te-IN", sarvam=False) == "elevenlabs"
    assert _speak("en-IN", eleven=False, sarvam=False) is None


def test_a_slow_voice_does_not_use_up_the_time():
    main._spoken.clear()
    with patch.object(main, "elevenlabs_service") as e, patch.object(main, "sarvam_service") as s, \
            patch.object(main, "_VOICE_WAIT_S", .02):
        e.synthesize, s.synthesize = _slow, AsyncMock(return_value={"source": "sarvam"})
        assert asyncio.run(main._speech("hello", "en-IN"))[1]["source"] == "sarvam"


def test_a_repeated_direction_is_not_paid_for_twice():
    main._spoken.clear()
    with patch.object(main, "elevenlabs_service") as e:
        e.synthesize = AsyncMock(return_value={"source": "elevenlabs"})
        for _ in range(3):
            asyncio.run(main._speech("Turn right.", "en-IN"))
        assert e.synthesize.await_count == 1


def _voiced(text, language, translated):
    main._spoken.clear()
    with patch.object(main, "elevenlabs_service") as e, patch.object(main, "sarvam_service") as s:
        e.synthesize = s.synthesize = AsyncMock(return_value={"source": "sarvam"})
        s.translate = AsyncMock(return_value=translated)
        asyncio.run(main._speech(text, language))
        return e.synthesize.await_args.args, s.translate.await_count


def test_english_lines_are_spoken_in_the_chosen_language():
    assert _voiced("Turn left onto SV Road.", "ta-IN", "இடதுபுறம் திரும்புங்கள்.") == (("இடதுபுறம் திரும்புங்கள்.", "ta-IN"), 1)
    # An English line with a local name in it is still an English line.
    assert _voiced("Turn left onto स्वामी विवेकानंद मार्ग.", "hi-IN", "बाएँ मुड़ें।")[1] == 1
    # Already in that language, or English was chosen.
    assert _voiced("आगे HP पेट्रोल पंप है।", "hi-IN", None) == (("आगे HP पेट्रोल पंप है।", "hi-IN"), 0)
    assert _voiced("Stop now.", "en-IN", None) == (("Stop now.", "en-IN"), 0)


def test_a_warning_is_said_in_english_when_it_cannot_be_translated():
    assert _voiced("Wake up! Answer me.", "ta-IN", None)[0] == ("Wake up! Answer me.", "en-IN")


def test_any_spoken_language_is_understood():
    def heard(first, english):
        with patch.object(main, "sarvam_service") as s:
            s.transcribe = AsyncMock(return_value=english)
            return asyncio.run(main._understood(b"wav", first)), s.transcribe.await_count
    tamil = {"transcript": "எனக்கு தூக்கம் வருகிறது", "language_code": "ta-IN"}
    assert heard(tamil, {"transcript": "I am feeling sleepy."}) == ("I am feeling sleepy.", 1)
    assert heard(tamil, None) == (tamil["transcript"], 1)
    assert heard({"transcript": "मुझे नींद आ रही है", "language_code": "hi-IN"}, None) == ("मुझे नींद आ रही है", 0)
    assert heard({"transcript": "", "language_code": "ta-IN"}, None) == ("", 0)
