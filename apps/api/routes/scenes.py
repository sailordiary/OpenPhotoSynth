from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

from reconstruction.export.static import DEPENDENCY_LICENSES, pack

from .. import store
from ..scenes import current, manifest

router = APIRouter()


@router.get("/api/projects/{pid}/scene")
def scene(pid: str):
    return manifest(*current(pid), local=True)


@router.get("/api/projects/{pid}/scene/{name:path}")
def asset(pid: str, name: str):
    _, directory = current(pid)
    file = (directory / name).resolve()
    if not file.is_relative_to(directory) or not file.is_file():
        raise HTTPException(404)
    return FileResponse(file, headers={"Cache-Control": "private, no-cache"})


@router.get("/api/projects/{pid}/export")
@router.post("/api/projects/{pid}/export")
def export(pid: str):
    p, directory = current(pid)
    if not all(
        (store.DIST / name).is_file()
        for name in ("player.html", ".vite/manifest.json", DEPENDENCY_LICENSES)
    ):
        raise HTTPException(503, "请先运行 npm run build 构建独立播放器")
    file = pack(manifest(p, directory), directory, store.DIST, store.DATA)
    return FileResponse(
        file,
        media_type="application/zip",
        filename=f"{p['title']}.zip",
        background=BackgroundTask(file.unlink, missing_ok=True),
    )
