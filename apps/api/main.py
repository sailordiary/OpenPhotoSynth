"""Local application assembly and worker lifecycle."""

import asyncio
import fcntl
from contextlib import asynccontextmanager, suppress
from urllib.parse import urlparse

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import store
from .preflight import health as health
from .queue import supervise
from .routes import jobs, projects, scenes


@asynccontextmanager
async def lifespan(app):
    store.DATA.mkdir(parents=True, exist_ok=True)
    # A second supervisor must not requeue work that is still active.
    with (store.DATA / ".worker.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise RuntimeError(f"另一个服务正在使用作品库 {store.DATA}") from exc
        store.initialize()
        task = asyncio.create_task(supervise())
        try:
            yield
        finally:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task


app = FastAPI(title="OpenPhotoSynth", lifespan=lifespan)
app.add_middleware(
    TrustedHostMiddleware,
    allowed_hosts=["localhost", "127.0.0.1", "testserver", "[::1]"],
)


@app.middleware("http")
async def local_only(request: Request, call_next):
    origin = request.headers.get("origin")
    if origin and urlparse(origin).hostname not in {
        "localhost",
        "127.0.0.1",
        "::1",
        "testserver",
    }:
        return JSONResponse({"detail": "仅接受本地应用请求"}, status_code=403)
    return await call_next(request)


@app.exception_handler(LookupError)
async def missing(request, exc):
    return JSONResponse({"detail": str(exc)}, status_code=404)


app.add_api_route("/api/health", health)
app.include_router(projects.router)
app.include_router(jobs.router)
app.include_router(scenes.router)

app.mount("/assets", StaticFiles(directory=store.DIST / "assets", check_dir=False), name="assets")


@app.get("/{route:path}")
def web_app(route: str):
    if route.startswith("api/") or not (store.DIST / "index.html").is_file():
        raise HTTPException(404, "页面不存在或尚未构建")
    return FileResponse(store.DIST / "index.html", headers={"Cache-Control": "no-store"})
