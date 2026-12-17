# Third-party software, data, and trademarks

OpenPhotoSynth source code is released under [Apache License 2.0](LICENSE). Third-party components and media are subject to their respective terms.

## Web application and standalone player

The production build writes `dist/assets/THIRD_PARTY_LICENSES.md` with the versions, copyright notices, and license texts of packages included in the JavaScript bundles. The build currently includes React, React DOM, Scheduler, and Three.js under MIT, and Lucide under ISC with Feather-derived portions under MIT. Static ZIP exports contain the project’s `LICENSE` and `NOTICE` and the generated `assets/THIRD_PARTY_LICENSES.md`. Exact dependency versions are in [package-lock.json](package-lock.json).

The CPU geometry pipeline uses separately installed Python packages, including PyCOLMAP (BSD-3-Clause), NumPy (BSD-3-Clause), SciPy (BSD-3-Clause), Pillow (MIT-CMU), and OpenCV (Apache-2.0). The OpenCV wheels also carry notices for their bundled libraries. OpenPhotoSynth releases omit Python packages and model weights. The Python dependency list is in [pyproject.toml](pyproject.toml).

## Optional reconstruction components

These components are loaded from user-provided installations. Obtain their code and weights from the upstream projects and check the terms for your intended use.

| Component | Use | Upstream terms |
| --- | --- | --- |
| LoopMap | Optional reconstruction engine | Code, weights, and use of outputs are governed by the [FAIR Noncommercial Research License](https://github.com/facebookresearch/loopmap/blob/1e0c48fea89e2ff5269f3fb9b366af635381d354/LICENSE). |
| Solv3R | Optional reconstruction engine | [Apache-2.0 code](https://github.com/ubc-vision/solv3r/blob/main/LICENSE) with separate [weight terms](https://github.com/ubc-vision/solv3r/blob/main/LICENSES/NVIDIA-LICENSE.txt). Section 3.3 limits covered weights and derivatives to noncommercial research or evaluation. |
| aeh_mwe | Optional Sim(3) graph optimizer | Imported from an independently supplied installation. The source is not included. |
| BAE | Optional bundle adjustment | [Apache-2.0](https://github.com/pypose/bae). |
| MoGe | Optional depth refinement | [MIT code](https://github.com/microsoft/MoGe) and [Apache-2.0 for the ViT-L checkpoint used in historical evaluation](https://huggingface.co/Ruicheng/moge-vitl/blob/979e84da9415762c30e6c0cf8dc0962896c793df/README.md). Consult the model card for any other checkpoint. |
| DINOv2 | Optional retrieval for large unordered collections | [Apache-2.0](https://github.com/facebookresearch/dinov2). |
| EfficientLoFTR | Optional cross-group feature matching | [Apache-2.0 for the referenced checkpoint](https://huggingface.co/zju-community/efficientloftr/tree/face1a79050ffa3e9da28720d1cf93aaf2e8f421). |

## Documentation screenshots

The demo screenshots in `docs/screenshots/` contain images from the TUM RGB-D Benchmark’s `freiburg3_long_office_household` sequence, credited to Jürgen Sturm, Nikolas Engelhard, Felix Endres, Wolfram Burgard, and Daniel Cremers, *A Benchmark for the Evaluation of RGB-D SLAM Systems* (IROS 2012). The original data is licensed under Creative Commons Attribution 4.0 International. Selected RGB frames were sampled for CPU geometry reconstruction and scaled for display. The screenshots show rendered views of those frames and the resulting geometry in OpenPhotoSynth. [Original sequence](https://cvg.cit.tum.de/data/datasets/rgbd-dataset/download#freiburg3_long_office_household) · [Benchmark and citation](https://cvg.cit.tum.de/data/datasets/rgbd-dataset) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

Historical evaluation also used the park photos from the Solv3R examples, OpenCV stitching test photos, COLMAP’s South Building images credited to Christopher Zach, and the Vienna Cathedral collection from 1DSfM. The published evaluation materials consist of aggregate measurements and validation annotations. [Solv3R examples](https://github.com/ubc-vision/solv3r) · [OpenCV test photos](https://github.com/opencv/opencv_extra/tree/4.x/testdata/stitching) · [COLMAP datasets](https://colmap.github.io/datasets.html) · [1DSfM](https://www.cs.cornell.edu/projects/1dsfm/)

## Trademarks

OpenPhotoSynth is an independent implementation informed by the published Photo Tourism and Microsoft Research work. Microsoft and Photosynth are trademarks of their respective owners. This project has no affiliation with or endorsement from Microsoft. [Photo Tourism](https://phototour.cs.washington.edu/) · [Microsoft Research](https://www.microsoft.com/en-us/research/blog/new-spin-photosynth/)

## Browser studio and example media

The Classic and Walk examples in `apps/pages/demos/` use selected RGB frames from the [TUM RGB-D Benchmark, freiburg3_long_office_household](https://cvg.cit.tum.de/data/datasets/rgbd-dataset/download#freiburg3_long_office_household) by Jürgen Sturm, Nikolas Engelhard, Felix Endres, Wolfram Burgard and Daniel Cremers (IROS 2012). Their [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) terms apply to the imagery and derived examples. The frames were sampled for sharpness, converted to JPEG and WebP without EXIF, and processed with the CPU browser solver to estimate the cameras and colored point clouds. The benchmark's supplied poses and depth images were not used.

The other three examples use original procedural landscape illustrations rendered as a cylindrical exhibition (Panorama), a textured cube on a plinth (Spin) and a flat gallery (Wall). These images and their browser reconstructions are provided under Apache-2.0.

The Pages build includes [OpenCV 4.12.0](https://github.com/opencv/opencv/tree/4.12.0) under Apache-2.0 with additional module notices, zlib, [Emscripten 4.0.10](https://github.com/emscripten-core/emscripten/tree/4.0.10), exifr and fflate. See the deployed `sfm/*-LICENSE.txt`, `sfm/opencv-notices.txt` and `assets/THIRD_PARTY_LICENSES.md`. The browser solver uses no learned model weights.
