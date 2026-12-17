"""SQLite job queue. A small JSON document per project keeps library reads atomic."""

import json
import os
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = Path(os.getenv("PHOTOSYNTH_DATA", ROOT / "data")).expanduser().resolve()
DIST = ROOT / "dist"


def uid():
    return uuid.uuid4().hex


def now():
    return datetime.now(UTC).isoformat()


@contextmanager
def transaction(write=False):
    db = sqlite3.connect(DATA / "library.sqlite", timeout=20)
    try:
        with db:
            if write:
                db.execute("BEGIN IMMEDIATE")
            yield db
    finally:
        db.close()


def initialize():
    DATA.mkdir(parents=True, exist_ok=True)
    with transaction() as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript("""
        CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, project TEXT NOT NULL, doc TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS by_project ON jobs(project);
        """)
        for (job,) in db.execute(
            "SELECT doc FROM jobs WHERE json_extract(doc,'$.status')='running'"
        ).fetchall():
            save_job(db, dict(json.loads(job), status="queued", stage="正在从缓存恢复"))


def read(db, table, key):
    result = db.execute(f"SELECT doc FROM {table} WHERE id=?", (key,)).fetchone()
    if not result:
        raise LookupError("找不到作品或任务")
    return json.loads(result[0])


def save_project(db, p):
    p["updated"] = now()
    db.execute("INSERT OR REPLACE INTO projects VALUES(?,?)", (p["id"], json.dumps(p)))


def save_job(db, job):
    db.execute(
        """INSERT INTO jobs VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc""",
        (job["id"], job["project"], json.dumps(job)),
    )


def new_project(title, mode):
    project = dict(
        id=uid(),
        title=title,
        mode=mode,
        created=now(),
        assets=[],
        order=[],
        highlights=[],
        ready=False,
        job=None,
    )
    (DATA / project["id"] / "input").mkdir(parents=True)
    with transaction(True) as db:
        save_project(db, project)
    return project


def public_project(db, p):
    p = p.copy()
    p.pop("generation", None)
    if p["job"]:
        p["job"] = read(db, "jobs", p["job"])
    if p.get("start") or p["order"]:
        cover = p.get("start") or p["order"][0]
        p["cover"] = f"/api/projects/{p['id']}/input/{cover}.jpg"
    return p


def active(db, p):
    return p["job"] and read(db, "jobs", p["job"])["status"] in (
        "running",
        "queued",
        "paused",
    )


def invalidate(p):
    for k in ("generation", "report", "start"):
        p.pop(k, None)
    p.update(ready=False, highlights=[], job=None)


def queue(db, p, backend="auto", refine=True):
    job = dict(
        id=uid(),
        project=p["id"],
        status="queued",
        progress=0,
        stage="等待重建",
        backend=backend,
        refine=refine,
    )
    save_job(db, job)
    p["job"] = job["id"]
    save_project(db, p)
    return job
