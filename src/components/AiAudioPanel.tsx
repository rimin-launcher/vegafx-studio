import { Activity, AudioWaveform, Clapperboard, Music, Sliders, Sparkles, Volume2, Wand2, Zap } from 'lucide-react'
import { useState } from 'react'
import { AI_AUDIO_MODES } from '../engine/aiAudioEngine'
import type { AiAudioMode, EditorProject, TimelineClip } from '../types/editor'

interface AiAudioPanelProps {
  project: EditorProject
  selectedClip: TimelineClip | null
  onToggleAutoAdjustOnImport: (enabled: boolean) => void
  onChangeTargetLufs: (lufs: number) => void
  onChangeDuckingDepth: (depthDb: number) => void
  onRunAiMixAll: () => void
  onOpenVocalShifter: () => void
  onOpenAutoClone?: () => void
  onApplyAiToClip: (clipId: string, mode: AiAudioMode) => void
  onApplyBeatReactive: (clipId: string, intensity: number) => void
}

export function AiAudioPanel({
  project,
  selectedClip,
  onToggleAutoAdjustOnImport,
  onChangeTargetLufs,
  onChangeDuckingDepth,
  onRunAiMixAll,
  onOpenVocalShifter,
  onOpenAutoClone,
  onApplyAiToClip,
  onApplyBeatReactive,
}: AiAudioPanelProps) {
  const [selectedMode, setSelectedMode] = useState<AiAudioMode>('auto')
  const [beatIntensity, setBeatIntensity] = useState(0.09)

  // Pick selected clip if it has an audio profile; otherwise show the primary audio clip in timeline
  const inspectedAudioClip =
    (selectedClip?.aiProfile ? selectedClip : null) ||
    project.clips.find((c) => c.aiProfile && c.kind === 'audio') ||
    project.clips.find((c) => c.aiProfile) ||
    null

  const profile = inspectedAudioClip?.aiProfile
  const visualTargetClip = selectedClip && selectedClip.kind !== 'audio' ? selectedClip : null

  return (
    <div className="panel-scroll">
      {/* Featured AI Reference Video Auto-Clone / Auto-Remake Studio */}
      {onOpenAutoClone && (
        <section className="ai-section" style={{ borderColor: 'rgba(46, 149, 234, 0.45)' }}>
          <div className="ai-section-head">
            <span className="ai-section-title">
              <Clapperboard size={13} color="#2e95ea" />
              AI 원본영상 자동 합성 제작
            </span>
            <span className="tag-pill ai">v1.3 AUTO</span>
          </div>
          <p style={{ margin: '0 0 8px', fontSize: 11, color: 'var(--text-secondary)' }}>
            원본(레퍼런스) 영상을 업로드하면 컷·색감·모션·멜로디를 분석해 내 소스로 자동 제작합니다.
          </p>
          <button
            id="btn-open-autoclone-panel"
            className="btn btn-primary"
            onClick={onOpenAutoClone}
            style={{ width: '100%', height: 32 }}
          >
            <Clapperboard size={13} />
            AI 원본영상 자동 제작 열기
          </button>
        </section>
      )}

      {/* Featured VocalShifter / OtoMAD Pitch-Singing Synthesizer */}
      <section className="ai-section" style={{ borderColor: 'rgba(226, 163, 54, 0.42)' }}>
        <div className="ai-section-head">
          <span className="ai-section-title">
            <Music size={13} color="#e2a336" />
            AI 음조절 (멜로디 따라부르기)
          </span>
          <span className="tag-pill ai">VocalShifter</span>
        </div>
        <p style={{ margin: '0 0 8px', fontSize: 11, color: 'var(--text-secondary)' }}>
          소스 영상·대사의 음성을 노래 멜로디 음정(F0)에 맞춰 피치 합성합니다. 피아노 롤 편집, 평탄화, 바이브라토, 포먼트(FOR)·부드러움(BRE) 지원.
        </p>
        <button
          id="btn-open-vocalshifter-panel"
          className="btn btn-ai"
          onClick={onOpenVocalShifter}
          style={{ width: '100%', height: 32 }}
        >
          <Music size={13} />
          AI 음조절 피아노 롤 열기
        </button>
      </section>

      {/* Global AI Mastering Engine */}
      <section className="ai-section">
        <div className="ai-section-head">
          <span className="ai-section-title">
            <Wand2 size={13} color="#e2a336" />
            AI 오디오 자동 믹싱 엔진
          </span>
          <span className="tag-pill ai">로컬 DSP</span>
        </div>

        <div className="toggle-row">
          <span>영상·음악 추가 시 자동 음조절</span>
          <button
            id="toggle-ai-auto-import"
            type="button"
            role="switch"
            aria-checked={project.aiAutoAdjustOnImport}
            className={`switch ai ${project.aiAutoAdjustOnImport ? 'on' : ''}`}
            onClick={() => onToggleAutoAdjustOnImport(!project.aiAutoAdjustOnImport)}
          >
            <span className="switch-knob" />
          </button>
        </div>

        <div className="toggle-row" style={{ marginTop: 4 }}>
          <span>목표 라우드니스</span>
          <select
            id="select-ai-target-lufs"
            value={project.aiTargetLufs}
            onChange={(e) => onChangeTargetLufs(Number(e.target.value))}
            style={{ width: 132 }}
          >
            <option value={-14}>-14 LUFS (유튜브/표준)</option>
            <option value={-16}>-16 LUFS (팟캐스트/대화)</option>
            <option value={-12}>-12 LUFS (쇼츠/비트 강조)</option>
            <option value={-18}>-18 LUFS (시네마틱 여유)</option>
          </select>
        </div>

        <div style={{ marginTop: 6 }}>
          <div className="toggle-row">
            <span>대사 구간 BGM 오토 덕킹 깊이</span>
            <span className="mono" style={{ color: '#f3c46b', fontSize: 11 }}>
              {project.aiDuckingDepthDb} dB
            </span>
          </div>
          <input
            id="slider-ai-ducking-depth"
            type="range"
            min={-22}
            max={-4}
            step={1}
            value={project.aiDuckingDepthDb}
            onChange={(e) => onChangeDuckingDepth(Number(e.target.value))}
            style={{ width: '100%' }}
          />
        </div>

        <button
          id="btn-ai-mix-all"
          className="btn btn-ai"
          onClick={onRunAiMixAll}
          style={{ width: '100%', marginTop: 10, height: 32 }}
        >
          <Sparkles size={13} />
          AI 전체 트랙 자동 음조절 &amp; 오토 덕킹
        </button>
      </section>

      {/* Analyzed Audio Profile */}
      <section className="ai-section">
        <div className="ai-section-head">
          <span className="ai-section-title">
            <AudioWaveform size={13} color="#35a87a" />
            음원 스펙트럼 분석 리포트
          </span>
          {profile && <span className="tag-pill green">{profile.bpm} BPM</span>}
        </div>

        {!profile || !inspectedAudioClip ? (
          <div className="empty-hint" style={{ padding: '12px 6px' }}>
            영상이나 음악 파일을 타임라인에 넣으면 AI가 주파수·라우드니스·비트를 자동으로 분석합니다.
          </div>
        ) : (
          <>
            <div
              style={{
                fontSize: 11,
                color: 'var(--text-primary)',
                fontWeight: 600,
                marginBottom: 4,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              대상: {inspectedAudioClip.name}
            </div>
            <div style={{ marginBottom: 8 }}>
              <span className="tag-pill ai">{profile.categoryLabelKo}</span>
              {inspectedAudioClip.audio.aiAutoAdjusted && (
                <span className="tag-pill green" style={{ marginLeft: 5 }}>
                  AI 보정 완료
                </span>
              )}
            </div>

            <div className="ai-metrics-grid">
              <div className="ai-metric">
                <div className="ai-metric-label">통합 라우드니스</div>
                <div className="ai-metric-value mono">{profile.lufs.toFixed(1)} LUFS</div>
              </div>
              <div className="ai-metric">
                <div className="ai-metric-label">최대 피크</div>
                <div className="ai-metric-value mono">{profile.peakDb.toFixed(1)} dB</div>
              </div>
              <div className="ai-metric">
                <div className="ai-metric-label">다이나믹 레인지</div>
                <div className="ai-metric-value mono">{profile.dynamicRangeDb.toFixed(1)} dB</div>
              </div>
              <div className="ai-metric">
                <div className="ai-metric-label">감지된 비트 / 발성</div>
                <div className="ai-metric-value mono">
                  {profile.beats.length}개 / {profile.speechSegments.length}구간
                </div>
              </div>
            </div>

            <div className="spectrum-bars">
              <div className="spectrum-row">
                <span>저음 Bass</span>
                <div className="spectrum-track">
                  <div
                    className="spectrum-fill"
                    style={{
                      width: `${Math.round(profile.spectralBalance.low * 100)}%`,
                      background: '#389ab8',
                    }}
                  />
                </div>
                <span className="mono">{Math.round(profile.spectralBalance.low * 100)}%</span>
              </div>
              <div className="spectrum-row">
                <span>중음 Mid</span>
                <div className="spectrum-track">
                  <div
                    className="spectrum-fill"
                    style={{
                      width: `${Math.round(profile.spectralBalance.mid * 100)}%`,
                      background: '#35a87a',
                    }}
                  />
                </div>
                <span className="mono">{Math.round(profile.spectralBalance.mid * 100)}%</span>
              </div>
              <div className="spectrum-row">
                <span>고음 Air</span>
                <div className="spectrum-track">
                  <div
                    className="spectrum-fill"
                    style={{
                      width: `${Math.round(profile.spectralBalance.high * 100)}%`,
                      background: '#e2a336',
                    }}
                  />
                </div>
                <span className="mono">{Math.round(profile.spectralBalance.high * 100)}%</span>
              </div>
            </div>

            <p style={{ margin: '6px 0', fontSize: 11, color: 'var(--text-secondary)' }}>
              {profile.aiSummaryKo}
            </p>

            {/* Per-clip AI tone preset */}
            <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label style={{ fontSize: 10.5, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 4 }}>
                <Sliders size={11} />음원 맞춤 AI 톤 모드 선택
              </label>
              <select
                id="select-ai-clip-mode"
                value={selectedMode}
                onChange={(e) => setSelectedMode(e.target.value as AiAudioMode)}
              >
                {AI_AUDIO_MODES.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
              <button
                id="btn-ai-apply-clip"
                className="btn btn-sm"
                onClick={() => onApplyAiToClip(inspectedAudioClip.id, selectedMode)}
              >
                <Volume2 size={12} />이 클립에 AI 음조절 적용
              </button>
            </div>

            {inspectedAudioClip.audio.aiNotes.length > 0 && (
              <ul className="ai-notes-list">
                {inspectedAudioClip.audio.aiNotes.map((note, idx) => (
                  <li key={idx}>{note}</li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>

      {/* Audio-Reactive Beat Sync */}
      <section className="ai-section">
        <div className="ai-section-head">
          <span className="ai-section-title">
            <Zap size={13} color="#2e95ea" />
            리듬 싱크 · 비트 반응 모션
          </span>
          <span className="tag-pill mono">{project.beatMarkers.length} Beats</span>
        </div>

        <p style={{ margin: '0 0 8px', fontSize: 11, color: 'var(--text-secondary)' }}>
          음악에서 추출한 비트 마커에 맞춰 선택한 영상·자막·도형 레이어에 자동으로 펄스 키프레임(Scale + Glow)을 생성합니다.
        </p>

        <div className="toggle-row">
          <span>반응 강도</span>
          <span className="mono" style={{ fontSize: 11 }}>
            +{Math.round(beatIntensity * 100)}%
          </span>
        </div>
        <input
          id="slider-beat-intensity"
          type="range"
          min={0.03}
          max={0.25}
          step={0.01}
          value={beatIntensity}
          onChange={(e) => setBeatIntensity(Number(e.target.value))}
          style={{ width: '100%', marginBottom: 8 }}
        />

        <button
          id="btn-generate-beat-reactive"
          className="btn btn-sm"
          style={{ width: '100%' }}
          disabled={!visualTargetClip || project.beatMarkers.length === 0}
          onClick={() => visualTargetClip && onApplyBeatReactive(visualTargetClip.id, beatIntensity)}
        >
          <Activity size={12} />
          {visualTargetClip
            ? `"${visualTargetClip.name}"에 비트 반응 키프레임 생성`
            : '타임라인에서 영상/자막/도형 클립을 선택하세요'}
        </button>
      </section>
    </div>
  )
}
