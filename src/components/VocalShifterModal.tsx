import {
  Check,
  Eraser,
  Minus,
  Music,
  Pencil,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  Wand2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { mixToMono, studioAudioEngine } from '../engine/audioEngine'
import {
  DEFAULT_VOCAL_SHIFTER_PARAMS,
  buildTunedVocalTrack,
  extractPitchContour,
  midiToHz,
  midiToNoteName,
  segmentContourToNotes,
  synthesizeVocalShifterSamples,
  type PitchFrame,
  type VocalShifterParams,
  type VocalTuneMode,
} from '../engine/vocalShifterEngine'
import type { EditorProject, MediaAsset, TimelineClip } from '../types/editor'

interface VocalShifterModalProps {
  project: EditorProject
  initialSourceClipId?: string | null
  onClose: () => void
  onApplyResult: (payload: {
    asset: MediaAsset
    audioClip: TimelineClip
    syncedVideoClips: TimelineClip[]
    notesCount: number
  }) => void
}

type PianoTool = 'draw' | 'line' | 'erase'

const MIN_MIDI = 48 // C3
const MAX_MIDI = 84 // C6
const MIDI_SPAN = MAX_MIDI - MIN_MIDI
const BLACK_KEY_MODS = new Set([1, 3, 6, 8, 10])

const SVG_W = 760
const SVG_H = 236
const PIANO_KEY_W = 42
const GRID_W = SVG_W - PIANO_KEY_W

function xOfTimeHelper(t: number, maxTimeSec: number): number {
  return PIANO_KEY_W + (Math.max(0, Math.min(maxTimeSec, t)) / maxTimeSec) * GRID_W
}

function yOfMidiHelper(midi: number): number {
  return ((MAX_MIDI - Math.max(MIN_MIDI, Math.min(MAX_MIDI, midi))) / MIDI_SPAN) * SVG_H
}

function buildContourPathsHelper(frames: PitchFrame[], maxTimeSec: number): string[] {
  const segments: string[] = []
  let current = ''
  for (const f of frames) {
    if (f.voiced && f.midi >= MIN_MIDI - 4 && f.midi <= MAX_MIDI + 4) {
      const x = xOfTimeHelper(f.time, maxTimeSec).toFixed(1)
      const y = yOfMidiHelper(f.midi).toFixed(1)
      current += current ? ` L ${x} ${y}` : `M ${x} ${y}`
    } else if (current) {
      segments.push(current)
      current = ''
    }
  }
  if (current) segments.push(current)
  return segments
}

export function VocalShifterModal({
  project,
  initialSourceClipId,
  onClose,
  onApplyResult,
}: VocalShifterModalProps) {
  const audioClips = useMemo(
    () => project.clips.filter((c) => c.assetId && studioAudioEngine.getBuffer(c.assetId)),
    [project.clips]
  )

  // Pick smart defaults: voice/dialogue clip as Source, music/BGM clip as Guide Melody
  const defaultSourceId = useMemo(() => {
    if (initialSourceClipId && audioClips.some((c) => c.id === initialSourceClipId)) {
      return initialSourceClipId
    }
    const voice = audioClips.find((c) => c.aiProfile?.category === 'dialogue')
    return voice?.id || audioClips[0]?.id || ''
  }, [audioClips, initialSourceClipId])

  const defaultGuideId = useMemo(() => {
    const music = audioClips.find((c) => c.id !== defaultSourceId)
    return music?.id || audioClips[0]?.id || ''
  }, [audioClips, defaultSourceId])

  const [sourceClipId, setSourceClipId] = useState(defaultSourceId)
  const [guideClipId, setGuideClipId] = useState(defaultGuideId)
  const [settings, setSettings] = useState<VocalShifterParams>(DEFAULT_VOCAL_SHIFTER_PARAMS)
  const [tool, setTool] = useState<PianoTool>('draw')

  const [editedTargetContour, setEditedTargetContour] = useState<PitchFrame[] | null>(null)
  const [customStatus, setCustomStatus] = useState<string | null>(null)

  // Interactive preview playback state
  const [isPreviewing, setIsPreviewing] = useState(false)
  const [previewPlayheadSec, setPreviewPlayheadSec] = useState(0)
  const previewNodesRef = useRef<AudioBufferSourceNode[]>([])
  const previewRafRef = useRef<number>(0)

  // Pointer drawing state on Piano Roll
  const drawingRef = useRef<{ active: boolean; lineStartIdx: number; lineStartMidi: number }>({
    active: false,
    lineStartIdx: -1,
    lineStartMidi: 60,
  })

  const sourceClip = useMemo(
    () => audioClips.find((c) => c.id === sourceClipId) || null,
    [audioClips, sourceClipId]
  )
  const guideClip = useMemo(
    () => audioClips.find((c) => c.id === guideClipId) || null,
    [audioClips, guideClipId]
  )

  const stopPreview = useCallback(() => {
    for (const n of previewNodesRef.current) {
      try {
        n.stop()
        n.disconnect()
      } catch {
        // Ignore already stopped
      }
    }
    previewNodesRef.current = []
    if (previewRafRef.current) cancelAnimationFrame(previewRafRef.current)
    setIsPreviewing(false)
  }, [])

  useEffect(() => () => stopPreview(), [stopPreview])

  const { sourceContour, guideContour } = useMemo(() => {
    if (!sourceClip?.assetId || !guideClip?.assetId) {
      return { sourceContour: [] as PitchFrame[], guideContour: [] as PitchFrame[] }
    }
    const srcBuf = studioAudioEngine.getBuffer(sourceClip.assetId)
    const guideBuf = studioAudioEngine.getBuffer(guideClip.assetId)
    if (!srcBuf || !guideBuf) {
      return { sourceContour: [] as PitchFrame[], guideContour: [] as PitchFrame[] }
    }
    const maxSec = Math.min(16, guideClip.duration)
    return {
      sourceContour: extractPitchContour(mixToMono(srcBuf), srcBuf.sampleRate, {
        hopSec: 0.035,
        isolateMelody: false,
        maxSec,
      }),
      guideContour: extractPitchContour(mixToMono(guideBuf), guideBuf.sampleRate, {
        hopSec: 0.035,
        isolateMelody: true,
        maxSec,
      }),
    }
  }, [guideClip, sourceClip])

  const targetContour = editedTargetContour ?? guideContour
  const detectedNotes = useMemo(() => segmentContourToNotes(targetContour, 0.08), [targetContour])

  const statusText =
    customStatus ||
    `멜로디 자동 추출 완료: ${detectedNotes.length}개 음정 구간 감지 · 피아노 롤에서 직접 수정하거나 바로 합성할 수 있습니다.`

  const maxTimeSec = useMemo(() => {
    const lastT =
      targetContour.length > 0 ? targetContour[targetContour.length - 1].time + 0.05 : 8
    return Math.max(2, lastT)
  }, [targetContour])

  const svgW = SVG_W
  const svgH = SVG_H
  const pianoKeyW = PIANO_KEY_W
  const gridW = GRID_W

  const xOfTime = (t: number) => xOfTimeHelper(t, maxTimeSec)
  const yOfMidi = (midi: number) => yOfMidiHelper(midi)

  const pointerToFrameAndMidi = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const svgX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * svgW
    const svgY = ((e.clientY - rect.top) / Math.max(1, rect.height)) * svgH
    const tFrac = Math.max(0, Math.min(1, (svgX - pianoKeyW) / gridW))
    const frameIdx = Math.max(0, Math.min(targetContour.length - 1, Math.round(tFrac * (targetContour.length - 1))))
    const midi = Math.max(MIN_MIDI, Math.min(MAX_MIDI, MAX_MIDI - (svgY / svgH) * MIDI_SPAN))
    return { frameIdx, midi }
  }

  const paintPoint = (frameIdx: number, midi: number) => {
    setEditedTargetContour((prev) => {
      const base = prev ?? guideContour
      if (base.length === 0) return base
      const next = [...base]
      for (let k = Math.max(0, frameIdx - 1); k <= Math.min(next.length - 1, frameIdx + 1); k++) {
        if (tool === 'erase') {
          next[k] = { ...next[k], voiced: false, midi: 0, hz: 0 }
        } else {
          const snapped = Math.round(midi * 2) / 2
          next[k] = { ...next[k], voiced: true, midi: snapped, hz: midiToHz(snapped) }
        }
      }
      return next
    })
  }

  const paintStraightLine = (idxA: number, midiA: number, idxB: number, midiB: number) => {
    setEditedTargetContour((prev) => {
      const base = prev ?? guideContour
      if (base.length === 0) return base
      const next = [...base]
      const lo = Math.min(idxA, idxB)
      const hi = Math.max(idxA, idxB)
      const startM = idxA <= idxB ? midiA : midiB
      const endM = idxA <= idxB ? midiB : midiA
      const span = Math.max(1, hi - lo)
      for (let i = lo; i <= hi; i++) {
        const frac = (i - lo) / span
        const m = startM + (endM - startM) * frac
        next[i] = { ...next[i], voiced: true, midi: Math.round(m * 10) / 10, hz: midiToHz(m) }
      }
      return next
    })
  }

  const handlePianoPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (targetContour.length === 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const { frameIdx, midi } = pointerToFrameAndMidi(e)
    drawingRef.current = { active: true, lineStartIdx: frameIdx, lineStartMidi: Math.round(midi) }
    if (tool === 'draw' || tool === 'erase') {
      paintPoint(frameIdx, midi)
    }
  }

  const handlePianoPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!drawingRef.current.active || targetContour.length === 0) return
    const { frameIdx, midi } = pointerToFrameAndMidi(e)
    if (tool === 'draw' || tool === 'erase') {
      paintPoint(frameIdx, midi)
    } else if (tool === 'line') {
      paintStraightLine(
        drawingRef.current.lineStartIdx,
        drawingRef.current.lineStartMidi,
        frameIdx,
        Math.round(midi)
      )
    }
  }

  const handlePianoPointerUp = () => {
    drawingRef.current.active = false
  }

  // VocalShifter quick contour operations
  const handleQuantizeSemitones = () => {
    setEditedTargetContour((prev) =>
      (prev ?? guideContour).map((f) => {
        if (!f.voiced || f.midi <= 0) return f
        const q = Math.round(f.midi)
        return { ...f, midi: q, hz: midiToHz(q) }
      })
    )
    setCustomStatus('전체 음정을 정확한 반음(12평균율)에 스냅했습니다.')
  }

  const handleCopyGuidePitch = () => {
    setEditedTargetContour(null)
    setCustomStatus('가이드 음악의 멜로디 피치(PIT)를 그대로 복사했습니다.')
  }

  const handlePreviewSynthesis = (withBackingTrack: boolean) => {
    if (isPreviewing) {
      stopPreview()
      return
    }
    if (!sourceClip?.assetId || !guideClip?.assetId) return
    const srcBuf = studioAudioEngine.getBuffer(sourceClip.assetId)
    const guideBuf = studioAudioEngine.getBuffer(guideClip.assetId)
    if (!srcBuf || !guideBuf) return

    const { samples } = synthesizeVocalShifterSamples({
      sourceSamples: mixToMono(srcBuf),
      sampleRate: srcBuf.sampleRate,
      sourceContour,
      targetContour,
      settings: {
        ...settings,
        maxDurationSec: Math.min(16, guideClip.duration),
      },
    })

    const ctx = studioAudioEngine.ensureContext()
    const synthBuf = ctx.createBuffer(1, samples.length, srcBuf.sampleRate)
    synthBuf.getChannelData(0).set(samples)

    const nodes: AudioBufferSourceNode[] = []
    const synthSrc = ctx.createBufferSource()
    synthSrc.buffer = synthBuf
    const synthGain = ctx.createGain()
    synthGain.gain.value = 0.95
    synthSrc.connect(synthGain)
    synthGain.connect(ctx.destination)
    synthSrc.start()
    nodes.push(synthSrc)

    if (withBackingTrack) {
      const bgmSrc = ctx.createBufferSource()
      bgmSrc.buffer = guideBuf
      const bgmGain = ctx.createGain()
      bgmGain.gain.value = 0.42
      bgmSrc.connect(bgmGain)
      bgmGain.connect(ctx.destination)
      bgmSrc.start(0, guideClip.trimStart, synthBuf.duration)
      nodes.push(bgmSrc)
    }

    previewNodesRef.current = nodes
    setIsPreviewing(true)
    const startPerf = performance.now()
    const totalSec = synthBuf.duration

    synthSrc.onended = () => {
      stopPreview()
      setPreviewPlayheadSec(0)
    }

    const tick = () => {
      const elapsed = (performance.now() - startPerf) / 1000
      if (elapsed >= totalSec) {
        stopPreview()
        setPreviewPlayheadSec(0)
        return
      }
      setPreviewPlayheadSec(elapsed)
      previewRafRef.current = requestAnimationFrame(tick)
    }
    previewRafRef.current = requestAnimationFrame(tick)
    setCustomStatus(withBackingTrack ? '원곡 BGM과 함께 AI 음조절 합성음을 재생 중...' : '합성된 보컬/소스 음정만 미리듣기 중...')
  }

  const handleApplyToTimeline = () => {
    stopPreview()
    if (!sourceClip || !guideClip) return
    const result = buildTunedVocalTrack({
      project,
      sourceClip,
      guideClip,
      customTargetContour: targetContour,
      settings,
    })
    if (!result) return
    onApplyResult(result)
    onClose()
  }

  const sourcePaths = useMemo(
    () => buildContourPathsHelper(sourceContour, maxTimeSec),
    [sourceContour, maxTimeSec]
  )
  const guidePaths = useMemo(
    () => buildContourPathsHelper(guideContour, maxTimeSec),
    [guideContour, maxTimeSec]
  )
  const targetPaths = useMemo(
    () => buildContourPathsHelper(targetContour, maxTimeSec),
    [targetContour, maxTimeSec]
  )

  return (
    <div
      id="vocalshifter-modal"
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="vocalshifter-title"
    >
      <div className="modal-card vocalshifter-card">
        <div className="modal-header">
          <h2 id="vocalshifter-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <Music size={15} color="#e2a336" />
            AI 음조절 스튜디오 <span className="tag-pill ai">VocalShifter · 음MAD 피치 합성</span>
          </h2>
          <button
            id="btn-close-vocalshifter"
            className="btn btn-icon btn-sm"
            onClick={() => {
              stopPreview()
              onClose()
            }}
            aria-label="닫기"
          >
            <X size={14} />
          </button>
        </div>

        <div className="vocalshifter-body">
          {audioClips.length === 0 ? (
            <div className="empty-hint">
              타임라인에 오디오가 포함된 영상 또는 음원 파일이 없습니다. 미디어 풀에서 소스와 노래 파일을 먼저 추가해 주세요.
            </div>
          ) : (
            <>
              {/* Source & Guide Track Picker */}
              <div className="vs-top-grid">
                <label className="vs-field">
                  <span>1. 소스 클립 (노래를 따라 부를 대사/영상)</span>
                  <select
                    id="vs-source-select"
                    value={sourceClipId}
                    onChange={(e) => {
                      stopPreview()
                      setSourceClipId(e.target.value)
                      setCustomStatus(null)
                    }}
                  >
                    {audioClips.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.duration.toFixed(1)}s)
                      </option>
                    ))}
                  </select>
                </label>

                <label className="vs-field">
                  <span>2. 가이드 음악 (멜로디 음정을 추출할 노래)</span>
                  <select
                    id="vs-guide-select"
                    value={guideClipId}
                    onChange={(e) => {
                      stopPreview()
                      setGuideClipId(e.target.value)
                      setEditedTargetContour(null)
                      setCustomStatus(null)
                    }}
                  >
                    {audioClips.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.duration.toFixed(1)}s)
                      </option>
                    ))}
                  </select>
                </label>

                <div className="vs-field" style={{ justifyContent: 'flex-end' }}>
                  <span>합성 방식</span>
                  <div style={{ display: 'flex', gap: 4 }}>
                    {(
                      [
                        ['pitch_transfer', '대사 피치 전이'],
                        ['otomad_sampler', '음MAD 노트 합성'],
                      ] as Array<[VocalTuneMode, string]>
                    ).map(([m, label]) => (
                      <button
                        key={m}
                        id={`vs-mode-${m}`}
                        type="button"
                        className={`btn btn-sm ${settings.mode === m ? 'btn-ai' : ''}`}
                        style={{ flex: 1 }}
                        onClick={() => setSettings((s) => ({ ...s, mode: m }))}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Piano Roll Toolbar (VocalShifter PIT Tools) */}
              <div className="vs-piano-toolbar">
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                  <button
                    id="vs-tool-draw"
                    type="button"
                    className={`btn btn-sm ${tool === 'draw' ? 'btn-active' : ''}`}
                    onClick={() => setTool('draw')}
                    title="피아노 롤 위에서 직접 음정 곡선 그리기"
                  >
                    <Pencil size={11} />PIT 그리기
                  </button>
                  <button
                    id="vs-tool-line"
                    type="button"
                    className={`btn btn-sm ${tool === 'line' ? 'btn-active' : ''}`}
                    onClick={() => setTool('line')}
                    title="드래그한 구간을 직선으로 평탄화 (VocalShifter 직선 도구)"
                  >
                    <Minus size={11} />직선 평탄화
                  </button>
                  <button
                    id="vs-tool-erase"
                    type="button"
                    className={`btn btn-sm ${tool === 'erase' ? 'btn-active' : ''}`}
                    onClick={() => setTool('erase')}
                    title="음정 구간 지우기"
                  >
                    <Eraser size={11} />지우기
                  </button>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                  <button
                    id="vs-btn-quantize"
                    type="button"
                    className="btn btn-sm"
                    onClick={handleQuantizeSemitones}
                  >
                    <Sparkles size={11} />반음 스냅
                  </button>
                  <button
                    id="vs-btn-copy-guide"
                    type="button"
                    className="btn btn-sm"
                    onClick={handleCopyGuidePitch}
                    title="가이드 음악의 멜로디 피치(PIT) 다시 불러오기"
                  >
                    <RotateCcw size={11} />원곡 멜로디 복사
                  </button>
                </div>
              </div>

              {/* Interactive Piano Roll Pitch Canvas (C3..C6) */}
              <div className="vs-pianoroll-wrap">
                <svg
                  id="vs-pianoroll-svg"
                  viewBox={`0 0 ${svgW} ${svgH}`}
                  className="vs-pianoroll-svg"
                  onPointerDown={handlePianoPointerDown}
                  onPointerMove={handlePianoPointerMove}
                  onPointerUp={handlePianoPointerUp}
                  onPointerCancel={handlePianoPointerUp}
                >
                  {/* Semitone background stripes & Piano keys */}
                  {Array.from({ length: MIDI_SPAN + 1 }, (_, i) => {
                    const midi = MAX_MIDI - i
                    const y = (i / MIDI_SPAN) * svgH
                    const rowH = svgH / MIDI_SPAN
                    const isBlack = BLACK_KEY_MODS.has(midi % 12)
                    const isC = midi % 12 === 0
                    return (
                      <g key={midi}>
                        <rect
                          x={pianoKeyW}
                          y={y - rowH / 2}
                          width={gridW}
                          height={rowH}
                          fill={isBlack ? '#101319' : '#151922'}
                        />
                        {isC && (
                          <line
                            x1={pianoKeyW}
                            y1={y}
                            x2={svgW}
                            y2={y}
                            stroke="#283140"
                            strokeWidth="1"
                          />
                        )}
                        {/* Piano keyboard key on left */}
                        <rect
                          x={0}
                          y={y - rowH / 2}
                          width={isBlack ? pianoKeyW * 0.68 : pianoKeyW - 1}
                          height={Math.max(1, rowH - 0.5)}
                          fill={isBlack ? '#181c24' : '#ced6e2'}
                          stroke="#0f1115"
                          strokeWidth="0.5"
                        />
                        {isC && (
                          <text
                            x={pianoKeyW - 4}
                            y={y + 3}
                            textAnchor="end"
                            fill="#101319"
                            fontSize="8.5"
                            fontWeight="700"
                            fontFamily="var(--font-mono)"
                          >
                            {midiToNoteName(midi)}
                          </text>
                        )}
                      </g>
                    )
                  })}

                  {/* Vertical 1-second gridlines */}
                  {Array.from({ length: Math.ceil(maxTimeSec) + 1 }, (_, s) => {
                    const x = xOfTime(s)
                    return (
                      <g key={s}>
                        <line x1={x} y1={0} x2={x} y2={svgH} stroke="#1d232e" strokeWidth="1" />
                        <text
                          x={x + 3}
                          y={11}
                          fill="#687385"
                          fontSize="9"
                          fontFamily="var(--font-mono)"
                        >
                          {s}s
                        </text>
                      </g>
                    )
                  })}

                  {/* Detected musical note blocks */}
                  {detectedNotes.map((n, idx) => {
                    const x1 = xOfTime(n.start)
                    const x2 = xOfTime(n.end)
                    const y = yOfMidi(n.midi)
                    return (
                      <g key={idx}>
                        <rect
                          x={x1}
                          y={y - 5}
                          width={Math.max(4, x2 - x1)}
                          height={10}
                          rx={2}
                          fill="rgba(46, 149, 234, 0.24)"
                          stroke="rgba(71, 166, 245, 0.55)"
                          strokeWidth="0.8"
                        />
                        {x2 - x1 > 22 && (
                          <text
                            x={x1 + 3}
                            y={y + 3}
                            fill="#9dd2ff"
                            fontSize="8"
                            fontFamily="var(--font-mono)"
                          >
                            {midiToNoteName(n.midi)}
                          </text>
                        )}
                      </g>
                    )
                  })}

                  {/* Original Source Pitch Curve (gray dashed) */}
                  {sourcePaths.map((d, i) => (
                    <path
                      key={`src_${i}`}
                      d={d}
                      fill="none"
                      stroke="rgba(160, 174, 192, 0.42)"
                      strokeWidth="1.4"
                      strokeDasharray="3 3"
                    />
                  ))}

                  {/* Extracted Guide Music Melody Curve (teal) */}
                  {guidePaths.map((d, i) => (
                    <path
                      key={`gd_${i}`}
                      d={d}
                      fill="none"
                      stroke="rgba(56, 178, 172, 0.5)"
                      strokeWidth="1.6"
                    />
                  ))}

                  {/* Editable Target Sung Pitch Curve (bright gold PIT line) */}
                  {targetPaths.map((d, i) => (
                    <path
                      key={`tgt_${i}`}
                      d={d}
                      fill="none"
                      stroke="#f3c46b"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ))}

                  {/* Live Preview Playhead */}
                  {isPreviewing && (
                    <line
                      x1={xOfTime(previewPlayheadSec)}
                      y1={0}
                      x2={xOfTime(previewPlayheadSec)}
                      y2={svgH}
                      stroke="#e24a4a"
                      strokeWidth="1.8"
                    />
                  )}
                </svg>

                <div className="vs-legend">
                  <span>
                    <i style={{ background: '#f3c46b' }} />합성 음정 (PIT 편집 가능)
                  </span>
                  <span>
                    <i style={{ background: '#38b2ac' }} />원곡 멜로디 ({detectedNotes.length} 노트)
                  </span>
                  <span>
                    <i style={{ background: '#8b97a8' }} />원본 소스 음정
                  </span>
                </div>
              </div>

              {/* VocalShifter Parameter Rack: PIT / FOR / TIME / BRE / Vibrato */}
              <div className="vs-params-grid">
                <div className="vs-param-box">
                  <div className="vs-param-head">
                    <span>PIT · 피치 추적 강도</span>
                    <span className="mono">{Math.round(settings.pitchStrength * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={settings.pitchStrength}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, pitchStrength: Number(e.target.value) }))
                    }
                  />
                </div>

                <div className="vs-param-box">
                  <div className="vs-param-head">
                    <span>PIT · 음정 평탄화 (기계음/정교함)</span>
                    <span className="mono">{Math.round(settings.flattenAmount * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={settings.flattenAmount}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, flattenAmount: Number(e.target.value) }))
                    }
                  />
                </div>

                <div className="vs-param-box">
                  <div className="vs-param-head">
                    <span>옥타브 / 반음 이동 (Transpose)</span>
                    <span className="mono">
                      {settings.transposeSemitones > 0 ? `+${settings.transposeSemitones}` : settings.transposeSemitones} st
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={1}
                    value={settings.transposeSemitones}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, transposeSemitones: Number(e.target.value) }))
                    }
                  />
                </div>

                <div className="vs-param-box">
                  <div className="vs-param-head">
                    <span>FOR · 포먼트 (음색/목소리 굵기)</span>
                    <span className="mono">
                      {settings.formantShift > 0 ? `+${settings.formantShift}` : settings.formantShift}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={1}
                    value={settings.formantShift}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, formantShift: Number(e.target.value) }))
                    }
                  />
                </div>

                <div className="vs-param-box">
                  <div className="vs-param-head">
                    <span>TIME · 대사 길이 늘리기</span>
                    <span className="mono">{settings.timeStretch.toFixed(2)}x</span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={2.0}
                    step={0.05}
                    value={settings.timeStretch}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, timeStretch: Number(e.target.value) }))
                    }
                  />
                </div>

                <div className="vs-param-box">
                  <div className="vs-param-head">
                    <span>BRE · 부드러움 / 거침 완화</span>
                    <span className="mono">{settings.breathiness}</span>
                  </div>
                  <input
                    type="range"
                    min={-100}
                    max={0}
                    step={5}
                    value={settings.breathiness}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, breathiness: Number(e.target.value) }))
                    }
                  />
                </div>

                <div className="vs-param-box">
                  <div className="vs-param-head">
                    <span>바이브라토 깊이 (Ctrl+B)</span>
                    <span className="mono">{settings.vibratoDepth.toFixed(2)} st</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1.2}
                    step={0.04}
                    value={settings.vibratoDepth}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, vibratoDepth: Number(e.target.value) }))
                    }
                  />
                </div>

                <div className="vs-param-box">
                  <div className="toggle-row" style={{ padding: 0 }}>
                    <span style={{ fontSize: 11 }}>영상 컷 음정 싱크 (YTPMV 좌우반전)</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={settings.syncVideoCuts}
                      className={`switch ai ${settings.syncVideoCuts ? 'on' : ''}`}
                      onClick={() =>
                        setSettings((s) => ({ ...s, syncVideoCuts: !s.syncVideoCuts }))
                      }
                    >
                      <span className="switch-knob" />
                    </button>
                  </div>
                </div>
              </div>

              <div className="vs-status-bar">
                <Wand2 size={13} color="#e2a336" style={{ flexShrink: 0 }} />
                <span>{statusText}</span>
              </div>
            </>
          )}
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button
              id="vs-btn-preview-mix"
              type="button"
              className={`btn btn-sm ${isPreviewing ? 'btn-danger' : ''}`}
              disabled={audioClips.length === 0}
              onClick={() => handlePreviewSynthesis(true)}
            >
              {isPreviewing ? <Square size={12} /> : <Play size={12} />}
              {isPreviewing ? '정지' : '원곡과 함께 미리듣기'}
            </button>
            <button
              id="vs-btn-preview-solo"
              type="button"
              className="btn btn-sm"
              disabled={audioClips.length === 0 || isPreviewing}
              onClick={() => handlePreviewSynthesis(false)}
            >
              <Play size={12} />합성음만 듣기
            </button>
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                stopPreview()
                onClose()
              }}
            >
              닫기
            </button>
            <button
              id="vs-btn-apply-timeline"
              type="button"
              className="btn btn-sm btn-ai"
              disabled={audioClips.length === 0}
              onClick={handleApplyToTimeline}
            >
              <Check size={13} />
              타임라인에 AI 음조절 합성 적용
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
