#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"

if [[ -z ${PHOTOSYNTH_PYTHON:-} ]]; then
    UV_PROJECT_ENVIRONMENT="$ROOT/.venv" uv sync --locked --python 3.14
else
    if [[ ! -x "$PYTHON" ]]; then
        echo "找不到 PHOTOSYNTH_PYTHON 指定的解释器 $PYTHON" >&2
        exit 1
    fi
    "$PYTHON" -c 'import sys; sys.exit(0 if sys.version_info[:2] == (3, 14) else "OpenPhotoSynth 需要 Python 3.14")'
    if ! "$PYTHON" -c 'import pycolmap; assert pycolmap.__version__ == "4.2.1"' 2>/dev/null; then
        uv pip install --python "$PYTHON" --target "$ROOT/.deps" --no-deps --upgrade \
            -r requirements-local.txt
    fi
fi

"$PYTHON" - <<'PY'
import sys
import cv2
import fastapi
import numpy
import pycolmap
import python_multipart
import scipy
import uvicorn
from PIL import Image

print(f"{sys.executable} · PyCOLMAP {pycolmap.__version__}")
PY
if [[ ${1:-} != --python-only ]]; then
    npm ci --no-audit --no-fund
    npm run build
fi
