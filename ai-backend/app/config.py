from __future__ import annotations

import importlib.util
import os
import platform
import shutil
import socket
import subprocess
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Any

BACKEND_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = BACKEND_ROOT / "data"
UPLOADS_DIR = DATA_DIR / "uploads"
WORK_DIR = DATA_DIR / "work"
OUTPUTS_DIR = DATA_DIR / "outputs"
MODELS_DIR = BACKEND_ROOT / "models"
LIVEPORTRAIT_DIR = MODELS_DIR / "LivePortrait"
SEEDVC_DIR = MODELS_DIR / "seed-vc"

for _d in (DATA_DIR, UPLOADS_DIR, WORK_DIR, OUTPUTS_DIR, MODELS_DIR):
    _d.mkdir(parents=True, exist_ok=True)


def find_ffmpeg() -> str:
    """Locate system ffmpeg or bundled imageio-ffmpeg binary."""
    system_ff = shutil.which("ffmpeg")
    if system_ff:
        return system_ff
    try:
        import imageio_ffmpeg  # type: ignore

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return "ffmpeg"


def find_ffprobe() -> str:
    system_fp = shutil.which("ffprobe")
    if system_fp:
        return system_fp
    return "ffprobe"


def get_lan_ip() -> str:
    """Return local Wi-Fi / LAN IPv4 so Android phones on the same network can connect."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except Exception:
        return "127.0.0.1"


def _has_module(name: str) -> bool:
    try:
        return importlib.util.find_spec(name) is not None
    except Exception:
        return False


def detect_gpu_info() -> dict[str, Any]:
    """Detect NVIDIA CUDA GPU via torch or nvidia-smi with clean CPU fallback."""
    info: dict[str, Any] = {
        "has_cuda": False,
        "device": "cpu",
        "gpu_name": "CPU 모드",
        "vram_gb": 0.0,
        "torch_installed": _has_module("torch"),
        "platform": platform.system(),
    }

    if info["torch_installed"]:
        try:
            import torch  # type: ignore

            if torch.cuda.is_available():
                props = torch.cuda.get_device_properties(0)
                info["has_cuda"] = True
                info["device"] = "cuda:0"
                info["gpu_name"] = props.name
                info["vram_gb"] = round(props.total_memory / (1024**3), 1)
                return info
        except Exception:
            pass

    # Check nvidia-smi even before PyTorch CUDA is installed
    smi = shutil.which("nvidia-smi")
    if smi:
        try:
            out = subprocess.check_output(
                [smi, "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
                text=True,
                timeout=3,
            ).strip()
            if out:
                first = out.splitlines()[0].split(",")
                info["gpu_name"] = first[0].strip()
                if len(first) > 1:
                    info["vram_gb"] = round(float(first[1].strip()) / 1024.0, 1)
        except Exception:
            pass

    return info


@dataclass
class EngineCapability:
    id: str
    name: str
    category: str
    installed: bool
    active_backend: str
    description: str
    install_hint: str


def get_engine_capabilities() -> list[dict[str, Any]]:
    ff = shutil.which("ffmpeg") is not None or _has_module("imageio_ffmpeg")
    try:
        import pyworld  # noqa: F401

        pyworld_ok = True
    except Exception:
        pyworld_ok = False
    demucs_ok = _has_module("demucs") or shutil.which("demucs") is not None
    rembg_ok = _has_module("rembg")
    liveportrait_ok = (LIVEPORTRAIT_DIR / "inference.py").exists()
    seedvc_ok = (SEEDVC_DIR / "inference.py").exists()

    caps = [
        EngineCapability(
            id="ffmpeg",
            name="FFmpeg 영상/오디오 렌더링",
            category="core",
            installed=ff,
            active_backend="FFmpeg H.264/AAC" if ff else "미설치",
            description="고화질 MP4 인코딩 및 오디오 추출/믹싱 엔진",
            install_hint="imageio-ffmpeg 또는 시스템 ffmpeg 자동 사용",
        ),
        EngineCapability(
            id="world",
            name="WORLD 보코더 (음MAD 정밀 음조절)",
            category="audio",
            installed=pyworld_ok,
            active_backend="WORLD Harvest + CheapTrick + D4C" if pyworld_ok else "SciPy 폴백",
            description="UTAU·VocalShifter 계열의 자연스러운 포먼트 유지 보컬 피치 합성",
            install_hint="pip install pyworld",
        ),
        EngineCapability(
            id="demucs",
            name="Demucs v4 (AI 보컬·반주 분리)",
            category="audio",
            installed=demucs_ok,
            active_backend="Meta Demucs htdemucs (딥러닝)" if demucs_ok else "고정밀 스펙트럴 분리 (기본)",
            description="원본 노래에서 순수 보컬과 반주(MR)를 깨끗하게 분리해 음정 추출 정확도 극대화",
            install_hint="pip install demucs",
        ),
        EngineCapability(
            id="seedvc",
            name="Seed-VC (제로샷 AI 보이스 커버)",
            category="audio",
            installed=seedvc_ok,
            active_backend="Seed-VC GPU 딥러닝" if seedvc_ok else "WORLD 보코더 자동 대체",
            description="내 목소리 5~15초 샘플로 원본 노래의 가사·감정까지 그대로 따라 부르는 AI 커버",
            install_hint="install_gpu_models 스크립트 또는 앱 내 원클릭 설치",
        ),
        EngineCapability(
            id="liveportrait",
            name="LivePortrait (AI 얼굴·표정·립싱크 합성)",
            category="video",
            installed=liveportrait_ok,
            active_backend="LivePortrait GPU 딥러닝" if liveportrait_ok else "OpenCV 모션+누끼 합성 자동 대체",
            description="원본 영상의 고개 움직임·눈 깜빡임·입모양(립싱크)·표정을 내 인물 사진/영상에 그대로 복제",
            install_hint="install_gpu_models 스크립트 또는 앱 내 원클릭 설치",
        ),
        EngineCapability(
            id="rembg",
            name="rembg U2-Net (AI 인물/캐릭터 누끼)",
            category="video",
            installed=rembg_ok,
            active_backend="rembg AI 배경 제거" if rembg_ok else "스마트 크로마/알파 합성",
            description="내 사진·영상에서 인물/캐릭터만 깔끔하게 분리해 원본 영상 장면에 합성",
            install_hint="pip install rembg",
        ),
    ]
    return [asdict(c) for c in caps]


SERVER_PORT = int(os.environ.get("VEGAFX_AI_PORT", "8765"))
