import {
  ChevronDown,
  ChevronRight,
  Diamond,
  LineChart,
  Lock,
  Palette,
  Sliders,
  Sparkles,
  Type,
  Unlock,
  Volume2,
  Wand2,
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { evaluateProperty } from '../engine/keyframeEngine'
import type {
  AiAudioMode,
  AnimatableProperty,
  BlendMode,
  ShapeKind,
  TextAnimationPreset,
  TimelineClip,
  TransitionType,
} from '../types/editor'

interface InspectorPanelProps {
  clip: TimelineClip | null
  currentTime: number
  onUpdateClip: (clipId: string, updater: (clip: TimelineClip) => TimelineClip) => void
  onToggleKeyframe: (clipId: string, prop: AnimatableProperty, currentValue: number) => void
  onOpenGraphEditor: (prop?: AnimatableProperty) => void
  onApplyAiToClip: (clipId: string, mode: AiAudioMode) => void
}

function Section({
  title,
  icon,
  defaultOpen = true,
  children,
}: {
  title: string
  icon: ReactNode
  defaultOpen?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className="inspector-section">
      <button type="button" className="inspector-sec-head" onClick={() => setOpen((o) => !o)}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          {icon}
          {title}
        </span>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      {open && <div className="inspector-sec-body">{children}</div>}
    </div>
  )
}

export function InspectorPanel({
  clip,
  currentTime,
  onUpdateClip,
  onToggleKeyframe,
  onOpenGraphEditor,
  onApplyAiToClip,
}: InspectorPanelProps) {
  if (!clip) {
    return (
      <aside className="dock-panel dock-right" aria-label="속성 인스펙터">
        <div className="panel-tabs">
          <span className="panel-tab active">
            <Sliders size={12} />속성 인스펙터
          </span>
        </div>
        <div className="panel-scroll">
          <div className="empty-hint">
            타임라인이나 프리뷰 모니터에서 클립을 선택하면 트랜스폼·키프레임·크로마키·색보정·오디오 EQ 속성을 세밀하게 편집할 수 있습니다.
          </div>
        </div>
      </aside>
    )
  }

  const localTime = Math.max(0, Math.min(clip.duration, currentTime - clip.startTime))
  const isVisual = clip.kind !== 'audio'
  const hasAudio = clip.kind === 'audio' || clip.kind === 'video'

  const evalVal = (prop: AnimatableProperty) => evaluateProperty(clip, prop, localTime)

  const hasKf = (prop: AnimatableProperty) => (clip.keyframes[prop]?.length || 0) > 0
  const isOnKf = (prop: AnimatableProperty) =>
    Boolean(clip.keyframes[prop]?.some((k) => Math.abs(k.time - localTime) < 0.04))

  const updateAnimatable = (prop: AnimatableProperty, val: number) => {
    onUpdateClip(clip.id, (c) => {
      const next = { ...c }
      if (prop === 'posX' || prop === 'posY' || prop === 'scaleX' || prop === 'scaleY' || prop === 'rotation' || prop === 'opacity') {
        next.transform = { ...c.transform, [prop]: val }
        if (prop === 'scaleX' && c.transform.uniformScale) next.transform.scaleY = val
        if (prop === 'scaleY' && c.transform.uniformScale) next.transform.scaleX = val
      } else if (prop === 'volume') {
        next.audio = { ...c.audio, volume: val }
      } else if (prop === 'brightness' || prop === 'blur' || prop === 'glow') {
        next.effects = { ...c.effects, [prop]: val }
      }

      // If keyframing is already active for this property, auto-record keyframe at current playhead!
      const list = c.keyframes[prop]
      if (list && list.length > 0) {
        const roundedT = Math.max(0, Math.round(localTime * 1000) / 1000)
        const existingIdx = list.findIndex((k) => Math.abs(k.time - roundedT) < 0.04)
        const updatedList = [...list]
        if (existingIdx >= 0) {
          updatedList[existingIdx] = { ...updatedList[existingIdx], value: val }
        } else {
          updatedList.push({
            id: `kf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            time: roundedT,
            value: val,
            easing: 'easeInOut',
          })
          updatedList.sort((a, b) => a.time - b.time)
        }
        next.keyframes = { ...c.keyframes, [prop]: updatedList }
      }
      return next
    })
  }

  const renderKfSlider = (
    prop: AnimatableProperty,
    label: string,
    min: number,
    max: number,
    step: number,
    displayMult = 1
  ) => {
    const val = evalVal(prop)
    const active = hasKf(prop)
    const exact = isOnKf(prop)
    return (
      <div className="prop-row" key={prop}>
        <button
          type="button"
          className={`kf-btn ${active ? 'has-kf' : ''} ${exact ? 'on-kf' : ''}`}
          title={exact ? '현재 위치 키프레임 삭제' : '현재 재생 위치에 키프레임 추가/토글'}
          onClick={() => onToggleKeyframe(clip.id, prop, val)}
        >
          <Diamond size={10} fill={active ? 'currentColor' : 'none'} />
        </button>
        <span className="prop-label">{label}</span>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={val}
          onChange={(e) => updateAnimatable(prop, Number(e.target.value))}
        />
        <input
          type="number"
          className="prop-num"
          value={Math.round(val * displayMult * 10) / 10}
          step={step * displayMult}
          onChange={(e) => updateAnimatable(prop, Number(e.target.value) / displayMult)}
        />
      </div>
    )
  }

  return (
    <aside className="dock-panel dock-right" aria-label="속성 인스펙터">
      <div className="panel-tabs" style={{ justifyContent: 'space-between' }}>
        <span className="panel-tab active">
          <Sliders size={12} />인스펙터
        </span>
        <button
          id="btn-inspector-open-graph"
          className="btn btn-sm"
          onClick={() => onOpenGraphEditor()}
          title="키프레임 그래프 / 이징 에디터 열기"
        >
          <LineChart size={12} />그래프 에디터
        </button>
      </div>

      <div className="panel-scroll">
        {/* Clip Identity */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            padding: '8px 9px',
            marginBottom: 8,
            background: 'var(--bg-well)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-sm)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <input
              type="text"
              value={clip.name}
              onChange={(e) => onUpdateClip(clip.id, (c) => ({ ...c, name: e.target.value }))}
              style={{ flex: 1, fontWeight: 600 }}
            />
            <span className="tag-pill mono">{clip.kind.toUpperCase()}</span>
          </div>
          <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', display: 'flex', gap: 10 }}>
            <span>시작 {clip.startTime.toFixed(2)}s</span>
            <span>길이 {clip.duration.toFixed(2)}s</span>
            <span>로컬 {localTime.toFixed(2)}s</span>
          </div>
        </div>

        {/* Visual Transform + Keyframes */}
        {isVisual && (
          <Section title="트랜스폼 & 키프레임" icon={<Diamond size={12} color="#e2a336" />}>
            {renderKfSlider('posX', '위치 X', -400, 2320, 1)}
            {renderKfSlider('posY', '위치 Y', -400, 1480, 1)}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', margin: '-2px 0' }}>
              <button
                type="button"
                className="btn btn-sm"
                style={{ height: 20, fontSize: 10 }}
                onClick={() =>
                  onUpdateClip(clip.id, (c) => ({
                    ...c,
                    transform: { ...c.transform, uniformScale: !c.transform.uniformScale },
                  }))
                }
              >
                {clip.transform.uniformScale ? <Lock size={10} /> : <Unlock size={10} />}
                비율 고정 {clip.transform.uniformScale ? 'ON' : 'OFF'}
              </button>
            </div>
            {renderKfSlider('scaleX', '크기 X (%)', 0.05, 3, 0.01, 100)}
            {renderKfSlider('scaleY', '크기 Y (%)', 0.05, 3, 0.01, 100)}
            {renderKfSlider('rotation', '회전 (°)', -360, 360, 0.5)}
            {renderKfSlider('opacity', '불투명도', 0, 1, 0.01, 100)}
          </Section>
        )}

        {/* Text Layer Editor */}
        {clip.kind === 'text' && clip.textProps && (
          <Section title="애니메이션 자막 / 텍스트" icon={<Type size={12} color="#d99a38" />}>
            <textarea
              id="inspector-text-content"
              rows={3}
              value={clip.textProps.content}
              onChange={(e) =>
                onUpdateClip(clip.id, (c) => ({
                  ...c,
                  textProps: c.textProps ? { ...c.textProps, content: e.target.value } : undefined,
                }))
              }
              style={{ width: '100%', resize: 'vertical' }}
            />
            <div className="prop-row no-kf">
              <span className="prop-label">애니메이션</span>
              <select
                value={clip.textProps.animation}
                style={{ gridColumn: 'span 2' }}
                onChange={(e) =>
                  onUpdateClip(clip.id, (c) => ({
                    ...c,
                    textProps: c.textProps
                      ? { ...c.textProps, animation: e.target.value as TextAnimationPreset }
                      : undefined,
                  }))
                }
              >
                <option value="none">없음 (정적)</option>
                <option value="fadeUp">Fade Up (부드럽게 상승)</option>
                <option value="popScale">Pop Scale (탄성 확대)</option>
                <option value="typewriter">Typewriter (타자기 효과)</option>
                <option value="slideLeft">Slide In (슬라이드 진입)</option>
                <option value="glitchReveal">Glitch Reveal (글리치 등장)</option>
                <option value="beatPulse">Beat Pulse (음악 비트 반응)</option>
              </select>
            </div>
            <div className="prop-row no-kf">
              <span className="prop-label">글자 크기</span>
              <input
                type="range"
                min={20}
                max={180}
                value={clip.textProps.fontSize}
                onChange={(e) =>
                  onUpdateClip(clip.id, (c) => ({
                    ...c,
                    textProps: c.textProps
                      ? { ...c.textProps, fontSize: Number(e.target.value) }
                      : undefined,
                  }))
                }
              />
              <span className="mono" style={{ textAlign: 'right' }}>
                {clip.textProps.fontSize}px
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-secondary)' }}>
                글자 색상
                <input
                  type="color"
                  value={clip.textProps.color}
                  onChange={(e) =>
                    onUpdateClip(clip.id, (c) => ({
                      ...c,
                      textProps: c.textProps ? { ...c.textProps, color: e.target.value } : undefined,
                    }))
                  }
                />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-secondary)' }}>
                외곽선 색
                <input
                  type="color"
                  value={clip.textProps.strokeColor}
                  onChange={(e) =>
                    onUpdateClip(clip.id, (c) => ({
                      ...c,
                      textProps: c.textProps
                        ? { ...c.textProps, strokeColor: e.target.value }
                        : undefined,
                    }))
                  }
                />
              </label>
            </div>
            <div className="prop-row no-kf">
              <span className="prop-label">외곽선 굵기</span>
              <input
                type="range"
                min={0}
                max={16}
                step={0.5}
                value={clip.textProps.strokeWidth}
                onChange={(e) =>
                  onUpdateClip(clip.id, (c) => ({
                    ...c,
                    textProps: c.textProps
                      ? { ...c.textProps, strokeWidth: Number(e.target.value) }
                      : undefined,
                  }))
                }
              />
              <span className="mono" style={{ textAlign: 'right' }}>
                {clip.textProps.strokeWidth}
              </span>
            </div>
            <div className="prop-row no-kf">
              <span className="prop-label">배경 박스</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={clip.textProps.backgroundOpacity}
                onChange={(e) =>
                  onUpdateClip(clip.id, (c) => ({
                    ...c,
                    textProps: c.textProps
                      ? { ...c.textProps, backgroundOpacity: Number(e.target.value) }
                      : undefined,
                  }))
                }
              />
              <span className="mono" style={{ textAlign: 'right' }}>
                {Math.round(clip.textProps.backgroundOpacity * 100)}%
              </span>
            </div>
          </Section>
        )}

        {/* Shape Layer Editor */}
        {clip.kind === 'shape' && clip.shapeProps && (
          <Section title="도형 모션 속성" icon={<Sparkles size={12} color="#4d86cf" />}>
            <div className="prop-row no-kf">
              <span className="prop-label">도형 종류</span>
              <select
                value={clip.shapeProps.kind}
                style={{ gridColumn: 'span 2' }}
                onChange={(e) =>
                  onUpdateClip(clip.id, (c) => ({
                    ...c,
                    shapeProps: c.shapeProps
                      ? { ...c.shapeProps, kind: e.target.value as ShapeKind }
                      : undefined,
                  }))
                }
              >
                <option value="rectangle">사각형</option>
                <option value="circle">원형</option>
                <option value="ring">네온 링</option>
                <option value="triangle">삼각형</option>
                <option value="star">별 (Star)</option>
                <option value="pill">알약 / 배지</option>
              </select>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-secondary)' }}>
                채우기
                <input
                  type="color"
                  value={clip.shapeProps.fillColor}
                  onChange={(e) =>
                    onUpdateClip(clip.id, (c) => ({
                      ...c,
                      shapeProps: c.shapeProps
                        ? { ...c.shapeProps, fillColor: e.target.value }
                        : undefined,
                    }))
                  }
                />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-secondary)' }}>
                테두리
                <input
                  type="color"
                  value={clip.shapeProps.strokeColor}
                  onChange={(e) =>
                    onUpdateClip(clip.id, (c) => ({
                      ...c,
                      shapeProps: c.shapeProps
                        ? { ...c.shapeProps, strokeColor: e.target.value }
                        : undefined,
                    }))
                  }
                />
              </label>
            </div>
            <div className="prop-row no-kf">
              <span className="prop-label">너비</span>
              <input
                type="range"
                min={40}
                max={1400}
                value={clip.shapeProps.width}
                onChange={(e) =>
                  onUpdateClip(clip.id, (c) => ({
                    ...c,
                    shapeProps: c.shapeProps
                      ? { ...c.shapeProps, width: Number(e.target.value) }
                      : undefined,
                  }))
                }
              />
              <span className="mono" style={{ textAlign: 'right' }}>
                {clip.shapeProps.width}
              </span>
            </div>
            <div className="prop-row no-kf">
              <span className="prop-label">높이</span>
              <input
                type="range"
                min={40}
                max={900}
                value={clip.shapeProps.height}
                onChange={(e) =>
                  onUpdateClip(clip.id, (c) => ({
                    ...c,
                    shapeProps: c.shapeProps
                      ? { ...c.shapeProps, height: Number(e.target.value) }
                      : undefined,
                  }))
                }
              />
              <span className="mono" style={{ textAlign: 'right' }}>
                {clip.shapeProps.height}
              </span>
            </div>
          </Section>
        )}

        {/* Blend Mode & Transitions */}
        {isVisual && (
          <Section title="블렌드 모드 & 트랜지션" icon={<Sparkles size={12} color="#2e95ea" />} defaultOpen={false}>
            <div className="prop-row no-kf">
              <span className="prop-label">블렌드 모드</span>
              <select
                value={clip.blendMode}
                style={{ gridColumn: 'span 2' }}
                onChange={(e) =>
                  onUpdateClip(clip.id, (c) => ({ ...c, blendMode: e.target.value as BlendMode }))
                }
              >
                <option value="source-over">Normal (표준)</option>
                <option value="screen">Screen (밝게 합성)</option>
                <option value="multiply">Multiply (곱하기)</option>
                <option value="overlay">Overlay (오버레이)</option>
                <option value="lighter">Add (가산 발광)</option>
                <option value="lighten">Lighten</option>
                <option value="darken">Darken</option>
                <option value="difference">Difference</option>
              </select>
            </div>
            <div className="prop-row no-kf">
              <span className="prop-label">인 전환</span>
              <select
                value={clip.transitionIn}
                style={{ gridColumn: 'span 2' }}
                onChange={(e) =>
                  onUpdateClip(clip.id, (c) => ({
                    ...c,
                    transitionIn: e.target.value as TransitionType,
                    transitionInDuration: c.transitionInDuration || 0.6,
                  }))
                }
              >
                <option value="none">없음</option>
                <option value="crossDissolve">크로스 디졸브</option>
                <option value="dipToBlack">블랙 페이드 인</option>
                <option value="slideLeft">슬라이드 인</option>
                <option value="zoomIn">줌 인</option>
                <option value="wipeRight">와이프</option>
              </select>
            </div>
            <div className="prop-row no-kf">
              <span className="prop-label">아웃 전환</span>
              <select
                value={clip.transitionOut}
                style={{ gridColumn: 'span 2' }}
                onChange={(e) =>
                  onUpdateClip(clip.id, (c) => ({
                    ...c,
                    transitionOut: e.target.value as TransitionType,
                    transitionOutDuration: c.transitionOutDuration || 0.6,
                  }))
                }
              >
                <option value="none">없음</option>
                <option value="crossDissolve">크로스 디졸브</option>
                <option value="dipToBlack">블랙 페이드 아웃</option>
                <option value="slideLeft">슬라이드 아웃</option>
                <option value="zoomIn">줌 아웃</option>
                <option value="wipeRight">와이프</option>
              </select>
            </div>
          </Section>
        )}

        {/* Chroma Key */}
        {(clip.kind === 'video' || clip.kind === 'image') && (
          <Section title="크로마키 (그린·블루스크린)" icon={<Palette size={12} color="#2fb37c" />}>
            <div className="toggle-row">
              <span>크로마키 활성화</span>
              <button
                id="toggle-chroma-key"
                type="button"
                role="switch"
                aria-checked={clip.effects.chromaKey.enabled}
                className={`switch ${clip.effects.chromaKey.enabled ? 'on' : ''}`}
                onClick={() =>
                  onUpdateClip(clip.id, (c) => ({
                    ...c,
                    effects: {
                      ...c.effects,
                      chromaKey: { ...c.effects.chromaKey, enabled: !c.effects.chromaKey.enabled },
                    },
                  }))
                }
              >
                <span className="switch-knob" />
              </button>
            </div>

            {clip.effects.chromaKey.enabled && (
              <>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span className="prop-label">키 색상</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        onUpdateClip(clip.id, (c) => ({
                          ...c,
                          effects: {
                            ...c.effects,
                            chromaKey: { ...c.effects.chromaKey, color: '#00d25b' },
                          },
                        }))
                      }
                    >
                      그린
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        onUpdateClip(clip.id, (c) => ({
                          ...c,
                          effects: {
                            ...c.effects,
                            chromaKey: { ...c.effects.chromaKey, color: '#0d47ff' },
                          },
                        }))
                      }
                    >
                      블루
                    </button>
                    <input
                      type="color"
                      value={clip.effects.chromaKey.color}
                      onChange={(e) =>
                        onUpdateClip(clip.id, (c) => ({
                          ...c,
                          effects: {
                            ...c.effects,
                            chromaKey: { ...c.effects.chromaKey, color: e.target.value },
                          },
                        }))
                      }
                    />
                  </div>
                </div>
                <div className="prop-row no-kf">
                  <span className="prop-label">유사도</span>
                  <input
                    type="range"
                    min={0.05}
                    max={0.8}
                    step={0.01}
                    value={clip.effects.chromaKey.similarity}
                    onChange={(e) =>
                      onUpdateClip(clip.id, (c) => ({
                        ...c,
                        effects: {
                          ...c.effects,
                          chromaKey: { ...c.effects.chromaKey, similarity: Number(e.target.value) },
                        },
                      }))
                    }
                  />
                  <span className="mono" style={{ textAlign: 'right' }}>
                    {Math.round(clip.effects.chromaKey.similarity * 100)}%
                  </span>
                </div>
                <div className="prop-row no-kf">
                  <span className="prop-label">경계 부드러움</span>
                  <input
                    type="range"
                    min={0.02}
                    max={0.5}
                    step={0.01}
                    value={clip.effects.chromaKey.smoothness}
                    onChange={(e) =>
                      onUpdateClip(clip.id, (c) => ({
                        ...c,
                        effects: {
                          ...c.effects,
                          chromaKey: { ...c.effects.chromaKey, smoothness: Number(e.target.value) },
                        },
                      }))
                    }
                  />
                  <span className="mono" style={{ textAlign: 'right' }}>
                    {Math.round(clip.effects.chromaKey.smoothness * 100)}%
                  </span>
                </div>
                <div className="prop-row no-kf">
                  <span className="prop-label">스필 억제</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={clip.effects.chromaKey.spillSuppression}
                    onChange={(e) =>
                      onUpdateClip(clip.id, (c) => ({
                        ...c,
                        effects: {
                          ...c.effects,
                          chromaKey: {
                            ...c.effects.chromaKey,
                            spillSuppression: Number(e.target.value),
                          },
                        },
                      }))
                    }
                  />
                  <span className="mono" style={{ textAlign: 'right' }}>
                    {Math.round(clip.effects.chromaKey.spillSuppression * 100)}%
                  </span>
                </div>
              </>
            )}
          </Section>
        )}

        {/* Color Grading & Visual FX */}
        {isVisual && (
          <Section title="색보정 & 비주얼 이펙트" icon={<Palette size={12} color="#389ab8" />} defaultOpen={false}>
            {renderKfSlider('brightness', '밝기', -100, 100, 1)}
            <div className="prop-row no-kf">
              <span className="prop-label">대비</span>
              <input
                type="range"
                min={-100}
                max={100}
                value={clip.effects.contrast}
                onChange={(e) =>
                  onUpdateClip(clip.id, (c) => ({
                    ...c,
                    effects: { ...c.effects, contrast: Number(e.target.value) },
                  }))
                }
              />
              <span className="mono" style={{ textAlign: 'right' }}>{clip.effects.contrast}</span>
            </div>
            <div className="prop-row no-kf">
              <span className="prop-label">채도</span>
              <input
                type="range"
                min={-100}
                max={100}
                value={clip.effects.saturation}
                onChange={(e) =>
                  onUpdateClip(clip.id, (c) => ({
                    ...c,
                    effects: { ...c.effects, saturation: Number(e.target.value) },
                  }))
                }
              />
              <span className="mono" style={{ textAlign: 'right' }}>{clip.effects.saturation}</span>
            </div>
            <div className="prop-row no-kf">
              <span className="prop-label">색조 (Hue)</span>
              <input
                type="range"
                min={-180}
                max={180}
                value={clip.effects.hue}
                onChange={(e) =>
                  onUpdateClip(clip.id, (c) => ({
                    ...c,
                    effects: { ...c.effects, hue: Number(e.target.value) },
                  }))
                }
              />
              <span className="mono" style={{ textAlign: 'right' }}>{clip.effects.hue}°</span>
            </div>
            {renderKfSlider('blur', '가우시안 블러', 0, 30, 0.5)}
            {renderKfSlider('glow', '글로우 / 블룸', 0, 100, 1)}
            <div className="prop-row no-kf">
              <span className="prop-label">비네팅</span>
              <input
                type="range"
                min={0}
                max={100}
                value={clip.effects.vignette}
                onChange={(e) =>
                  onUpdateClip(clip.id, (c) => ({
                    ...c,
                    effects: { ...c.effects, vignette: Number(e.target.value) },
                  }))
                }
              />
              <span className="mono" style={{ textAlign: 'right' }}>{clip.effects.vignette}%</span>
            </div>
          </Section>
        )}

        {/* Audio Mixer & 3-Band EQ */}
        {hasAudio && (
          <Section title="오디오 믹서 & 3-Band EQ" icon={<Volume2 size={12} color="#35a87a" />}>
            {renderKfSlider('volume', '볼륨 (%)', 0, 2, 0.01, 100)}
            <div className="prop-row no-kf">
              <span className="prop-label">좌우 패닝</span>
              <input
                type="range"
                min={-1}
                max={1}
                step={0.05}
                value={clip.audio.pan}
                onChange={(e) =>
                  onUpdateClip(clip.id, (c) => ({
                    ...c,
                    audio: { ...c.audio, pan: Number(e.target.value) },
                  }))
                }
              />
              <span className="mono" style={{ textAlign: 'right' }}>
                {clip.audio.pan === 0 ? 'C' : clip.audio.pan < 0 ? `L${Math.round(-clip.audio.pan * 100)}` : `R${Math.round(clip.audio.pan * 100)}`}
              </span>
            </div>
            <div className="prop-row no-kf">
              <span className="prop-label">속도 / 피치</span>
              <input
                type="range"
                min={0.5}
                max={2}
                step={0.05}
                value={clip.audio.playbackRate}
                onChange={(e) =>
                  onUpdateClip(clip.id, (c) => ({
                    ...c,
                    audio: { ...c.audio, playbackRate: Number(e.target.value) },
                  }))
                }
              />
              <span className="mono" style={{ textAlign: 'right' }}>{clip.audio.playbackRate.toFixed(2)}x</span>
            </div>
            <div className="prop-row no-kf">
              <span className="prop-label">페이드 인</span>
              <input
                type="range"
                min={0}
                max={Math.min(5, clip.duration / 2)}
                step={0.05}
                value={clip.audio.fadeIn}
                onChange={(e) =>
                  onUpdateClip(clip.id, (c) => ({
                    ...c,
                    audio: { ...c.audio, fadeIn: Number(e.target.value) },
                  }))
                }
              />
              <span className="mono" style={{ textAlign: 'right' }}>{clip.audio.fadeIn.toFixed(2)}s</span>
            </div>
            <div className="prop-row no-kf">
              <span className="prop-label">페이드 아웃</span>
              <input
                type="range"
                min={0}
                max={Math.min(5, clip.duration / 2)}
                step={0.05}
                value={clip.audio.fadeOut}
                onChange={(e) =>
                  onUpdateClip(clip.id, (c) => ({
                    ...c,
                    audio: { ...c.audio, fadeOut: Number(e.target.value) },
                  }))
                }
              />
              <span className="mono" style={{ textAlign: 'right' }}>{clip.audio.fadeOut.toFixed(2)}s</span>
            </div>

            <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 6, marginTop: 2 }}>
              <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginBottom: 5 }}>
                3-Band 이퀄라이저 (dB)
              </div>
              {(
                [
                  ['lowGain', '저음 (120Hz)'],
                  ['midGain', '중음 (1kHz)'],
                  ['highGain', '고음 (8kHz)'],
                ] as const
              ).map(([band, lbl]) => (
                <div className="prop-row no-kf" key={band} style={{ marginBottom: 4 }}>
                  <span className="prop-label">{lbl}</span>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={0.5}
                    value={clip.audio.eq[band]}
                    onChange={(e) =>
                      onUpdateClip(clip.id, (c) => ({
                        ...c,
                        audio: {
                          ...c.audio,
                          eq: { ...c.audio.eq, [band]: Number(e.target.value) },
                        },
                      }))
                    }
                  />
                  <span className="mono" style={{ textAlign: 'right' }}>
                    {clip.audio.eq[band] > 0 ? `+${clip.audio.eq[band]}` : clip.audio.eq[band]}dB
                  </span>
                </div>
              ))}

              <div className="toggle-row" style={{ marginTop: 4 }}>
                <span>다이나믹 컴프레서</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={clip.audio.eq.compressorEnabled}
                  className={`switch ${clip.audio.eq.compressorEnabled ? 'on' : ''}`}
                  onClick={() =>
                    onUpdateClip(clip.id, (c) => ({
                      ...c,
                      audio: {
                        ...c.audio,
                        eq: { ...c.audio.eq, compressorEnabled: !c.audio.eq.compressorEnabled },
                      },
                    }))
                  }
                >
                  <span className="switch-knob" />
                </button>
              </div>
            </div>

            {clip.aiProfile && (
              <button
                type="button"
                className="btn btn-ai btn-sm"
                style={{ width: '100%', marginTop: 4 }}
                onClick={() => onApplyAiToClip(clip.id, 'auto')}
              >
                <Wand2 size={12} />이 클립 AI 음조절 자동 최적화
              </button>
            )}
          </Section>
        )}
      </div>
    </aside>
  )
}
