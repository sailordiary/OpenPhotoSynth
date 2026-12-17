import json
import re
import shutil
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, UploadFile
from fastapi.responses import FileResponse
from PIL import Image
from pydantic import BaseModel, StringConstraints

from reconstruction.pipeline.imports import ingest

from .. import store
from ..project_state import editable

router = APIRouter()


Mode = Literal["classic", "panorama", "spin", "walk", "wall"]
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class New(BaseModel):
    title: Title
    mode: Mode


class Edit(BaseModel):
    title: Title | None = None
    mode: Mode | None = None
    order: list[str] | None = None
    start: str | None = None
    highlights: list[str] | None = None


@router.get("/api/projects")
def projects():
    with store.transaction() as db:
        return [
            store.public_project(db, json.loads(row[0]))
            for row in db.execute(
                "SELECT doc FROM projects ORDER BY json_extract(doc,'$.updated') DESC"
            )
        ]


@router.post("/api/projects")
def create(params: New):
    return store.new_project(params.title, params.mode)


@router.get("/api/projects/{pid}")
def get_project(pid: str):
    with store.transaction() as db:
        return store.public_project(db, store.read(db, "projects", pid))


@router.patch("/api/projects/{pid}")
def patch_project(pid: str, edits: Edit):
    with store.transaction(True) as db:
        p = editable(db, pid)
        delta = edits.model_dump(exclude_none=True)
        enabled = delta.get("order", p["order"])
        if not set(enabled).issubset(a["id"] for a in p["assets"]) or len(set(enabled)) != len(
            enabled
        ):
            raise HTTPException(422, "素材列表包含无效或重复的照片")
        if enabled != p["order"] or edits.mode and edits.mode != p["mode"]:
            store.invalidate(p)
        if (
            edits.start is not None
            and edits.start not in enabled
            or not set(edits.highlights or []).issubset(enabled)
            or len(set(edits.highlights or [])) != len(edits.highlights or [])
        ):
            raise HTTPException(422, "请在已选素材中设置起点和亮点")
        p.update(delta)
        store.save_project(db, p)
        return store.public_project(db, p)


@router.delete("/api/projects/{pid}")
def delete_project(pid: str):
    with store.transaction(True) as db:
        editable(db, pid)
        db.execute("DELETE FROM projects WHERE id=?", (pid,))
        db.execute("DELETE FROM jobs WHERE project=?", (pid,))
    shutil.rmtree(store.DATA / pid, ignore_errors=True)
    return {"ok": True}


@router.post("/api/projects/{pid}/assets")
def upload(pid: str, files: list[UploadFile]):
    with store.transaction() as db:
        editable(db, pid)
    submitted = []
    for file in files:
        try:
            submitted.extend(ingest(store.DATA / pid / "input", file.filename, file.file))
        except (OSError, ValueError, Image.DecompressionBombError) as exc:
            raise HTTPException(422, f"无法导入 {file.filename}，请检查素材格式或分辨率") from exc
    with store.transaction(True) as db:
        p = editable(db, pid)
        known = {a["id"]: a for a in p["assets"]}
        new = {}
        restored = False
        for asset in submitted:
            old = known.get(asset["id"])
            if old is None:
                new.setdefault(asset["id"], asset)
            elif "display" in asset and "display" not in old:
                # Same decoded pixels: recover the original without invalidating geometry.
                old.update({key: asset[key] for key in ("display", "format", "bytes", "exif")})
                restored = True
        if new:
            store.invalidate(p)
            p["assets"].extend(new.values())
            p["order"].extend(new)
        if new or restored:
            store.save_project(db, p)
        return list(new.values())


@router.get("/api/projects/{pid}/input/{name}")
def get_image(pid: str, name: str):
    if not re.fullmatch(r"[a-f0-9]{32}", pid) or not re.fullmatch(
        r"[a-f0-9]{32}(?:(?:-thumb)?\.jpg|-original\.(?:jpg|png|webp|avif|bmp|gif)|-full\.png)",
        name,
    ):
        raise HTTPException(404)
    file = store.DATA / pid / "input" / name
    if not file.is_file():
        raise HTTPException(404)
    return FileResponse(
        file,
        headers={
            "Cross-Origin-Resource-Policy": "same-origin",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, max-age=3600",
        },
    )
