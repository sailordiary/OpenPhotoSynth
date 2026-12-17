# 空中花园地标验证

这项检查对比 39 张 DJI 照片中三组相机共同拍到的地标。随工具提供的 `park-landmarks.json` 保存了全部照片的原始组号、标注时的图像尺寸，以及九张照片上的 54 个人工标注。四个边界最明确的地标用于高置信度汇总。验证只读取场景及其深度、点云文件。

## 运行检查

完成项目安装后，在仓库根目录运行。检查使用项目 Python 环境中的 NumPy 和 SciPy。解压已导出的空中花园作品并提供 `scene.json`。相对深度和点云路径按清单的位置解析。

```sh
source scripts/env.sh
mkdir -p .cache
"$PYTHON" scripts/validation/check_landmarks.py /path/to/export/scene.json \
  --max-held-out-p90 5 --json .cache/park-landmarks-report.json
```

也可直接提供场景 API 地址。将 `your-project-id` 替换为你的项目 ID，可从作品的 `/view/{id}` 地址中取得。

```sh
"$PYTHON" scripts/validation/check_landmarks.py \
  http://127.0.0.1:8766/api/projects/your-project-id/scene
```

`--max-held-out-p90 5` 将高置信度留组重投影的 P90 上限设为 5 像素。超限或高置信度投影缺失时，命令以非零状态退出。可提供多个场景参数，逐一比较并为各版本生成单独指标。可通过 `--fixture` 提供其他照片集合的标注。后端比较脚本按照片文件名识别包含全部 39 张 park 照片的输入。

## 指标

- `fitPx` 使用所有共同坐标系内的手工观测三角测量，再将同一个三维点投回各照片。未合并的导出只在各自坐标系内拟合。
- `heldOutGroupPx` 拟合时排除一个原始相机组，再投影到该组的照片。报告单列移到相机后方或无法求交的失败次数。
- `depthAbsolutePercent` 将各照片深度图三乘三邻域的中位深度与独立三角测量得到的相机 Z 深度进行比较。
- `depthCrossGroupPx` 使用单张照片的导出深度反投影，再投影到其他原始组的照片。点云距离使用导出坐标单位，像素和深度百分比可用于比较不同尺度的导出。

| 54 个标注的验证指标 | 修复前导出 | 验证通过的导出 |
| --- | ---: | ---: |
| 联合重投影，中位数 / P90 | 12.71 / 53.20 px | 1.79 / 4.78 px |
| 留组重投影，中位数 / P90 | 25.15 / 68.86 px | 3.09 / 10.54 px |
| 留组投影失败数 | 3 | 0 |
| 导出深度跨组投影，中位数 | 40.28 px | 5.38 px |
| 36 个高置信度观测的留组 P90 | 58.49 px | 4.39 px |

人工标注在 504×336 图像上选取，池沿和远处游乐场边界的定位误差较大。报告因此同时给出完整和高置信度子集的结果。验证覆盖可辨认的地标及其对应深度，点云其余区域的致密度取决于各处的重建覆盖。

如需定位错位的相机组，可提供两个含有相同照片的导出，计算各原始组的相对旋转、平移和尺度差异。默认以原始组 0 对齐两个导出。

```sh
"$PYTHON" scripts/validation/compare_camera_groups.py bad/scene.json reference/scene.json
```
