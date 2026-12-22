from __future__ import annotations

import shutil
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .config import (
    BACKEND_ROOT,
    LIVEPORTRAIT_DIR,
    OUTPUTS_DIR,
    SEEDVC_DIR,
    SERVER_PORT,
    UPLOADS_DIR,
    WORK_DIR,
    detect_gpu_info,
    get_engine_capabilities,
    get_lan_ip,
)
from .pipeline import job_manager
from .voice_synth import extract_waveform_and_best_slice

app = FastAPI(title="VegaFX AI Studio Local GPU Backend", version="2.0.0")

# Allow connections from PC Electron/Vite app AND Android phone on same Wi-Fi LAN
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def add_pna_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response


def _save_upload(upload: UploadFile, prefix: str) -> Path:
    suffix = Path(upload.filename or "file.bin").suffix.lower() or ".bin"
    safe_name = f"{prefix}_{uuid.uuid4().hex[:10]}{suffix}"
    dest = UPLOADS_DIR / safe_name
    with dest.open("wb") as f:
        shutil.copyfileobj(upload.file, f)
    return dest


@app.get("/api/health")
def health() -> dict[str, Any]:
    gpu = detect_gpu_info()
    lan_ip = get_lan_ip()
    return {
        "ok": True,
        "version": "2.0.0",
        "gpu": gpu,
        "lan_url": f"http://{lan_ip}:{SERVER_PORT}",
        "engines": get_engine_capabilities(),
    }


@app.post("/api/waveform")
async def analyze_source_waveform(file: UploadFile = File(...)) -> dict[str, Any]:
    saved = _save_upload(file, "wave")
    wdir = WORK_DIR / f"wave_{uuid.uuid4().hex[:8]}"
    wdir.mkdir(parents=True, exist_ok=True)
    info = extract_waveform_and_best_slice(saved, wdir)
    info["file_id"] = saved.name
    return info


@app.post("/api/synthesize")
async def start_synthesis(
    reference_video: UploadFile = File(...),
    source_visual: UploadFile | None = File(None),
    source_voice: UploadFile | None = File(None),
    reference_vocals: UploadFile | None = File(None),
    reference_bgm: UploadFile | None = File(None),
    overlay_video: UploadFile | None = File(None),
    title_card: UploadFile | None = File(None),
    mode: str = Form("full_remake"),  # full_remake | face_motion | voice_only | otomad_video | mv_stage_otomad
    voice_mode: str = Form("otomad_vocal"),  # otomad_vocal | sing_cover
    voice_engine: str = Form("auto"),  # auto | world | seedvc
    visual_style: str = Form("auto"),  # auto | cartoon_1930s
    audio_offset_sec: float = Form(0.0),
    slice_start: float | None = Form(None),
    slice_end: float | None = Form(None),
    semitone_shift: int = Form(0),
    formant_shift: float = Form(1.0),
    vocal_gain: float = Form(1.15),
    bgm_gain: float = Form(0.72),
    color_match_strength: float = Form(0.62),
    max_duration: float = Form(18.0),
) -> dict[str, Any]:
    ref_path = _save_upload(reference_video, "ref")
    vis_path = _save_upload(source_visual, "vis") if source_visual and source_visual.filename else None
    voice_path = _save_upload(source_voice, "voice") if source_voice and source_voice.filename else None
    ref_voc_path = _save_upload(reference_vocals, "refvoc") if reference_vocals and reference_vocals.filename else None
    ref_bgm_path = _save_upload(reference_bgm, "refbgm") if reference_bgm and reference_bgm.filename else None
    ov_path = _save_upload(overlay_video, "overlay") if overlay_video and overlay_video.filename else None
    tc_path = _save_upload(title_card, "title") if title_card and title_card.filename else None

    job = job_manager.create_and_run(
        ref_video=ref_path,
        source_visual=vis_path,
        source_voice=voice_path,
        mode=mode,
        voice_mode=voice_mode,
        voice_engine=voice_engine,
        slice_start=slice_start,
        slice_end=slice_end,
        semitone_shift=semitone_shift,
        formant_shift=formant_shift,
        vocal_gain=vocal_gain,
        bgm_gain=bgm_gain,
        color_match_strength=color_match_strength,
        max_duration=max(3.0, min(60.0, max_duration)),
        reference_vocals=ref_voc_path,
        reference_bgm=ref_bgm_path,
        audio_offset_sec=max(0.0, audio_offset_sec),
        overlay_video=ov_path,
        title_card=tc_path,
        visual_style=visual_style,
    )
    return job.to_dict()


@app.post("/api/preset/ghost-train")
async def synthesize_with_ghost_train_pack(
    source_visual: UploadFile = File(...),
    source_voice: UploadFile | None = File(None),
    voice_mode: str = Form("otomad_vocal"),
    slice_start: float | None = Form(None),
    slice_end: float | None = Form(None),
    semitone_shift: int = Form(0),
    formant_shift: float = Form(1.0),
    vocal_gain: float = Form(1.2),
    bgm_gain: float = Form(0.75),
) -> dict[str, Any]:
    """One-click synthesis onto the official Ghost Train Chorus 1 pack (48.645s..72.270s) if present in data/ghost_train_pack."""
    pack_dir = BACKEND_ROOT / "data" / "ghost_train_pack"
    ref_bg = pack_dir / "chorus1_bg.mp4"
    ref_voc = pack_dir / "acapella.wav"
    ref_bgm = pack_dir / "instrumental.wav"
    ov_ghost = pack_dir / "chorus1_ghost.mov"
    title_png = pack_dir / "title_card.png"

    if not (ref_bg.exists() and ref_voc.exists() and ref_bgm.exists()):
        raise HTTPException(
            status_code=404,
            detail="data/ghost_train_pack 폴더에 공식 유령열차 커버 팩(chorus1_bg.mp4, acapella.wav, instrumental.wav)이 없습니다.",
        )

    vis_path = _save_upload(source_visual, "gt_vis")
    voice_path = _save_upload(source_voice, "gt_voice") if source_voice and source_voice.filename else None

    job = job_manager.create_and_run(
        ref_video=ref_bg,
        source_visual=vis_path,
        source_voice=voice_path,
        mode="mv_stage_otomad",
        voice_mode=voice_mode,
        slice_start=slice_start,
        slice_end=slice_end,
        semitone_shift=semitone_shift,
        formant_shift=formant_shift,
        vocal_gain=vocal_gain,
        bgm_gain=bgm_gain,
        max_duration=23.625,
        reference_vocals=ref_voc,
        reference_bgm=ref_bgm,
        audio_offset_sec=48.645,
        overlay_video=ov_ghost if ov_ghost.exists() else None,
        title_card=title_png if title_png.exists() else None,
        visual_style="cartoon_1930s",
    )
    return job.to_dict()


@app.get("/api/jobs/{job_id}")
def get_job_status(job_id: str) -> dict[str, Any]:
    job = job_manager.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="작업을 찾을 수 없습니다.")
    return job.to_dict()


@app.get("/api/outputs/{filename}")
def get_output_video(filename: str) -> FileResponse:
    safe_name = Path(filename).name
    target = OUTPUTS_DIR / safe_name
    if not target.exists():
        raise HTTPException(status_code=404, detail="생성된 영상 파일을 찾을 수 없습니다.")
    return FileResponse(str(target), media_type="video/mp4", filename=safe_name)


@app.post("/api/install-engine/{engine_id}")
def install_optional_engine(engine_id: str) -> dict[str, Any]:
    """One-click installer for optional open-source GPU AI engines directly from UI."""
    allowed = {
        "demucs": [sys.executable, "-m", "pip", "install", "demucs"],
        "rembg": [sys.executable, "-m", "pip", "install", "rembg", "onnxruntime"],
    }
    if engine_id in allowed:
        res = subprocess.run(allowed[engine_id], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        return {
            "ok": res.returncode == 0,
            "engine_id": engine_id,
            "message": "설치 완료! 엔진이 자동 활성화되었습니다." if res.returncode == 0 else res.stderr[-300:],
            "engines": get_engine_capabilities(),
        }
    if engine_id == "liveportrait":
        if not (LIVEPORTRAIT_DIR / "inference.py").exists():
            res = subprocess.run(
                ["git", "clone", "--depth", "1", "https://github.com/KwaiVGI/LivePortrait.git", str(LIVEPORTRAIT_DIR)],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            return {
                "ok": res.returncode == 0,
                "engine_id": engine_id,
                "message": "LivePortrait 저장소 설치 완료! GPU 모델 가중치는 첫 실행 시 자동 다운로드됩니다."
                if res.returncode == 0
                else res.stderr[-300:],
                "engines": get_engine_capabilities(),
            }
        return {"ok": True, "engine_id": engine_id, "message": "이미 설치되어 있습니다.", "engines": get_engine_capabilities()}
    if engine_id == "seedvc":
        if not (SEEDVC_DIR / "inference.py").exists():
            res = subprocess.run(
                ["git", "clone", "--depth", "1", "https://github.com/Plachtaa/seed-vc.git", str(SEEDVC_DIR)],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            return {
                "ok": res.returncode == 0,
                "engine_id": engine_id,
                "message": "Seed-VC 저장소 설치 완료!" if res.returncode == 0 else res.stderr[-300:],
                "engines": get_engine_capabilities(),
            }
        return {"ok": True, "engine_id": engine_id, "message": "이미 설치되어 있습니다.", "engines": get_engine_capabilities()}
    raise HTTPException(status_code=400, detail="지원하지 않는 엔진 ID입니다.")


@app.post("/api/demo-synthesize")
def start_demo_synthesis(
    mode: str = Form("full_remake"),
    voice_mode: str = Form("otomad_vocal"),
) -> dict[str, Any]:
    """Generate a real synthetic test reference video + vocal + portrait and run the full AI pipeline."""
    import cv2
    import numpy as np
    import soundfile as sf
    from .config import find_ffmpeg

    demo_dir = WORK_DIR / f"demo_{uuid.uuid4().hex[:8]}"
    demo_dir.mkdir(parents=True, exist_ok=True)

    # 1. Create a 5-second musical reference video (C4-E4-G4-A4-G4 catchy melody + stereo accompaniment)
    sr = 44100
    dur = 5.0
    t = np.linspace(0, dur, int(sr * dur), endpoint=False, dtype=np.float32)
    notes_hz = [261.63, 293.66, 329.63, 392.0, 440.0, 392.0, 329.63, 261.63]
    seg_idx = np.clip((t / (dur / len(notes_hz))).astype(int), 0, len(notes_hz) - 1)
    freq = np.array(notes_hz, dtype=np.float32)[seg_idx]
    phase = 2.0 * np.pi * np.cumsum(freq) / sr
    vocal = (0.46 * np.sin(phase) + 0.24 * np.sin(2 * phase) + 0.12 * np.sin(3 * phase)).astype(np.float32)

    beat_phase = (t % 0.5) / 0.5
    kick = (np.sin(2 * np.pi * (48 + 90 * np.exp(-beat_phase * 25)) * (t % 0.5)) * np.exp(-beat_phase * 16) * 0.28).astype(np.float32)
    bgm_l = kick + 0.16 * np.sin(2 * np.pi * 130.81 * t).astype(np.float32)
    bgm_r = kick + 0.16 * np.sin(2 * np.pi * 196.0 * t + 0.6).astype(np.float32)
    ref_wav = demo_dir / "demo_ref.wav"
    sf.write(str(ref_wav), np.clip(np.stack([vocal + bgm_l, vocal + bgm_r], axis=1), -0.95, 0.95), sr)

    raw_vid = demo_dir / "demo_ref_raw.mp4"
    writer = cv2.VideoWriter(str(raw_vid), cv2.VideoWriter_fourcc(*"mp4v"), 24.0, (640, 360))
    for i in range(120):
        frm = np.zeros((360, 640, 3), dtype=np.uint8)
        bg_r = int(28 + 38 * (0.5 + 0.5 * np.sin(i * 0.06)))
        bg_g = int(42 + 44 * (0.5 + 0.5 * np.cos(i * 0.05)))
        bg_b = int(78 + 52 * (0.5 + 0.5 * np.sin(i * 0.04 + 1.2)))
        frm[:, :] = (bg_b, bg_g, bg_r)
        cx = int(320 + 130 * np.sin(i * 0.08))
        cy = int(180 + 55 * np.cos(i * 0.09))
        cv2.circle(frm, (cx, cy), 68, (230, 175, 78), -1)
        cv2.circle(frm, (640 - cx, 360 - cy), 42, (92, 185, 235), -1)
        writer.write(frm)
    writer.release()

    ref_mp4 = demo_dir / "demo_reference.mp4"
    subprocess.run(
        [
            find_ffmpeg(),
            "-y",
            "-i",
            str(raw_vid),
            "-i",
            str(ref_wav),
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-shortest",
            str(ref_mp4),
        ],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )

    # 2. Natural formant vowel voice sample (195Hz) + stylized character portrait
    vsr = 32000
    vt = np.linspace(0, 1.8, int(vsr * 1.8), endpoint=False, dtype=np.float32)
    vf0 = 195.0
    vy = (
        0.5 * np.sin(2 * np.pi * vf0 * vt)
        + 0.32 * np.sin(2 * np.pi * vf0 * 2 * vt)
        + 0.22 * np.sin(2 * np.pi * vf0 * 3 * vt)
        + 0.14 * np.sin(2 * np.pi * vf0 * 4 * vt)
    ).astype(np.float32)
    voice_wav = demo_dir / "demo_voice.wav"
    sf.write(str(voice_wav), vy * 0.8, vsr)

    portrait = np.full((380, 380, 3), (20, 26, 36), dtype=np.uint8)
    cv2.circle(portrait, (190, 175), 112, (206, 224, 244), -1)
    cv2.circle(portrait, (152, 156), 14, (28, 36, 48), -1)
    cv2.circle(portrait, (228, 156), 14, (28, 36, 48), -1)
    cv2.ellipse(portrait, (190, 214), (36, 18), 0, 0, 180, (56, 76, 138), 5)
    portrait_png = demo_dir / "demo_character.png"
    cv2.imwrite(str(portrait_png), portrait)

    job = job_manager.create_and_run(
        ref_video=ref_mp4,
        source_visual=portrait_png,
        source_voice=voice_wav,
        mode=mode,
        voice_mode=voice_mode,
        max_duration=5.0,
    )
    return job.to_dict()


# Serve built VegaFX AI Studio web UI directly from port 8765 (zero-CORS same-origin!)
_FRONTEND_DIST = BACKEND_ROOT.parent / "dist"
if _FRONTEND_DIST.exists():
    app.mount("/", StaticFiles(directory=str(_FRONTEND_DIST), html=True), name="frontend")
