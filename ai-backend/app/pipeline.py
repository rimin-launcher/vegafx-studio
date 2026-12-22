from __future__ import annotations

import threading
import time
import traceback
import uuid
from dataclasses import dataclass, field, asdict
from pathlib import Path
from typing import Any

from .audio_separator import extract_audio_to_wav, separate_vocals_and_bgm
from .config import OUTPUTS_DIR, WORK_DIR, detect_gpu_info
from .video_clone import synthesize_ai_video
from .voice_synth import mix_vocal_with_bgm, synthesize_ai_voice


@dataclass
class SynthesisJob:
    job_id: str
    status: str = "queued"  # queued | running | completed | failed
    progress: int = 0
    stage: str = "대기 중..."
    mode: str = "full_remake"
    output_filename: str | None = None
    output_url: str | None = None
    engines_used: dict[str, str] = field(default_factory=dict)
    notes_detected: int = 0
    error: str | None = None
    created_at: float = field(default_factory=time.time)
    elapsed_sec: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["elapsed_sec"] = round(time.time() - self.created_at, 1) if self.status == "running" else round(self.elapsed_sec, 1)
        return d


class JobManager:
    def __init__(self) -> None:
        self._jobs: dict[str, SynthesisJob] = {}
        self._lock = threading.Lock()

    def get(self, job_id: str) -> SynthesisJob | None:
        with self._lock:
            return self._jobs.get(job_id)

    def create_and_run(
        self,
        ref_video: Path,
        source_visual: Path | None,
        source_voice: Path | None,
        mode: str = "full_remake",
        voice_mode: str = "otomad_vocal",
        voice_engine: str = "auto",
        slice_start: float | None = None,
        slice_end: float | None = None,
        semitone_shift: int = 0,
        formant_shift: float = 1.0,
        vocal_gain: float = 1.15,
        bgm_gain: float = 0.72,
        color_match_strength: float = 0.62,
        max_duration: float = 20.0,
        reference_vocals: Path | None = None,
        reference_bgm: Path | None = None,
        audio_offset_sec: float = 0.0,
        overlay_video: Path | None = None,
        title_card: Path | None = None,
        visual_style: str = "auto",
    ) -> SynthesisJob:
        job_id = uuid.uuid4().hex[:12]
        job = SynthesisJob(job_id=job_id, status="running", progress=5, stage="AI 파이프라인 준비 중...", mode=mode)
        with self._lock:
            self._jobs[job_id] = job

        def _worker() -> None:
            t0 = time.time()
            job_work = WORK_DIR / job_id
            job_work.mkdir(parents=True, exist_ok=True)

            def _update(pct: int, msg: str) -> None:
                with self._lock:
                    job.progress = pct
                    job.stage = msg

            try:
                gpu = detect_gpu_info()
                device = gpu["device"]

                # Step 1: Either use official pre-separated Acapella + MR stems (0% separation loss!)
                # or extract & separate directly from reference video
                if reference_vocals is not None and reference_vocals.exists() and reference_bgm is not None and reference_bgm.exists():
                    import subprocess
                    from .config import find_ffmpeg

                    _update(22, "1/4 공식 순수 보컬(Acapella) 및 반주(MR) 구간 정렬 중...")
                    vocals_wav = job_work / "official_vocals.wav"
                    bgm_wav = job_work / "official_bgm.wav"
                    ff = find_ffmpeg()
                    for src_p, dst_p in ((reference_vocals, vocals_wav), (reference_bgm, bgm_wav)):
                        cmd = [ff, "-y"]
                        if audio_offset_sec > 0.001:
                            cmd += ["-ss", f"{audio_offset_sec:.3f}"]
                        cmd += ["-i", str(src_p), "-t", f"{max_duration:.3f}", "-ar", "44100", "-ac", "2", str(dst_p)]
                        subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                    ref_audio_wav = bgm_wav
                    job.engines_used["separation"] = "official_studio_stems"
                else:
                    _update(12, "1/4 원본 영상에서 오디오 추출 중...")
                    ref_audio_wav = extract_audio_to_wav(ref_video, job_work / "ref_full.wav", max_duration=max_duration)

                    _update(24, "1/4 보컬과 반주(MR) 분리 중...")
                    vocals_wav, bgm_wav, sep_engine = separate_vocals_and_bgm(
                        ref_audio_wav,
                        job_work / "stems",
                        device=device,
                        on_progress=lambda m: _update(28, f"1/4 {m}"),
                    )
                    job.engines_used["separation"] = sep_engine

                # Step 2: AI Voice Synthesis (if user provided voice/video with audio and mode uses voice tuning)
                use_voice_file = source_voice or (source_visual if source_visual and source_visual.suffix.lower() in {".mp4", ".mov", ".webm", ".mkv", ".wav", ".mp3", ".m4a"} else None)
                mastered_audio = ref_audio_wav
                notes: list[dict[str, float]] = []

                if mode in ("voice_only", "otomad_video", "full_remake", "mv_stage_otomad") and use_voice_file is not None:
                    _update(42, "2/4 내 소스 음원 추출 및 WORLD/Seed-VC AI 음조절 준비 중...")
                    user_voice_wav = extract_audio_to_wav(use_voice_file, job_work / "user_voice.wav", channels=1, max_duration=20.0)
                    synth_vocal_wav, v_engine, notes = synthesize_ai_voice(
                        ref_vocals_wav=vocals_wav,
                        source_voice_wav=user_voice_wav,
                        out_wav=job_work / "synth_vocal.wav",
                        voice_engine=voice_engine,
                        voice_mode=voice_mode,
                        slice_start=slice_start,
                        slice_end=slice_end,
                        semitone_shift=semitone_shift,
                        formant_shift=formant_shift,
                        max_duration=max_duration,
                        on_progress=lambda m: _update(54, f"2/4 {m}"),
                    )
                    job.engines_used["voice"] = v_engine
                    job.notes_detected = len(notes)

                    _update(64, "2/4 합성 보컬 + 순수 원곡 반주(MR) 마스터링 믹스 중...")
                    mastered_audio = mix_vocal_with_bgm(
                        synth_vocal_wav,
                        bgm_wav,
                        job_work / "mastered_mix.wav",
                        vocal_gain=vocal_gain,
                        bgm_gain=bgm_gain,
                    )
                else:
                    job.engines_used["voice"] = "original_reference_audio"

                # Step 3: AI Video Synthesis (LivePortrait / MV Stage 1930s Cartoon / Matte-Motion-Color / OtoMAD)
                _update(74, "3/4 원본 영상 스타일·인물·동작 AI 영상 합성 시작...")
                out_name = f"vegafx_ai_{job_id}.mp4"
                final_mp4 = OUTPUTS_DIR / out_name
                _, vid_engine = synthesize_ai_video(
                    ref_video=ref_video,
                    source_visual=source_visual,
                    mastered_audio_wav=mastered_audio,
                    final_mp4=final_mp4,
                    mode=mode,
                    notes=notes,
                    max_duration=max_duration,
                    color_match_strength=color_match_strength,
                    visual_style=visual_style,
                    overlay_video=overlay_video,
                    title_card=title_card,
                    on_progress=lambda m: _update(86, f"3/4 {m}"),
                )
                job.engines_used["video"] = vid_engine

                with self._lock:
                    job.progress = 100
                    job.status = "completed"
                    job.stage = "AI 합성 완료! 바로 재생 및 MP4 다운로드할 수 있습니다."
                    job.output_filename = out_name
                    job.output_url = f"/api/outputs/{out_name}"
                    job.elapsed_sec = time.time() - t0
            except Exception as exc:
                traceback.print_exc()
                with self._lock:
                    job.status = "failed"
                    job.error = str(exc)
                    job.stage = f"오류 발생: {exc}"
                    job.elapsed_sec = time.time() - t0

        thread = threading.Thread(target=_worker, daemon=True)
        thread.start()
        return job


job_manager = JobManager()
