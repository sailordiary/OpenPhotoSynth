#!/usr/bin/env python3
"""Compare reconstruction backends on the same saved project's photos with cold caches."""

import argparse
import fcntl
import json
import os
import resource
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import traceback
from collections import Counter
from contextlib import closing
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
BACKENDS = ("solv3r", "loopmap")


def write_json(path, value):
    f = tempfile.NamedTemporaryFile(dir=path.parent, mode="w", encoding="utf-8", delete=False)
    temp = Path(f.name)
    try:
        with f:
            json.dump(value, f, indent=2, ensure_ascii=False, allow_nan=False)
            f.write("\n")
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def load_inputs(data, project_id, limit):
    database = (data / "library.sqlite").as_uri() + "?mode=ro"
    with closing(sqlite3.connect(database, uri=True, timeout=20)) as db:
        row = db.execute("SELECT doc FROM projects WHERE id=?", (project_id,)).fetchone()
    if row is None:
        raise ValueError(f"Project {project_id!r} is missing from {data / 'library.sqlite'}")
    saved = json.loads(row[0])
    order = saved["order"][:limit]
    if len(order) < 2:
        raise ValueError("At least two photos are required")
    assets = {asset["id"]: asset for asset in saved["assets"]}
    project = dict(
        id=project_id,
        title=saved["title"],
        mode=saved["mode"],
        order=order,
        assets=[assets[key] for key in order],
        highlights=[key for key in saved["highlights"] if key in order],
        start=saved.get("start") if saved.get("start") in order else None,
    )
    inputs = data / project_id / "input"
    files = {}
    for key in order:
        for suffix in (".jpg", "-thumb.jpg"):
            name = key + suffix
            stat = (inputs / name).stat()
            files[name] = [stat.st_size, stat.st_mtime_ns]
    return project, inputs, files


def snapshot_inputs(inputs, files, destination):
    destination.mkdir()
    # The exporter hard-links normalized photos into the scene. Give it private copies.
    for name, expected in files.items():
        source = inputs / name
        shutil.copy2(source, destination / name)
        stat = source.stat()
        if [stat.st_size, stat.st_mtime_ns] != expected:
            raise ValueError(f"Photo changed while preparing the benchmark: {source}")


def backend_result(scene, requested):
    report = scene["report"]
    actual = report["backend"]
    methods = {name.strip().casefold() for name in actual.split("+")}
    if scene["mode"] == "panorama" and requested not in methods:
        fallback = "not-applicable"
    elif requested not in methods:
        fallback = "full"
    else:
        fallback = "partial" if len(methods) > 1 else "none"
    groups = Counter(photo["group"] for photo in scene["photos"] if photo["group"] >= 0)
    return {
        "actualBackend": actual,
        "fallback": fallback,
        "registration": {
            "registered": report["registered"],
            "unregistered": report["total"] - report["registered"],
            "total": report["total"],
            "groups": report["groups"],
            "groupSizes": dict(sorted(groups.items())),
            "largestGroup": report["largestGroup"],
            "depthViews": report["depthViews"],
            "points": report["points"],
        },
        "reprojection": {
            "medianPx": report.get("reprojectionMedianPx"),
            "p90Px": report.get("reprojectionP90Px"),
            "observations": report.get("reprojectionObservations"),
        },
        "report": report,
    }


def torch_memory():
    torch = sys.modules.get("torch")
    if torch is None or not torch.cuda.is_initialized():
        return {}
    return {
        "peakTorchAllocatedMiB": round(torch.cuda.max_memory_allocated() / 2**20, 2),
        "peakTorchReservedMiB": round(torch.cuda.max_memory_reserved() / 2**20, 2),
    }


def worker(config_path, attempt, backend):
    config = read_json(config_path)
    project = config["project"]
    inputs = attempt / "input"
    scene_path = attempt / "scene" / "scene.json"
    result = {"requestedBackend": backend, "status": "failed", "stage": "solve"}
    last = -1

    def progress(fraction, stage):
        nonlocal last
        percent = round(100 * fraction)
        now = time.monotonic()
        if now - last >= 0.25 or percent == 100:
            print(f"{percent:3d}% {stage}", flush=True)
            last = now

    started = time.monotonic()
    try:
        print(
            f"{project['title']} · {project['mode']} · {backend} · {len(project['order'])} photos"
        )
        from reconstruction.geometry import solve

        cache = attempt / "cache"
        cache.mkdir()
        geometry = solve(
            [inputs / f"{key}.jpg" for key in project["order"]],
            project["mode"],
            backend,
            config["refine"],
            cache,
            progress,
        )
        result["solveSeconds"] = round(time.monotonic() - started, 3)
        result.update(torch_memory())
        result["stage"] = "export"
        export_started = time.monotonic()
        from reconstruction.export.scene import build_scene

        scene = build_scene(project, inputs, scene_path.parent, geometry, progress)
        result["buildSceneSeconds"] = round(time.monotonic() - export_started, 3)
        result.update(backend_result(scene, backend))
        result["stage"] = "landmarks"
        fixture = read_json(HERE / "park-landmarks.json")
        park_photos = {name for group in fixture["originalGroups"].values() for name in group}
        if park_photos <= {photo["name"] for photo in scene["photos"]}:
            from check_landmarks import compare

            landmark_report = compare(str(scene_path), fixture)
            write_json(attempt / "landmarks.json", landmark_report)
            result["landmarks"] = {
                key: value
                for key, value in landmark_report.items()
                if key not in {"scene", "sceneReport", "landmarks", "missingObservations"}
            }
            result["landmarks"]["missingObservationCount"] = len(
                landmark_report["missingObservations"]
            )
        result["status"] = "done"
        result.pop("stage")
    except Exception as error:
        result["error"] = str(error) or type(error).__name__
        traceback.print_exc()
    result["peakHostMiB"] = round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024, 2)
    write_json(attempt / "worker.json", result)
    return int(result["status"] != "done")


def sample_cuda_mib(command, pid):
    sample = subprocess.run(
        [command, "--query-compute-apps=pid,used_gpu_memory", "--format=csv,noheader,nounits"],
        capture_output=True,
        text=True,
        timeout=1,
        check=True,
    )
    values = []
    for line in sample.stdout.splitlines():
        process, _, memory = line.partition(",")
        if process.strip() == str(pid) and memory.strip().isdigit():
            values.append(int(memory))
    return sum(values) if values else None


def run_backend(output, config, inputs, backend):
    directory = output / backend
    directory.mkdir(exist_ok=True)
    attempt = Path(tempfile.mkdtemp(prefix="run-", dir=directory))
    relative = attempt.relative_to(output)
    log = attempt / "run.log"
    peak_cuda = None
    command = shutil.which("nvidia-smi")
    print(f"{backend}: {log}", flush=True)
    with log.open("w", encoding="utf-8") as stream:
        try:
            snapshot_inputs(inputs, config["files"], attempt / "input")
            started = time.monotonic()
            with subprocess.Popen(
                [
                    sys.executable,
                    __file__,
                    "_worker",
                    str(output / "comparison.json"),
                    str(attempt),
                    backend,
                ],
                cwd=ROOT,
                env=dict(os.environ, OMP_NUM_THREADS="4", OPENBLAS_NUM_THREADS="1"),
                stdout=stream,
                stderr=subprocess.STDOUT,
            ) as process:
                try:
                    while command is not None and process.poll() is None:
                        try:
                            process.wait(timeout=0.2)
                        except subprocess.TimeoutExpired:
                            try:
                                used = sample_cuda_mib(command, process.pid)
                                if used is not None:
                                    peak_cuda = max(peak_cuda or 0, used)
                            except OSError, subprocess.SubprocessError:
                                command = None
                    code = process.wait()
                except KeyboardInterrupt:
                    process.terminate()
                    raise
            elapsed = round(time.monotonic() - started, 3)
            worker_file = attempt / "worker.json"
            if worker_file.exists():
                result = read_json(worker_file)
                worker_file.unlink()
            else:
                result = {
                    "status": "failed",
                    "stage": "process",
                    "error": f"Worker exit code {code}",
                }
            result.update(workerExitCode=code, workerSeconds=elapsed)
        except Exception as error:
            traceback.print_exc(file=stream)
            result = {"status": "failed", "stage": "prepare", "error": str(error)}
        finally:
            shutil.rmtree(attempt / "input", ignore_errors=True)
            shutil.rmtree(attempt / "cache", ignore_errors=True)
    result.update(
        requestedBackend=backend, peakCudaProcessMiB=peak_cuda, log=str(relative / log.name)
    )
    if (attempt / "scene" / "scene.json").is_file():
        result["scene"] = str(relative / "scene" / "scene.json")
    if (attempt / "landmarks.json").is_file():
        result["landmarksReport"] = str(relative / "landmarks.json")
    write_json(directory / "result.json", result)
    print(f"{backend}: {result['status']} ({result.get('actualBackend') or result.get('error')})")
    return result


def run_comparison(parser, args, config, inputs, output, lock_path):
    comparison_path = output / "comparison.json"
    comparison = {**config, "results": {}}
    if comparison_path.exists():
        if not args.resume:
            parser.error(
                "comparison.json already exists. Use --resume or choose a new output directory"
            )
        previous = read_json(comparison_path)
        if any(previous.get(key) != value for key, value in config.items()):
            parser.error(
                "The saved run uses different photos or options. Choose a new output directory"
            )
        for backend in BACKENDS:
            result_file = output / backend / "result.json"
            if result_file.is_file():
                comparison["results"][backend] = read_json(result_file)
    elif any(path != lock_path for path in output.iterdir()):
        parser.error("Choose an empty output directory")
    write_json(comparison_path, comparison)
    selected = (args.backend,) if args.backend else BACKENDS
    for backend in selected:
        previous = comparison["results"].get(backend, {})
        paths = [previous.get("scene")]
        if "landmarksReport" in previous:
            paths.append(previous["landmarksReport"])
        if previous.get("status") == "done" and all(
            path and (output / path).is_file() for path in paths
        ):
            print(f"{backend}: reusing completed run")
            continue
        comparison["results"][backend] = run_backend(output, config, inputs, backend)
        write_json(comparison_path, comparison)
    print(comparison_path)
    return int(any(comparison["results"][backend]["status"] != "done" for backend in selected))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True, help="Project ID in the local library")
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument(
        "--data-dir", type=Path, default=os.getenv("PHOTOSYNTH_DATA", ROOT / "data")
    )
    parser.add_argument("--backend", choices=BACKENDS, help="Run only this backend")
    parser.add_argument("--refine", action="store_true", help="Enable the application's refinement")
    parser.add_argument("--limit", type=int, help="Use the first N photos in the saved order")
    parser.add_argument(
        "--resume", action="store_true", help="Reuse completed runs and retry failures"
    )
    args = parser.parse_args()
    if args.limit is not None and args.limit < 2:
        parser.error("--limit must be at least 2")
    data = args.data_dir.expanduser().resolve()
    output = args.output_dir.expanduser().resolve()
    if output.is_relative_to(data):
        parser.error("--output-dir must be outside the project library")
    try:
        project, inputs, files = load_inputs(data, args.project, args.limit)
    except (OSError, sqlite3.Error, ValueError, KeyError) as error:
        parser.error(str(error))
    config = {
        "version": 1,
        "dataDir": str(data),
        "project": project,
        "files": files,
        "refine": args.refine,
        "cache": "cold",
    }
    output.mkdir(parents=True, exist_ok=True)
    lock_path = output / ".lock"
    with lock_path.open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            parser.error(f"Another comparison is using {output}")
        return run_comparison(parser, args, config, inputs, output, lock_path)


if __name__ == "__main__":
    if sys.argv[1:2] == ["_worker"]:
        sys.exit(worker(Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4]))
    sys.exit(main())
