"""Assemble published scene manifests for the studio and static player."""

import json

from fastapi import HTTPException

from reconstruction.pipeline.photo_info import legacy_info

from . import store


def current(pid):
    with store.transaction() as db:
        p = store.read(db, "projects", pid)
    if not p["ready"]:
        raise HTTPException(409, "重建尚未完成")
    return p, store.DATA / pid / "scenes" / p["generation"]


def manifest(p, directory, *, local=False):
    scene = json.loads((directory / "scene.json").read_text())
    scene.update(title=p["title"], start=p["start"], highlights=p["highlights"])
    assets = {asset["id"]: asset for asset in p["assets"]}
    for photo in scene["photos"]:
        asset = assets[photo["id"]]
        if "bytes" not in photo:
            photo.update(legacy_info(directory / photo["src"]))
        if "exif" in asset:
            photo["exif"] = {k: v for k, v in asset["exif"].items() if local or k != "capturedAt"}
        if local and asset.get("display"):
            photo["original"] = f"/api/projects/{p['id']}/input/{asset['display']}"
            photo["format"] = asset["format"]
            photo["bytes"] = asset["bytes"]
            photo["losslessCopy"] = asset["display"].endswith("-full.png")
    return scene
