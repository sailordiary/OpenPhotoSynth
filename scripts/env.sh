#!/usr/bin/env bash
# Shared by the launcher, tests and CLI.
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

photosynth_load_env() {
    local name
    local -A overrides=()
    local auto_export=0
    while IFS= read -r name; do
        overrides["$name"]="${!name}"
    done < <(compgen -e PHOTOSYNTH_)
    [[ $- == *a* ]] && auto_export=1
    set -a
    source .env
    if (( ! auto_export )); then
        set +a
    fi
    for name in "${!overrides[@]}"; do
        export "$name=${overrides[$name]}"
    done
}

if [[ -f .env ]]; then
    photosynth_load_env
fi
export PYTHON="${PHOTOSYNTH_PYTHON:-$ROOT/.venv/bin/python}"
export PHOTOSYNTH_LOOPMAP_ROOT="${PHOTOSYNTH_LOOPMAP_ROOT:-$ROOT/.deps/loopmap-src}"
export PYTHONPATH="$ROOT:$PHOTOSYNTH_LOOPMAP_ROOT${PYTHONPATH:+:$PYTHONPATH}"
if [[ -n ${PHOTOSYNTH_PYTHON:-} ]]; then
    # The optional workstation interpreter can use the local PyCOLMAP overlay.
    export PYTHONPATH="$ROOT/.deps:$PYTHONPATH"
fi
export PHOTOSYNTH_DATA="${PHOTOSYNTH_DATA:-$ROOT/data}"
export PYTHONUNBUFFERED=1
