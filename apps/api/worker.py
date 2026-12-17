"""Only this process imports the heavy reconstruction dependencies."""

import os
import resource
import shutil
import sys
import time
import traceback

from reconstruction.export.scene import build_scene

from . import store


def update(jid, **fields):
    with store.transaction(True) as db:
        j = store.read(db, "jobs", jid)
        if j["status"] != "running":
            raise InterruptedError
        j.update(fields)
        store.save_job(db, j)


def project_cache(folder):
    """Stage keys include the relevant inputs. Share them across edits and refinement choices."""
    cache = folder / "cache" / "shared"
    cache.mkdir(exist_ok=True, parents=True)
    marker = cache / ".indexed"
    if not marker.exists():
        # Old releases partitioned even per-image features by the full job.
        # Keep those archives in place. A failed link just means a cache miss.
        for previous in cache.parent.iterdir():
            if len(previous.name) != 24 or not previous.is_dir():
                continue
            for archive in previous.glob("*.npz"):
                try:
                    os.link(archive, cache / archive.name)
                except OSError:
                    pass
        marker.touch()
    return cache


def run(jid):
    with store.transaction() as db:
        job = store.read(db, "jobs", jid)
        project = store.read(db, "projects", job["project"])
    folder = store.DATA / project["id"]
    inputs = folder / "input"
    cache = project_cache(folder)
    start = time.monotonic()
    last = -1

    def status(value, stage):
        nonlocal last
        when = time.monotonic()
        if when - last > 0.25:
            update(jid, progress=round(max(0, min(value, 99.9)), 1), stage=stage)
            last = when

    status(0, "加载重建引擎")
    from reconstruction.geometry import solve

    solved = solve(
        [inputs / f"{key}.jpg" for key in project["order"]],
        project["mode"],
        job["backend"],
        job["refine"],
        cache,
        lambda f, msg: status(85 * f, msg),
    )
    solved["report"]["solveSeconds"] = round(time.monotonic() - start, 2)
    solved["report"]["peakHostMiB"] = round(
        resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024
    )
    if "torch" in sys.modules:
        torch = sys.modules["torch"]
        if torch.cuda.is_available():
            solved["report"]["peakCudaMiB"] = round(torch.cuda.max_memory_allocated() / 2**20)
    # Publish only completed generations. The previous one is readable during a rebuild.
    generation = store.uid()
    dest = folder / "scenes" / generation
    published = False
    try:
        scene = build_scene(
            project, inputs, dest, solved, lambda f, msg: status(85 + 14.9 * f, msg)
        )
        with store.transaction(True) as db:
            j = store.read(db, "jobs", jid)
            p = store.read(db, "projects", project["id"])
            if j["status"] != "running" or p["job"] != jid:
                raise InterruptedError
            p.update(
                ready=True,
                generation=generation,
                report=scene["report"],
                start=scene["start"],
            )
            store.save_project(db, p)
            store.save_job(db, dict(j, status="done", progress=100, stage="重建完成"))
        published = True
    finally:
        if not published:
            shutil.rmtree(dest, ignore_errors=True)


if __name__ == "__main__":
    try:
        run(sys.argv[1])
    except InterruptedError:
        pass
    except Exception as exc:
        traceback.print_exc()
        try:
            update(
                sys.argv[1],
                status="failed",
                error=str(exc)[:800] or type(exc).__name__,
                stage="重建失败",
            )
        except LookupError, InterruptedError:
            pass
