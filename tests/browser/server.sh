#!/usr/bin/env bash
set -euo pipefail
source scripts/env.sh
exec "$PYTHON" tests/browser/server.py
