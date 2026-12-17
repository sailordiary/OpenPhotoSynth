# Browser studio

[Open the live studio](https://sailordiary.github.io/OpenPhotoSynth/) or build the same static application locally. Select a mode card, move the preview slider and open the example. To create a scene, choose **Import photos**, arrange your shots and select a capture mode. A worker starts when you click **Build scene**. Canceling terminates the worker and keeps the selected files.

Choose 3–40 still images (JPEG, PNG, WebP and browser-supported BMP or AVIF). The per-file limits are 48 MiB, 64 megapixels and 16,384 pixels per side. A current browser with WebAssembly, dedicated workers, ImageBitmap and OffscreenCanvas is required to reconstruct. Use HTTPS or localhost. WebGPU depends on the GPU, driver and browser. The viewer has a separate graphics switch for WebGL2 and a Canvas 2D zoom fallback.

## Geometry

The worker reads the EXIF orientation through the browser decoder and retains the original files for viewing. The solver uses images scaled to at most 1,200 pixels on their longest side, an EXIF equivalent focal length when available and an approximate initial calibration otherwise. OpenCV extracts up to 2,000 ORB features per photo. The [matcher](webgpu.md) uses WebGPU when available, with a single-threaded WASM fallback. Select CPU to bypass GPU matching.

| Mode | Geometry and navigation |
| --- | --- |
| Classic | Match every pair. Verify epipolar geometry, seed with parallax, triangulate tracks, register cameras with PnP RANSAC, refine reprojections and align groups with verified common points. |
| Panorama | Fit a common focal scale from homographies, estimate rotations at a fixed center and reconcile cycles. A rotation-only capture has no triangulated depth. |
| Spin | Prioritize nearby frames, test the endpoints and estimate the subject from camera directions in the viewer for orbit interpolation. |
| Walk | Register a sequence using nearby frames and loop candidates, then interpolate the ordered route smoothly in the viewer. |
| Wall | Decompose planar homographies, estimate camera poses and plane depths, and navigate along the sweep. |

The scene report distinguishes total registered photos from the size of the largest connected group. An image can remain in the grid without a pose. For separated groups, add intermediate views with common detail. Low parallax, repetitive patterns, reflections, changing focal length and moving subjects can give incomplete or inaccurate geometry. Distances have arbitrary scale. This browser build does not run CUDA models or estimate dense depth.

## Privacy and portability

The app fetches static scripts, examples, WASM and standalone player assets from the site. Chosen files, computed geometry and ZIP generation stay in the tab. The language and viewer preferences can persist. Save a ZIP before leaving. Export re-encodes images at their original dimensions, generates 512-pixel tiles and removes EXIF. The ZIP still contains image content, filenames, the scene title, camera poses and a quality report. Review them before sharing.

Choose **Open ZIP** to load an exported project. The importer validates entry paths, CRCs, dimensions and referenced resources. It reads scene data without running the embedded site. ZIP limits are 400 MiB compressed, 768 MiB expanded and 24,000 entries. Large images can exceed a device's memory budget during export. Only serve an extracted player from a trusted source. For your own export, run `python3 -m http.server 8080 --bind 127.0.0.1` inside its extracted directory and visit [localhost](http://127.0.0.1:8080/). No FastAPI process is needed.

## Build and verify

On Linux use Node.js 24, Python 3, curl, tar, CMake, Ninja and a C++ toolchain. The first build downloads checksum-pinned OpenCV 4.12.0 and emsdk 4.0.10 sources and installs the SDK under `.cache/web-sfm`. Use `WEB_SFM_JOBS=4` on memory-constrained machines.

```sh
npm ci
npm run build:wasm
npm run build:pages
npx playwright install --with-deps chromium
npm run test:pages
npm run dev:pages
```

The production output in `dist-pages/` supports subdirectory hosting. The Pages build stages the player dependency graph, licenses, browser solvers and the five example manifests with their referenced media. [CI](../.github/workflows/ci.yml) compiles SIMD and scalar builds in parallel and caches the SDK and OpenCV libraries. A push to main or manual run on main deploys after the CPU and browser tests pass. Pull requests run verification only.

## Classic measurements

On December 17, 2026, the following runs used the same headed Linux Chrome 159 configuration with Vulkan, a Core i7-14700KF and an RTX 4090 D. Each row is one run per backend on the published [TUM Office frames](../apps/pages/demos/classic) at 640 × 480. The three-frame case uses 00, 03 and 06 to allow camera motion. The larger cases take the first N frames in filename order. Both paths yielded identical registration counts, point counts and reprojection statistics.

| Input | Registered | Points | Median / p90 error (px) | CPU / GPU matching (s) | CPU / GPU total (s) | Solver heap (MiB) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 3 | 2/3 | 394 | 0.41 / 1.02 | 0.022 / 0.013 | 0.21 / 0.96 | 17.31 |
| 8 | 8/8 | 2,654 | 0.68 / 1.65 | 0.149 / 0.068 | 0.81 / 0.77 | 17.31 |
| 20 | 20/20 | 4,546 | 0.70 / 1.90 | 0.641 / 0.438 | 4.23 / 4.22 | 17.31 |
| 40 | 40/40 | 11,129 | 0.71 / 1.94 | 3.489 / 1.792 | 26.49 / 24.99 | 17.31 |

Totals cover worker initialization of the solver, decoding, matching, geometry and scene assembly on localhost. They exclude the editor, viewer and ZIP export. GPU startup can outweigh matching savings on small projects. Solver heap is the allocated WASM linear memory at completion. Browser images, JavaScript, GPU buffers and other process memory are outside that measurement. Reprojection error measures internal agreement at solver resolution, not metric accuracy.

```sh
node scripts/benchmark_pages.mjs --chrome
node scripts/benchmark_pages.mjs --gpu
```

The hardware checks require an installed Chrome, desktop session and supported Vulkan driver. They launch a test browser with explicit GPU flags. The website itself respects browser defaults. Omit both flags to run CPU measurements in Playwright Chromium. See [example attribution](../THIRD_PARTY.md#browser-studio-and-example-media).
