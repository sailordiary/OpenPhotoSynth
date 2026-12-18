# OpenPhotoSynth

[Live Demo](https://sailordiary.github.io/OpenPhotoSynth/) · [简体中文](README.zh-CN.md) · [Quick start](#quick-start) · [API and scene format](docs/contracts.md) · [License](LICENSE)

Turn overlapping photos or a video into a 3D album on your own computer. Move between the original viewpoints, inspect reconstructed camera positions, and share a standalone web player. The browser studio supports English and Simplified Chinese. The local studio uses Simplified Chinese.

![Classic view with a selected photograph, translucent neighboring views and a filmstrip](docs/screenshots/hero.webp)

## [Live Demo](https://sailordiary.github.io/OpenPhotoSynth/)

Choose **Try the example** to browse one of five solved scenes, or **Import photos** to reconstruct your own. Start with 8–20 sharp images of a textured, stationary subject. Move between shots for Classic. For Panorama, rotate in place. Photos stay on your device. Use **Export ZIP** before leaving and **Open ZIP** to return.

| | Browser studio | Local studio |
| --- | --- | --- |
| Input | 3–40 still images | Photos, folders and video |
| Reconstruction | OpenCV WASM, sparse points, optional WebGPU matching | CPU PyCOLMAP or optional CUDA models and depth refinement |
| Viewing | Five modes, WebGL2 and Canvas 2D zoom | Same viewer and scene format |
| Storage | In-memory project and portable ZIP | Persistent library, jobs and portable ZIP |

[Browser build, benchmarks and limitations](docs/browser.md) · [WebGPU measurements](docs/webgpu.md) · [Example credits](THIRD_PARTY.md#browser-studio-and-example-media)

## Quick start

Use Linux x86-64 with glibc 2.28 or later, [uv](https://docs.astral.sh/uv/getting-started/installation/), Git, and Node.js 24 with npm. The first launch installs the locked Python 3.14 environment in `.venv`, installs web dependencies and builds the app. CPU reconstruction runs without CUDA, PyTorch or model downloads.

```bash
git clone https://github.com/sailordiary/OpenPhotoSynth.git
cd OpenPhotoSynth
./start.sh
```

Open [the library](http://127.0.0.1:8766/). Choose **创建项目** (Create project), give the album a name and select a capture mode. Add overlapping photos, a folder or a video. Review the order, then click **开始重建** (Reconstruct). For a CPU-only run, choose **几何重建** (Geometry) and turn off **几何精修** (Refinement).

![The studio's five capture modes and shooting guide](docs/screenshots/studio.webp)

| Mode | Capture | Explore |
| --- | --- | --- |
| Classic | Walk around a scene, keeping textured objects in view. Unordered photos work. | Drag freely and release to snap to a camera. Click a neighboring photo to fly to it. |
| Panorama | Rotate around a fixed optical center. | Drag sideways to look around a reference sphere. |
| Spin | Move in an arc facing the subject. | Drag sideways to orbit. The route loops when the endpoints align. |
| Walk | Move forward along an ordered route. | Drag vertically or scrub the route. |
| Wall | Move parallel to a facade with a consistent viewing direction. | Drag sideways along the surface. |

Start with sharp photos and generous overlap. The quality report lists registered views, camera groups and reprojection error. Unregistered images remain in the grid. Groups without a verified connection can be explored separately.

## Explore a reconstruction

| Photo grid | Point cloud | Top view |
| --- | --- | --- |
| [![Zoomable grid of images from the same capture](docs/screenshots/photo-grid.webp)](docs/screenshots/photo-grid.webp) | [![Colored sparse geometry and camera frustums](docs/screenshots/point-cloud.webp)](docs/screenshots/point-cloud.webp) | [![Reconstructed cameras from above](docs/screenshots/top-view.webp)](docs/screenshots/top-view.webp) |
| Pan, pinch or scroll, then select a photo. | Orbit the reconstruction and pick a camera. | Inspect the path and jump to a viewpoint. |

- **Photo** — Double-click the active image to zoom, drag to pan, or zoom around the pointer with the wheel. Use ⓘ for available EXIF and reconstruction details. WebGL2 accelerates zoom with a Canvas 2D fallback.
- **Grid** — Press `0` to fit all photos. Use the arrow keys and `Enter` to select one. Returning to the grid restores its position.
- **Tour** — Set the starting photo with the flag and mark highlights with the star. Press `Space` to play or pause, `F` for fullscreen and `Esc` to close a panel or return to the photo.

The screenshots use 80 sampled [TUM RGB-D](https://cvg.cit.tum.de/data/datasets/rgbd-dataset) frames from *freiburg3 long office household*. CPU PyCOLMAP registered 79 in one group and produced 20,255 points. Image credit to Sturm et al., [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). See [credits and processing details](THIRD_PARTY.md#documentation-screenshots).

## Reconstruction engines

**Auto** tries Solv3R and can fall back to PyCOLMAP. **Geometry** uses CPU feature matching and geometric registration. **LoopMap** is opt-in. Classic and Walk use 96-view windows by default for connected groups of at least 96 photos and retry with smaller windows if GPU memory runs out. Panorama always solves for rotation, so its sphere has no metric depth. The viewer GPU switch affects only browser rendering.

| Engine | 1,000-frame TUM Walk solve time | Camera position RMSE | Peak GPU memory |
| --- | ---: | ---: | ---: |
| Solv3R | 63.57 s | 0.961 m | 1,970 MiB |
| LoopMap | 221.02 s | 0.070 m | 4,582 MiB |

These are single cold-cache runs with the original 32-view windows on an RTX 4090 D, without optional refinement. Solv3R ran faster on this sequence. LoopMap tracked the reference trajectory more closely. [Seven comparisons and methodology, in Chinese](docs/loopmap.md) · [Machine-readable results](docs/loopmap-results.json)

### Optional GPU setup

1. Prepare a separate Python 3.14 environment with the base dependencies and a CUDA build of PyTorch compatible with your driver. Install the desired upstream packages following [their instructions and license terms](THIRD_PARTY.md). Keep this environment separate from the managed CPU environment.
2. Copy [`.env.example`](.env.example) to `.env`. Set `PHOTOSYNTH_PYTHON` to that interpreter and configure the checkpoint paths. The launcher can place PyCOLMAP in `.deps` for a custom interpreter. It leaves the shared environment untouched.
3. For LoopMap, install its Python dependencies including `einops`, `safetensors` and `huggingface_hub`, supply the weights and run `./scripts/setup_loopmap.sh`. This fetches the pinned code and checks the installation. Restart the app and check [engine availability](http://127.0.0.1:8766/api/health).

BAE and MoGe optionally refine camera poses and depth. Large collections can use DINOv2 retrieval through MoGe and CUDA feature matching. Optional EfficientLoFTR and an external aeh_mwe installation support cross-group alignment. Disable CUDA matching with `PHOTOSYNTH_CUDA_MATCH=0`.

## Local data and export

The server binds to loopback. The library defaults to `data/`. Set `PHOTOSYNTH_DATA` or `PHOTOSYNTH_PORT` to override it or the listening port. Completed stages can reuse cached results after interruption. The library may store original files with sensitive metadata, including GPS. Keep it private and back up your source media.

Export a ZIP, extract it and run the following in the extracted directory.

```bash
python3 -m http.server 8080 --bind 127.0.0.1
```

Visit [the standalone player](http://127.0.0.1:8080/). It runs from static HTTP hosting without the reconstruction service. The archive includes full-resolution JPEG copies, tiles, available geometry, the player and license notices. Original files, GPS tags, capture time, author and camera serial are excluded. Camera settings, file names and visible scene details may remain. Review them and the applicable licenses before sharing.

## Architecture and development

```mermaid
flowchart LR
  Studio[React studio] --> API[FastAPI]
  API <--> DB[(SQLite library and jobs)]
  DB --> Worker[Reconstruction worker]
  Worker --> Scene[SceneManifest v1 and assets]
  Scene --> Viewer[Three.js viewer]
  Scene --> ZIP[Static player ZIP]
```

The studio lives in `apps/web`, the service in `apps/api`, and solvers and export in `reconstruction`. The studio and standalone player share `packages/viewer` and `packages/scene-format`. Run `npm run dev` alongside the service for Vite hot reload. See [API contracts](docs/contracts.md) and [interactive API docs](http://127.0.0.1:8766/docs).

```bash
uv sync --locked --python 3.14
npm ci
npm run build
npm run format:check
npm test
.venv/bin/ruff check apps reconstruction scripts tests
.venv/bin/ruff format --check apps reconstruction scripts tests
.venv/bin/python -m pytest -q
npx playwright install --with-deps chromium
npm run e2e
```

The browser suite uses a temporary library, a generated multi-depth scene, and Chromium. For an optional hardware run, set `PHOTOSYNTH_TEST_GPU=1` and `PHOTOSYNTH_TEST_PHOTOS` to a directory of overlapping JPEGs with Chrome and a depth backend available. [Validation notes](docs/validation.md) · [Landmark checks](scripts/validation/README.md)

## License

Copyright 2026 Yuanhang Zhang. Original code is licensed under [Apache-2.0](LICENSE). [Third-party terms](THIRD_PARTY.md) apply separately. LoopMap and its outputs are restricted to noncommercial research. Solv3R weights have separate noncommercial research and evaluation terms. Model weights and source datasets are excluded from this repository.

OpenPhotoSynth is an independent implementation inspired by [Photo Tourism](https://phototour.cs.washington.edu/) and [Microsoft Research's published work](https://www.microsoft.com/en-us/research/blog/new-spin-photosynth/). It has no affiliation with or endorsement from Microsoft and does not access the former Photosynth service.
