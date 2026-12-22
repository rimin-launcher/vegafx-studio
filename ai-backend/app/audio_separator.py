from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path
from typing import Callable

import librosa
import numpy as np
import soundfile as sf
from scipy import signal

from .config import find_ffmpeg


def extract_audio_to_wav(
    media_path: Path,
    out_wav: Path,
    sr: int = 44100,
    channels: int = 2,
    max_duration: float | None = None,
) -> Path:
    """Extract stereo or mono PCM WAV from any video or audio file via FFmpeg."""
    ffmpeg = find_ffmpeg()
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(media_path),
        "-vn",
        "-acodec",
        "pcm_s16le",
        "-ar",
        str(sr),
        "-ac",
        str(channels),
    ]
    if max_duration is not None and max_duration > 0:
        cmd += ["-t", f"{max_duration:.3f}"]
    cmd.append(str(out_wav))

    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if res.returncode != 0 or not out_wav.exists():
        # Fallback if the input video has no audio stream: create quiet silence of matching duration
        dur = max_duration if max_duration else 6.0
        n_samples = int(sr * dur)
        silence = np.zeros((n_samples, channels), dtype=np.float32)
        sf.write(str(out_wav), silence, sr)
    return out_wav


def _spectral_vocal_separation(
    audio_wav: Path,
    vocals_wav: Path,
    bgm_wav: Path,
) -> tuple[Path, Path]:
    """
    Fast, clean CPU spectral vocal/instrumental separation combining:
      1. Stereo Center-Channel Wiener soft mask (isolates center-panned vocals vs wide stereo BGM)
      2. Harmonic-Percussive Source Separation (removes drums/kicks/hi-hats from vocal stem)
      3. Vocal presence bandpass weighting (110 Hz - 6.8 kHz)
    Produces clean vocals.wav for accurate F0 pitch extraction and instrumental.wav for mixing.
    """
    y, sr = sf.read(str(audio_wav), always_2d=True)
    y = y.astype(np.float32)

    if y.shape[1] >= 2:
        left = y[:, 0]
        right = y[:, 1]
        mid = 0.5 * (left + right)
        side = 0.5 * (left - right)
    else:
        mid = y[:, 0]
        side = np.zeros_like(mid)

    n_fft = 2048
    hop = 512
    S_mid = librosa.stft(mid, n_fft=n_fft, hop_length=hop)
    S_side = librosa.stft(side, n_fft=n_fft, hop_length=hop)

    mag_mid = np.abs(S_mid)
    mag_side = np.abs(S_side)

    # 1. Center-channel prominence mask (when stereo width exists)
    side_energy = float(np.mean(mag_side))
    if side_energy > 1e-4:
        center_mask = np.clip((mag_mid**2) / (mag_mid**2 + (1.4 * mag_side) ** 2 + 1e-10), 0.0, 1.0)
    else:
        center_mask = np.ones_like(mag_mid)

    # 2. Harmonic vs percussive mask (drops kick/snare/hi-hat transients)
    H_mag, P_mag = librosa.decompose.hpss(mag_mid, margin=2.2)
    harm_mask = np.clip((H_mag**2) / (H_mag**2 + (1.25 * P_mag) ** 2 + 1e-10), 0.0, 1.0)

    # 3. Vocal fundamental + formant band mask (110 Hz .. 6500 Hz)
    freqs = librosa.fft_frequencies(sr=sr, n_fft=n_fft)[:, None]
    band_mask = np.ones_like(freqs, dtype=np.float32)
    band_mask[freqs < 105.0] = 0.05
    band_mask[(freqs >= 105.0) & (freqs < 165.0)] = 0.55
    band_mask[freqs > 6800.0] = 0.12

    # 4. Foreground vs background median filter (REPET-SIM style vocal isolation)
    S_bg = signal.medfilt2d(mag_mid, kernel_size=(1, 31))
    fg_mask = np.clip((mag_mid**2) / (mag_mid**2 + (1.1 * S_bg) ** 2 + 1e-10), 0.15, 1.0)

    vocal_mask = np.clip(center_mask * harm_mask * band_mask * fg_mask, 0.0, 1.0)
    S_vocal = S_mid * vocal_mask

    vocal_mono = librosa.istft(S_vocal, hop_length=hop, length=len(mid)).astype(np.float32)

    # Instrumental = original stereo minus extracted center vocal
    if y.shape[1] >= 2:
        bgm = np.stack(
            [
                np.clip(left - vocal_mono * 0.88, -0.99, 0.99),
                np.clip(right - vocal_mono * 0.88, -0.99, 0.99),
            ],
            axis=1,
        )
        vocal_st = np.stack([vocal_mono, vocal_mono], axis=1)
    else:
        bgm = np.clip(mid - vocal_mono * 0.88, -0.99, 0.99)[:, None]
        vocal_st = vocal_mono[:, None]

    sf.write(str(vocals_wav), vocal_st, sr)
    sf.write(str(bgm_wav), bgm, sr)
    return vocals_wav, bgm_wav


def separate_vocals_and_bgm(
    audio_wav: Path,
    out_dir: Path,
    device: str = "cpu",
    on_progress: Callable[[str], None] | None = None,
) -> tuple[Path, Path, str]:
    """
    Separate a song/video audio track into clean vocals.wav + instrumental.wav.
    Automatically uses Meta Demucs (htdemucs) if installed; otherwise falls back to
    high-precision Spectral Center-Harmonic separation.
    """
    out_dir.mkdir(parents=True, exist_ok=True)
    vocals_wav = out_dir / "vocals.wav"
    bgm_wav = out_dir / "instrumental.wav"

    has_demucs = shutil.which("demucs") is not None
    if not has_demucs:
        try:
            import importlib.util

            has_demucs = importlib.util.find_spec("demucs") is not None
        except Exception:
            has_demucs = False

    if has_demucs:
        if on_progress:
            on_progress("Demucs v4 (htdemucs) 딥러닝 AI로 보컬과 반주(MR)를 정밀 분리 중...")
        demucs_out = out_dir / "demucs_raw"
        cmd = [
            sys.executable,
            "-m",
            "demucs",
            "--two-stems=vocals",
            "-n",
            "htdemucs",
            "-d",
            "cuda" if device.startswith("cuda") else "cpu",
            "-o",
            str(demucs_out),
            str(audio_wav),
        ]
        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        stem_folder = demucs_out / "htdemucs" / audio_wav.stem
        if res.returncode == 0 and (stem_folder / "vocals.wav").exists():
            shutil.copyfile(stem_folder / "vocals.wav", vocals_wav)
            shutil.copyfile(stem_folder / "no_vocals.wav", bgm_wav)
            return vocals_wav, bgm_wav, "demucs_htdemucs"

    if on_progress:
        on_progress("고정밀 스펙트럴 하모닉 엔진으로 보컬과 반주(MR) 분리 중...")
    _spectral_vocal_separation(audio_wav, vocals_wav, bgm_wav)
    return vocals_wav, bgm_wav, "spectral_hpss"
