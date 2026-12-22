import {
  AudioLines,
  Film,
  Image as ImageIcon,
  Plus,
  Sparkles,
  Upload,
  Wand2,
} from 'lucide-react'
import { useState, type DragEvent } from 'react'
import { EFFECT_PRESETS } from '../store/editorStore'
import type { AiAudioMode, EditorProject, MediaAsset, TimelineClip } from '../types/editor'
import { AiAudioPanel } from './AiAudioPanel'

export type LeftTabId = 'media' | 'effects' | 'ai_audio'

interface MediaEffectsPanelProps {
  activeTab: LeftTabId
  onChangeTab: (tab: LeftTabId) => void
  project: EditorProject
  selectedClip: TimelineClip | null
  onImportFiles: (files: FileList | File[]) => void
  onTriggerNativeImport: () => void
  onAddAssetToTimeline: (asset: MediaAsset) => void
  onApplyEffectPreset: (presetId: string) => void
  onToggleAutoAdjustOnImport: (enabled: boolean) => void
  onChangeTargetLufs: (lufs: number) => void
  onChangeDuckingDepth: (depthDb: number) => void
  onRunAiMixAll: () => void
  onOpenVocalShifter: () => void
  onOpenAutoClone?: () => void
  onApplyAiToClip: (clipId: string, mode: AiAudioMode) => void
  onApplyBeatReactive: (clipId: string, intensity: number) => void
}

export function MediaEffectsPanel({
  activeTab,
  onChangeTab,
  project,
  selectedClip,
  onImportFiles,
  onTriggerNativeImport,
  onAddAssetToTimeline,
  onApplyEffectPreset,
  onToggleAutoAdjustOnImport,
  onChangeTargetLufs,
  onChangeDuckingDepth,
  onRunAiMixAll,
  onOpenVocalShifter,
  onOpenAutoClone,
  onApplyAiToClip,
  onApplyBeatReactive,
}: MediaEffectsPanelProps) {
  const [isDragOver, setIsDragOver] = useState(false)
  const [fxFilter, setFxFilter] = useState<'all' | 'color' | 'keying' | 'stylize' | 'transition'>('all')

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setIsDragOver(false)
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onImportFiles(e.dataTransfer.files)
    }
  }

  const visiblePresets =
    fxFilter === 'all' ? EFFECT_PRESETS : EFFECT_PRESETS.filter((p) => p.category === fxFilter)

  return (
    <aside className="dock-panel dock-left" aria-label="미디어 및 이펙트 허브">
      <div className="panel-tabs" role="tablist">
        <button
          id="tab-left-media"
          role="tab"
          aria-selected={activeTab === 'media'}
          className={`panel-tab ${activeTab === 'media' ? 'active' : ''}`}
          onClick={() => onChangeTab('media')}
        >
          <Film size={12} />미디어 풀
        </button>
        <button
          id="tab-left-effects"
          role="tab"
          aria-selected={activeTab === 'effects'}
          className={`panel-tab ${activeTab === 'effects' ? 'active' : ''}`}
          onClick={() => onChangeTab('effects')}
        >
          <Sparkles size={12} />이펙트
        </button>
        <button
          id="tab-left-ai"
          role="tab"
          aria-selected={activeTab === 'ai_audio'}
          className={`panel-tab ai-tab ${activeTab === 'ai_audio' ? 'active' : ''}`}
          onClick={() => onChangeTab('ai_audio')}
        >
          <Wand2 size={12} />AI 오디오
        </button>
      </div>

      {activeTab === 'media' && (
        <div className="panel-scroll">
          <div
            id="media-dropzone"
            className={`dropzone-box ${isDragOver ? 'drag-over' : ''}`}
            onClick={onTriggerNativeImport}
            onDragOver={(e) => {
              e.preventDefault()
              setIsDragOver(true)
            }}
            onDragLeave={() => setIsDragOver(false)}
            onDrop={handleDrop}
          >
            <Upload size={18} />
            <div style={{ fontWeight: 600, fontSize: 11.5 }}>영상 · 음악 · 이미지 끌어놓기</div>
            <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
              MP4, MOV, WebM, MP3, WAV, PNG 지원
              {project.aiAutoAdjustOnImport && ' · AI 자동 음조절 활성'}
            </div>
          </div>

          {project.assets.length === 0 ? (
            <div className="empty-hint">
              미디어 풀이 비어 있습니다. 파일을 가져오거나 상단의 <strong>데모 샘플</strong>을 불러와 바로 편집을 체험해 보세요.
            </div>
          ) : (
            <div className="media-list">
              {project.assets.map((asset) => (
                <div
                  key={asset.id}
                  className="media-item"
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData('application/x-vegafx-asset', asset.id)
                  }}
                >
                  <div className="media-thumb">
                    {asset.thumbnailUrl ? (
                      <img src={asset.thumbnailUrl} alt={asset.name} />
                    ) : asset.type === 'audio' ? (
                      <AudioLines size={18} color="#35a87a" />
                    ) : asset.type === 'image' ? (
                      <ImageIcon size={18} color="#5496ba" />
                    ) : (
                      <Film size={18} color="#389ab8" />
                    )}
                  </div>
                  <div className="media-meta">
                    <div className="media-name" title={asset.name}>
                      {asset.name}
                    </div>
                    <div className="media-sub">
                      <span className="mono">{asset.duration.toFixed(1)}s</span>
                      {asset.aiProfile && (
                        <span className="tag-pill ai">
                          {asset.aiProfile.bpm} BPM · {asset.aiProfile.lufs.toFixed(0)} LUFS
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    className="btn btn-icon btn-sm"
                    title="타임라인에 추가"
                    onClick={() => onAddAssetToTimeline(asset)}
                  >
                    <Plus size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'effects' && (
        <div className="panel-scroll">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8 }}>
            {(
              [
                ['all', '전체'],
                ['keying', '크로마키'],
                ['color', '색보정'],
                ['stylize', '이펙트'],
                ['transition', '트랜지션'],
              ] as const
            ).map(([cat, label]) => (
              <button
                key={cat}
                className={`btn btn-sm ${fxFilter === cat ? 'btn-active' : ''}`}
                onClick={() => setFxFilter(cat)}
              >
                {label}
              </button>
            ))}
          </div>

          <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginBottom: 8 }}>
            {selectedClip && selectedClip.kind !== 'audio'
              ? `적용 대상: ${selectedClip.name}`
              : '타임라인에서 영상·이미지·자막·도형 클립을 선택 후 클릭하세요.'}
          </div>

          <div className="fx-preset-list">
            {visiblePresets.map((preset) => (
              <button
                key={preset.id}
                id={`fx-preset-${preset.id}`}
                className="fx-preset-card"
                disabled={!selectedClip || selectedClip.kind === 'audio'}
                onClick={() => onApplyEffectPreset(preset.id)}
              >
                <div>
                  <div className="fx-preset-title">{preset.name}</div>
                  <div className="fx-preset-desc">{preset.description}</div>
                </div>
                <Plus size={14} color="var(--text-muted)" />
              </button>
            ))}
          </div>
        </div>
      )}

      {activeTab === 'ai_audio' && (
        <AiAudioPanel
          project={project}
          selectedClip={selectedClip}
          onToggleAutoAdjustOnImport={onToggleAutoAdjustOnImport}
          onChangeTargetLufs={onChangeTargetLufs}
          onChangeDuckingDepth={onChangeDuckingDepth}
          onRunAiMixAll={onRunAiMixAll}
          onOpenVocalShifter={onOpenVocalShifter}
          onOpenAutoClone={onOpenAutoClone}
          onApplyAiToClip={onApplyAiToClip}
          onApplyBeatReactive={onApplyBeatReactive}
        />
      )}
    </aside>
  )
}
