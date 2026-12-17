import asyncio
import json
from typing import Literal

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from .. import preflight, store
from ..project_state import editable

router = APIRouter()


class Build(BaseModel):
    backend: Literal["auto", "geometry", "solv3r", "loopmap"] = "auto"
    refine: bool = True


@router.post("/api/projects/{pid}/jobs")
def build(pid: str, params: Build = Build()):
    with store.transaction(True) as db:
        p = editable(db, pid)
        if len(p["order"]) < 2:
            raise HTTPException(422, "至少需要两张不同且相互重叠的照片")
        if params.backend == "loopmap" and p["mode"] != "panorama":
            issue = preflight.loopmap_issue(preflight.device()[0])
            if issue:
                raise HTTPException(422, issue)
        return store.queue(db, p, params.backend, params.refine)


@router.get("/api/jobs/{jid}")
def job(jid: str):
    with store.transaction() as db:
        return store.read(db, "jobs", jid)


@router.get("/api/jobs/{jid}/events")
async def events(jid: str):
    job(jid)

    async def stream():
        last = None
        while True:
            try:
                current = job(jid)
            except LookupError:
                return
            if current != last:
                yield f"data: {json.dumps(current)}\n\n"
                last = current
            if current["status"] not in ("queued", "running", "paused"):
                return
            await asyncio.sleep(0.5)

    return StreamingResponse(
        stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"}
    )


@router.post("/api/jobs/{jid}/{action}")
def control(jid: str, action: Literal["pause", "resume", "cancel", "retry"]):
    states = {
        "pause": (("running", "queued"), "paused", "已暂停"),
        "resume": (("paused",), "queued", "等待恢复"),
        "cancel": (("running", "queued", "paused"), "cancelled", "已取消"),
        "retry": (("failed", "cancelled"), "queued", "正在重试"),
    }
    with store.transaction(True) as db:
        j = store.read(db, "jobs", jid)
        p = store.read(db, "projects", j["project"])
        before, after, label = states[action]
        if p["job"] != jid or j["status"] not in before:
            raise HTTPException(409, "任务状态已改变")
        j.update(status=after, stage=label)
        j.pop("error", None)
        store.save_job(db, j)
        return j
