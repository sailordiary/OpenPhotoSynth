# OpenPhotoSynth

[在线试玩](https://sailordiary.github.io/OpenPhotoSynth/) · [English](README.md) · [快速启动](#快速启动) · [API 和场景格式](docs/contracts.md) · [许可证](LICENSE)

把有重叠的照片或视频变成可交互的三维相册。你可以在原始机位之间漫游，查看相机和场景的空间关系，或将作品导出为独立网页。浏览器版可自动切换中英文，本地创作端使用简体中文。

![自由探索模式下的主照片、半透明相邻照片与底部胶片](docs/screenshots/hero.webp)

## [在线试玩](https://sailordiary.github.io/OpenPhotoSynth/)

点击「试用示例」浏览五种已求解的场景，或「导入照片」重建自己的作品。建议先使用 8–20 张拍摄清晰且互相重叠的照片，选择表面有细节的静止主体。自由探索模式需要移动机位，定点全景则在原地旋转。照片保留在设备上，离开页面前请「导出 ZIP」，下次可用「打开 ZIP」继续浏览。

| | 浏览器版 | 本地完整版 |
| --- | --- | --- |
| 素材 | 3–40 张静态照片 | 照片、文件夹和视频 |
| 重建 | OpenCV WASM 稀疏几何，可选 WebGPU 匹配 | CPU PyCOLMAP，可选 CUDA 模型与深度细化 |
| 查看 | 五种模式，WebGL2 和 Canvas 2D 缩放 | 共享查看器与场景格式 |
| 保存 | 内存项目与独立播放 ZIP | 持久化作品库、任务和独立播放 ZIP |

[构建方法、实测与限制](docs/browser.md) · [WebGPU 匹配测试](docs/webgpu.md) · [示例署名](THIRD_PARTY.md#browser-studio-and-example-media)

## 快速启动

需要 Linux x86-64、glibc 2.28 或更高版本、[uv](https://docs.astral.sh/uv/getting-started/installation/)、Git 和带 npm 的 Node.js 24。首次启动会在项目的 `.venv` 中安装锁定的 Python 3.14 环境，安装前端依赖并构建应用。纯 CPU 重建无需 CUDA、PyTorch 或模型权重。

```bash
git clone https://github.com/sailordiary/OpenPhotoSynth.git
cd OpenPhotoSynth
./start.sh
```

打开[影像库](http://127.0.0.1:8766/)，点击「创建项目」，填写名称并选择拍摄模式。导入照片、目录或视频，检查素材顺序，点击「开始重建」。只用 CPU 时可选择「几何重建」并关闭「几何精修」。

![创建项目界面中的五种模式和拍摄指引](docs/screenshots/studio.webp)

| 模式 | 拍摄方式 | 浏览方式 |
| --- | --- | --- |
| Classic 自由探索 | 从不同角度拍摄同一空间，保留有纹理的共同参照物，允许无序照片。 | 抓手拖动，松开吸附到机位。单击半透明邻片平滑飞入。 |
| Panorama 定点全景 | 保持光心位置固定，转动相机。 | 横拖环视参考球面。 |
| Spin 环绕物体 | 面向主体走圆弧。 | 横拖环绕，两端成功配准后可循环。 |
| Walk 沿路漫游 | 沿路线向前拍摄，保持照片顺序。 | 上下拖动或使用路线滑块。 |
| Wall 平行扫拍 | 相机正对立面，沿墙平移。 | 横拖浏览墙面。 |

建议先用清晰、相互重叠较多的照片。质量报告会列出已定位照片、相机组和重投影误差。未定位的照片仍可在网格中打开，缺少可靠连接的相机组可以分别浏览。

## 浏览作品

| 照片网格 | 点云 | 俯视图 |
| --- | --- | --- |
| [![同一作品中的可缩放照片网格](docs/screenshots/photo-grid.webp)](docs/screenshots/photo-grid.webp) | [![彩色点云和相机视锥](docs/screenshots/point-cloud.webp)](docs/screenshots/point-cloud.webp) | [![从上方观察相机布局](docs/screenshots/top-view.webp)](docs/screenshots/top-view.webp) |
| 拖动、捏合或滚轮缩放，点选单张。 | 旋转观察重建结果，选取机位。 | 检查拍摄路线并跳转。 |

- **照片**　双击当前图放大或复位，拖动平移，滚轮围绕指针缩放。点击 ⓘ 查看可用的 EXIF 和重建信息。高清缩放优先使用 WebGL2，必要时回退到 Canvas 2D。
- **网格**　按 `0` 显示全部，方向键选图，`Enter` 进入。返回网格时恢复刚才的位置。
- **导览**　用旗标设定起点，星标记录亮点。空格播放或暂停，`F` 全屏，`Esc` 关闭面板或返回照片视图。

截图取自 [TUM RGB-D](https://cvg.cit.tum.de/data/datasets/rgbd-dataset) 的 *freiburg3 long office household* 序列。抽取 80 帧后，CPU 版 PyCOLMAP 将其中 79 帧注册到同一组，生成了 20,255 个三维点。原图来自 Sturm 等人，遵循 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)，详见[署名和处理说明](THIRD_PARTY.md#documentation-screenshots)。

## 重建引擎

「自动选择」优先尝试 Solv3R，可回退到 PyCOLMAP。「几何重建」使用 CPU 特征匹配和几何配准。LoopMap 需要手动选择。Classic 和 Walk 中至少 96 张照片的连通组默认启用 96 张窗口，显存不足时自动缩窗。全景始终采用定点旋转求解，其参考球面没有真实尺度深度。查看器的 GPU 开关仅控制浏览器渲染。

| 引擎 | TUM 千帧 Walk 求解时间 | 相机位置 RMSE | 显存峰值 |
| --- | ---: | ---: | ---: |
| Solv3R | 63.57 秒 | 0.961 m | 1,970 MiB |
| LoopMap | 221.02 秒 | 0.070 m | 4,582 MiB |

以上是原 32 张窗口在 RTX 4090 D 上各一次冷缓存运行的结果，均关闭了可选精修。在这组序列上，Solv3R 更快，LoopMap 的轨迹更接近真值。[七组对比和测试方法](docs/loopmap.md) · [测试数据](docs/loopmap-results.json)

### 可选 GPU 配置

1. 单独准备一个 Python 3.14 环境，安装基础依赖和适配显卡驱动的 CUDA 版 PyTorch。按照[上游项目说明及许可](THIRD_PARTY.md)安装需要的模型包。建议与项目托管的 CPU 环境分开。
2. 将 [`.env.example`](.env.example) 复制为 `.env`，设置 `PHOTOSYNTH_PYTHON` 和相应权重路径。指定外部解释器时，启动脚本可把 PyCOLMAP 安装到项目的 `.deps`，保留共享环境。
3. 使用 LoopMap 时，先安装 `einops`、`safetensors`、`huggingface_hub` 等依赖，准备权重，再运行 `./scripts/setup_loopmap.sh` 拉取固定版本代码并检查安装。重启应用后查看[引擎可用性](http://127.0.0.1:8766/api/health)。

BAE 和 MoGe 可用于相机位姿优化和深度细化。大型相册可通过 MoGe 使用 DINOv2 检索，并启用 CUDA 特征匹配。EfficientLoFTR 和外部 aeh_mwe 安装可辅助跨组配准。设置 `PHOTOSYNTH_CUDA_MATCH=0` 关闭 CUDA 匹配。

## 本地数据与导出

服务只监听回环地址，作品库默认保存在 `data/`。通过 `PHOTOSYNTH_DATA` 和 `PHOTOSYNTH_PORT` 修改数据目录和端口。任务中断后可以复用已完成阶段的缓存。作品库可能保留带 GPS 等私人信息的原文件，请妥善保管并备份原始素材。

导出 ZIP，解压后在该目录运行以下命令。

```bash
python3 -m http.server 8080 --bind 127.0.0.1
```

打开[独立播放器](http://127.0.0.1:8080/)。作品可通过静态 HTTP 服务浏览，无需运行重建后端。导出包包含原分辨率 JPEG 副本、瓦片、可用的几何数据、播放器和许可声明。包内排除原文件、GPS 标签、拍摄时间、作者及相机序列号，但仍可能包含相机参数、文件名和画面中的信息。分享前请核对隐私及使用许可。

## 架构与开发

```mermaid
flowchart LR
  Studio[React 创作端] --> API[FastAPI]
  API <--> DB[(SQLite 作品库和任务)]
  DB --> Worker[重建进程]
  Worker --> Scene[SceneManifest v1 与场景资源]
  Scene --> Viewer[Three.js 查看器]
  Scene --> ZIP[静态播放器 ZIP]
```

前端位于 `apps/web`，服务位于 `apps/api`，求解和导出位于 `reconstruction`。创作端和独立播放器共享 `packages/viewer` 和 `packages/scene-format`。保持服务运行，另开终端执行 `npm run dev` 可使用 Vite 热更新。参见 [API 契约](docs/contracts.md)和[交互式 API 文档](http://127.0.0.1:8766/docs)。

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

浏览器测试使用临时作品库、自动生成的多深度场景和 Chromium。若已安装 Chrome 和支持深度的求解器，可设置 `PHOTOSYNTH_TEST_GPU=1`，并将 `PHOTOSYNTH_TEST_PHOTOS` 指向有重叠的 JPEG 照片目录，运行硬件测试。[验收记录](docs/validation.md) · [地标检查](scripts/validation/README.md)

## 许可

Copyright 2026 Yuanhang Zhang。原创代码使用 [Apache-2.0](LICENSE)，[第三方条款](THIRD_PARTY.md)各自适用。LoopMap 及其输出仅限非商业研究，Solv3R 权重另有非商业研究与评估限制。仓库不包含模型权重或原始数据集。

OpenPhotoSynth 基于 [Photo Tourism](https://phototour.cs.washington.edu/) 和 [Microsoft Research 公开资料](https://www.microsoft.com/en-us/research/blog/new-spin-photosynth/)独立实现，与 Microsoft 无隶属或背书关系，不连接原 Photosynth 服务。
