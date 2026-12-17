#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/scripts/env.sh"
if [[ ! -x node_modules/.bin/vite ]]; then
    scripts/setup.sh
else
    if ! "$PYTHON" -c 'import sys; import cv2, fastapi, pycolmap, python_multipart, uvicorn; assert sys.version_info[:2] == (3, 14) and pycolmap.__version__ == "4.2.1"' 2>/dev/null; then
        scripts/setup.sh --python-only
    fi
    if [[ ! -f dist/index.html || ! -f dist/player.html || ! -f dist/.vite/manifest.json ||
        ! -f dist/assets/THIRD_PARTY_LICENSES.md ||
        -n "$(find apps/web packages vite.config.ts package-lock.json -type f -newer dist/index.html -print -quit)" ]]; then
        npm run build
    fi
fi
exec "$PYTHON" -m uvicorn apps.api.main:app --host 127.0.0.1 --port "${PHOTOSYNTH_PORT:-8766}" --no-access-log
