from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path
from typing import Callable

import cv2
import numpy as np

from .config import LIVEPORTRAIT_DIR, find_ffmpeg

try:
    from rembg import remove as rembg_remove  # type: ignore

    HAS_REMBG = True
except Exception:
    HAS_REMBG = False


def _fit_cover(frame: np.ndarray, out_w: int, out_h: int) -> np.ndarray:
    """Aspect-preserving center-crop resize to fill (out_w, out_h)."""
    h, w = frame.shape[:2]
    if h <= 0 or w <= 0:
        return np.zeros((out_h, out_w, 3), dtype=np.uint8)
    scale = max(out_w / w, out_h / h)
    nw = max(out_w, int(round(w * scale)))
    nh = max(out_h, int(round(h * scale)))
    resized = cv2.resize(frame, (nw, nh), interpolation=cv2.INTER_LINEAR)
    x0 = (nw - out_w) // 2
    y0 = (nh - out_h) // 2
    return resized[y0 : y0 + out_h, x0 : x0 + out_w]


def _reinhard_color_transfer(source_bgr: np.ndarray, ref_bgr: np.ndarray, strength: float = 0.65) -> np.ndarray:
    """Transfer reference video's lighting & color grading onto source via CIE-Lab statistics."""
    if strength <= 0.01:
        return source_bgr
    src_lab = cv2.cvtColor(source_bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
    ref_lab = cv2.cvtColor(ref_bgr, cv2.COLOR_BGR2LAB).astype(np.float32)

    out_lab = src_lab.copy()
    for ch in range(3):
        s_mean, s_std = float(np.mean(src_lab[:, :, ch])), float(np.std(src_lab[:, :, ch])) + 1e-4
        r_mean, r_std = float(np.mean(ref_lab[:, :, ch])), float(np.std(ref_lab[:, :, ch])) + 1e-4
        ratio = np.clip(r_std / s_std, 0.55, 1.85)
        matched = (src_lab[:, :, ch] - s_mean) * ratio + r_mean
        out_lab[:, :, ch] = src_lab[:, :, ch] * (1.0 - strength) + matched * strength

    out_lab = np.clip(out_lab, 0, 255).astype(np.uint8)
    return cv2.cvtColor(out_lab, cv2.COLOR_LAB2BGR)


def _extract_subject_rgba(image_bgr: np.ndarray) -> np.ndarray:
    """Extract foreground character/person with alpha channel (rembg U2-Net if installed, else oval/edge matte)."""
    h, w = image_bgr.shape[:2]
    if HAS_REMBG:
        try:
            rgb = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2RGB)
            rgba = rembg_remove(rgb)
            rgba_np = np.asarray(rgba)
            if rgba_np.ndim == 3 and rgba_np.shape[2] == 4:
                return cv2.cvtColor(rgba_np, cv2.COLOR_RGBA2BGRA)
        except Exception:
            pass

    # Clean GrabCut / feathered subject alpha fallback
    mask = np.zeros((h, w), np.uint8)
    rect = (max(2, int(w * 0.08)), max(2, int(h * 0.05)), max(4, int(w * 0.84)), max(4, int(h * 0.90)))
    try:
        bgd = np.zeros((1, 65), np.float64)
        fgd = np.zeros((1, 65), np.float64)
        cv2.grabCut(image_bgr, mask, rect, bgd, fgd, 2, cv2.GC_INIT_WITH_RECT)
        alpha = np.where((mask == 2) | (mask == 0), 0, 255).astype(np.uint8)
        if np.mean(alpha) < 25:
            raise ValueError("GrabCut mask too small")
        alpha = cv2.GaussianBlur(alpha, (9, 9), 0)
    except Exception:
        # Soft vignette subject oval fallback
        yy, xx = np.ogrid[:h, :w]
        norm = ((xx - w * 0.5) / (w * 0.44)) ** 2 + ((yy - h * 0.5) / (h * 0.46)) ** 2
        alpha = np.clip((1.15 - norm) * 255.0, 0, 255).astype(np.uint8)

    return np.dstack([image_bgr, alpha])


def _run_liveportrait(
    source_media: Path,
    driving_video: Path,
    out_mp4: Path,
    on_progress: Callable[[str], None] | None = None,
) -> bool:
    """Run LivePortrait GPU facial expression / head-pose / lip-sync transfer if installed."""
    inf_script = LIVEPORTRAIT_DIR / "inference.py"
    if not inf_script.exists():
        return False

    if on_progress:
        on_progress("LivePortrait GPU AI로 원본 표정·고개 움직임·립싱크를 내 인물에 전이 중...")

    lp_out = out_mp4.parent / "liveportrait_out"
    lp_out.mkdir(parents=True, exist_ok=True)
    cmd = [
        sys.executable,
        str(inf_script),
        "-s",
        str(source_media),
        "-d",
        str(driving_video),
        "-o",
        str(lp_out),
    ]
    res = subprocess.run(cmd, cwd=str(LIVEPORTRAIT_DIR), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if res.returncode != 0:
        return False

    # LivePortrait writes <src>--<drv>.mp4 (non-concat) and <src>--<drv>_concat.mp4
    mp4s = [p for p in lp_out.glob("*.mp4") if not p.name.endswith("_concat.mp4")]
    if mp4s:
        mp4s.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        shutil.copyfile(mp4s[0], out_mp4)
        return True
    return False


def _load_source_frames(source_media: Path, max_frames: int = 240) -> tuple[list[np.ndarray], bool]:
    """Load source media as either a single image or list of video frames."""
    ext = source_media.suffix.lower()
    if ext in {".png", ".jpg", ".jpeg", ".webp", ".bmp"}:
        img = cv2.imread(str(source_media), cv2.IMREAD_COLOR)
        if img is not None:
            return [img], True

    cap = cv2.VideoCapture(str(source_media))
    frames: list[np.ndarray] = []
    if cap.isOpened():
        total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        step = max(1, total // max_frames) if total > max_frames else 1
        idx = 0
        while len(frames) < max_frames:
            ok, frm = cap.read()
            if not ok:
                break
            if idx % step == 0:
                frames.append(frm)
            idx += 1
        cap.release()

    if not frames:
        # Try reading as image fallback
        img = cv2.imread(str(source_media), cv2.IMREAD_COLOR)
        if img is not None:
            return [img], True
        return [np.full((540, 960, 3), 24, dtype=np.uint8)], True

    return frames, len(frames) == 1


def _mux_video_and_audio(video_raw: Path, audio_wav: Path, final_mp4: Path) -> Path:
    """Encode final universally-playable H.264 (yuv420p) + AAC 48kHz MP4 via FFmpeg."""
    ffmpeg = find_ffmpeg()
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(video_raw),
        "-i",
        str(audio_wav),
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "21",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-shortest",
        "-movflags",
        "+faststart",
        str(final_mp4),
    ]
    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if res.returncode != 0 or not final_mp4.exists():
        raise RuntimeError(f"FFmpeg mux failed: {res.stderr[-400:]}")
    return final_mp4


def synthesize_ai_video(
    ref_video: Path,
    source_visual: Path | None,
    mastered_audio_wav: Path,
    final_mp4: Path,
    mode: str = "full_remake",
    notes: list[dict[str, float]] | None = None,
    max_duration: float = 20.0,
    color_match_strength: float = 0.62,
    on_progress: Callable[[str], None] | None = None,
) -> tuple[Path, str]:
    """
    Synthesize final H.264/AAC MP4 video mirroring the reference video:
      - mode == 'voice_only': keeps the original reference video crisp, replaces audio with AI singing + separated BGM
      - mode == 'face_motion' or 'full_remake': runs LivePortrait GPU if installed; else runs Optical-Flow
        motion tracking + subject matting (rembg/GrabCut) + Reinhard CIE-Lab color transfer onto reference scenes
      - mode == 'otomad_video': generates pitch/note-synced OtoMAD rhythm cuts (mirror flip, zoom punch, color grade)
    """
    notes = notes or []
    work_dir = final_mp4.parent

    # Voice-only mode: stream-copy/re-encode original reference video + new AI vocal mix!
    if mode == "voice_only" or source_visual is None:
        if on_progress:
            on_progress("원본 영상에 AI 음조절·반주 믹스 오디오 합성 중...")
        _mux_video_and_audio(ref_video, mastered_audio_wav, final_mp4)
        return final_mp4, "ffmpeg_voice_mux"

    # Try real GPU LivePortrait first for face_motion / full_remake
    if mode in ("face_motion", "full_remake"):
        lp_raw = work_dir / "liveportrait_raw.mp4"
        if _run_liveportrait(source_visual, ref_video, lp_raw, on_progress=on_progress):
            if on_progress:
                on_progress("LivePortrait 생성 영상에 AI 오디오 믹싱 및 최종 MP4 인코딩 중...")
            _mux_video_and_audio(lp_raw, mastered_audio_wav, final_mp4)
            return final_mp4, "liveportrait_gpu"

    # OpenCV Motion + Cut + Subject Matte + Reinhard Color Transfer Engine (works on every PC & GPU/CPU!)
    if on_progress:
        on_progress("원본 영상 프레임 모션·장면 컷·색감 분석 및 합성 렌더링 중...")

    cap = cv2.VideoCapture(str(ref_video))
    if not cap.isOpened():
        raise RuntimeError("원본 영상 파일을 열 수 없습니다.")

    fps = float(cap.get(cv2.CAP_PROP_FPS) or 24.0)
    fps = float(np.clip(fps, 15.0, 30.0))
    orig_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 1280)
    orig_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 720)

    # Cap render resolution to 960px long edge for fast, crisp local turnaround
    scale_cap = min(1.0, 960.0 / max(orig_w, orig_h))
    out_w = max(320, (int(orig_w * scale_cap) // 2) * 2)
    out_h = max(240, (int(orig_h * scale_cap) // 2) * 2)

    src_frames, src_is_image = _load_source_frames(source_visual, max_frames=240)
    src_rgba = _extract_subject_rgba(src_frames[0]) if src_is_image else None

    raw_video = work_dir / "synth_silent.mp4"
    writer = cv2.VideoWriter(str(raw_video), cv2.VideoWriter_fourcc(*"mp4v"), fps, (out_w, out_h))

    max_frames = int(fps * max_duration)
    prev_gray: np.ndarray | None = None
    dx_smooth = 0.0
    dy_smooth = 0.0
    zoom_smooth = 1.0
    scene_idx = 0

    # Precompute note timestamps for OtoMAD rhythm cuts
    note_starts = [n["start"] for n in notes]

    f_idx = 0
    while f_idx < max_frames:
        ok, ref_frame = cap.read()
        if not ok:
            break

        ref_resized = _fit_cover(ref_frame, out_w, out_h)
        ref_small = cv2.resize(ref_resized, (160, 90))
        gray = cv2.cvtColor(ref_small, cv2.COLOR_BGR2GRAY)

        # Estimate global optical-flow camera/head displacement from reference video
        if prev_gray is not None:
            diff = float(np.mean(np.abs(gray.astype(np.float32) - prev_gray.astype(np.float32)))) / 255.0
            if diff > 0.24:
                scene_idx += 1
            flow = cv2.calcOpticalFlowFarneback(
                prev_gray, gray, None, 0.5, 2, 11, 2, 5, 1.1, 0
            )
            dx = float(np.median(flow[:, :, 0])) * (out_w / 160.0)
            dy = float(np.median(flow[:, :, 1])) * (out_h / 90.0)
            motion_mag = float(np.mean(np.hypot(flow[:, :, 0], flow[:, :, 1])))
            dx_smooth = dx_smooth * 0.78 + np.clip(dx * 2.4, -out_w * 0.09, out_w * 0.09) * 0.22
            dy_smooth = dy_smooth * 0.78 + np.clip(dy * 2.4, -out_h * 0.09, out_h * 0.09) * 0.22
            zoom_smooth = zoom_smooth * 0.8 + (1.0 + np.clip(motion_mag * 0.03, 0.0, 0.14)) * 0.2
        prev_gray = gray

        t_sec = f_idx / fps

        if mode == "otomad_video":
            # Count how many melody notes have passed -> alternating flip + zoom hit + scene jump!
            note_idx = sum(1 for s in note_starts if s <= t_sec)
            time_since_note = t_sec - note_starts[note_idx - 1] if note_idx > 0 else 1.0
            punch = 1.0 + 0.13 * np.exp(-max(0.0, time_since_note) * 14.0)

            s_frame = src_frames[(f_idx + note_idx * 7) % len(src_frames)]
            canvas = _fit_cover(s_frame, out_w, out_h)
            if note_idx % 2 == 1:
                canvas = cv2.flip(canvas, 1)

            # Zoom punch & subtle tilt synced to melody pitch hits
            angle = (2.8 if note_idx % 2 == 0 else -2.8) * np.exp(-max(0.0, time_since_note) * 10.0)
            M = cv2.getRotationMatrix2D((out_w * 0.5, out_h * 0.5), angle, punch)
            canvas = cv2.warpAffine(canvas, M, (out_w, out_h), borderMode=cv2.BORDER_REFLECT101)
            canvas = _reinhard_color_transfer(canvas, ref_resized, strength=color_match_strength * 0.75)
        elif src_is_image and src_rgba is not None:
            # Composite extracted foreground character/person onto reference video scene,
            # driven by reference optical-flow motion + audio rhythm breathing + Lab color match!
            canvas = ref_resized.copy()
            # Slightly soften reference background so composited character blends cinematically
            canvas = cv2.GaussianBlur(canvas, (7, 7), 0)

            sub_h, sub_w = src_rgba.shape[:2]
            target_h = int(out_h * 0.86 * zoom_smooth)
            target_w = max(16, int(sub_w * (target_h / max(1, sub_h))))
            if target_w > int(out_w * 0.92):
                target_w = int(out_w * 0.92)
                target_h = max(16, int(sub_h * (target_w / max(1, sub_w))))

            sub_res = cv2.resize(src_rgba, (target_w, target_h), interpolation=cv2.INTER_LINEAR)
            sub_bgr = _reinhard_color_transfer(sub_res[:, :, :3], ref_resized, strength=color_match_strength)
            sub_alpha = (sub_res[:, :, 3:4].astype(np.float32) / 255.0)

            cx = int(out_w * 0.5 + dx_smooth)
            cy = int(out_h * 0.54 + dy_smooth)
            x1 = cx - target_w // 2
            y1 = cy - target_h // 2

            # Clip ROI safely to frame bounds
            sx1 = max(0, -x1)
            sy1 = max(0, -y1)
            dx1 = max(0, x1)
            dy1 = max(0, y1)
            copy_w = min(target_w - sx1, out_w - dx1)
            copy_h = min(target_h - sy1, out_h - dy1)
            if copy_w > 0 and copy_h > 0:
                roi_bg = canvas[dy1 : dy1 + copy_h, dx1 : dx1 + copy_w].astype(np.float32)
                roi_fg = sub_bgr[sy1 : sy1 + copy_h, sx1 : sx1 + copy_w].astype(np.float32)
                roi_a = sub_alpha[sy1 : sy1 + copy_h, sx1 : sx1 + copy_w]
                blended = roi_fg * roi_a + roi_bg * (1.0 - roi_a)
                canvas[dy1 : dy1 + copy_h, dx1 : dx1 + copy_w] = np.clip(blended, 0, 255).astype(np.uint8)
        else:
            # Source is a video: match reference cuts, optical-flow camera motion & Lab color grading!
            s_frame = src_frames[(f_idx + scene_idx * 17) % len(src_frames)]
            canvas = _fit_cover(s_frame, out_w, out_h)
            M = np.float32(
                [
                    [zoom_smooth, 0, (1.0 - zoom_smooth) * out_w * 0.5 + dx_smooth],
                    [0, zoom_smooth, (1.0 - zoom_smooth) * out_h * 0.5 + dy_smooth],
                ]
            )
            canvas = cv2.warpAffine(canvas, M, (out_w, out_h), borderMode=cv2.BORDER_REFLECT101)
            canvas = _reinhard_color_transfer(canvas, ref_resized, strength=color_match_strength)

        writer.write(canvas)
        f_idx += 1

    cap.release()
    writer.release()

    if on_progress:
        on_progress("FFmpeg H.264/AAC 최종 고화질 MP4 인코딩 중...")

    _mux_video_and_audio(raw_video, mastered_audio_wav, final_mp4)
    engine_label = (
        "otomad_rhythm_opencv"
        if mode == "otomad_video"
        else ("rembg_motion_clone" if HAS_REMBG and src_is_image else "opencv_motion_color_clone")
    )
    return final_mp4, engine_label
