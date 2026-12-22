@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ============================================================
echo   VegaFX AI Studio - PC Local Python/GPU AI Server
echo ============================================================

where python >nul 2>&1
if errorlevel 1 (
  echo [오류] Python 3.10+ 가 설치되어 있지 않습니다.
  echo https://www.python.org/downloads/ 에서 Python을 설치한 뒤 다시 실행해 주세요.
  pause
  exit /b 1
)

if not exist ".venv" (
  echo [1/3] 가상환경(.venv) 생성 중...
  python -m venv .venv
)

call .venv\Scripts\activate.bat

if not exist ".venv\.core_installed" (
  echo [2/3] 핵심 AI/영상/보코더 패키지 설치 중 (최초 1회)...
  python -m pip install --upgrade pip
  pip install -r requirements-core.txt
  if errorlevel 1 (
    echo [오류] 패키지 설치 중 문제가 발생했습니다.
    pause
    exit /b 1
  )
  echo ok > .venv\.core_installed
)

echo [3/3] VegaFX AI 로컬 서버 실행 중... (포트 8765)
echo  - PC 브라우저 바로 열기: http://127.0.0.1:8765
echo  - 같은 Wi-Fi 안드로이드 폰 접속: 앱의 [PC AI 서버 연결 설정]에 PC의 http://192.168.x.x:8765 입력
echo.
start "" "http://127.0.0.1:8765"
python -m uvicorn app.main:app --host 0.0.0.0 --port 8765
pause
