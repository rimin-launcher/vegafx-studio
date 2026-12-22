#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

echo "============================================================"
echo "  VegaFX AI Studio - GPU Deep Learning Model Pack Installer"
echo "============================================================"

if [ ! -d ".venv" ]; then
  python3 -m venv .venv
fi
source .venv/bin/activate

if command -v nvidia-smi >/dev/null 2>&1; then
  echo "[1/4] NVIDIA GPU detected — installing PyTorch CUDA 12.4..."
  pip install torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu124
else
  echo "[1/4] No NVIDIA GPU detected — installing CPU PyTorch..."
  pip install torch torchvision torchaudio
fi

echo "[2/4] Installing Demucs (AI vocal separation) & rembg (AI matting)..."
pip install -r requirements-gpu-ai.txt

mkdir -p models
if [ ! -f "models/LivePortrait/inference.py" ] && command -v git >/dev/null 2>&1; then
  echo "[3/4] Cloning LivePortrait..."
  git clone --depth 1 https://github.com/KwaiVGI/LivePortrait.git models/LivePortrait
  pip install -r models/LivePortrait/requirements_base.txt || true
fi

if [ ! -f "models/seed-vc/inference.py" ] && command -v git >/dev/null 2>&1; then
  echo "[4/4] Cloning Seed-VC..."
  git clone --depth 1 https://github.com/Plachtaa/seed-vc.git models/seed-vc
  pip install -r models/seed-vc/requirements.txt || true
fi

echo "[Done] GPU AI model pack installed. Run ./start_ai_server.sh to start."
