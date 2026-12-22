@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ============================================================
echo   VegaFX AI Studio - NVIDIA GPU 딥러닝 AI 모델 팩 설치기
echo   (PyTorch CUDA + Demucs 보컬분리 + rembg 누끼 + LivePortrait + Seed-VC)
echo ============================================================

if not exist ".venv" (
  python -m venv .venv
)
call .venv\Scripts\activate.bat

echo [1/4] PyTorch GPU(CUDA 12.4) 설치 중...
nvidia-smi >nul 2>&1
if errorlevel 1 (
  echo  - NVIDIA GPU가 감지되지 않아 CPU용 PyTorch를 설치합니다.
  pip install torch torchvision torchaudio
) else (
  echo  - NVIDIA GPU 감지됨! CUDA 12.4 가속 PyTorch 설치 중...
  pip install torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu124
)

echo [2/4] Demucs(AI 보컬분리) 및 rembg(AI 누끼) 설치 중...
pip install -r requirements-gpu-ai.txt

mkdir models 2>nul

echo [3/4] LivePortrait (원본 표정·고개·립싱크 AI 합성) 설치 확인 중...
if not exist "models\LivePortrait\inference.py" (
  where git >nul 2>&1
  if not errorlevel 1 (
    git clone --depth 1 https://github.com/KwaiVGI/LivePortrait.git models\LivePortrait
    pip install -r models\LivePortrait\requirements_base.txt
  ) else (
    echo  - Git이 없어 LivePortrait 클론을 건너뜁니다. Git 설치 후 다시 실행하세요.
  )
)

echo [4/4] Seed-VC (제로샷 AI 보이스 커버/음조절) 설치 확인 중...
if not exist "models\seed-vc\inference.py" (
  where git >nul 2>&1
  if not errorlevel 1 (
    git clone --depth 1 https://github.com/Plachtaa/seed-vc.git models\seed-vc
    pip install -r models\seed-vc\requirements.txt
  )
)

echo.
echo [완료] 모든 GPU AI 모델 팩 설치가 끝났습니다!
echo 이제 start_ai_server.bat 를 실행하면 자동으로 GPU AI 엔진이 활성화됩니다.
pause
