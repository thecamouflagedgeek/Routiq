"""Road names shown to drivers are real or absent, never made up."""
import asyncio

from app.services.safety_engine import SafetyEngine


def test_unnamed_stretches_are_named_by_position():
    # Open sea west of Mumbai: no dataset road can match here.
    a = [[19.00, 72.00], [19.01, 72.00]]
    b = [[19.01, 72.00], [19.03, 72.00]]
    segments = asyncio.run(SafetyEngine().score_route_async(a + b[1:], [a, b]))
    assert [s.name for s in segments] == ["Km 0.0 to 1.1", "Km 1.1 to 3.3"]
