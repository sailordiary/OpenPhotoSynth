"""Submit local research photos/video through the same HTTP workflow as the web studio."""

import argparse
import io
import json
import random
import time
from pathlib import Path

import httpx
from PIL import Image, ImageOps


def submit(client, args):
    project = (
        client.post("/api/projects", json={"title": args.title, "mode": args.mode})
        .raise_for_status()
        .json()
    )
    url = "/api/projects/" + project["id"]
    print(url, flush=True)
    files = sorted(args.source.glob("*")) if args.source.is_dir() else [args.source]
    files = [
        f
        for f in files
        if f.suffix.lower()
        in (
            ".jpeg",
            ".jpg",
            ".webp",
            ".png",
            ".mp4",
            ".mkv",
            ".mov",
            ".avi",
            ".webm",
            ".tif",
            ".tiff",
        )
    ]
    if args.shuffle:
        random.Random(42).shuffle(files)
    files = files[args.begin : args.end : args.step]
    started = time.monotonic()
    count = 0
    for offset in range(0, len(files), 20):
        batch = []
        for file in files[offset : offset + 20]:
            if args.resize:
                with Image.open(file) as im:
                    im.draft("RGB", (args.resize, args.resize))
                    decoded = ImageOps.exif_transpose(im)
                    decoded.thumbnail((args.resize, args.resize))
                    buf = io.BytesIO()
                    decoded.convert("RGB").save(buf, "JPEG", quality=95)
                    data = buf.getvalue()
            else:
                data = file.read_bytes()
            batch.append(("files", (file.name, data)))
        count += len(client.post(url + "/assets", files=batch).raise_for_status().json())
        print("Imported", count, flush=True)
        if args.limit and count >= args.limit:
            break
    if args.limit:
        if count < args.limit:
            raise RuntimeError(f"Only {count} unique views")
        order = client.get(url).json()["order"][: args.limit]
        client.patch(url, json={"order": order}).raise_for_status()
    job = (
        client.post(url + "/jobs", json={"backend": args.backend, "refine": not args.fast})
        .raise_for_status()
        .json()
    )
    last = None
    while job["status"] in ("queued", "running", "paused"):
        if last != job["stage"]:
            print(
                f"{time.monotonic() - started:.1f}s {job['progress']}% {job['stage']}", flush=True
            )
            last = job["stage"]
        time.sleep(1)
        job = client.get("/api/jobs/" + job["id"]).raise_for_status().json()
    if job["status"] != "done":
        raise RuntimeError(str(job))
    scene = client.get(url + "/scene").raise_for_status().json()
    print(
        json.dumps(
            dict(
                id=project["id"],
                elapsedSec=round(time.monotonic() - started, 2),
                synthiness=scene["synthiness"],
                report=scene["report"],
            ),
            ensure_ascii=False,
        )
    )
    return project["id"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("title")
    parser.add_argument("mode", choices=("classic", "spin", "panorama", "walk", "wall"))
    parser.add_argument("--url", default="http://127.0.0.1:8766")
    parser.add_argument(
        "--backend", choices=("auto", "geometry", "solv3r", "loopmap"), default="auto"
    )
    parser.add_argument("--fast", action="store_true", help="Skip BAE and MoGe")
    parser.add_argument(
        "--shuffle", action="store_true", help="Seed 42, for unordered collection tests"
    )
    parser.add_argument("--begin", type=int, default=0)
    parser.add_argument("--end", type=int)
    parser.add_argument("--step", type=int, default=1)
    parser.add_argument("--resize", type=int, help="Resize benchmark images before uploading")
    parser.add_argument("--limit", type=int, help="Stop after N distinct images")
    args = parser.parse_args()
    with httpx.Client(base_url=args.url, timeout=600, trust_env=False) as client:
        submit(client, args)


if __name__ == "__main__":
    main()
