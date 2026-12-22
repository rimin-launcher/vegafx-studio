import { CheckCircle2, Download, Film, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { exportProjectVideo, getProjectDuration } from '../engine/exportEngine'
import { getRuntimePlatform } from '../engine/mobileBridge'
import type { EditorProject, ExportOptions, ExportProgress } from '../types/editor'

interface ExportModalProps {
  project: EditorProject
  onClose: () => void
  onExportComplete: (message: string) => void
}

const RESOLUTIONS = [
  { label: '1920 × 1080 (Full HD 16:9)', w: 1920, h: 1080 },
  { label: '1280 × 720 (HD 16:9)', w: 1280, h: 720 },
  { label: '3840 × 2160 (4K UHD)', w: 3840, h: 2160 },
  { label: '1080 × 1920 (세로 쇼츠 / 릴스)', w: 1080, h: 1920 },
]

export function ExportModal({ project, onClose, onExportComplete }: ExportModalProps) {
  const [format, setFormat] = useState<'mp4' | 'webm'>('mp4')
  const [resIndex, setResIndex] = useState(0)
  const [fps, setFps] = useState(project.fps || 30)
  const [videoBitrateKbps, setVideoBitrateKbps] = useState(10000)
  const [audioBitrateKbps, setAudioBitrateKbps] = useState(256)
  const [normalizeAudio, setNormalizeAudio] = useState(true)
  const [fileName, setFileName] = useState(project.name || 'vegafx_export')

  const [ffmpegAvailable, setFfmpegAvailable] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [progress, setProgress] = useState<ExportProgress | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const totalDuration = getProjectDuration(project)
  const runtimePlatform = getRuntimePlatform()

  useEffect(() => {
    if (window.electronAPI?.isElectron) {
      void window.electronAPI
        .checkFfmpegAvailable()
        .then((res) => setFfmpegAvailable(res.available))
        .catch(() => setFfmpegAvailable(false))
    }
  }, [])

  const handleStartExport = async () => {
    setErrorMsg(null)
    setExporting(true)
    const ac = new AbortController()
    abortRef.current = ac

    const res = RESOLUTIONS[resIndex]
    const options: ExportOptions = {
      format,
      width: res.w,
      height: res.h,
      fps,
      videoBitrateKbps,
      audioBitrateKbps,
      normalizeAudio,
      targetLufs: project.aiTargetLufs,
      fileName,
    }

    try {
      const result = await exportProjectVideo(project, options, setProgress, ac.signal)
      const msg = result.outputPath
        ? `영상 내보내기 완료: ${result.outputPath}`
        : `영상 내보내기 완료: ${result.downloadedFileName}`
      onExportComplete(msg)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '내보내기 중 오류가 발생했습니다.')
    } finally {
      setExporting(false)
      abortRef.current = null
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="export-modal-title">
      <div className="modal-card">
        <div className="modal-header">
          <h2 id="export-modal-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <Film size={15} color="#2e95ea" />
            영상 렌더링 &amp; 내보내기
          </h2>
          <button
            className="btn btn-icon btn-sm"
            disabled={exporting}
            onClick={onClose}
            aria-label="닫기"
          >
            <X size={14} />
          </button>
        </div>

        <div className="modal-body">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5 }}>
            <span style={{ color: 'var(--text-secondary)' }}>인코딩 백엔드</span>
            <span className={`tag-pill ${ffmpegAvailable || runtimePlatform === 'android' ? 'green' : 'ai'}`}>
              {ffmpegAvailable
                ? 'Electron 네이티브 FFmpeg (H.264 / VP9)'
                : runtimePlatform === 'android'
                  ? 'Android 네이티브 저장 & 공유 (WebM / MP4)'
                  : '브라우저 MediaRecorder (WebM / MP4)'}
            </span>
          </div>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>파일 이름</span>
            <input
              id="export-filename-input"
              type="text"
              value={fileName}
              disabled={exporting}
              onChange={(e) => setFileName(e.target.value)}
            />
          </label>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>컨테이너 포맷</span>
              <select
                id="export-format-select"
                value={format}
                disabled={exporting}
                onChange={(e) => setFormat(e.target.value as 'mp4' | 'webm')}
              >
                <option value="mp4">MP4 (H.264 + AAC)</option>
                <option value="webm">WebM (VP9 + Opus)</option>
              </select>
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>프레임레이트 (FPS)</span>
              <select
                id="export-fps-select"
                value={fps}
                disabled={exporting}
                onChange={(e) => setFps(Number(e.target.value))}
              >
                <option value={24}>24 fps (시네마)</option>
                <option value={30}>30 fps (표준)</option>
                <option value={60}>60 fps (부드러운 모션)</option>
              </select>
            </label>
          </div>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>해상도</span>
            <select
              id="export-res-select"
              value={resIndex}
              disabled={exporting}
              onChange={(e) => setResIndex(Number(e.target.value))}
            >
              {RESOLUTIONS.map((r, i) => (
                <option key={r.label} value={i}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                비디오 비트레이트 ({(videoBitrateKbps / 1000).toFixed(0)} Mbps)
              </span>
              <input
                type="range"
                min={3000}
                max={24000}
                step={1000}
                disabled={exporting}
                value={videoBitrateKbps}
                onChange={(e) => setVideoBitrateKbps(Number(e.target.value))}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>오디오 비트레이트</span>
              <select
                value={audioBitrateKbps}
                disabled={exporting}
                onChange={(e) => setAudioBitrateKbps(Number(e.target.value))}
              >
                <option value={128}>128 kbps</option>
                <option value={192}>192 kbps</option>
                <option value={256}>256 kbps (권장)</option>
                <option value={320}>320 kbps (고음질)</option>
              </select>
            </label>
          </div>

          <div className="toggle-row" style={{ background: 'var(--bg-well)', padding: '7px 10px', borderRadius: 5, border: '1px solid var(--border-subtle)' }}>
            <span>마스터 오디오 AI 라우드니스 정규화 ({project.aiTargetLufs} LUFS)</span>
            <button
              type="button"
              role="switch"
              aria-checked={normalizeAudio}
              disabled={exporting}
              className={`switch ai ${normalizeAudio ? 'on' : ''}`}
              onClick={() => setNormalizeAudio((v) => !v)}
            >
              <span className="switch-knob" />
            </button>
          </div>

          <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            총 렌더링 길이: {totalDuration.toFixed(1)}초 · 예상 프레임: {Math.ceil(totalDuration * fps)} 프레임
          </div>

          {progress && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  {progress.phase === 'done' && <CheckCircle2 size={13} color="#2fb37c" />}
                  {progress.message}
                </span>
                <span className="mono">{progress.percent}%</span>
              </div>
              <div className="progress-bar-track">
                <div className="progress-bar-fill" style={{ width: `${progress.percent}%` }} />
              </div>
            </div>
          )}

          {errorMsg && (
            <div style={{ color: '#f19996', fontSize: 11.5, background: 'rgba(217,83,79,0.12)', padding: '7px 10px', borderRadius: 4 }}>
              {errorMsg}
            </div>
          )}
        </div>

        <div className="modal-footer">
          {exporting ? (
            <button
              className="btn btn-danger"
              onClick={() => abortRef.current?.abort()}
            >
              렌더링 중단
            </button>
          ) : (
            <>
              <button className="btn" onClick={onClose}>
                닫기
              </button>
              <button id="btn-start-export" className="btn btn-primary" onClick={() => void handleStartExport()}>
                <Download size={13} />
                렌더링 시작
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
