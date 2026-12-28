#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"
PYTHON_BIN="${PYTHON_BIN:-python3}"
if [[ -x "backend/.venv/bin/python" ]]; then PYTHON_BIN="backend/.venv/bin/python"; fi
"$PYTHON_BIN" -m PyInstaller --clean --noconfirm backend/darkroom-api.spec --distpath backend/dist --workpath backend/build
