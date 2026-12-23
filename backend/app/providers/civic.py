"""Transactional community evidence. Reporter digests never enter public models."""
from __future__ import annotations

import hashlib
from io import BytesIO

from PIL import Image, ImageOps
import secrets
import sqlite3
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from fastapi import HTTPException

from app.config import settings
from app.models import Hazard, HazardIn, HazardVote, HAZARD_LABELS, RoadObservation
from app.providers.routing import haversine_km
from app.storage import JsonStore


def iso(timestamp):
    return datetime.fromtimestamp(timestamp, timezone.utc).isoformat()


def valid_fix(timestamp, accuracy):
    return (timestamp is not None and accuracy is not None
            and -5 <= time.time() - timestamp / 1000 <= 45
            and 0 <= accuracy <= settings.civic_accuracy_m)


def lifetime(category):
    return 3600 * settings.civic_expiry_hours.get(category, settings.civic_expiry_hours["other"])


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def road_photo(upload):
    if not upload.size or upload.size > 8 * 1024 * 1024:
        raise HTTPException(413, "Each photo must be between 1 byte and 8 MB")
    try:
        with Image.open(upload.file, formats=["JPEG", "PNG", "WEBP"]) as image:
            if image.width * image.height > 25000000 or getattr(image, "is_animated", False):
                raise HTTPException(422, "Use a still image up to 25 megapixels")
            image.thumbnail((1600, 1600))
            clean = ImageOps.exif_transpose(image).convert("RGB")
            clean.info.clear()
            output = BytesIO()
            clean.save(output, format="JPEG", quality=82)
            return output.getvalue()
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as exc:
        raise HTTPException(422, "Invalid JPEG, PNG or WebP photo") from exc


class CivicStore:
    def __init__(self, path, legacy=None):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.db() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS participants(id TEXT PRIMARY KEY);
                CREATE TABLE IF NOT EXISTS reports(
                    id TEXT PRIMARY KEY, payload TEXT NOT NULL, reporter TEXT NOT NULL,
                    last REAL NOT NULL, expires REAL NOT NULL, resolved INTEGER DEFAULT 0);
                CREATE INDEX IF NOT EXISTS active_reports ON reports(resolved, expires);
                CREATE TABLE IF NOT EXISTS photos(
                    id TEXT PRIMARY KEY, report TEXT NOT NULL, jpeg BLOB NOT NULL);
                CREATE INDEX IF NOT EXISTS report_photos ON photos(report);
                CREATE TABLE IF NOT EXISTS votes(
                    report TEXT, voter TEXT, action TEXT, PRIMARY KEY(report,voter));
            """)
            if legacy and Path(legacy).exists() and not db.execute("PRAGMA user_version").fetchone()[0]:
                for row in JsonStore(legacy, []).get():
                    h = Hazard.model_validate(row)
                    created = datetime.fromisoformat(h.reported_at).timestamp()
                    db.execute("INSERT OR IGNORE INTO reports VALUES(?,?,?,?,?,0)",
                               (h.id, h.model_dump_json(), "legacy", created, created + lifetime(h.type)))
            db.execute("PRAGMA user_version=1")

    @contextmanager
    def db(self, write=False):
        db = None
        try:
            db = sqlite3.connect(self.path)
            db.row_factory = sqlite3.Row
            with db:
                if write:
                    db.execute("BEGIN IMMEDIATE")
                yield db
        except sqlite3.Error as exc:
            raise HTTPException(503, "Community reports temporarily unavailable") from exc
        finally:
            if db is not None:
                db.close()

    def enroll(self):
        token = secrets.token_urlsafe(32)
        with self.db(True) as db:
            db.execute("INSERT INTO participants VALUES(?)", (digest(token),))
        return token

    def identity(self, authorization):
        token = authorization.removeprefix("Bearer ")
        if token != authorization and len(token) == 43:
            key = digest(token)
            with self.db() as db:
                if db.execute("SELECT 1 FROM participants WHERE id=?", (key,)).fetchone():
                    return key
        raise HTTPException(401, "Civic Pulse credential required")

    @staticmethod
    def _read(db, now, report_id=None):
        where = "id=?" if report_id else "resolved=0 AND expires>?"
        rows = db.execute(f"""
            SELECT reports.*, count(CASE WHEN action='confirm' THEN 1 END) AS positives,
                   count(CASE WHEN action='dispute' THEN 1 END) AS negatives
            FROM reports LEFT JOIN votes ON id=report WHERE {where} GROUP BY id
        """, (report_id or now,))
        for row in rows:
            h = Hazard.model_validate_json(row["payload"])
            h.confirmations, h.disputes = row["positives"], row["negatives"]
            h.expires_at = iso(row["expires"])
            if h.confirmations:
                h.last_confirmed_at = iso(row["last"])
            h.status = ("resolved" if row["resolved"] else "expired" if now >= row["expires"]
                        else "corroborated" if h.confirmations > h.disputes else "unverified")
            # Unvalidated heuristic: bounded evidence, discounted for disputes and age.
            remaining = max(0, min(1, (row["expires"] - now) / (row["expires"] - row["last"])))
            support = min(.95, .35 + .22 * h.confirmations) / (1 + .6 * h.disputes)
            h.confidence = 0 if h.status == "resolved" else round(support * remaining, 4)
            yield h, row["reporter"]

    def active(self):
        with self.db() as db:
            return [h for h, _ in self._read(db, time.time())]

    def photo(self, photo_id):
        with self.db() as db:
            row = db.execute("""SELECT jpeg FROM photos JOIN reports ON reports.id=photos.report
                                WHERE photos.id=? AND resolved=0 AND expires>?""",
                             (photo_id, time.time())).fetchone()
        if not row:
            raise HTTPException(404, "Photo unavailable")
        return row[0]

    @staticmethod
    def _observe(db, h, description, photos, now):
        # Keep image bytes out of route and map responses. Retry uploads are idempotent.
        ids = [hashlib.sha256(h.id.encode() + data).hexdigest() for data in photos]
        known = {key for item in h.observations for key in item.photos}
        fresh = {key: data for key, data in zip(ids, photos) if key not in known}
        if not fresh and (not description or description == h.description or
                          any(item.description == description for item in h.observations)):
            return
        if len(h.observations) >= 10 or len(known) + len(fresh) > 12:
            raise HTTPException(409, "This report has reached its attachment limit")
        db.executemany("INSERT INTO photos VALUES(?,?,?)",
                       [(key, h.id, data) for key, data in fresh.items()])
        h.observations.append(RoadObservation(description=description, photos=list(fresh), created_at=iso(now)))
        db.execute("UPDATE reports SET payload=? WHERE id=?", (h.model_dump_json(), h.id))

    def submit(self, report: HazardIn, actor: str, photos=()):
        if len(report.description) > 300:
            raise HTTPException(422, "Description too long")
        if report.accuracy_m is not None or report.location_timestamp is not None:
            if not valid_fix(report.location_timestamp, report.accuracy_m):
                raise HTTPException(422, "Fresh, accurate GPS required")
        with self.db(True) as db:
            now = time.time()
            db.execute("DELETE FROM photos WHERE report IN (SELECT id FROM reports WHERE resolved=1 OR expires<=?)", (now,))
            candidates = [(haversine_km((h.lat, h.lon), (report.lat, report.lon)) * 1000, h)
                          for h, _ in self._read(db, now) if h.type == report.type]
            if candidates:
                distance, h = min(candidates, key=lambda item: item[0])
                if distance <= settings.civic_merge_m:
                    self._observe(db, h, report.description.strip(), photos, now)
                    # Manual pins can deduplicate but cannot count as observations.
                    if report.accuracy_m is None:
                        return h
                    return self._vote(db, h.id, actor, "confirm", now)
            h = Hazard(**report.model_dump(exclude={"location_timestamp"}),
                       id="u-" + secrets.token_hex(12), reported_at=iso(now))
            h.description = h.description.strip() or HAZARD_LABELS[h.type]
            db.execute("INSERT INTO reports VALUES(?,?,?,?,?,0)",
                       (h.id, h.model_dump_json(), actor, now, now + lifetime(h.type)))
            self._observe(db, h, report.description.strip(), photos, now)
            return next(self._read(db, now, h.id))[0]

    def vote(self, report_id: str, vote: HazardVote, actor: str):
        if not valid_fix(vote.location_timestamp, vote.accuracy_m):
            raise HTTPException(422, "Fresh, accurate GPS required")
        with self.db(True) as db:
            now = time.time()
            return self._vote(db, report_id, actor, vote.action, now, (vote.lat, vote.lon))

    def _vote(self, db, report_id, actor, action, now, point=None):
        h, owner = next(self._read(db, now, report_id), (None, None))
        if not h:
            raise HTTPException(404, "Unknown report")
        if h.status in ("expired", "resolved"):
            raise HTTPException(409, "Report is no longer active")
        if point and haversine_km(point, (h.lat, h.lon)) * 1000 > settings.civic_vote_m:
            raise HTTPException(422, "Too far from report")
        if actor == owner or not db.execute("INSERT OR IGNORE INTO votes VALUES(?,?,?)",
                                           (h.id, actor, action)).rowcount:
            return h
        if action == "confirm":
            db.execute("UPDATE reports SET last=?, expires=? WHERE id=?",
                       (now, now + lifetime(h.type), h.id))
        elif h.disputes + 1 >= h.confirmations + 2:
            db.execute("UPDATE reports SET resolved=1 WHERE id=?", (h.id,))
        return next(self._read(db, now, h.id))[0]

