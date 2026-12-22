import {
  ChevronFirst,
  ChevronLast,
  Frame,
  Grid2x2,
  Pause,
  Play,
  Repeat,
  SkipBack,
  SkipForward,
  Volume2,
} from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent, type TouchEvent } from 'react'
import { studioAudioEngine } from '../engine/audioEngine'
import { videoCompositor, type ClipBounds } from '../engine/compositor'
import { evaluateProperty, formatTimecode } from '../engine/keyframeEngine'
import type { EditorProject, TimelineClip } from '../types/editor'

interface PreviewMonitorProps {
  project: EditorProject
  currentTime: number
  totalDuration: number
  isPlaying: boolean
  loopPlayback: boolean
  selectedClipId: string | null
  onTogglePlay: () => void
  onSeek: (time: number) => void
  onStepFrame: (deltaFrames: number) => void
  onToggleLoop: () => void
  onSelectClip: (clipId: string | null) => void
  onUpdateClipTransformLive: (
    clipId: string,
    patch: Partial<{ posX: number; posY: number; scaleX: number; scaleY: number; rotation: number }>,
    commitHistory?: boolean
  ) => void
}

type DragAction =
  | {
      mode: 'move'
      clipId: string
      startCanvasX: number
      startCanvasY: number
      origPosX: number
      origPosY: number
    }
  | {
      mode: 'scale'
      clipId: string
      centerX: number
      centerY: number
      startDist: number
      origScaleX: number
      origScaleY: number
    }
  | {
      mode: 'rotate'
      clipId: string
      centerX: number
      centerY: number
      startAngle: number
      origRotation: number
    }

interface PinchGestureState {
  clipId: string
  startDist: number
  startAngle: number
  origScaleX: number
  origScaleY: number
  origRotation: number
}

export function PreviewMonitor({
  project,
  currentTime,
  totalDuration,
  isPlaying,
  loopPlayback,
  selectedClipId,
  onTogglePlay,
  onSeek,
  onStepFrame,
  onToggleLoop,
  onSelectClip,
  onUpdateClipTransformLive,
}: PreviewMonitorProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const boundsRef = useRef<ClipBounds[]>([])
  const dragRef = useRef<DragAction | null>(null)
  const pinchRef = useRef<PinchGestureState | null>(null)

  const [showSafeGuides, setShowSafeGuides] = useState(false)
  const [showGizmos, setShowGizmos] = useState(true)
  const [zoomMode, setZoomMode] = useState<'fit' | '50' | '75' | '100'>('fit')
  const [vu, setVu] = useState({ left: 0, right: 0, peakDb: -60 })
  const [mediaRevision, setMediaRevision] = useState(0)

  useEffect(() => {
    return videoCompositor.subscribeMediaReady(() => setMediaRevision((r) => r + 1))
  }, [])

  // Render composition whenever project, currentTime, selection, guides, or loaded media change
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    videoCompositor.syncVideosPlayback(project, currentTime, isPlaying)
    boundsRef.current = videoCompositor.renderFrame(canvas, project, currentTime, {
      showSafeGuides,
      selectedClipId,
      showGizmos,
    })
  }, [project, currentTime, isPlaying, showSafeGuides, selectedClipId, showGizmos, mediaRevision])

  // Live VU meter polling while playing
  useEffect(() => {
    if (!isPlaying) return
    let raf = 0
    const poll = () => {
      setVu(studioAudioEngine.getStereoLevels())
      raf = requestAnimationFrame(poll)
    }
    raf = requestAnimationFrame(poll)
    return () => cancelAnimationFrame(raf)
  }, [isPlaying])

  const displayVu = isPlaying ? vu : { left: 0, right: 0, peakDb: -60 }

  const getCanvasCoords = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current
    if (!canvas) return { x: 0, y: 0 }
    const rect = canvas.getBoundingClientRect()
    const scaleX = project.width / Math.max(1, rect.width)
    const scaleY = project.height / Math.max(1, rect.height)
    return {
      x: (clientX - rect.left) * scaleX,
      y: (clientY - rect.top) * scaleY,
    }
  }

  const handleCanvasPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (pinchRef.current) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const pt = getCanvasCoords(e.clientX, e.clientY)
    const boundsList = boundsRef.current

    // 1. Check gizmo handles on currently selected clip first
    if (selectedClipId && showGizmos) {
      const selBounds = boundsList.find((b) => b.clipId === selectedClipId)
      const selClip = project.clips.find((c) => c.id === selectedClipId)
      if (selBounds && selClip) {
        const localTime = Math.max(0, currentTime - selClip.startTime)
        const dx = pt.x - selBounds.cx
        const dy = pt.y - selBounds.cy
        const cos = Math.cos(-selBounds.rotationRad)
        const sin = Math.sin(-selBounds.rotationRad)
        const lx = dx * cos - dy * sin
        const ly = dx * sin + dy * cos

        // Check rotation knob (generous hit radius for touch)
        const rotKnobY = -selBounds.height / 2 - 42
        if (Math.hypot(lx, ly - rotKnobY) <= 34) {
          dragRef.current = {
            mode: 'rotate',
            clipId: selClip.id,
            centerX: selBounds.cx,
            centerY: selBounds.cy,
            startAngle: Math.atan2(pt.y - selBounds.cy, pt.x - selBounds.cx),
            origRotation: evaluateProperty(selClip, 'rotation', localTime),
          }
          return
        }

        // Check 4 corner scale handles
        const hw = selBounds.width / 2
        const hh = selBounds.height / 2
        const corners = [
          [-hw, -hh],
          [hw, -hh],
          [hw, hh],
          [-hw, hh],
        ]
        for (const [cx, cy] of corners) {
          if (Math.hypot(lx - cx, ly - cy) <= 36) {
            dragRef.current = {
              mode: 'scale',
              clipId: selClip.id,
              centerX: selBounds.cx,
              centerY: selBounds.cy,
              startDist: Math.max(20, Math.hypot(pt.x - selBounds.cx, pt.y - selBounds.cy)),
              origScaleX: evaluateProperty(selClip, 'scaleX', localTime),
              origScaleY: evaluateProperty(selClip, 'scaleY', localTime),
            }
            return
          }
        }
      }
    }

    // 2. Hit-test visual layers from topmost to bottommost
    for (let i = boundsList.length - 1; i >= 0; i--) {
      const b = boundsList[i]
      const dx = pt.x - b.cx
      const dy = pt.y - b.cy
      const cos = Math.cos(-b.rotationRad)
      const sin = Math.sin(-b.rotationRad)
      const lx = dx * cos - dy * sin
      const ly = dx * sin + dy * cos
      if (Math.abs(lx) <= b.width / 2 && Math.abs(ly) <= b.height / 2) {
        onSelectClip(b.clipId)
        const clip: TimelineClip | undefined = project.clips.find((c) => c.id === b.clipId)
        if (clip) {
          const localTime = Math.max(0, currentTime - clip.startTime)
          dragRef.current = {
            mode: 'move',
            clipId: clip.id,
            startCanvasX: pt.x,
            startCanvasY: pt.y,
            origPosX: evaluateProperty(clip, 'posX', localTime),
            origPosY: evaluateProperty(clip, 'posY', localTime),
          }
        }
        return
      }
    }
    onSelectClip(null)
  }

  const handleCanvasPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (pinchRef.current) return
    const drag = dragRef.current
    if (!drag) return
    const pt = getCanvasCoords(e.clientX, e.clientY)

    if (drag.mode === 'move') {
      const nx = Math.round(drag.origPosX + (pt.x - drag.startCanvasX))
      const ny = Math.round(drag.origPosY + (pt.y - drag.startCanvasY))
      onUpdateClipTransformLive(drag.clipId, { posX: nx, posY: ny }, false)
    } else if (drag.mode === 'scale') {
      const dist = Math.max(12, Math.hypot(pt.x - drag.centerX, pt.y - drag.centerY))
      const factor = dist / drag.startDist
      const sx = Math.max(0.05, Math.min(5, Math.round(drag.origScaleX * factor * 100) / 100))
      const sy = Math.max(0.05, Math.min(5, Math.round(drag.origScaleY * factor * 100) / 100))
      onUpdateClipTransformLive(drag.clipId, { scaleX: sx, scaleY: sy }, false)
    } else if (drag.mode === 'rotate') {
      const angle = Math.atan2(pt.y - drag.centerY, pt.x - drag.centerX)
      const deltaDeg = ((angle - drag.startAngle) * 180) / Math.PI
      const rot = Math.round((drag.origRotation + deltaDeg) * 10) / 10
      onUpdateClipTransformLive(drag.clipId, { rotation: rot }, false)
    }
  }

  const handleCanvasPointerUp = () => {
    dragRef.current = null
  }

  // 2-finger mobile pinch-to-scale & twist-to-rotate directly on preview canvas
  const handleTouchStart = (e: TouchEvent<HTMLCanvasElement>) => {
    if (e.touches.length === 2 && selectedClipId) {
      const clip = project.clips.find((c) => c.id === selectedClipId)
      if (!clip || clip.kind === 'audio') return
      dragRef.current = null
      const t1 = e.touches[0]
      const t2 = e.touches[1]
      const dist = Math.max(12, Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY))
      const angle = Math.atan2(t2.clientY - t1.clientY, t2.clientX - t1.clientX)
      const localTime = Math.max(0, currentTime - clip.startTime)
      pinchRef.current = {
        clipId: clip.id,
        startDist: dist,
        startAngle: angle,
        origScaleX: evaluateProperty(clip, 'scaleX', localTime),
        origScaleY: evaluateProperty(clip, 'scaleY', localTime),
        origRotation: evaluateProperty(clip, 'rotation', localTime),
      }
    }
  }

  const handleTouchMove = (e: TouchEvent<HTMLCanvasElement>) => {
    const pinch = pinchRef.current
    if (!pinch || e.touches.length !== 2) return
    const t1 = e.touches[0]
    const t2 = e.touches[1]
    const dist = Math.max(12, Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY))
    const angle = Math.atan2(t2.clientY - t1.clientY, t2.clientX - t1.clientX)
    const factor = dist / pinch.startDist
    const deltaDeg = ((angle - pinch.startAngle) * 180) / Math.PI
    onUpdateClipTransformLive(
      pinch.clipId,
      {
        scaleX: Math.max(0.05, Math.min(5, Math.round(pinch.origScaleX * factor * 100) / 100)),
        scaleY: Math.max(0.05, Math.min(5, Math.round(pinch.origScaleY * factor * 100) / 100)),
        rotation: Math.round((pinch.origRotation + deltaDeg) * 10) / 10,
      },
      false
    )
  }

  const handleTouchEnd = (e: TouchEvent<HTMLCanvasElement>) => {
    if (e.touches.length < 2) {
      pinchRef.current = null
    }
  }

  const canvasScaleStyle =
    zoomMode === 'fit'
      ? { maxWidth: '100%', maxHeight: '100%', width: 'auto', height: 'auto' }
      : {
          width: `${Math.round((project.width * Number(zoomMode)) / 240)}px`,
          height: 'auto',
        }

  return (
    <section className="dock-panel dock-center" aria-label="컴포지션 프리뷰 모니터">
      <div className="monitor-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 11.5, fontWeight: 600 }}>컴포지션 모니터</span>
          <span className="tag-pill mono">
            {project.width}×{project.height} · {project.fps}fps
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <button
            id="btn-toggle-guides"
            className={`btn btn-sm ${showSafeGuides ? 'btn-active' : ''}`}
            onClick={() => setShowSafeGuides((v) => !v)}
            title="안전 영역 가이드라인 (Action/Title Safe)"
          >
            <Grid2x2 size={12} />가이드
          </button>
          <button
            id="btn-toggle-gizmos"
            className={`btn btn-sm ${showGizmos ? 'btn-active' : ''}`}
            onClick={() => setShowGizmos((v) => !v)}
            title="캔버스 직접 이동·크기·회전 핸들 표시"
          >
            <Frame size={12} />트랜스폼 핸들
          </button>
          <select
            id="select-monitor-zoom"
            value={zoomMode}
            onChange={(e) => setZoomMode(e.target.value as 'fit' | '50' | '75' | '100')}
            aria-label="프리뷰 줌"
            style={{ height: 24, fontSize: 11 }}
          >
            <option value="fit">화면에 맞춤</option>
            <option value="50">50%</option>
            <option value="75">75%</option>
            <option value="100">100%</option>
          </select>
        </div>
      </div>

      <div className="monitor-stage">
        <div className="monitor-canvas-wrap">
          <canvas
            id="preview-canvas"
            ref={canvasRef}
            width={project.width}
            height={project.height}
            className="monitor-canvas"
            style={canvasScaleStyle}
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handleCanvasPointerMove}
            onPointerUp={handleCanvasPointerUp}
            onPointerCancel={handleCanvasPointerUp}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
          />
        </div>
      </div>

      <div className="monitor-transport">
        <div style={{ display: 'flex', alignItems: 'center' }}>
          <span id="timecode-readout" className="timecode-display mono">
            {formatTimecode(currentTime, project.fps)}
          </span>
          <span className="timecode-total mono">/ {formatTimecode(totalDuration, project.fps)}</span>
        </div>

        <div className="transport-controls">
          <button
            id="btn-transport-start"
            className="btn btn-icon btn-sm"
            onClick={() => onSeek(0)}
            title="처음으로 (Home)"
          >
            <ChevronFirst size={14} />
          </button>
          <button
            id="btn-transport-prev"
            className="btn btn-icon btn-sm"
            onClick={() => onStepFrame(-1)}
            title="이전 프레임 (,)"
          >
            <SkipBack size={13} />
          </button>
          <button
            id="btn-transport-play"
            className={`btn btn-sm ${isPlaying ? 'btn-active' : 'btn-primary'}`}
            onClick={onTogglePlay}
            style={{ width: 66 }}
            title="재생 / 일시정지 (Space)"
          >
            {isPlaying ? <Pause size={13} /> : <Play size={13} />}
            {isPlaying ? '일시정지' : '재생'}
          </button>
          <button
            id="btn-transport-next"
            className="btn btn-icon btn-sm"
            onClick={() => onStepFrame(1)}
            title="다음 프레임 (.)"
          >
            <SkipForward size={13} />
          </button>
          <button
            id="btn-transport-end"
            className="btn btn-icon btn-sm"
            onClick={() => onSeek(totalDuration)}
            title="끝으로 (End)"
          >
            <ChevronLast size={14} />
          </button>
          <button
            id="btn-transport-loop"
            className={`btn btn-icon btn-sm ${loopPlayback ? 'btn-active' : ''}`}
            onClick={onToggleLoop}
            title="반복 재생"
          >
            <Repeat size={13} />
          </button>
        </div>

        <div className="vu-meter-box" title="실시간 스테레오 오디오 출력 미터 (L/R)">
          <Volume2 size={13} color="var(--text-secondary)" />
          <div className="vu-bars">
            <div className="vu-track">
              <div className="vu-fill" style={{ width: `${Math.round(displayVu.left * 100)}%` }} />
            </div>
            <div className="vu-track">
              <div className="vu-fill" style={{ width: `${Math.round(displayVu.right * 100)}%` }} />
            </div>
          </div>
          <span className="vu-db mono">
            {displayVu.peakDb <= -59 ? '-∞' : `${displayVu.peakDb.toFixed(0)}dB`}
          </span>
        </div>
      </div>
    </section>
  )
}
