from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any, Callable

import librosa
import numpy as np
import soundfile as sf
from scipy.ndimage import median_filter

from .audio_separator import extract_audio_to_wav
from .config import SEEDVC_DIR

try:
    import pyworld as pw  # type: ignore

    HAS_PYWORLD = True
except Exception:
    HAS_PYWORLD = False


def extract_waveform_and_best_slice(
    media_path: Path,
    work_dir: Path,
    num_peaks: int = 160,
) -> dict[str, Any]:
    """
    Extract audio waveform preview peaks + automatically find the cleanest sustained
    vocal vowel window [best_start, best_end] for OtoMAD / WORLD vocal synthesis.
    """
    wav_path = work_dir / f"{media_path.stem}_preview.wav"
    extract_audio_to_wav(media_path, wav_path, sr=22050, channels=1, max_duration=30.0)
    y, sr = sf.read(str(wav_path), dtype="float32")
    if y.ndim > 1:
        y = np.mean(y, axis=1)

    duration = float(len(y) / sr) if sr > 0 else 0.0
    if len(y) == 0:
        return {
            "duration": 0.0,
            "peaks": [0.0] * num_peaks,
            "best_start": 0.0,
            "best_end": 0.5,
            "detected_pitch_hz": 0.0,
        }

    # Downsample peaks for UI waveform scrubbing
    block = max(1, len(y) // num_peaks)
    peaks = []
    for i in range(num_peaks):
        seg = y[i * block : (i + 1) * block]
        peaks.append(round(float(np.max(np.abs(seg))) if len(seg) else 0.0, 4))
    max_pk = max(peaks) if peaks else 1.0
    if max_pk > 1e-6:
        peaks = [round(p / max_pk, 4) for p in peaks]

    # Locate the cleanest pitched vowel window (0.35s - 0.8s) using WORLD Harvest or librosa YIN
    best_start, best_end, median_f0 = find_cleanest_vowel_window(y.astype(np.float64), sr)

    return {
        "duration": round(duration, 3),
        "peaks": peaks,
        "best_start": round(best_start, 3),
        "best_end": round(best_end, 3),
        "detected_pitch_hz": round(median_f0, 1),
    }


def find_cleanest_vowel_window(y: np.ndarray, sr: int) -> tuple[float, float, float]:
    """Find the steadiest voiced vowel window with strong harmonic energy and stable pitch."""
    dur = len(y) / float(sr)
    if dur <= 0.45:
        return 0.0, max(0.2, dur), 220.0

    frame_period = 10.0  # ms
    if HAS_PYWORLD:
        f0, _ = pw.dio(y, sr, f0_floor=75.0, f0_ceil=700.0, frame_period=frame_period)
        f0 = pw.stonemask(y, f0, np.arange(len(f0)) * (frame_period / 1000.0), sr)
    else:
        f0 = librosa.yin(y.astype(np.float32), fmin=75.0, fmax=700.0, sr=sr, hop_length=int(sr * 0.01))

    hop = int(sr * (frame_period / 1000.0))
    rms = librosa.feature.rms(y=y.astype(np.float32), frame_length=1024, hop_length=hop)[0]
    n = min(len(f0), len(rms))
    f0 = f0[:n]
    rms = rms[:n]
    rms_norm = rms / (np.max(rms) + 1e-8)

    win_frames = max(25, min(65, int(0.45 / (frame_period / 1000.0))))
    best_score = -1.0
    best_idx = 0
    best_f0 = 220.0

    for i in range(0, max(1, n - win_frames)):
        seg_f0 = f0[i : i + win_frames]
        seg_rms = rms_norm[i : i + win_frames]
        voiced = seg_f0[seg_f0 > 75.0]
        if len(voiced) < win_frames * 0.55:
            continue
        med = float(np.median(voiced))
        stability = 1.0 / (1.0 + float(np.std(voiced)) / (med + 1e-6) * 8.0)
        energy = float(np.mean(seg_rms))
        score = energy * 0.55 + stability * 0.45
        if score > best_score:
            best_score = score
            best_idx = i
            best_f0 = med

    if best_score < 0:
        # Fallback to loudest region
        peak_i = int(np.argmax(rms_norm))
        start_s = max(0.0, peak_i * (frame_period / 1000.0) - 0.15)
        end_s = min(dur, start_s + 0.55)
        return start_s, max(start_s + 0.25, end_s), 220.0

    start_s = best_idx * (frame_period / 1000.0)
    end_s = min(dur, start_s + win_frames * (frame_period / 1000.0))
    return start_s, end_s, best_f0


def extract_reference_melody_f0(
    ref_vocals_wav: Path,
    sr: int = 32000,
    frame_period_ms: float = 5.0,
    max_duration: float = 25.0,
) -> tuple[np.ndarray, np.ndarray, list[dict[str, float]]]:
    """
    Extract clean pitch contour F0 + energy envelope + note onset list from the
    Demucs/Spectral isolated vocal stem.
    """
    y, _ = librosa.load(str(ref_vocals_wav), sr=sr, mono=True, duration=max_duration)
    y64 = y.astype(np.float64)

    if HAS_PYWORLD:
        f0, t = pw.dio(y64, sr, f0_floor=80.0, f0_ceil=1050.0, frame_period=frame_period_ms)
        f0 = pw.stonemask(y64, f0, t, sr)
    else:
        hop = int(sr * (frame_period_ms / 1000.0))
        f0 = librosa.yin(y, fmin=80.0, fmax=1050.0, sr=sr, hop_length=hop).astype(np.float64)

    # Compute per-frame RMS energy envelope to suppress silence / residual drum bleed
    hop = max(1, int(sr * (frame_period_ms / 1000.0)))
    rms = librosa.feature.rms(y=y, frame_length=1024, hop_length=hop)[0]
    n = min(len(f0), len(rms))
    f0 = f0[:n].copy()
    rms = rms[:n].astype(np.float64)
    rms_peak = float(np.max(rms)) if len(rms) else 1.0
    env = rms / (rms_peak + 1e-8)

    # Gate very quiet frames to unvoiced (0 Hz)
    f0[env < 0.08] = 0.0

    # Smooth isolated octave jumps on voiced frames using median filter
    voiced_idx = f0 > 0
    if np.any(voiced_idx):
        f0_smooth = median_filter(f0, size=7)
        f0 = np.where(voiced_idx & (f0_smooth > 70.0), f0_smooth, 0.0)

    # Segment contiguous voiced notes for OtoMAD video cuts & stats
    notes: list[dict[str, float]] = []
    dt = frame_period_ms / 1000.0
    i = 0
    while i < len(f0):
        if f0[i] <= 0:
            i += 1
            continue
        start_i = i
        midi0 = 69.0 + 12.0 * np.log2(f0[i] / 440.0)
        vals = [f0[i]]
        i += 1
        while i < len(f0) and f0[i] > 0:
            midi_cur = 69.0 + 12.0 * np.log2(f0[i] / 440.0)
            if abs(midi_cur - midi0) > 1.35:
                break
            vals.append(f0[i])
            i += 1
        dur = (i - start_i) * dt
        if dur >= 0.09:
            med_hz = float(np.median(vals))
            notes.append(
                {
                    "start": round(start_i * dt, 3),
                    "end": round(i * dt, 3),
                    "duration": round(dur, 3),
                    "hz": round(med_hz, 2),
                    "midi": round(float(69.0 + 12.0 * np.log2(med_hz / 440.0)), 1),
                }
            )

    return f0, env, notes


def _run_seed_vc(
    ref_vocals_wav: Path,
    source_voice_wav: Path,
    out_wav: Path,
    semitone_shift: int = 0,
    on_progress: Callable[[str], None] | None = None,
) -> bool:
    """Run zero-shot Seed-VC GPU singing voice conversion if installed in models/seed-vc."""
    inf_script = SEEDVC_DIR / "inference.py"
    if not inf_script.exists():
        return False

    if on_progress:
        on_progress("Seed-VC 딥러닝 AI 보이스 커버 모델로 가창 변환 중...")

    tmp_dir = out_wav.parent / "seedvc_out"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        sys.executable,
        str(inf_script),
        "--source",
        str(ref_vocals_wav),
        "--target",
        str(source_voice_wav),
        "--output",
        str(tmp_dir),
        "--diffusion-steps",
        "25",
        "--length-adjust",
        "1.0",
        "--inference-cfg-rate",
        "0.7",
        "--f0-condition",
        "True",
        "--auto-f0-adjust",
        "True",
        "--semi-tone-shift",
        str(semitone_shift),
    ]
    res = subprocess.run(cmd, cwd=str(SEEDVC_DIR), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if res.returncode != 0:
        return False

    wavs = sorted(tmp_dir.glob("*.wav"), key=lambda p: p.stat().st_mtime, reverse=True)
    if wavs:
        shutil.copyfile(wavs[0], out_wav)
        return True
    return False


def _synthesize_with_world_vocoder(
    ref_vocals_wav: Path,
    source_voice_wav: Path,
    out_wav: Path,
    voice_mode: str = "otomad_vocal",
    slice_start: float | None = None,
    slice_end: float | None = None,
    semitone_shift: int = 0,
    formant_shift: float = 1.0,
    max_duration: float = 25.0,
    on_progress: Callable[[str], None] | None = None,
) -> list[dict[str, float]]:
    """
    WORLD Vocoder (Harvest/DIO + CheapTrick + D4C) singing synthesis:
      - Extracts exact pitch contour F0 & dynamics from the isolated reference vocals
      - Preserves natural vocal formants (sp) and breathiness (ap) of the user's source voice
      - Eliminates metallic OLA grain buzz!
    """
    sr = 32000
    frame_period = 5.0

    if on_progress:
        on_progress("분리된 원본 보컬에서 정밀 음정(F0) 및 호흡 다이내믹스 추출 중...")

    f0_ref, env_ref, notes = extract_reference_melody_f0(
        ref_vocals_wav, sr=sr, frame_period_ms=frame_period, max_duration=max_duration
    )
    n_target = len(f0_ref)
    if n_target < 10:
        sf.write(str(out_wav), np.zeros((sr * 2, 2), dtype=np.float32), sr)
        return notes

    src_y, _ = librosa.load(str(source_voice_wav), sr=sr, mono=True, duration=20.0)
    if len(src_y) < int(sr * 0.15):
        sf.write(str(out_wav), np.zeros((sr * 2, 2), dtype=np.float32), sr)
        return notes

    src_y64 = src_y.astype(np.float64)
    src_y64 = src_y64 / (np.max(np.abs(src_y64)) + 1e-8) * 0.88

    # Apply user-selected vowel/syllable window (or auto-pick cleanest vowel slice in otomad_vocal mode)
    if slice_start is not None and slice_end is not None and slice_end > slice_start + 0.08:
        i0 = max(0, int(slice_start * sr))
        i1 = min(len(src_y64), int(slice_end * sr))
        src_seg = src_y64[i0:i1]
    elif voice_mode == "otomad_vocal":
        s0, s1, _ = find_cleanest_vowel_window(src_y64, sr)
        src_seg = src_y64[int(s0 * sr) : max(int(s0 * sr) + int(0.25 * sr), int(s1 * sr))]
    else:
        src_seg = src_y64

    if len(src_seg) < int(sr * 0.12):
        src_seg = src_y64

    if on_progress:
        on_progress("WORLD 보코더(CheapTrick 포먼트 + D4C)로 내 목소리 멜로디 합성 중...")

    if not HAS_PYWORLD:
        # Clean fallback if pyworld is unavailable
        out_mono = np.zeros(int(n_target * sr * (frame_period / 1000.0)), dtype=np.float32)
        sf.write(str(out_wav), np.stack([out_mono, out_mono], axis=1), sr)
        return notes

    # Analyze source voice with WORLD
    src_f0, src_t = pw.dio(src_seg, sr, f0_floor=75.0, f0_ceil=700.0, frame_period=frame_period)
    src_f0 = pw.stonemask(src_seg, src_f0, src_t, sr)
    src_sp = pw.cheaptrick(src_seg, src_f0, src_t, sr)
    src_ap = pw.d4c(src_seg, src_f0, src_t, sr)

    # Smart Multi-Octave Auto-Fit: keep original octave when comfortably singable (0.62x..1.70x),
    # and cleanly shift soprano Vocaloid tracks (e.g. Miku/Teto > 1.7x) down 1-2 octaves!
    src_voiced = src_f0[src_f0 > 75.0]
    ref_voiced = f0_ref[f0_ref > 75.0]
    octave_mul = 1.0
    if len(src_voiced) > 3 and len(ref_voiced) > 3:
        src_med = float(np.median(src_voiced))
        ref_med = float(np.median(ref_voiced))
        raw_ratio = ref_med / max(75.0, src_med)
        if raw_ratio < 0.62 or raw_ratio > 1.70:
            best_dist = 999.0
            for cand in (0.25, 0.5, 1.0, 2.0):
                mapped = ref_med * cand
                if 95.0 <= mapped <= 520.0:
                    dist = abs(np.log2(mapped / max(75.0, src_med)))
                    if dist < best_dist:
                        best_dist = dist
                        octave_mul = cand

    shift_mul = (2.0 ** (semitone_shift / 12.0)) * octave_mul
    target_f0 = np.where(f0_ref > 70.0, np.clip(f0_ref * shift_mul, 75.0, 960.0), 0.0).astype(np.float64)

    n_src = len(src_f0)
    fft_bins = src_sp.shape[1]
    target_sp = np.zeros((n_target, fft_bins), dtype=np.float64)
    target_ap = np.ones((n_target, fft_bins), dtype=np.float64) * 0.85

    if voice_mode == "otomad_vocal":
        # Ping-pong loop across the cleanest voiced core of the chosen vowel slice for seamless sustain!
        voiced_indices = np.where(src_f0 > 75.0)[0]
        if len(voiced_indices) >= 6:
            core_start = int(voiced_indices[len(voiced_indices) // 6])
            core_end = int(voiced_indices[min(len(voiced_indices) - 1, (len(voiced_indices) * 5) // 6)])
            core_len = max(4, core_end - core_start)
        else:
            core_start = 0
            core_len = max(1, n_src)

        note_age = 0
        for i in range(n_target):
            if target_f0[i] <= 0:
                note_age = 0
                target_sp[i] = src_sp[core_start] * 0.01
                target_ap[i] = 1.0
                continue
            # Ping-pong index inside the vowel core (zero discontinuity clicks!)
            cycle = max(1, core_len * 2 - 2)
            pos = note_age % cycle
            rel = pos if pos < core_len else cycle - pos
            si = min(n_src - 1, core_start + rel)
            target_sp[i] = src_sp[si]
            target_ap[i] = np.clip(src_ap[si], 0.0, 0.92)
            note_age += 1
    else:
        # Speech/phrase pitch-transfer mode: advance smoothly through user's vocal phrase (looping seamlessly if shorter)
        src_pos = 0
        for i in range(n_target):
            if target_f0[i] <= 0:
                target_sp[i] = src_sp[src_pos % n_src] * 0.02
                target_ap[i] = 1.0
                continue
            si = src_pos % n_src
            target_sp[i] = src_sp[si]
            target_ap[i] = np.clip(src_ap[si], 0.0, 0.95)
            src_pos += 1

    # Optional formant frequency warping (preserves voice identity or gender/character tone)
    if abs(formant_shift - 1.0) > 0.02:
        freq_axis = np.arange(fft_bins, dtype=np.float64)
        warped_axis = np.clip(freq_axis / formant_shift, 0.0, fft_bins - 1.0)
        for i in range(n_target):
            target_sp[i] = np.interp(warped_axis, freq_axis, target_sp[i])

    # Synthesize crisp formant-preserved vocal audio via WORLD
    safe_f0 = np.ascontiguousarray(np.nan_to_num(target_f0, nan=0.0, posinf=0.0, neginf=0.0), dtype=np.float64)
    safe_sp = np.ascontiguousarray(np.clip(np.nan_to_num(target_sp, nan=1e-12, posinf=1.0, neginf=1e-12), 1e-12, 1e6), dtype=np.float64)
    safe_ap = np.ascontiguousarray(np.clip(np.nan_to_num(target_ap, nan=0.5, posinf=1.0, neginf=0.0), 0.0, 1.0), dtype=np.float64)
    synth = pw.synthesize(safe_f0, safe_sp, safe_ap, sr, frame_period=frame_period)

    # Apply smooth original vocal amplitude envelope so singing breathes & pauses identically to original!
    hop_samples = int(sr * (frame_period / 1000.0))
    env_samples = np.interp(
        np.arange(len(synth)),
        np.arange(len(env_ref)) * hop_samples,
        np.clip(env_ref * 1.15, 0.0, 1.0),
    )
    # Soft fade-in/out on voiced gating to remove micro-clicks
    voiced_gate = (target_f0 > 0).astype(np.float64)
    gate_samples = np.interp(np.arange(len(synth)), np.arange(len(voiced_gate)) * hop_samples, voiced_gate)
    synth = synth * env_samples * gate_samples

    # Normalize cleanly with gentle limiter
    peak = float(np.max(np.abs(synth))) if len(synth) else 0.0
    if peak > 1e-6:
        synth = synth / peak * 0.85

    synth_f32 = np.tanh(synth * 1.15).astype(np.float32) * 0.92
    stereo = np.stack([synth_f32, synth_f32], axis=1)
    sf.write(str(out_wav), stereo, sr)
    return notes


def synthesize_ai_voice(
    ref_vocals_wav: Path,
    source_voice_wav: Path,
    out_wav: Path,
    voice_engine: str = "auto",
    voice_mode: str = "otomad_vocal",
    slice_start: float | None = None,
    slice_end: float | None = None,
    semitone_shift: int = 0,
    formant_shift: float = 1.0,
    max_duration: float = 25.0,
    on_progress: Callable[[str], None] | None = None,
) -> tuple[Path, str, list[dict[str, float]]]:
    """
    Unified AI singing/OtoMAD voice synthesis entry point:
      - Uses Seed-VC zero-shot GPU model if installed & requested (auto / seedvc)
      - Otherwise uses WORLD Vocoder (Harvest/DIO + CheapTrick + D4C)
    """
    _, _, notes = extract_reference_melody_f0(ref_vocals_wav, max_duration=max_duration)

    if voice_engine in ("auto", "seedvc") and voice_mode == "sing_cover":
        if _run_seed_vc(
            ref_vocals_wav,
            source_voice_wav,
            out_wav,
            semitone_shift=semitone_shift,
            on_progress=on_progress,
        ):
            return out_wav, "seed_vc_gpu", notes

    notes = _synthesize_with_world_vocoder(
        ref_vocals_wav=ref_vocals_wav,
        source_voice_wav=source_voice_wav,
        out_wav=out_wav,
        voice_mode=voice_mode,
        slice_start=slice_start,
        slice_end=slice_end,
        semitone_shift=semitone_shift,
        formant_shift=formant_shift,
        max_duration=max_duration,
        on_progress=on_progress,
    )
    return out_wav, "world_vocoder", notes


def mix_vocal_with_bgm(
    vocal_wav: Path,
    bgm_wav: Path,
    out_wav: Path,
    vocal_gain: float = 1.15,
    bgm_gain: float = 0.72,
    sr: int = 44100,
) -> Path:
    """Mix synthesized singing vocal cleanly over separated instrumental BGM."""
    v, _ = librosa.load(str(vocal_wav), sr=sr, mono=False)
    b, _ = librosa.load(str(bgm_wav), sr=sr, mono=False)

    if v.ndim == 1:
        v = np.stack([v, v], axis=0)
    if b.ndim == 1:
        b = np.stack([b, b], axis=0)

    n = max(v.shape[1], b.shape[1])
    mix = np.zeros((2, n), dtype=np.float32)
    mix[:, : v.shape[1]] += v[:2, :] * vocal_gain
    mix[:, : b.shape[1]] += b[:2, :] * bgm_gain

    # Soft studio bus limiter
    peak = float(np.max(np.abs(mix)))
    if peak > 0.94:
        mix = np.tanh(mix / peak * 1.25) * 0.92

    sf.write(str(out_wav), mix.T, sr)
    return out_wav
