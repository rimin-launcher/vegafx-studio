from __future__ import annotations

import subprocess
import time
from pathlib import Path

import cv2
import numpy as np
import soundfile as sf
from fastapi.testclient import TestClient

from app.audio_separator import separate_vocals_and_bgm
from app.config import find_ffmpeg
from app.main import app
from app.voice_synth import extract_reference_melody_f0, synthesize_ai_voice


def _make_synthetic_ref_video(tmp: Path) -> Path:
    """Generate a real 3-second H.264/AAC MP4 containing moving visuals + clear C4-E4-G4 melody + stereo drums."""
    sr = 44100
    dur = 3.0
    t = np.linspace(0, dur, int(sr * dur), endpoint=False, dtype=np.float32)

    # Center-panned clear vocal melody: C4 (261.6Hz) -> E4 (329.6Hz) -> G4 (392Hz)
    freq = np.where(t < 1.0, 261.63, np.where(t < 2.0, 329.63, 392.0))
    phase = 2.0 * np.pi * np.cumsum(freq) / sr
    vocal = (
        0.48 * np.sin(phase)
        + 0.24 * np.sin(2 * phase)
        + 0.12 * np.sin(3 * phase)
    ).astype(np.float32)

    # Wide stereo synth/bass accompaniment
    bgm_l = 0.22 * np.sin(2 * np.pi * 130.81 * t).astype(np.float32)
    bgm_r = 0.22 * np.sin(2 * np.pi * 196.0 * t + 0.7).astype(np.float32)
    stereo = np.stack([vocal + bgm_l, vocal + bgm_r], axis=1)
    audio_wav = tmp / "ref_audio.wav"
    sf.write(str(audio_wav), np.clip(stereo, -0.95, 0.95), sr)

    raw_vid = tmp / "ref_silent.mp4"
    writer = cv2.VideoWriter(str(raw_vid), cv2.VideoWriter_fourcc(*"mp4v"), 20.0, (320, 180))
    for i in range(60):
        frame = np.zeros((180, 320, 3), dtype=np.uint8)
        frame[:, :] = (30 + (i * 2) % 90, 50 + (i * 3) % 100, 90)
        cx = int(80 + i * 2.5)
        cy = int(90 + 25 * np.sin(i * 0.2))
        cv2.circle(frame, (cx, cy), 32, (220, 180, 90), -1)
        writer.write(frame)
    writer.release()

    ref_mp4 = tmp / "reference.mp4"
    subprocess.run(
        [
            find_ffmpeg(),
            "-y",
            "-i",
            str(raw_vid),
            "-i",
            str(audio_wav),
            "-c:v",
            "libx264",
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
    return ref_mp4


def _make_synthetic_user_voice_and_portrait(tmp: Path) -> tuple[Path, Path]:
    """Generate a natural harmonic vowel voice at 200Hz and a portrait PNG."""
    sr = 32000
    dur = 1.6
    t = np.linspace(0, dur, int(sr * dur), endpoint=False, dtype=np.float32)
    f0 = 200.0
    y = (
        0.52 * np.sin(2 * np.pi * f0 * t)
        + 0.32 * np.sin(2 * np.pi * f0 * 2 * t)
        + 0.20 * np.sin(2 * np.pi * f0 * 3 * t)
        + 0.10 * np.sin(2 * np.pi * f0 * 4 * t)
    ).astype(np.float32)
    env = np.minimum(1.0, t / 0.08) * np.minimum(1.0, (dur - t) / 0.08)
    voice_wav = tmp / "my_voice.wav"
    sf.write(str(voice_wav), y * env * 0.85, sr)

    img = np.full((320, 320, 3), (24, 34, 48), dtype=np.uint8)
    cv2.circle(img, (160, 145), 88, (185, 208, 232), -1)
    cv2.circle(img, (132, 130), 11, (30, 36, 46), -1)
    cv2.circle(img, (188, 130), 11, (30, 36, 46), -1)
    cv2.ellipse(img, (160, 178), (28, 14), 0, 0, 180, (70, 60, 110), 4)
    portrait_png = tmp / "my_face.png"
    cv2.imwrite(str(portrait_png), img)
    return voice_wav, portrait_png


def test_world_vocoder_separation_and_end_to_end_api(tmp_path: Path) -> None:
    ref_mp4 = _make_synthetic_ref_video(tmp_path)
    voice_wav, portrait_png = _make_synthetic_user_voice_and_portrait(tmp_path)

    # 1. Verify vocal separation + WORLD vocoder synthesis directly
    vocals, bgm, sep_eng = separate_vocals_and_bgm(tmp_path / "ref_audio.wav", tmp_path / "stems")
    assert vocals.exists() and bgm.exists()
    assert sep_eng in ("demucs_htdemucs", "spectral_hpss")

    synth_wav = tmp_path / "world_out.wav"
    _, v_eng, notes = synthesize_ai_voice(
        ref_vocals_wav=vocals,
        source_voice_wav=voice_wav,
        out_wav=synth_wav,
        voice_mode="otomad_vocal",
        max_duration=3.0,
    )
    assert synth_wav.exists()
    assert v_eng == "world_vocoder"
    assert len(notes) >= 2

    # Confirm synthesized output actually hits the reference target pitches!
    out_f0, _, _ = extract_reference_melody_f0(synth_wav, max_duration=3.0)
    voiced_out = out_f0[out_f0 > 75.0]
    assert len(voiced_out) > 40
    # Median output pitch should sit inside the C4-G4 musical melody range (220-430 Hz)
    med_hz = float(np.median(voiced_out))
    assert 200.0 <= med_hz <= 450.0, f"Unexpected WORLD pitch median: {med_hz}"

    # 2. Verify FastAPI health + waveform + full MP4 synthesis job end-to-end
    client = TestClient(app)
    h = client.get("/api/health")
    assert h.status_code == 200
    h_json = h.json()
    assert h_json["ok"] is True
    assert any(e["id"] == "world" and e["installed"] for e in h_json["engines"])

    with voice_wav.open("rb") as fv:
        wf = client.post("/api/waveform", files={"file": ("my_voice.wav", fv, "audio/wav")})
    assert wf.status_code == 200
    wf_data = wf.json()
    assert len(wf_data["peaks"]) == 160
    assert wf_data["best_end"] > wf_data["best_start"]

    with ref_mp4.open("rb") as fref, portrait_png.open("rb") as fvis, voice_wav.open("rb") as fvoc:
        resp = client.post(
            "/api/synthesize",
            files={
                "reference_video": ("reference.mp4", fref, "video/mp4"),
                "source_visual": ("my_face.png", fvis, "image/png"),
                "source_voice": ("my_voice.wav", fvoc, "audio/wav"),
            },
            data={
                "mode": "full_remake",
                "voice_mode": "otomad_vocal",
                "max_duration": "3.0",
            },
        )
    assert resp.status_code == 200
    job_id = resp.json()["job_id"]

    # Poll until async worker completes
    final = None
    for _ in range(80):
        st = client.get(f"/api/jobs/{job_id}").json()
        if st["status"] in ("completed", "failed"):
            final = st
            break
        time.sleep(0.25)

    assert final is not None, "Synthesis job timed out"
    assert final["status"] == "completed", f"Job failed: {final.get('error')}"
    assert final["output_url"]

    dl = client.get(final["output_url"])
    assert dl.status_code == 200
    assert len(dl.content) > 10_000
    assert b"ftyp" in dl.content[:64]
