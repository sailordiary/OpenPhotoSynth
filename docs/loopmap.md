# LoopMap 和 Solv3R 本机对比

2026-12-17 在 RTX 4090 D 24 GB、Python 3.14 和 PyTorch 2.13.0+cu130 上运行。项目代码和权重均从本地加载。LoopMap 及其结果受 [FAIR 非商业研究许可](https://github.com/facebookresearch/loopmap/blob/1e0c48fea89e2ff5269f3fb9b366af635381d354/LICENSE) 限制。Solv3R 权重也有非商业限制，见[依赖说明](../THIRD_PARTY.md)。

## 如何选择

- 要快速预览或节约显存，优先选 Solv3R。新建项目的「自动选择」沿用原策略，先尝试 Solv3R，必要时尝试 PyCOLMAP。
- 需要长序列相机轨迹、较大的拍摄角度变化或墙面时，建议试 LoopMap。公园的原始深度在部分角度误差较大，建议同时开启几何精修。对高度重复或缺少重叠的无序照片，两种方法都可能分组。
- 进入项目编辑页，在「重建引擎」中手动选择 LoopMap。Classic、Walk、Spin、Wall 共用这项选择。Panorama 仍走固定光心旋转求解。显式选择的 LoopMap 无法载入时会报告原因。图像组未通过几何检查时允许 PyCOLMAP 回退，质量报告显示实际采用的引擎。
- 公园序列的两个作品使用同一顺序的 39 张输入。网页提交的 LoopMap 项目首次求解 22.21 秒，第二次三个窗口全部命中缓存，耗时 3.34 秒。

## 长序列默认分窗

Classic 和 Walk 中，LoopMap 对至少 96 张照片的连通组使用 96 张窗口，相邻窗口重叠 12 张。小组、Spin 和 Wall 继续用 32 张窗口，重叠 8 张。显存不足时从尚未覆盖的位置缩窗重试，仍保留重叠机位。迭代继续使用模型的自适应停止，最多 32 步。

Classic 会独立验证跨组匹配。遇到重复建筑纹理时，如果 DINOv2 双向检索支持充分，常规配准仍未通过，最多再复核一组候选。复核使用两个分辨率的 EfficientLoFTR 匹配和不同照片组成的 LoopMap 窗口。只有两次估计一致，且窗口内外的照片都能验证三维重叠，才会合并。该步骤会增加首次求解时间，结果可缓存。

## 冷缓存实测（原 32 张窗口）

每格依次为 **Solv3R / LoopMap**。每个引擎开独立进程，从同一份已导入照片复制输入并使用空项目缓存。计时从导入几何模块至求解完成，包含特征提取、模型加载、匹配、分组、验证与可选精修，排除素材上传、生成瓦片和打包。系统文件页缓存及 CUDA/Triton 编译缓存没有清空。每种配置各测一次，耗时受共享 GPU 的其他工作负载影响。

| 输入 | 注册张数 | 中位重投影误差 px | 求解秒数 | 进程显存峰值 MiB |
| --- | ---: | ---: | ---: | ---: |
| 空中花园 Classic，39 张 | 39 / 39 | 0.358 / 0.253 | 11.43 / 18.07 | 2,552 / 3,622 |
| 空中花园，开启 BAE 与 MoGe | 39 / 39 | 0.265 / 0.224 | 17.99 / 24.53 | 2,572 / 3,632 |
| 工作室漫游 Walk，19 张 | 19 / 19 | 0.459 / 0.348 | 3.38 / 9.68 | 3,008 / 4,174 |
| 红砖山墙 Spin，19 张 | 19 / 19 | 1.492 / 0.580 | 6.66 / 12.31 | 3,008 / 4,174 |
| 南楼回廊 Wall，20 张 | 20 / 20 | 2.660 / 0.748 | 7.89 / 13.44 | 3,038 / 4,068 |
| TUM 办公室 Walk，1,000 张 | 1,000 / 1,000 | 0.834 / 0.395 | 63.57 / 221.02 | 1,970 / 4,582 |
| 维也纳教堂 Classic，1,000 张 | 469 / 493 | 1.239 / 0.638 | 126.20 / 230.24 | 3,062 / 5,412 |

进程显存取自约每 200 毫秒一次的 nvidia-smi 采样，可能漏掉瞬间峰值。[详细数据](loopmap-results.json)另含 PyTorch 分配器峰值、观测数和输入顺序指纹。除单列的公园精修行，均关闭 BAE 和 MoGe。两边都走应用的特征检索、分组、最多 32 张且重叠 8 张的窗口、Sim(3) 对齐和三角化验证。模型各自使用默认推理策略，LoopMap 长边 512、迭代上限 32，Solv3R 按素材长边选用 504 或 336、固定 16 步。这个实验衡量本应用的整体方案，各行的有效观测集合可能不同。

维也纳两边都有部分组使用 PyCOLMAP，注册数分别包含这部分结果。最大组从 150 增至 157 张，组数从 72 增至 76 个。LoopMap 尚有 507 张未注册。这个样例的重投影误差不能判断所有相机是否都在同一个正确的坐标系。

## 独立几何检查

**TUM freiburg3 long office household** 的 1,000 张照片在两组结果中均组成一个模型，各 42 个窗口，41 次相邻对齐全部通过。按照片文件名取时间戳，与 [TUM 参考轨迹](https://cvg.cit.tum.de/rgbd/dataset/freiburg3/rgbd_dataset_freiburg3_long_office_household-groundtruth.txt) 在 20 毫秒内一对一匹配，保留 999 个时刻，最大时间偏差 9.10 毫秒。每种方法在整条轨迹上只拟合一个正尺度相似变换，用同一旋转校正相机朝向。

| 指标 | Solv3R | LoopMap |
| --- | ---: | ---: |
| 相机位置 RMSE | 0.961 m | 0.070 m |
| 相机位置误差 P90 | 1.580 m | 0.109 m |
| 相机朝向误差中位数 | 20.66° | 1.10° |
| 相机朝向误差 P90 | 39.16° | 1.88° |

在浏览器中打开下方命令生成的 `.cache/office.html`，可拖动时间轴对照两条轨迹与真值。该结果只代表本序列和当前分窗方式。TUM RGB-D 的作者、许可和数据来源见[第三方资料说明](../THIRD_PARTY.md#documentation-screenshots)。

**空中花园** 的 6 处手工地标有 54 个观测。轮流排除一组相机的标注，用其他两组的标注三角化，再投影到被排除组。每种方法均形成一个实际几何回环，无留组投影失败。详见[地标标注和检验方法](../scripts/validation/README.md)。

| 指标 | Solv3R | LoopMap |
| --- | ---: | ---: |
| 留组投影中位数，未精修 | 3.03 px | 2.31 px |
| 跨组深度投影中位数，未精修 | 4.46 px，282 次 | 7.84 px，324 次 |
| 留组投影中位数，精修后 | 3.39 px | 2.82 px |
| 留组投影 P90，精修后 | 10.37 px | 11.31 px |
| 高置信子集留组 P90，精修后 | 4.26 px | 3.50 px |
| 跨组深度投影中位数，精修后 | 5.35 px，324 次 | 5.26 px，324 次 |

LoopMap 发布版没有训练好的深度置信度头。适配器仅屏蔽无效 Z 值，保留稠密深度。Solv3R 会按置信度剔除部分深度，所以未精修时有效样本数不同。远处及遮挡边界仍可能有偏差。

## 安装和复现

`scripts/setup_loopmap.sh` 使用已配置的 Python 环境和项目隔离路径，默认将官方源码固定在提交 `1e0c48fea89e2ff5269f3fb9b366af635381d354`。在 `.env` 设置 `PHOTOSYNTH_LOOPMAP_ROOT` 和 `PHOTOSYNTH_LOOPMAP_CHECKPOINT` 指向按许可获取的源码和权重。比较两种引擎还需要按 Solv3R 的许可配置对应权重。参见 [环境配置示例](../.env.example) 和 [模型许可](../THIRD_PARTY.md#optional-reconstruction-components)。

先按原始顺序导入自己的照片。将下面的三个项目 ID 替换为你在作品库中创建的项目 ID，可从项目的 `/view/{id}` 地址中取得。公园验证使用 Solv3R park 示例的 39 张照片，办公室轨迹验证需要保留 TUM 帧的时间戳文件名，维也纳验证使用 1DSfM 的 Vienna Cathedral 照片。

```bash
./scripts/setup_loopmap.sh
source scripts/env.sh
PARK_PROJECT_ID='your-park-project-id'
OFFICE_PROJECT_ID='your-office-project-id'
VIENNA_PROJECT_ID='your-vienna-project-id'
"$PYTHON" scripts/validation/compare_backends.py \
  --project "$PARK_PROJECT_ID" \
  --output-dir .cache/bench-park --refine
"$PYTHON" scripts/validation/compare_backends.py \
  --project "$OFFICE_PROJECT_ID" \
  --output-dir .cache/bench-office
"$PYTHON" scripts/validation/compare_backends.py \
  --project "$VIENNA_PROJECT_ID" \
  --output-dir .cache/bench-vienna
curl -fsSL https://cvg.cit.tum.de/rgbd/dataset/freiburg3/rgbd_dataset_freiburg3_long_office_household-groundtruth.txt \
  -o .cache/office-groundtruth.txt
"$PYTHON" scripts/validation/check_trajectory.py .cache/bench-office/comparison.json \
  .cache/office-groundtruth.txt --html .cache/office.html --json .cache/office.json
```

评测目录必须位于作品库外。默认不使用精修。可加 `--backend loopmap` 单跑一侧，`--limit 32` 只取前 32 张，或 `--resume` 复用已有成功结果。使用 `--resume` 时确保源码和权重未更换。比较脚本仅读取 SQLite 和原始素材，生成两套独立的场景清单、深度、点云、日志和指标。
