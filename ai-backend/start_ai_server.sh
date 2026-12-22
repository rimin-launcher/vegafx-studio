#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

echo "============================================================"
echo "  VegaFX AI Studio - PC Local Python/GPU AI Server"
echo "============================================================"

if [ ! -d ".venv" ]; then
  echo "[1/3] Creating Python virtual environment (.venv)..."
  python3 -m venv .venv
fi

source .venv/bin/activate

if [ ! -f ".venv/.core_installed" ]; then
  echo "[2/3] Installing core AI / WORLD Vocoder / OpenCV packages..."
  pip install --upgrade pip
  pip install -r requirements-core.txt
  echo ok > .venv/.core_installed
fi

echo "[3/3] Starting VegaFX AI Server on http://0.0.0.0:8765"
exec python -m uvicorn app.main:app --host 0.0.0.0 --port 8765
