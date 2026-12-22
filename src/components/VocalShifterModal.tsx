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
  Volume2,
  Wand2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { mixToMono, studioAudioEngine } from '../engine/audioEngine'
import {
  DEFAULT_VOCAL_SHIFTER_PARAMS,
  buildPresetMelodyContour,
  buildTunedVocalTrack,
  computeAutoOctaveShiftSemitones,
  extractPitchContour,
  midiToHz,
  midiToNoteName,
  segmentContourToNotes,
  synthesizeVocalShifterSamples,
  type GuideMelodyPreset,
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

function isSynthesizedClipName(name: string): boolean {
  return name.includes('_AI음조절') || name.includes('_음MAD합성')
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

  const originalClips = useMemo(
    () => audioClips.filter((c) => !isSynthesizedClipName(c.name)),
    [audioClips]
  )

  // Smart defaults: pick original dialogue/video clip for Source, and original music clip for Guide
  const defaultSourceId = useMemo(() => {
    const pool = originalClips.length > 0 ? originalClips : audioClips
    if (
      initialSourceClipId &&
      pool.some((c) => c.id === initialSourceClipId)
    ) {
      return initialSourceClipId
    }
    const voice = pool.find((c) => c.aiProfile?.category === 'dialogue')
    return voice?.id || pool[0]?.id || ''
  }, [audioClips, originalClips, initialSourceClipId])

  const defaultGuideId = useMemo(() => {
    const pool = originalClips.length > 0 ? originalClips : audioClips
    const music = pool.find((c) => c.id !== defaultSourceId)
    return music?.id || pool[0]?.id || ''
  }, [audioClips, originalClips, defaultSourceId])

  const [sourceClipId, setSourceClipId] = useState(defaultSourceId)
  const [guideClipId, setGuideClipId] = useState(defaultGuideId)
  const [melodyPreset, setMelodyPreset] = useState<GuideMelodyPreset>('guide_track')
  const [settings, setSettings] = useState<VocalShifterParams>(DEFAULT_VOCAL_SHIFTER_PARAMS)
  const [tool, setTool] = useState<PianoTool>('draw')

  const [editedTargetContour, setEditedTargetContour] = useState<PitchFrame[] | null>(null)
  const [customStatus, setCustomStatus] = useState<string | null>(null)

  const [isPreviewing, setIsPreviewing] = useState(false)
  const [previewPlayheadSec, setPreviewPlayheadSec] = useState(0)
  const previewNodesRef = useRef<AudioBufferSourceNode[]>([])
  const previewRafRef = useRef<number>(0)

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
        // Already stopped
      }
    }
    previewNodesRef.current = []
    if (previewRafRef.current) cancelAnimationFrame(previewRafRef.current)
    setIsPreviewing(false)
  }, [])

  useEffect(() => () => stopPreview(), [stopPreview])

  const { sourceContour, guideContour } = useMemo(() => {
    if (!sourceClip?.assetId) {
      return { sourceContour: [] as PitchFrame[], guideContour: [] as PitchFrame[] }
    }
    const srcBuf = studioAudioEngine.getBuffer(sourceClip.assetId)
    if (!srcBuf) {
      return { sourceContour: [] as PitchFrame[], guideContour: [] as PitchFrame[] }
    }

    const maxSec = Math.min(16, guideClip?.duration ?? sourceClip.duration)
    const srcC = extractPitchContour(mixToMono(srcBuf), srcBuf.sampleRate, {
      hopSec: 0.035,
      isolateMelody: false,
      maxSec: Math.min(16, sourceClip.duration),
    })

    if (melodyPreset !== 'guide_track') {
      return {
        sourceContour: srcC,
        guideContour: buildPresetMelodyContour(melodyPreset, Math.min(12, maxSec), 0.035),
      }
    }

    const guideBuf = guideClip?.assetId ? studioAudioEngine.getBuffer(guideClip.assetId) : undefined
    if (!guideBuf) {
      return { sourceContour: srcC, guideContour: [] as PitchFrame[] }
    }

    return {
      sourceContour: srcC,
      guideContour: extractPitchContour(mixToMono(guideBuf), guideBuf.sampleRate, {
        hopSec: 0.035,
        isolateMelody: true,
        maxSec,
      }),
    }
  }, [guideClip, melodyPreset, sourceClip])

  const targetContour = editedTargetContour ?? guideContour
  const detectedNotes = useMemo(() => segmentContourToNotes(targetContour, 0.08), [targetContour])

  const autoOctavePreview = useMemo(
    () =>
      settings.autoOctaveFit
        ? computeAutoOctaveShiftSemitones(sourceContour, targetContour)
        : 0,
    [settings.autoOctaveFit, sourceContour, targetContour]
  )

  const statusText =
    customStatus ||
    `TD-PSOLA 준비 완료: ${detectedNotes.length}개 멜로디 노트 감지${
      autoOctavePreview !== 0 ? ` · 자연 음역 자동 보정 ${autoOctavePreview > 0 ? '+' : ''}${autoOctavePreview}st` : ''
    } · 피아노 건반을 누르면 기준음을 들을 수 있습니다.`

  const maxTimeSec = useMemo(() => {
    const lastT =
      targetContour.length > 0 ? targetContour[targetContour.length - 1].time + 0.05 : 8
    return Math.max(2, lastT)
  }, [targetContour])

  const xOfTime = (t: number) => xOfTimeHelper(t, maxTimeSec)
  const yOfMidi = (midi: number) => yOfMidiHelper(midi)

  const playReferencePianoNote = (midi: number) => {
    const ctx = studioAudioEngine.ensureContext()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'triangle'
    osc.frequency.value = midiToHz(midi)
    const now = ctx.currentTime
    gain.gain.setValueAtTime(0.001, now)
    gain.gain.linearRampToValueAtTime(0.18, now + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(now)
    osc.stop(now + 0.38)
  }

  const pointerToFrameAndMidi = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const svgX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * SVG_W
    const svgY = ((e.clientY - rect.top) / Math.max(1, rect.height)) * SVG_H
    const tFrac = Math.max(0, Math.min(1, (svgX - PIANO_KEY_W) / GRID_W))
    const frameIdx = Math.max(
      0,
      Math.min(targetContour.length - 1, Math.round(tFrac * (targetContour.length - 1)))
    )
    const midi = Math.max(MIN_MIDI, Math.min(MAX_MIDI, MAX_MIDI - (svgY / SVG_H) * MIDI_SPAN))
    return { svgX, frameIdx, midi }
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
    const { svgX, frameIdx, midi } = pointerToFrameAndMidi(e)
    // Audition reference note when tapping left piano keyboard strip!
    if (svgX <= PIANO_KEY_W) {
      const rounded = Math.round(midi)
      playReferencePianoNote(rounded)
      setCustomStatus(`피아노 기준음 시음: ${midiToNoteName(rounded)} (${midiToHz(rounded).toFixed(1)} Hz)`)
      return
    }
    e.currentTarget.setPointerCapture(e.pointerId)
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
    setCustomStatus('선택한 멜로디 피치(PIT)로 초기화했습니다.')
  }

  const handlePreviewAudio = (kind: 'original' | 'solo' | 'mix') => {
    if (isPreviewing) {
      stopPreview()
      return
    }
    if (!sourceClip?.assetId) return
    const srcBuf = studioAudioEngine.getBuffer(sourceClip.assetId)
    if (!srcBuf) return

    const ctx = studioAudioEngine.ensureContext()
    const nodes: AudioBufferSourceNode[] = []

    if (kind === 'original') {
      const rawSrc = ctx.createBufferSource()
      rawSrc.buffer = srcBuf
      rawSrc.connect(ctx.destination)
      rawSrc.start(0, 0, Math.min(10, srcBuf.duration))
      nodes.push(rawSrc)
      previewNodesRef.current = nodes
      setIsPreviewing(true)
      const startPerf = performance.now()
      const totalSec = Math.min(10, srcBuf.duration)
      rawSrc.onended = () => {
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
      setCustomStatus('원본 소스 음성을 재생 중입니다 (합성 전 비교).')
      return
    }

    const { samples } = synthesizeVocalShifterSamples({
      sourceSamples: mixToMono(srcBuf),
      sampleRate: srcBuf.sampleRate,
      sourceContour,
      targetContour,
      settings: {
        ...settings,
        maxDurationSec: Math.min(16, guideClip?.duration ?? sourceClip.duration),
      },
    })

    const synthBuf = ctx.createBuffer(1, samples.length, srcBuf.sampleRate)
    synthBuf.getChannelData(0).set(samples)

    const synthSrc = ctx.createBufferSource()
    synthSrc.buffer = synthBuf
    const synthGain = ctx.createGain()
    synthGain.gain.value = 0.96
    synthSrc.connect(synthGain)
    synthGain.connect(ctx.destination)
    synthSrc.start()
    nodes.push(synthSrc)

    if (kind === 'mix' && melodyPreset === 'guide_track' && guideClip?.assetId) {
      const guideBuf = studioAudioEngine.getBuffer(guideClip.assetId)
      if (guideBuf) {
        const bgmSrc = ctx.createBufferSource()
        bgmSrc.buffer = guideBuf
        const bgmGain = ctx.createGain()
        bgmGain.gain.value = 0.36
        bgmSrc.connect(bgmGain)
        bgmGain.connect(ctx.destination)
        bgmSrc.start(0, guideClip.trimStart, synthBuf.duration)
        nodes.push(bgmSrc)
      }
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
    setCustomStatus(
      kind === 'mix'
        ? '원곡 BGM과 함께 TD-PSOLA 음조절 합성음을 재생 중...'
        : 'TD-PSOLA로 음조절된 소스 음성만 재생 중...'
    )
  }

  const handleApplyToTimeline = () => {
    stopPreview()
    if (!sourceClip) return
    const result = buildTunedVocalTrack({
      project,
      sourceClip,
      guideClip: melodyPreset === 'guide_track' ? guideClip : null,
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
            AI 음조절 스튜디오 <span className="tag-pill ai">TD-PSOLA · 포먼트 보존</span>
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
              {/* Source, Guide Melody, and Mode Selector */}
              <div className="vs-top-grid">
                <label className="vs-field">
                  <span>1. 소스 클립 (따라 부를 대사/영상)</span>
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
                  <span>2. 따라할 멜로디 (노래 추출 또는 프리셋)</span>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <select
                      id="vs-melody-preset"
                      value={melodyPreset}
                      style={{ width: melodyPreset === 'guide_track' ? '44%' : '100%' }}
                      onChange={(e) => {
                        stopPreview()
                        setMelodyPreset(e.target.value as GuideMelodyPreset)
                        setEditedTargetContour(null)
                        setCustomStatus(null)
                      }}
                    >
                      <option value="guide_track">노래에서 추출</option>
                      <option value="twinkle">반짝반짝 작은별</option>
                      <option value="canon">캐논 멜로디</option>
                      <option value="scale_c">도레미파솔라시도</option>
                    </select>
                    {melodyPreset === 'guide_track' && (
                      <select
                        id="vs-guide-select"
                        value={guideClipId}
                        style={{ flex: 1 }}
                        onChange={(e) => {
                          stopPreview()
                          setGuideClipId(e.target.value)
                          setEditedTargetContour(null)
                          setCustomStatus(null)
                        }}
                      >
                        {audioClips.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </label>

                <div className="vs-field" style={{ justifyContent: 'flex-end' }}>
                  <span>
                    합성 방식 ({settings.mode === 'otomad_sampler' ? '음절 연주 · 추천' : '대사 흐름 유지'})
                  </span>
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

              {/* Piano Roll Toolbar */}
              <div className="vs-piano-toolbar">
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                  <button
                    id="vs-tool-draw"
                    type="button"
                    className={`btn btn-sm ${tool === 'draw' ? 'btn-active' : ''}`}
                    onClick={() => setTool('draw')}
                  >
                    <Pencil size={11} />PIT 그리기
                  </button>
                  <button
                    id="vs-tool-line"
                    type="button"
                    className={`btn btn-sm ${tool === 'line' ? 'btn-active' : ''}`}
                    onClick={() => setTool('line')}
                  >
                    <Minus size={11} />직선 평탄화
                  </button>
                  <button
                    id="vs-tool-erase"
                    type="button"
                    className={`btn btn-sm ${tool === 'erase' ? 'btn-active' : ''}`}
                    onClick={() => setTool('erase')}
                  >
                    <Eraser size={11} />지우기
                  </button>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      fontSize: 11,
                      color: 'var(--text-secondary)',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      id="vs-toggle-auto-octave"
                      type="checkbox"
                      checked={settings.autoOctaveFit}
                      onChange={(e) =>
                        setSettings((s) => ({ ...s, autoOctaveFit: e.target.checked }))
                      }
                    />
                    자동 옥타브 맞춤
                  </label>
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
                  >
                    <RotateCcw size={11} />멜로디 초기화
                  </button>
                </div>
              </div>

              {/* Interactive Piano Roll Pitch Canvas (C3..C6) */}
              <div className="vs-pianoroll-wrap">
                <svg
                  id="vs-pianoroll-svg"
                  viewBox={`0 0 ${SVG_W} ${SVG_H}`}
                  className="vs-pianoroll-svg"
                  onPointerDown={handlePianoPointerDown}
                  onPointerMove={handlePianoPointerMove}
                  onPointerUp={handlePianoPointerUp}
                  onPointerCancel={handlePianoPointerUp}
                >
                  {Array.from({ length: MIDI_SPAN + 1 }, (_, i) => {
                    const midi = MAX_MIDI - i
                    const y = (i / MIDI_SPAN) * SVG_H
                    const rowH = SVG_H / MIDI_SPAN
                    const isBlack = BLACK_KEY_MODS.has(midi % 12)
                    const isC = midi % 12 === 0
                    return (
                      <g key={midi}>
                        <rect
                          x={PIANO_KEY_W}
                          y={y - rowH / 2}
                          width={GRID_W}
                          height={rowH}
                          fill={isBlack ? '#101319' : '#151922'}
                        />
                        {isC && (
                          <line
                            x1={PIANO_KEY_W}
                            y1={y}
                            x2={SVG_W}
                            y2={y}
                            stroke="#283140"
                            strokeWidth="1"
                          />
                        )}
                        <rect
                          x={0}
                          y={y - rowH / 2}
                          width={isBlack ? PIANO_KEY_W * 0.68 : PIANO_KEY_W - 1}
                          height={Math.max(1, rowH - 0.5)}
                          fill={isBlack ? '#181c24' : '#ced6e2'}
                          stroke="#0f1115"
                          strokeWidth="0.5"
                          style={{ cursor: 'pointer' }}
                        />
                        {isC && (
                          <text
                            x={PIANO_KEY_W - 4}
                            y={y + 3}
                            textAnchor="end"
                            fill="#101319"
                            fontSize="8.5"
                            fontWeight="700"
                            fontFamily="var(--font-mono)"
                            style={{ pointerEvents: 'none' }}
                          >
                            {midiToNoteName(midi)}
                          </text>
                        )}
                      </g>
                    )
                  })}

                  {Array.from({ length: Math.ceil(maxTimeSec) + 1 }, (_, s) => {
                    const x = xOfTime(s)
                    return (
                      <g key={s}>
                        <line x1={x} y1={0} x2={x} y2={SVG_H} stroke="#1d232e" strokeWidth="1" />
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

                  {guidePaths.map((d, i) => (
                    <path
                      key={`gd_${i}`}
                      d={d}
                      fill="none"
                      stroke="rgba(56, 178, 172, 0.5)"
                      strokeWidth="1.6"
                    />
                  ))}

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

                  {isPreviewing && (
                    <line
                      x1={xOfTime(previewPlayheadSec)}
                      y1={0}
                      x2={xOfTime(previewPlayheadSec)}
                      y2={SVG_H}
                      stroke="#e24a4a"
                      strokeWidth="1.8"
                    />
                  )}
                </svg>

                <div className="vs-legend">
                  <span>
                    <i style={{ background: '#f3c46b' }} />합성 음정 (PIT 편집)
                  </span>
                  <span>
                    <i style={{ background: '#38b2ac' }} />추출 멜로디 ({detectedNotes.length} 노트)
                  </span>
                  <span>
                    <i style={{ background: '#8b97a8' }} />원본 소스 음정
                  </span>
                </div>
              </div>

              {/* VocalShifter Parameter Rack */}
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
                    <span>PIT · 음정 평탄화</span>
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
                    <span>반음 이동 (Transpose)</span>
                    <span className="mono">
                      {settings.transposeSemitones > 0
                        ? `+${settings.transposeSemitones}`
                        : settings.transposeSemitones}{' '}
                      st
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
                    <span>FOR · 포먼트 (0=자연 보존)</span>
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
                    <span>BRE · 부드러움 완화</span>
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
                    <span style={{ fontSize: 11 }}>영상 컷 싱크 (YTPMV 반전)</span>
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
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            <button
              id="vs-btn-preview-mix"
              type="button"
              className={`btn btn-sm ${isPreviewing ? 'btn-danger' : ''}`}
              disabled={audioClips.length === 0}
              onClick={() => handlePreviewAudio('mix')}
            >
              {isPreviewing ? <Square size={12} /> : <Play size={12} />}
              {isPreviewing ? '정지' : '원곡과 함께 듣기'}
            </button>
            <button
              id="vs-btn-preview-solo"
              type="button"
              className="btn btn-sm"
              disabled={audioClips.length === 0 || isPreviewing}
              onClick={() => handlePreviewAudio('solo')}
            >
              <Play size={12} />합성음만 듣기
            </button>
            <button
              id="vs-btn-preview-orig"
              type="button"
              className="btn btn-sm"
              disabled={audioClips.length === 0 || isPreviewing}
              onClick={() => handlePreviewAudio('original')}
            >
              <Volume2 size={12} />원본 비교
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
