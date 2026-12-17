"""Exercise HTTP import, process control, scene publication and static assets."""

import io
import json
import subprocess
import time
from zipfile import ZipFile

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image, TiffImagePlugin

from apps.api import store
from apps.api.main import app
from apps.api.queue import claim
from reconstruction.export.static import DEPENDENCY_LICENSES
from reconstruction.pipeline.imports import ingest


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "DATA", tmp_path / "library")
    with TestClient(app) as http:
        yield http


@pytest.fixture(scope="module")
def web_dist(tmp_path_factory):
    vite = store.ROOT / "node_modules/vite/bin/vite.js"
    if not vite.is_file():
        pytest.skip("Run npm ci to exercise the standalone export with a production web build")
    dist = tmp_path_factory.mktemp("web-dist")
    subprocess.run(["node", str(vite), "build", "--outDir", str(dist)], cwd=store.ROOT, check=True)
    return dist


def views():
    # Physically consistent pinhole cameras rotating about a fixed centre.
    texture = np.random.default_rng(7).integers(0, 256, (720, 1281, 3), dtype=np.uint8)
    k = np.array([[1040.0, 0.0, 640.0], [0.0, 1040.0, 359.5], [0.0, 0.0, 1.0]])
    for i in range(4):
        rotation = cv2.Rodrigues(np.array([0.0, 0.075 * i, 0.0]))[0]
        projected = cv2.warpPerspective(texture, k @ rotation @ np.linalg.inv(k), (1281, 720))
        yield ("files", (f"frame{i}.jpg", cv2.imencode(".jpg", projected)[1].tobytes()))


def wait(client, jid, states):
    timeout = time.monotonic() + 45
    while time.monotonic() < timeout:
        job = client.get("/api/jobs/" + jid).json()
        if job["status"] in states:
            return job
        assert job["status"] != "failed", job
        time.sleep(0.08)
    pytest.fail(str(job))


def test_http_recovery_and_static_export(client, web_dist, monkeypatch, tmp_path):
    url = (
        "/api/projects/"
        + client.post("/api/projects", json={"title": "测试", "mode": "panorama"}).json()["id"]
    )
    assert client.post(url + "/jobs", json={}).status_code == 422
    shots = list(views())
    original = io.BytesIO()
    tags = Image.Exif()
    tags[271] = "Test Camera"
    tags[272] = "AC-2"
    tags[315] = "PRIVATE AUTHOR"
    tags[34853] = {1: "N"}
    tags[34665] = {
        33434: TiffImagePlugin.IFDRational(1, 250),
        33437: TiffImagePlugin.IFDRational(28, 10),
        34855: 400,
        36867: "2021:11:12 03:04:05",
        37380: TiffImagePlugin.IFDRational(-1, 3),
        42033: "PRIVATE SERIAL",
    }
    with Image.open(io.BytesIO(shots[0][1][1])) as image:
        image.save(original, "JPEG", exif=tags, quality=98)
    shots[0] = ("files", ("frame0.jpg", original.getvalue()))
    assets = client.post(url + "/assets", files=shots + [shots[0]]).json()
    assert len(assets) == 4
    assert client.patch(url, json={"order": ["bogus"]}).status_code == 422
    job = client.post(url + "/jobs", json={"backend": "geometry"}).json()
    jid = job["id"]
    control = f"/api/jobs/{jid}/"
    wait(client, jid, {"running"})
    assert client.post(control + "pause").json()["status"] == "paused"
    assert client.delete(url).status_code == 409
    assert client.post(control + "resume").json()["status"] == "queued"
    assert client.post(control + "cancel").json()["status"] == "cancelled"
    assert client.post(control + "retry").json()["status"] == "queued"
    assert wait(client, jid, {"done"})["progress"] == 100
    assert '"status": "done"' in client.get(control + "events").text
    scene = client.get(url + "/scene").json()
    assert scene["report"]["registered"] == 4
    assert len(scene["path"]) == 4
    p = scene["photos"][0]
    assert p["format"] == "JPEG" and p["bytes"] == len(original.getvalue())
    assert p["exif"] == dict(
        make="Test Camera",
        model="AC-2",
        iso=400,
        aperture=2.8,
        exposure=0.004,
        exposureBias=-1 / 3,
        capturedAt="2021-11-12T03:04:05",
    )
    assert client.get(p["original"]).content == original.getvalue()
    assert "PRIVATE" not in json.dumps(scene)
    assert np.allclose(np.array(p["c2w"]).reshape(4, 4)[:3, 3], 0)
    assert len(client.get(url + "/scene/" + p["depth"]).content) == np.prod(p["depthSize"]) * 4
    assert p["maxLevel"] == 2
    tile = client.get(url + "/scene/" + p["tiles"].format(z=2, x=2, y=1))
    assert Image.open(io.BytesIO(tile.content)).size == (257, 208)
    assert client.get(url + "/scene/%2e%2e/%2e%2e/library.sqlite").status_code == 404
    start = assets[2]["id"]
    assert client.patch(
        url, json={"title": "演示", "start": start, "highlights": [start]}
    ).is_success
    stale = tmp_path / "stale-web-dist"
    (stale / ".vite").mkdir(parents=True)
    (stale / ".vite/manifest.json").write_bytes((web_dist / ".vite/manifest.json").read_bytes())
    monkeypatch.setattr(store, "DIST", stale)
    assert client.post(url + "/export").status_code == 503
    monkeypatch.setattr(store, "DIST", web_dist)
    published = next((store.DATA / url.rsplit("/", 1)[-1] / "scenes").glob("*/scene.json"))
    (published.parent / "private.log").write_text("PRIVATE DEBUG OUTPUT")
    archive = client.post(url + "/export")
    archive.raise_for_status()
    with ZipFile(io.BytesIO(archive.content)) as z:
        names = set(z.namelist())
        assert z.testzip() is None
        assert {"index.html", "scene.json", p["src"], p["depth"], "LICENSE", "NOTICE"} <= names
        assert not any("sqlite" in f or "cache/" in f for f in names)
        assert "private.log" not in names
        for notice in ("LICENSE", "NOTICE"):
            assert z.read(notice) == (store.ROOT / notice).read_bytes()
        licenses = z.read(DEPENDENCY_LICENSES)
        assert licenses == (web_dist / DEPENDENCY_LICENSES).read_bytes()
        for package in (b"lucide-react", b"react", b"react-dom", b"scheduler", b"three"):
            assert b"## " + package + b" - " in licenses
        assert b"Cole Bemis" in licenses
        build = json.loads((web_dist / ".vite/manifest.json").read_text())
        assert build["player.html"]["file"] in names
        assert build["index.html"]["file"] not in names
        assert p["tiles"].format(z=2, x=2, y=1) in names
        manifest = json.loads(z.read("scene.json"))
        assert manifest["start"] == start and manifest["highlights"] == [start]
        assert manifest["title"] == "演示"
        exported = manifest["photos"][0]
        assert exported["exif"]["iso"] == 400
        assert "capturedAt" not in exported["exif"]
        assert "original" not in exported and "display" not in exported
        assert not any("-original." in name for name in names)
        assert b"PRIVATE" not in z.read(exported["src"])
        assert exported["bytes"] == len(z.read(exported["src"]))
    assert not client.patch(url, json={"mode": "classic"}).json()["ready"]
    assert client.get(url + "/scene").status_code == 409
    assert client.delete(url).is_success
    assert client.get(url).status_code == 404


def test_api_rejects_cross_origin_and_invalid_inputs(client):
    assert (
        client.post(
            "/api/projects",
            headers={"origin": "https://example.com"},
            json={"title": "X", "mode": "wall"},
        ).status_code
        == 403
    )
    assert client.get("/api/projects").json() == []
    assert client.post("/api/projects", json={"title": "  ", "mode": "walk"}).status_code == 422
    p = client.post("/api/projects", json={"title": "X", "mode": "spin"}).json()
    assert (
        client.post(
            f"/api/projects/{p['id']}/assets", files={"files": ("invalid.png", b"broken")}
        ).status_code
        == 422
    )


def test_restart_requeues_only_interrupted_jobs(monkeypatch, tmp_path):
    monkeypatch.setattr(store, "DATA", tmp_path)
    store.initialize()
    p = store.new_project("X", "classic")
    with store.transaction(True) as db:
        j = store.queue(db, p)
    assert claim()["id"] == j["id"]
    store.initialize()
    with store.transaction() as db:
        assert store.read(db, "jobs", j["id"])["status"] == "queued"


def test_image_rotation_focal_and_privacy(tmp_path):
    im = Image.new("RGB", (120, 60))
    exif = Image.Exif()
    exif[274] = 6
    exif[41989] = 35
    exif[315] = "PRIVATE"
    b = io.BytesIO()
    im.save(b, format="JPEG", exif=exif)
    asset = ingest(tmp_path, "rotated.jpg", b)[0]
    assert (tmp_path / asset["display"]).read_bytes() == b.getvalue()
    assert asset["exif"] == {"focal35": 35}
    with Image.open(tmp_path / (asset["id"] + ".jpg")) as image:
        assert image.size == (60, 120)
        assert image.getexif().get(41989) == 35
        assert 274 not in image.getexif() and 315 not in image.getexif()


def test_movie_decode_and_duplicate_filter(tmp_path):
    movie = tmp_path / "sample.avi"
    writer = cv2.VideoWriter(str(movie), cv2.VideoWriter_fourcc(*"MJPG"), 10, (320, 180))
    rng = np.random.default_rng(22)
    for _ in range(4):
        frame = rng.integers(0, 256, (180, 320, 3), dtype=np.uint8)
        for _ in range(10):
            writer.write(frame)
    writer.release()
    with movie.open("rb") as file:
        assets = ingest(tmp_path, movie.name, file)
    assert len(assets) == 4 and len({a["id"] for a in assets}) == 4


def test_ground_plane_uses_oblique_cameras_but_rejects_wall():
    from reconstruction.export.scene import ground_normal

    rng = np.random.default_rng(13)
    point = rng.uniform(-1, 1, (150, 3))
    camera = np.eye(4)
    camera[1, 3] = -1
    photos = [{"c2w": camera.ravel().tolist()}]
    ground = point.copy()
    ground[:, 1] = 0
    np.testing.assert_allclose(ground_normal(ground, photos), [0, -1, 0], atol=0.001)
    point[:, 2] = 1
    assert ground_normal(point, photos) is None


def test_loopmap_preflight_and_queue_preserve_explicit_engine(client, monkeypatch, tmp_path):
    from apps.api import preflight, queue

    monkeypatch.setattr(preflight, "device", lambda: (True, "mock GPU"))
    missing = tmp_path / "unavailable.safetensors"
    monkeypatch.setenv("PHOTOSYNTH_LOOPMAP_CHECKPOINT", str(missing))
    health = client.get("/api/health").json()
    assert health["loopmap"] is False and "权重" in health["loopmapReason"]
    pid = client.post("/api/projects", json={"title": "模型对比", "mode": "classic"}).json()["id"]
    url = f"/api/projects/{pid}"
    client.post(url + "/assets", files=list(views())[:2]).raise_for_status()
    response = client.post(url + "/jobs", json={"backend": "loopmap"})
    assert response.status_code == 422
    assert client.get(url).json()["job"] is None
    monkeypatch.setattr(preflight, "loopmap_issue", lambda cuda: None)
    monkeypatch.setattr(queue, "claim", lambda: None)
    job = client.post(url + "/jobs", json={"backend": "loopmap", "refine": False}).json()
    assert job["backend"] == "loopmap" and not job["refine"]
    assert client.post("/api/jobs/" + job["id"] + "/cancel").json()["status"] == "cancelled"
    assert client.post("/api/jobs/" + job["id"] + "/retry").json()["backend"] == "loopmap"
