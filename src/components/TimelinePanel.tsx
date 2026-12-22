import {
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Film,
  Layers,
  LineChart,
  Lock,
  Magnet,
  MousePointer2,
  Plus,
  Scissors,
  Sparkles,
  Trash2,
  Unlock,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type PointerEvent } from 'react'
import { evaluateProperty } from '../engine/keyframeEngine'
import type {
  AnimatableProperty,
  EditorProject,
  Keyframe,
  MediaAsset,
  TimelineClip,
  ToolMode,
  Track,
  TrackType,
} from '../types/editor'
import { GraphEditor } from './GraphEditor'

interface TimelinePanelProps {
  project: EditorProject
  currentTime: number
  totalDuration: number
  selectedClipId: string | null
  toolMode: ToolMode
  snapEnabled: boolean
  showGraphEditor: boolean
  graphProperty: AnimatableProperty
  onChangeToolMode: (mode: ToolMode) => void
  onToggleSnap: () => void
  onToggleGraphEditor: () => void
  onChangeGraphProperty: (prop: AnimatableProperty) => void
  onSeek: (time: number) => void
  onSelectClip: (clipId: string | null) => void
  onMoveOrTrimClip: (
    clipId: string,
    patch: Partial<Pick<TimelineClip, 'startTime' | 'duration' | 'trimStart' | 'trackId'>>,
    commit?: boolean
  ) => void
  onSplitClip: (clipId: string, time: number) => void
  onSplitAtPlayhead: () => void
  onDeleteClip: (clipId: string, ripple?: boolean) => void
  onAddTrack: (type: TrackType) => void
  onUpdateTrack: (trackId: string, patch: Partial<Track>) => void
  onDropAssetOnTrack: (assetId: string, trackId: string, startTime: number) => void
  onUpdateKeyframes: (clipId: string, prop: AnimatableProperty, next: Keyframe[]) => void
}

type ClipDragState = {
  mode: 'move' | 'trim-left' | 'trim-right'
  clipId: string
  startClientX: number
  origStartTime: number
  origDuration: number
  origTrimStart: number
  origTrackId: string
  sourceDuration: number
  kind: TimelineClip['kind']
}

function ClipWaveformOverlay({
  clip,
  asset,
  widthPx,
  heightPx,
}: {
  clip: TimelineClip
  asset?: MediaAsset
  widthPx: number
  heightPx: number
}) {
  const peaks = asset?.waveform
  const volKfs = clip.keyframes.volume
  const w = Math.max(24, Math.round(widthPx))
  const h = Math.max(20, Math.round(heightPx))

  // Compute waveform bar path cropped to trimStart..trimStart+duration
  const bars = useMemo(() => {
    if (!peaks || peaks.length === 0) return null
    const srcDur = Math.max(0.1, clip.sourceDuration || asset?.duration || clip.duration)
    const startIdx = Math.floor((clip.trimStart / srcDur) * peaks.length)
    const endIdx = Math.min(peaks.length, Math.ceil(((clip.trimStart + clip.duration) / srcDur) * peaks.length))
    const slice = peaks.slice(Math.max(0, startIdx), Math.max(startIdx + 1, endIdx))
    const barCount = Math.min(140, Math.max(12, Math.floor(w / 3)))
    const pts: Array<{ x: number; y: number; bh: number }> = []
    for (let i = 0; i < barCount; i++) {
      const idx = Math.min(slice.length - 1, Math.floor((i / barCount) * slice.length))
      const amp = slice[idx] ?? 0
      const bh = Math.max(2, amp * (h - 6))
      pts.push({
        x: (i / barCount) * w,
        y: (h - bh) / 2,
        bh,
      })
    }
    return pts
  }, [peaks, clip.trimStart, clip.duration, clip.sourceDuration, asset?.duration, w, h])

  // Compute volume envelope polyline (shows AI Auto-Ducking dips visually right on clip!)
  const envPoints = useMemo(() => {
    if (!volKfs || volKfs.length === 0) return null
    const steps = Math.min(80, Math.max(16, Math.floor(w / 8)))
    const pts: string[] = []
    for (let i = 0; i <= steps; i++) {
      const frac = i / steps
      const localT = frac * clip.duration
      const vol = evaluateProperty(clip, 'volume', localT)
      const norm = Math.max(0, Math.min(1, vol / 1.5))
      const y = h - 3 - norm * (h - 8)
      pts.push(`${(frac * w).toFixed(1)},${y.toFixed(1)}`)
    }
    return pts.join(' ')
  }, [clip, volKfs, w, h])

  const fadeInW = clip.audio.fadeIn > 0 ? Math.min(w * 0.45, (clip.audio.fadeIn / Math.max(0.1, clip.duration)) * w) : 0
  const fadeOutW = clip.audio.fadeOut > 0 ? Math.min(w * 0.45, (clip.audio.fadeOut / Math.max(0.1, clip.duration)) * w) : 0

  return (
    <svg
      width="100%"
      height="100%"
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      style={{ display: 'block', pointerEvents: 'none' }}
    >
      {bars &&
        bars.map((b, i) => (
          <rect
            key={i}
            x={b.x}
            y={b.y}
            width={Math.max(1.2, w / bars.length - 1)}
            height={b.bh}
            rx={0.8}
            fill="rgba(124, 232, 186, 0.56)"
          />
        ))}

      {/* Vegas-style visual fade-in / fade-out slopes */}
      {fadeInW > 2 && (
        <polygon points={`0,0 ${fadeInW},0 0,${h}`} fill="rgba(10, 14, 18, 0.48)" />
      )}
      {fadeOutW > 2 && (
        <polygon points={`${w - fadeOutW},0 ${w},0 ${w},${h}`} fill="rgba(10, 14, 18, 0.48)" />
      )}

      {/* Keyframed volume / AI Auto-Ducking envelope */}
      {envPoints && (
        <polyline
          points={envPoints}
          fill="none"
          stroke="#f3c46b"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
      )}
    </svg>
  )
}

export function TimelinePanel({
  project,
  currentTime,
  totalDuration,
  selectedClipId,
  toolMode,
  snapEnabled,
  showGraphEditor,
  graphProperty,
  onChangeToolMode,
  onToggleSnap,
  onToggleGraphEditor,
  onChangeGraphProperty,
  onSeek,
  onSelectClip,
  onMoveOrTrimClip,
  onSplitClip,
  onSplitAtPlayhead,
  onDeleteClip,
  onAddTrack,
  onUpdateTrack,
  onDropAssetOnTrack,
  onUpdateKeyframes,
}: TimelinePanelProps) {
  const [pxPerSec, setPxPerSec] = useState(76)
  const scrollAreaRef = useRef<HTMLDivElement | null>(null)
  const headersScrollRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<ClipDragState | null>(null)
  const scrubbingRef = useRef(false)

  const timelineSeconds = Math.max(totalDuration + 10, 24)
  const stageWidth = Math.ceil(timelineSeconds * pxPerSec)
  const assetMap = useMemo(
    () => new Map<string, MediaAsset>(project.assets.map((a) => [a.id, a])),
    [project.assets]
  )
  const selectedClip = useMemo(
    () => project.clips.find((c) => c.id === selectedClipId) || null,
    [project.clips, selectedClipId]
  )

  const snapTime = useCallback(
    (rawTime: number, excludeClipId?: string): number => {
      const safe = Math.max(0, rawTime)
      if (!snapEnabled) return Math.round(safe * 1000) / 1000
      const thresholdSec = 10 / pxPerSec
      const candidates: number[] = [0, currentTime]
      for (const c of project.clips) {
        if (c.id === excludeClipId) continue
        candidates.push(c.startTime, c.startTime + c.duration)
      }
      for (const b of project.beatMarkers) {
        candidates.push(b.time)
      }
      let best = safe
      let minDiff = thresholdSec
      for (const cand of candidates) {
        const diff = Math.abs(cand - safe)
        if (diff < minDiff) {
          minDiff = diff
          best = cand
        }
      }
      return Math.round(best * 1000) / 1000
    },
    [snapEnabled, pxPerSec, currentTime, project.clips, project.beatMarkers]
  )

  // Global pointer drag handler for clip move/trim & playhead scrubbing (mouse + touch)
  useEffect(() => {
    const onPointerMove = (e: globalThis.PointerEvent) => {
      if (scrubbingRef.current && scrollAreaRef.current) {
        const rect = scrollAreaRef.current.getBoundingClientRect()
        const x = e.clientX - rect.left + scrollAreaRef.current.scrollLeft
        onSeek(Math.max(0, x / pxPerSec))
        return
      }

      const drag = dragRef.current
      if (!drag) return
      const deltaSec = (e.clientX - drag.startClientX) / pxPerSec

      if (drag.mode === 'move') {
        const nextStart = snapTime(drag.origStartTime + deltaSec, drag.clipId)
        onMoveOrTrimClip(drag.clipId, { startTime: nextStart }, false)
      } else if (drag.mode === 'trim-right') {
        const maxDur =
          drag.kind === 'video' || drag.kind === 'audio'
            ? Math.max(0.25, drag.sourceDuration - drag.origTrimStart)
            : 180
        const nextDur = Math.max(0.25, Math.min(maxDur, drag.origDuration + deltaSec))
        const snappedEnd = snapTime(drag.origStartTime + nextDur, drag.clipId)
        const finalDur = Math.max(0.25, Math.min(maxDur, snappedEnd - drag.origStartTime))
        onMoveOrTrimClip(drag.clipId, { duration: Math.round(finalDur * 1000) / 1000 }, false)
      } else if (drag.mode === 'trim-left') {
        const maxShift = drag.origDuration - 0.25
        const minShift =
          drag.kind === 'video' || drag.kind === 'audio' ? -drag.origTrimStart : -drag.origStartTime
        const clampedShift = Math.max(minShift, Math.min(maxShift, deltaSec))
        const nextStart = Math.max(0, Math.round((drag.origStartTime + clampedShift) * 1000) / 1000)
        const actualShift = nextStart - drag.origStartTime
        const nextTrim = Math.max(0, Math.round((drag.origTrimStart + actualShift) * 1000) / 1000)
        const nextDur = Math.max(0.25, Math.round((drag.origDuration - actualShift) * 1000) / 1000)
        onMoveOrTrimClip(
          drag.clipId,
          { startTime: nextStart, trimStart: nextTrim, duration: nextDur },
          false
        )
      }
    }

    const onPointerUp = () => {
      scrubbingRef.current = false
      dragRef.current = null
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
    }
  }, [pxPerSec, snapTime, onMoveOrTrimClip, onSeek])

  const handleRulerPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!scrollAreaRef.current) return
    scrubbingRef.current = true
    const rect = scrollAreaRef.current.getBoundingClientRect()
    const x = e.clientX - rect.left + scrollAreaRef.current.scrollLeft
    onSeek(Math.max(0, x / pxPerSec))
  }

  const handleTrackDrop = (e: DragEvent<HTMLDivElement>, track: Track) => {
    e.preventDefault()
    if (track.locked) return
    const assetId = e.dataTransfer.getData('application/x-vegafx-asset')
    if (!assetId || !scrollAreaRef.current) return
    const rect = scrollAreaRef.current.getBoundingClientRect()
    const x = e.clientX - rect.left + scrollAreaRef.current.scrollLeft
    onDropAssetOnTrack(assetId, track.id, snapTime(x / pxPerSec))
  }

  // Compute major ruler tick interval cleanly based on zoom level
  const tickStepSec = pxPerSec >= 120 ? 1 : pxPerSec >= 55 ? 2 : 5
  const ticks: number[] = []
  for (let s = 0; s <= timelineSeconds; s += tickStepSec) {
    ticks.push(s)
  }

  return (
    <section className="studio-timeline-dock" aria-label="멀티트랙 타임라인 및 키프레임 에디터">
      {/* Timeline Toolbar */}
      <div className="timeline-toolbar">
        <div className="topbar-cluster">
          <button
            id="tool-select"
            className={`btn btn-sm ${toolMode === 'select' ? 'btn-active' : ''}`}
            onClick={() => onChangeToolMode('select')}
            title="선택 및 이동 도구 (V)"
          >
            <MousePointer2 size={12} />선택 (V)
          </button>
          <button
            id="tool-razor"
            className={`btn btn-sm ${toolMode === 'razor' ? 'btn-active' : ''}`}
            onClick={() => onChangeToolMode('razor')}
            title="클립 자르기/분할 도구 (C)"
          >
            <Scissors size={12} />자르기 (C)
          </button>

          <div className="topbar-divider" />

          <button
            id="btn-split-playhead"
            className="btn btn-sm"
            disabled={!selectedClip}
            onClick={onSplitAtPlayhead}
            title="재생 헤드 위치에서 클립 분할 (S)"
          >
            <Scissors size={12} />현재 위치 분할 (S)
          </button>
          <button
            id="btn-ripple-delete"
            className="btn btn-sm"
            disabled={!selectedClip}
            onClick={() => selectedClip && onDeleteClip(selectedClip.id, true)}
            title="선택 클립 삭제 후 빈 공간 당기기 (Shift+Del)"
          >
            리플 삭제
          </button>
          <button
            id="btn-delete-clip"
            className="btn btn-icon btn-sm btn-danger"
            disabled={!selectedClip}
            onClick={() => selectedClip && onDeleteClip(selectedClip.id, false)}
            title="클립 삭제 (Delete)"
          >
            <Trash2 size={12} />
          </button>

          <div className="topbar-divider" />

          <button
            id="btn-toggle-snap"
            className={`btn btn-sm ${snapEnabled ? 'btn-active' : ''}`}
            onClick={onToggleSnap}
            title="클립 경계·재생 헤드·AI 비트 마커 자석 스냅 (N)"
          >
            <Magnet size={12} />스냅 {snapEnabled ? 'ON' : 'OFF'}
          </button>
        </div>

        <div className="topbar-cluster">
          <button className="btn btn-sm" onClick={() => onAddTrack('video')} title="비디오 트랙 추가">
            <Plus size={11} />비디오
          </button>
          <button className="btn btn-sm" onClick={() => onAddTrack('audio')} title="오디오 트랙 추가">
            <Plus size={11} />오디오
          </button>
          <button className="btn btn-sm" onClick={() => onAddTrack('overlay')} title="자막/모션 트랙 추가">
            <Plus size={11} />모션
          </button>

          <div className="topbar-divider" />

          <button
            id="btn-toggle-graph-editor"
            className={`btn btn-sm ${showGraphEditor ? 'btn-ai' : ''}`}
            onClick={onToggleGraphEditor}
            title="키프레임 이징 그래프 에디터 전환 (G)"
          >
            <LineChart size={12} />
            {showGraphEditor ? '타임라인으로 돌아가기' : '키프레임 그래프 (G)'}
          </button>

          {!showGraphEditor && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginLeft: 4 }}>
              <ZoomOut size={12} color="var(--text-muted)" />
              <input
                id="slider-timeline-zoom"
                type="range"
                min={28}
                max={200}
                value={pxPerSec}
                onChange={(e) => setPxPerSec(Number(e.target.value))}
                style={{ width: 82 }}
                aria-label="타임라인 확대/축소"
              />
              <ZoomIn size={12} color="var(--text-muted)" />
            </div>
          )}
        </div>
      </div>

      {/* Main area: Either Multi-Track Timeline or After Effects Graph Editor */}
      {showGraphEditor ? (
        <GraphEditor
          clip={selectedClip}
          currentTime={currentTime}
          activeProperty={graphProperty}
          onChangeProperty={onChangeGraphProperty}
          onUpdateKeyframes={onUpdateKeyframes}
          onSeek={onSeek}
        />
      ) : (
        <div className="timeline-body">
          {/* Track Headers Left Column */}
          <div className="timeline-headers-col">
            <div className="timeline-corner">
              <span>트랙 ({project.tracks.length})</span>
              <span className="mono">{project.beatMarkers.length > 0 ? `♪ ${project.beatMarkers.length} Beats` : ''}</span>
            </div>
            <div className="track-headers-scroll" ref={headersScrollRef}>
              {project.tracks.map((track) => {
                const trackClips = project.clips.filter((c) => c.trackId === track.id)
                const totalKfs = trackClips.reduce(
                  (sum, c) =>
                    sum + Object.values(c.keyframes).reduce((s, arr) => s + (arr?.length || 0), 0),
                  0
                )
                const subHeight = track.expandedKeyframes ? 24 : 0
                return (
                  <div
                    key={track.id}
                    className="track-header-item"
                    style={{ height: track.height + subHeight }}
                  >
                    <div className="track-header-top">
                      <span className="track-name" title={track.name}>
                        <button
                          type="button"
                          className="kf-btn"
                          style={{ width: 16, height: 16 }}
                          onClick={() =>
                            onUpdateTrack(track.id, { expandedKeyframes: !track.expandedKeyframes })
                          }
                          title="키프레임 레인 펼치기/접기"
                        >
                          {track.expandedKeyframes ? (
                            <ChevronDown size={12} />
                          ) : (
                            <ChevronRight size={12} />
                          )}
                        </button>
                        {track.type === 'video' ? (
                          <Film size={11} color="#389ab8" />
                        ) : track.type === 'audio' ? (
                          <Volume2 size={11} color="#35a87a" />
                        ) : (
                          <Layers size={11} color="#d99a38" />
                        )}
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{track.name}</span>
                      </span>

                      <div className="track-controls">
                        {track.type !== 'audio' && (
                          <button
                            type="button"
                            className={`trk-btn ${track.videoHidden ? 'active-mute' : ''}`}
                            onClick={() => onUpdateTrack(track.id, { videoHidden: !track.videoHidden })}
                            title="트랙 표시/숨기기"
                          >
                            {track.videoHidden ? <EyeOff size={10} /> : <Eye size={10} />}
                          </button>
                        )}
                        <button
                          type="button"
                          className={`trk-btn ${track.muted ? 'active-mute' : ''}`}
                          onClick={() => onUpdateTrack(track.id, { muted: !track.muted })}
                          title="오디오 음소거 (M)"
                        >
                          {track.muted ? <VolumeX size={10} /> : 'M'}
                        </button>
                        <button
                          type="button"
                          className={`trk-btn ${track.solo ? 'active-solo' : ''}`}
                          onClick={() => onUpdateTrack(track.id, { solo: !track.solo })}
                          title="트랙 솔로 (S)"
                        >
                          S
                        </button>
                        <button
                          type="button"
                          className={`trk-btn ${track.locked ? 'active-lock' : ''}`}
                          onClick={() => onUpdateTrack(track.id, { locked: !track.locked })}
                          title="트랙 잠금"
                        >
                          {track.locked ? <Lock size={9} /> : <Unlock size={9} />}
                        </button>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      {track.type === 'audio' ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flex: 1 }}>
                          <span style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>VOL</span>
                          <input
                            type="range"
                            min={0}
                            max={1.5}
                            step={0.05}
                            value={track.volume}
                            onChange={(e) => onUpdateTrack(track.id, { volume: Number(e.target.value) })}
                            style={{ flex: 1 }}
                          />
                          <span className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)', width: 28 }}>
                            {Math.round(track.volume * 100)}%
                          </span>
                        </div>
                      ) : (
                        <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                          클립 {trackClips.length}개
                        </span>
                      )}
                      {totalKfs > 0 && (
                        <span className="tag-pill ai mono" style={{ fontSize: 9.5 }}>
                          ◆ {totalKfs}
                        </span>
                      )}
                    </div>

                    {track.expandedKeyframes && (
                      <div style={{ fontSize: 9.5, color: 'var(--text-muted)', paddingTop: 2 }}>
                        키프레임 레인 (클릭하여 이동)
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>

          {/* Scrollable Timeline Ruler & Track Lanes */}
          <div
            className="timeline-scroll-area"
            ref={scrollAreaRef}
            onScroll={(e) => {
              if (headersScrollRef.current) {
                headersScrollRef.current.scrollTop = e.currentTarget.scrollTop
              }
            }}
          >
            <div style={{ width: stageWidth, position: 'relative', minHeight: '100%' }}>
              {/* Time Ruler */}
              <div
                id="timeline-ruler"
                className="timeline-ruler"
                style={{ width: stageWidth, touchAction: 'none' }}
                onPointerDown={handleRulerPointerDown}
              >
                {ticks.map((sec) => (
                  <div key={sec} className="ruler-tick" style={{ left: sec * pxPerSec }}>
                    <span className="ruler-label mono">
                      {Math.floor(sec / 60)}:{String(sec % 60).padStart(2, '0')}
                    </span>
                  </div>
                ))}

                {/* Gold AI Beat Markers on ruler */}
                {project.beatMarkers.map((bm, i) => (
                  <div
                    key={i}
                    className="ruler-beat-marker"
                    style={{ left: bm.time * pxPerSec }}
                    title={`AI 비트 마커 ${bm.time.toFixed(2)}s`}
                  />
                ))}
              </div>

              {/* Track Lanes */}
              <div className="timeline-tracks-stage" style={{ width: stageWidth }}>
                {project.tracks.map((track) => {
                  const trackClips = project.clips.filter((c) => c.trackId === track.id)
                  return (
                    <div key={track.id}>
                      <div
                        className={`track-lane ${track.locked ? 'locked' : ''}`}
                        style={{ height: track.height }}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => handleTrackDrop(e, track)}
                        onPointerDown={(e) => {
                          if (e.target === e.currentTarget) {
                            onSelectClip(null)
                          }
                        }}
                      >
                        {trackClips.map((clip) => {
                          const leftPx = clip.startTime * pxPerSec
                          const widthPx = Math.max(24, clip.duration * pxPerSec)
                          const isSelected = clip.id === selectedClipId
                          const asset = clip.assetId ? assetMap.get(clip.assetId) : undefined
                          const hasVisualWaveform = Boolean(asset?.waveform || clip.keyframes.volume?.length)
                          const clipBodyH = Math.max(18, track.height - 28)

                          return (
                            <div
                              key={clip.id}
                              id={`clip-${clip.id}`}
                              className={`timeline-clip kind-${clip.kind} ${isSelected ? 'selected' : ''} ${
                                toolMode === 'razor' ? 'razor-mode' : ''
                              }`}
                              style={{
                                left: leftPx,
                                width: widthPx,
                                height: track.height - 8,
                                touchAction: 'none',
                              }}
                              onPointerDown={(e) => {
                                e.stopPropagation()
                                onSelectClip(clip.id)
                                if (track.locked) return

                                if (toolMode === 'razor' && scrollAreaRef.current) {
                                  const rect = scrollAreaRef.current.getBoundingClientRect()
                                  const clickSec =
                                    (e.clientX - rect.left + scrollAreaRef.current.scrollLeft) / pxPerSec
                                  onSplitClip(clip.id, clickSec)
                                  return
                                }

                                dragRef.current = {
                                  mode: 'move',
                                  clipId: clip.id,
                                  startClientX: e.clientX,
                                  origStartTime: clip.startTime,
                                  origDuration: clip.duration,
                                  origTrimStart: clip.trimStart,
                                  origTrackId: clip.trackId,
                                  sourceDuration: clip.sourceDuration,
                                  kind: clip.kind,
                                }
                              }}
                            >
                              <div className="clip-header-strip" />
                              <div className="clip-header">
                                <span
                                  style={{
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {clip.name}
                                </span>
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0 }}>
                                  {clip.audio.aiAutoAdjusted && (
                                    <span
                                      title="AI 자동 음조절 적용됨"
                                      style={{
                                        fontSize: 9,
                                        padding: '0 4px',
                                        borderRadius: 2,
                                        background: 'rgba(226, 163, 54, 0.28)',
                                        color: '#ffe08a',
                                      }}
                                    >
                                      AI
                                    </span>
                                  )}
                                  {clip.effects.chromaKey.enabled && (
                                    <span
                                      title="크로마키 활성화"
                                      style={{
                                        fontSize: 9,
                                        padding: '0 4px',
                                        borderRadius: 2,
                                        background: 'rgba(47, 179, 124, 0.32)',
                                        color: '#8ff5c6',
                                      }}
                                    >
                                      KEY
                                    </span>
                                  )}
                                </span>
                              </div>

                              <div className="clip-body">
                                {hasVisualWaveform ? (
                                  <ClipWaveformOverlay
                                    clip={clip}
                                    asset={asset}
                                    widthPx={widthPx}
                                    heightPx={clipBodyH}
                                  />
                                ) : (
                                  <div
                                    style={{
                                      padding: '3px 6px',
                                      fontSize: 10,
                                      color: 'rgba(255,255,255,0.68)',
                                      whiteSpace: 'nowrap',
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: 5,
                                    }}
                                  >
                                    {clip.kind === 'text' && clip.textProps
                                      ? clip.textProps.content.replace(/\n/g, ' · ')
                                      : clip.kind === 'shape' && clip.shapeProps
                                        ? `도형: ${clip.shapeProps.kind}`
                                        : `${clip.duration.toFixed(1)}s`}
                                    {Object.values(clip.keyframes).some((arr) => arr && arr.length > 0) && (
                                      <Sparkles size={10} color="#f3c46b" />
                                    )}
                                  </div>
                                )}
                              </div>

                              {/* Left & Right Trim Handles */}
                              {!track.locked && toolMode === 'select' && (
                                <>
                                  <div
                                    className="clip-trim-handle left"
                                    title="드래그하여 시작점 트림"
                                    style={{ touchAction: 'none' }}
                                    onPointerDown={(e) => {
                                      e.stopPropagation()
                                      onSelectClip(clip.id)
                                      dragRef.current = {
                                        mode: 'trim-left',
                                        clipId: clip.id,
                                        startClientX: e.clientX,
                                        origStartTime: clip.startTime,
                                        origDuration: clip.duration,
                                        origTrimStart: clip.trimStart,
                                        origTrackId: clip.trackId,
                                        sourceDuration: clip.sourceDuration,
                                        kind: clip.kind,
                                      }
                                    }}
                                  />
                                  <div
                                    className="clip-trim-handle right"
                                    title="드래그하여 끝점 트림"
                                    style={{ touchAction: 'none' }}
                                    onPointerDown={(e) => {
                                      e.stopPropagation()
                                      onSelectClip(clip.id)
                                      dragRef.current = {
                                        mode: 'trim-right',
                                        clipId: clip.id,
                                        startClientX: e.clientX,
                                        origStartTime: clip.startTime,
                                        origDuration: clip.duration,
                                        origTrimStart: clip.trimStart,
                                        origTrackId: clip.trackId,
                                        sourceDuration: clip.sourceDuration,
                                        kind: clip.kind,
                                      }
                                    }}
                                  />
                                </>
                              )}
                            </div>
                          )
                        })}
                      </div>

                      {/* Optional Expandable Keyframe Sub-Lane */}
                      {track.expandedKeyframes && (
                        <div className="kf-sublane">
                          {trackClips.flatMap((clip) =>
                            (
                              Object.entries(clip.keyframes) as Array<
                                [AnimatableProperty, Keyframe[] | undefined]
                              >
                            ).flatMap(([prop, list]) =>
                              (list || []).map((kf) => (
                                <button
                                  key={`${clip.id}_${prop}_${kf.id}`}
                                  type="button"
                                  className={`kf-diamond ${clip.id === selectedClipId ? 'selected' : ''}`}
                                  style={{ left: (clip.startTime + kf.time) * pxPerSec }}
                                  title={`${clip.name} · ${prop} = ${kf.value.toFixed(2)} @ ${(clip.startTime + kf.time).toFixed(2)}s`}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    onSelectClip(clip.id)
                                    onChangeGraphProperty(prop)
                                    onSeek(clip.startTime + kf.time)
                                  }}
                                />
                              ))
                            )
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>

              {/* Crimson Playhead Needle spanning Ruler + Tracks */}
              <div className="playhead-line" style={{ left: currentTime * pxPerSec }}>
                <div className="playhead-cap" />
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
