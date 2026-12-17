"""One worker at a time. Stop between checkpoints by ending its process, never the API."""

import asyncio
import json
import os
import sys

from . import store


def claim():
    with store.transaction(True) as db:
        row = db.execute(
            "SELECT doc FROM jobs WHERE json_extract(doc,'$.status')='queued' ORDER BY rowid LIMIT 1"
        ).fetchone()
        if row:
            job = dict(json.loads(row[0]), status="running", stage="启动重建")
            store.save_job(db, job)
            return job


async def supervise():
    while True:
        job = claim()
        if not job:
            await asyncio.sleep(0.35)
            continue
        jid = job["id"]
        proc = None
        try:
            with (store.DATA / job["project"] / f"{jid}.log").open("ab") as log:
                proc = await asyncio.create_subprocess_exec(
                    sys.executable,
                    "-u",
                    "-m",
                    "apps.api.worker",
                    jid,
                    stdout=log,
                    stderr=log,
                    cwd=store.ROOT,
                    env=dict(
                        os.environ,
                        PHOTOSYNTH_DATA=str(store.DATA),
                        OMP_NUM_THREADS="4",
                        OPENBLAS_NUM_THREADS="1",
                    ),
                )
                while proc.returncode is None:
                    with store.transaction() as db:
                        state = store.read(db, "jobs", jid)["status"]
                    if state in ("cancelled", "paused", "queued"):
                        break
                    await asyncio.sleep(0.25)
        except LookupError, OSError:
            pass
        finally:
            if proc is not None and proc.returncode is None:
                try:
                    proc.terminate()
                    await asyncio.wait_for(proc.wait(), 5)
                except TimeoutError, ProcessLookupError:
                    if proc.returncode is None:
                        proc.kill()
                        await proc.wait()
        with store.transaction(True) as db:
            try:
                old = store.read(db, "jobs", jid)
            except LookupError:
                continue
            if old["status"] == "running":
                store.save_job(
                    db,
                    dict(
                        old,
                        status="failed",
                        stage="进程退出",
                        error=f"重建进程异常退出，请查看 {jid}.log",
                    ),
                )
