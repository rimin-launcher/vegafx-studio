import { Diamond, Plus, Trash2 } from 'lucide-react'
import { useState, type PointerEvent } from 'react'
import {
  EASING_PRESETS,
  PROPERTY_META,
  applyEasing,
  evaluateProperty,
} from '../engine/keyframeEngine'
import type {
  AnimatableProperty,
  CubicBezier,
  EasingType,
  Keyframe,
  TimelineClip,
} from '../types/editor'

interface GraphEditorProps {
  clip: TimelineClip | null
  currentTime: number
  activeProperty: AnimatableProperty
  onChangeProperty: (prop: AnimatableProperty) => void
  onUpdateKeyframes: (clipId: string, prop: AnimatableProperty, next: Keyframe[]) => void
  onSeek: (timelineTime: number) => void
}

const ALL_PROPS: AnimatableProperty[] = [
  'posX',
  'posY',
  'scaleX',
  'scaleY',
  'rotation',
  'opacity',
  'volume',
  'brightness',
  'blur',
  'glow',
]

export function GraphEditor({
  clip,
  currentTime,
  activeProperty,
  onChangeProperty,
  onUpdateKeyframes,
  onSeek,
}: GraphEditorProps) {
  const [selectedKfId, setSelectedKfId] = useState<string | null>(null)
  const [draggingHandle, setDraggingHandle] = useState<'p1' | 'p2' | null>(null)

  if (!clip) {
    return (
      <div className="empty-hint" style={{ padding: 36 }}>
        키프레임 그래프 에디터를 사용하려면 타임라인에서 클립을 선택하세요.
      </div>
    )
  }

  const keyframes = [...(clip.keyframes[activeProperty] || [])].sort((a, b) => a.time - b.time)
  const selectedKf = keyframes.find((k) => k.id === selectedKfId) || keyframes[0] || null
  const localTime = Math.max(0, Math.min(clip.duration, currentTime - clip.startTime))
  const meta = PROPERTY_META[activeProperty]

  // Compute chart Y domain cleanly from keyframes or sensible defaults
  const sampleValues: number[] = []
  const samples = 90
  for (let i = 0; i <= samples; i++) {
    const t = (i / samples) * clip.duration
    sampleValues.push(evaluateProperty(clip, activeProperty, t))
  }
  const rawMin = Math.min(...sampleValues, ...keyframes.map((k) => k.value))
  const rawMax = Math.max(...sampleValues, ...keyframes.map((k) => k.value))
  const pad = Math.max(Math.abs(rawMax - rawMin) * 0.22, meta.step * 10, 0.2)
  const minVal = rawMin - pad
  const maxVal = rawMax + pad

  const chartW = 640
  const chartH = 185
  const padL = 44
  const padR = 16
  const padT = 14
  const padB = 24
  const plotW = chartW - padL - padR
  const plotH = chartH - padT - padB

  const xOf = (t: number) => padL + (Math.max(0, Math.min(clip.duration, t)) / Math.max(0.1, clip.duration)) * plotW
  const yOf = (v: number) => padT + (1 - (v - minVal) / Math.max(1e-5, maxVal - minVal)) * plotH

  const pathD = sampleValues
    .map((v, idx) => {
      const t = (idx / samples) * clip.duration
      return `${idx === 0 ? 'M' : 'L'} ${xOf(t).toFixed(1)} ${yOf(v).toFixed(1)}`
    })
    .join(' ')

  const addKeyframeAtPlayhead = () => {
    const val = evaluateProperty(clip, activeProperty, localTime)
    const roundedT = Math.round(localTime * 1000) / 1000
    const kf: Keyframe = {
      id: `kf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      time: roundedT,
      value: Math.round(val * 1000) / 1000,
      easing: 'easeInOut',
      bezier: [0.42, 0, 0.58, 1],
    }
    const filtered = keyframes.filter((k) => Math.abs(k.time - roundedT) > 0.03)
    const next = [...filtered, kf].sort((a, b) => a.time - b.time)
    onUpdateKeyframes(clip.id, activeProperty, next)
    setSelectedKfId(kf.id)
  }

  const updateSelectedKf = (patch: Partial<Keyframe>) => {
    if (!selectedKf) return
    const next = keyframes
      .map((k) => (k.id === selectedKf.id ? { ...k, ...patch } : k))
      .sort((a, b) => a.time - b.time)
    onUpdateKeyframes(clip.id, activeProperty, next)
  }

  const deleteSelectedKf = () => {
    if (!selectedKf) return
    const next = keyframes.filter((k) => k.id !== selectedKf.id)
    onUpdateKeyframes(clip.id, activeProperty, next)
    setSelectedKfId(null)
  }

  // Interactive Cubic-Bezier Pad for selected keyframe (mouse + touch)
  const currentBezier: CubicBezier =
    selectedKf?.bezier ||
    (selectedKf && selectedKf.easing !== 'bezier' && EASING_PRESETS[selectedKf.easing]?.bezier) ||
    [0.42, 0, 0.58, 1]

  const bezPadSize = 112
  const handleBezierPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!draggingHandle || !selectedKf) return
    const rect = e.currentTarget.getBoundingClientRect()
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    const ny = Math.max(-0.2, Math.min(1.2, 1 - (e.clientY - rect.top) / rect.height))
    const nextBezier: CubicBezier = [...currentBezier]
    if (draggingHandle === 'p1') {
      nextBezier[0] = Math.round(nx * 100) / 100
      nextBezier[1] = Math.round(ny * 100) / 100
    } else {
      nextBezier[2] = Math.round(nx * 100) / 100
      nextBezier[3] = Math.round(ny * 100) / 100
    }
    updateSelectedKf({ easing: 'bezier', bezier: nextBezier })
  }

  // Preview polyline for selected easing
  const easingCurvePoints = Array.from({ length: 40 }, (_, i) => {
    const t = i / 39
    const y = selectedKf ? applyEasing(t, selectedKf.easing, currentBezier) : t
    return `${(t * bezPadSize).toFixed(1)},${((1 - y) * bezPadSize).toFixed(1)}`
  }).join(' ')

  return (
    <div id="graph-editor-panel" className="graph-editor-wrap">
      {/* Left: Property channel list */}
      <div className="graph-sidebar">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
          <span style={{ fontSize: 11, fontWeight: 600 }}>애니메이션 채널</span>
          <button
            id="btn-graph-add-kf"
            className="btn btn-sm"
            onClick={addKeyframeAtPlayhead}
            title="현재 재생 위치에 키프레임 추가"
          >
            <Plus size={11} />키프레임
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          {ALL_PROPS.map((p) => {
            const count = clip.keyframes[p]?.length || 0
            return (
              <button
                key={p}
                type="button"
                className={`btn btn-sm ${activeProperty === p ? 'btn-active' : ''}`}
                style={{ justifyContent: 'space-between', width: '100%' }}
                onClick={() => {
                  onChangeProperty(p)
                  setSelectedKfId(null)
                }}
              >
                <span>{PROPERTY_META[p].label}</span>
                {count > 0 && (
                  <span className="tag-pill ai mono">
                    <Diamond size={8} fill="currentColor" />
                    {count}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>

      {/* Center: Value-over-Time SVG Graph */}
      <div className="graph-canvas-area">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
          <span style={{ fontSize: 11.5, fontWeight: 600 }}>
            {clip.name} · <span style={{ color: '#f3c46b' }}>{meta.label}</span> 커브
          </span>
          <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
            클릭하여 시간 이동 · 키프레임 다이아몬드 선택
          </span>
        </div>

        <svg
          viewBox={`0 0 ${chartW} ${chartH}`}
          style={{
            width: '100%',
            flex: 1,
            background: '#101318',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-xs)',
          }}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect()
            const relX = ((e.clientX - rect.left) / rect.width) * chartW
            const frac = Math.max(0, Math.min(1, (relX - padL) / plotW))
            onSeek(clip.startTime + frac * clip.duration)
          }}
        >
          {/* Horizontal gridlines */}
          {[0, 0.25, 0.5, 0.75, 1].map((g) => {
            const val = minVal + (1 - g) * (maxVal - minVal)
            const y = padT + g * plotH
            return (
              <g key={g}>
                <line x1={padL} y1={y} x2={chartW - padR} y2={y} stroke="#1f252e" strokeWidth="1" />
                <text x={padL - 6} y={y + 3} textAnchor="end" fill="#687385" fontSize="9.5" fontFamily="var(--font-mono)">
                  {val.toFixed(Math.abs(val) < 10 ? 2 : 0)}
                </text>
              </g>
            )
          })}

          {/* Time axis labels */}
          {[0, 0.25, 0.5, 0.75, 1].map((f) => {
            const t = f * clip.duration
            const x = xOf(t)
            return (
              <g key={f}>
                <line x1={x} y1={padT} x2={x} y2={chartH - padB} stroke="#1a2029" strokeWidth="1" />
                <text x={x} y={chartH - 7} textAnchor="middle" fill="#687385" fontSize="9.5" fontFamily="var(--font-mono)">
                  {t.toFixed(1)}s
                </text>
              </g>
            )
          })}

          {/* Curve path */}
          <path d={pathD} fill="none" stroke="#2e95ea" strokeWidth="2.2" />

          {/* Current playhead line */}
          <line
            x1={xOf(localTime)}
            y1={padT}
            x2={xOf(localTime)}
            y2={chartH - padB}
            stroke="#e24a4a"
            strokeWidth="1.5"
          />

          {/* Keyframe Diamonds */}
          {keyframes.map((kf) => {
            const cx = xOf(kf.time)
            const cy = yOf(kf.value)
            const isSel = selectedKf?.id === kf.id
            return (
              <g
                key={kf.id}
                transform={`translate(${cx}, ${cy})`}
                style={{ cursor: 'pointer' }}
                onClick={(ev) => {
                  ev.stopPropagation()
                  setSelectedKfId(kf.id)
                  onSeek(clip.startTime + kf.time)
                }}
              >
                <rect
                  x={-5.5}
                  y={-5.5}
                  width={11}
                  height={11}
                  transform="rotate(45)"
                  fill={isSel ? '#ffe08a' : '#e2a336'}
                  stroke={isSel ? '#ffffff' : '#12151a'}
                  strokeWidth={isSel ? 1.8 : 1.2}
                />
              </g>
            )
          })}
        </svg>
      </div>

      {/* Right: Easing & Interactive Cubic-Bezier Inspector */}
      <div className="graph-bezier-panel">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
          <span style={{ fontSize: 11, fontWeight: 600 }}>이징 (Easing) 커브</span>
          {selectedKf && (
            <button className="btn btn-icon btn-sm btn-danger" onClick={deleteSelectedKf} title="선택 키프레임 삭제">
              <Trash2 size={11} />
            </button>
          )}
        </div>

        {!selectedKf ? (
          <div className="empty-hint" style={{ padding: '12px 4px' }}>
            키프레임을 추가하거나 선택하면 보간 이징과 Cubic-Bezier 곡선을 편집할 수 있습니다.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
              <label style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                시간 (s)
                <input
                  type="number"
                  step={0.05}
                  min={0}
                  max={clip.duration}
                  value={selectedKf.time}
                  onChange={(e) => updateSelectedKf({ time: Math.max(0, Math.min(clip.duration, Number(e.target.value))) })}
                  style={{ width: '100%', marginTop: 2 }}
                />
              </label>
              <label style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                값 ({meta.unit || 'val'})
                <input
                  type="number"
                  step={meta.step}
                  value={selectedKf.value}
                  onChange={(e) => updateSelectedKf({ value: Number(e.target.value) })}
                  style={{ width: '100%', marginTop: 2 }}
                />
              </label>
            </div>

            <select
              id="select-kf-easing"
              value={selectedKf.easing}
              onChange={(e) => {
                const nextEasing = e.target.value as EasingType
                const presetBezier =
                  nextEasing !== 'bezier' ? EASING_PRESETS[nextEasing]?.bezier : currentBezier
                updateSelectedKf({ easing: nextEasing, bezier: presetBezier })
              }}
            >
              {Object.entries(EASING_PRESETS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label}
                </option>
              ))}
              <option value="bezier">Custom Cubic-Bezier</option>
            </select>

            {/* Interactive Bezier Handle Pad */}
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: 2 }}>
              <svg
                width={bezPadSize}
                height={bezPadSize}
                viewBox={`0 0 ${bezPadSize} ${bezPadSize}`}
                style={{
                  background: '#0f1217',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 4,
                  overflow: 'visible',
                  touchAction: 'none',
                }}
                onPointerMove={handleBezierPointerMove}
                onPointerUp={() => setDraggingHandle(null)}
                onPointerCancel={() => setDraggingHandle(null)}
              >
                <line x1={0} y1={bezPadSize} x2={bezPadSize} y2={0} stroke="#232a35" strokeDasharray="3 3" />
                <polyline points={easingCurvePoints} fill="none" stroke="#e2a336" strokeWidth="2" />

                {/* Draggable P1 and P2 handles */}
                <line
                  x1={0}
                  y1={bezPadSize}
                  x2={currentBezier[0] * bezPadSize}
                  y2={(1 - currentBezier[1]) * bezPadSize}
                  stroke="#47a6f5"
                  strokeWidth="1.2"
                />
                <circle
                  cx={currentBezier[0] * bezPadSize}
                  cy={(1 - currentBezier[1]) * bezPadSize}
                  r={6.5}
                  fill="#2e95ea"
                  stroke="#ffffff"
                  strokeWidth="1.2"
                  style={{ cursor: 'grab' }}
                  onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture(e.pointerId)
                    setDraggingHandle('p1')
                  }}
                />

                <line
                  x1={bezPadSize}
                  y1={0}
                  x2={currentBezier[2] * bezPadSize}
                  y2={(1 - currentBezier[3]) * bezPadSize}
                  stroke="#47a6f5"
                  strokeWidth="1.2"
                />
                <circle
                  cx={currentBezier[2] * bezPadSize}
                  cy={(1 - currentBezier[3]) * bezPadSize}
                  r={6.5}
                  fill="#2e95ea"
                  stroke="#ffffff"
                  strokeWidth="1.2"
                  style={{ cursor: 'grab' }}
                  onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture(e.pointerId)
                    setDraggingHandle('p2')
                  }}
                />
              </svg>
            </div>
            <div className="mono" style={{ fontSize: 10, textAlign: 'center', color: 'var(--text-muted)' }}>
              bezier({currentBezier.map((n) => n.toFixed(2)).join(', ')})
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
