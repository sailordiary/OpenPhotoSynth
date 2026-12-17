#!/usr/bin/env bash
# Optional research backend. Do not install anything into the shared Python environment.
set -euo pipefail
source "$(dirname "$0")/env.sh"
if [[ ! -x "$PYTHON" ]]; then
    echo "找不到 Python 环境 $PYTHON，请先运行 scripts/setup.sh。" >&2
    exit 1
fi
revision=1e0c48fea89e2ff5269f3fb9b366af635381d354
source_dir="$PHOTOSYNTH_LOOPMAP_ROOT"
if [[ ! -e "$source_dir" ]]; then
    mkdir -p "$(dirname "$source_dir")"
    staging="$(mktemp -d "$(dirname "$source_dir")/.loopmap-XXXXXXXX")"
    git -C "$staging" init --quiet
    git -C "$staging" remote add origin https://github.com/facebookresearch/loopmap.git
    git -C "$staging" fetch --depth 1 origin "$revision"
    git -C "$staging" checkout --quiet --detach FETCH_HEAD
    mv -T "$staging" "$source_dir"
fi
if [[ ! -f "$source_dir/loopmap/inference.py" ]]; then
    echo "未找到 LoopMap 源码，请检查 PHOTOSYNTH_LOOPMAP_ROOT，现有目录保持不变。" >&2
    exit 1
fi
if [[ -d "$source_dir/.git" && "$(git -C "$source_dir" rev-parse HEAD)" != "$revision" ]]; then
    echo "已有 LoopMap 版本与本项目验证的 $revision 不同，保留本地版本。" >&2
fi
"$PYTHON" - <<'PY'
from apps.api.preflight import health
import loopmap
print(f"LoopMap {loopmap.__version__} · {loopmap.__file__}")
status = health()
if not status['loopmap']:
    raise SystemExit(status['loopmapReason'])
print(f"本机可用 · {status['gpu']}")
PY
