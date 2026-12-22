import {
  ChevronDown,
  Clapperboard,
  Download,
  Film,
  Layers,
  LineChart,
  Magnet,
  Monitor,
  Music,
  Redo2,
  Save,
  Scissors,
  Shapes,
  Sliders,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  Wand2,
} from 'lucide-react'
import { useState } from 'react'
import type {
  AiAudioMode,
  AnimatableProperty,
  EditorProject,
  Keyframe,
  MediaAsset,
  TimelineClip,
  ToolMode,
  Track,
  TrackType,
} from '../types/editor'
import { AiAudioPanel } from './AiAudioPanel'
import { GraphEditor } from './GraphEditor'
import { InspectorPanel } from './InspectorPanel'
import { MediaEffectsPanel } from './MediaEffectsPanel'
import { PreviewMonitor } from './PreviewMonitor'
import { TimelinePanel } from './TimelinePanel'

export type MobileDrawerTab = null | 'media' | 'inspector' | 'effects' | 'ai_audio' | 'graph'

interface MobileStudioShellProps {
  project: EditorProject
  currentTime: number
  totalDuration: number
  isPlaying: boolean
  loopPlayback: boolean
  selectedClip: TimelineClip | null
  selectedClipId: string | null
  toolMode: ToolMode
  snapEnabled: boolean
  graphProperty: AnimatableProperty
  canUndo: boolean
  canRedo: boolean
  onUndo: () => void
  onRedo: () => void
  onSwitchToDesktop: () => void
  onImportMedia: () => void
  onImportFiles: (files: FileList | File[]) => void
  onAddAssetToTimeline: (asset: MediaAsset) => void
  onAddText: () => void
  onAddShape: () => void
  onLoadDemo: () => void
  onSaveProject: () => void
  onRunAiMixAll: () => void
  onOpenVocalShifter: () => void
  onOpenAutoClone: () => void
  onOpenExport: () => void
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
  onUpdateClip: (clipId: string, updater: (clip: TimelineClip) => TimelineClip) => void
  onToggleKeyframe: (clipId: string, prop: AnimatableProperty, currentValue: number) => void
  onChangeToolMode: (mode: ToolMode) => void
  onToggleSnap: () => void
  onChangeGraphProperty: (prop: AnimatableProperty) => void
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
  onApplyEffectPreset: (presetId: string) => void
  onToggleAutoAdjustOnImport: (enabled: boolean) => void
  onChangeTargetLufs: (lufs: number) => void
  onChangeDuckingDepth: (depthDb: number) => void
  onApplyAiToClip: (clipId: string, mode: AiAudioMode) => void
  onApplyBeatReactive: (clipId: string, intensity: number) => void
}

const DRAWER_LABELS: Record<Exclude<MobileDrawerTab, null>, string> = {
  media: '미디어 풀 & 가져오기',
  inspector: '속성 · 크로마키 · 오디오 EQ',
  effects: '이펙트 & 색보정 프리셋',
  ai_audio: 'AI 오디오 자동 조절 스튜디오',
  graph: '키프레임 & 이징 그래프 에디터',
}

export function MobileStudioShell(props: MobileStudioShellProps) {
  const [drawerTab, setDrawerTab] = useState<MobileDrawerTab>('ai_audio')

  const toggleDrawerTab = (tab: Exclude<MobileDrawerTab, null>) => {
    setDrawerTab((cur) => (cur === tab ? null : tab))
  }

  return (
    <div id="mobile-studio-shell" className={`mobile-shell ${drawerTab ? 'drawer-open' : ''}`}>
      {/* Compact Android Mobile Top Header */}
      <header className="mobile-topbar">
        <div className="mobile-topbar-left">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2" y="3" width="20" height="18" rx="4" fill="#1e2836" stroke="#2e95ea" strokeWidth="1.7" />
            <path d="M7.5 8L12 16L16.5 8" stroke="#e8edf4" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
            <circle cx="17.5" cy="15.5" r="2.1" fill="#e2a336" />
          </svg>
          <span style={{ fontWeight: 700, fontSize: 13, letterSpacing: '-0.02em', whiteSpace: 'nowrap' }}>
            VegaFX
          </span>
          <span className="brand-badge">v2.0</span>
        </div>

        <div className="mobile-topbar-actions">
          <button
            id="mob-btn-undo"
            className="btn btn-icon btn-sm"
            disabled={!props.canUndo}
            onClick={props.onUndo}
            title="실행 취소"
          >
            <Undo2 size={14} />
          </button>
          <button
            id="mob-btn-redo"
            className="btn btn-icon btn-sm"
            disabled={!props.canRedo}
            onClick={props.onRedo}
            title="다시 실행"
          >
            <Redo2 size={14} />
          </button>
          <button
            id="mob-btn-vocalshifter"
            className="btn btn-sm btn-ai"
            onClick={props.onOpenVocalShifter}
            title="AI 음조절 피아노 롤 (노래 멜로디 피치 합성)"
          >
            <Music size={13} />AI 음조절
          </button>
          <button
            id="mob-btn-export"
            className="btn btn-sm btn-primary"
            onClick={props.onOpenExport}
          >
            <Download size={13} />내보내기
          </button>
          <button
            id="mob-btn-switch-desktop"
            className="btn btn-icon btn-sm"
            onClick={props.onSwitchToDesktop}
            title="데스크톱 레이아웃으로 전환"
          >
            <Monitor size={13} />
          </button>
        </div>
      </header>

      {/* Upper Touch-Interactive Composition Preview */}
      <div className="mobile-preview-zone">
        <PreviewMonitor
          project={props.project}
          currentTime={props.currentTime}
          totalDuration={props.totalDuration}
          isPlaying={props.isPlaying}
          loopPlayback={props.loopPlayback}
          selectedClipId={props.selectedClipId}
          onTogglePlay={props.onTogglePlay}
          onSeek={props.onSeek}
          onStepFrame={props.onStepFrame}
          onToggleLoop={props.onToggleLoop}
          onSelectClip={props.onSelectClip}
          onUpdateClipTransformLive={props.onUpdateClipTransformLive}
        />
      </div>

      {/* Thumb-friendly Quick Editing Action Strip */}
      <div className="mobile-quick-strip" role="toolbar" aria-label="빠른 모바일 편집 도구">
        <button
          id="mob-btn-autoclone"
          className="btn btn-sm btn-active"
          onClick={props.onOpenAutoClone}
        >
          <Clapperboard size={12} />AI 자동제작
        </button>
        <button id="mob-quick-import" className="btn btn-sm" onClick={props.onImportMedia}>
          <Film size={12} />+미디어
        </button>
        <button
          id="mob-btn-ai-mix"
          className="btn btn-sm"
          onClick={props.onRunAiMixAll}
        >
          <Wand2 size={12} />AI 믹싱
        </button>
        <button
          id="mob-quick-split"
          className="btn btn-sm"
          disabled={!props.selectedClip}
          onClick={props.onSplitAtPlayhead}
        >
          <Scissors size={12} />분할
        </button>
        <button id="mob-quick-text" className="btn btn-sm" onClick={props.onAddText}>
          <Type size={12} />자막
        </button>
        <button id="mob-quick-shape" className="btn btn-sm" onClick={props.onAddShape}>
          <Shapes size={12} />도형
        </button>
        <button
          id="mob-quick-snap"
          className={`btn btn-sm ${props.snapEnabled ? 'btn-active' : ''}`}
          onClick={props.onToggleSnap}
        >
          <Magnet size={12} />스냅
        </button>
        <button
          id="mob-quick-delete"
          className="btn btn-sm btn-danger"
          disabled={!props.selectedClip}
          onClick={() => props.selectedClip && props.onDeleteClip(props.selectedClip.id, false)}
        >
          <Trash2 size={12} />삭제
        </button>
        <button id="mob-quick-save" className="btn btn-sm" onClick={props.onSaveProject}>
          <Save size={12} />저장
        </button>
        <button id="mob-quick-demo" className="btn btn-sm" onClick={props.onLoadDemo}>
          <Layers size={12} />데모
        </button>
      </div>

      {/* Multi-Track Touch Timeline */}
      <div className="mobile-timeline-zone">
        <TimelinePanel
          project={props.project}
          currentTime={props.currentTime}
          totalDuration={props.totalDuration}
          selectedClipId={props.selectedClipId}
          toolMode={props.toolMode}
          snapEnabled={props.snapEnabled}
          showGraphEditor={false}
          graphProperty={props.graphProperty}
          onChangeToolMode={props.onChangeToolMode}
          onToggleSnap={props.onToggleSnap}
          onToggleGraphEditor={() => toggleDrawerTab('graph')}
          onChangeGraphProperty={props.onChangeGraphProperty}
          onSeek={props.onSeek}
          onSelectClip={props.onSelectClip}
          onMoveOrTrimClip={props.onMoveOrTrimClip}
          onSplitClip={props.onSplitClip}
          onSplitAtPlayhead={props.onSplitAtPlayhead}
          onDeleteClip={props.onDeleteClip}
          onAddTrack={props.onAddTrack}
          onUpdateTrack={props.onUpdateTrack}
          onDropAssetOnTrack={props.onDropAssetOnTrack}
          onUpdateKeyframes={props.onUpdateKeyframes}
        />
      </div>

      {/* Slide-Up Mobile Tool Drawer */}
      {drawerTab && (
        <section id="mobile-tool-drawer" className="mobile-drawer" aria-label={DRAWER_LABELS[drawerTab]}>
          <div className="mobile-drawer-header">
            <span className="mobile-drawer-title">
              {drawerTab === 'ai_audio' && <Wand2 size={13} color="#e2a336" />}
              {drawerTab === 'media' && <Film size={13} color="#389ab8" />}
              {drawerTab === 'inspector' && <Sliders size={13} color="#2e95ea" />}
              {drawerTab === 'effects' && <Sparkles size={13} color="#2fb37c" />}
              {drawerTab === 'graph' && <LineChart size={13} color="#e2a336" />}
              {DRAWER_LABELS[drawerTab]}
            </span>
            <button
              id="mob-btn-close-drawer"
              className="btn btn-sm"
              onClick={() => setDrawerTab(null)}
            >
              <ChevronDown size={14} />접기
            </button>
          </div>

          <div className="mobile-drawer-body">
            {(drawerTab === 'media' || drawerTab === 'effects') && (
              <MediaEffectsPanel
                activeTab={drawerTab}
                onChangeTab={(t) => setDrawerTab(t)}
                project={props.project}
                selectedClip={props.selectedClip}
                onImportFiles={props.onImportFiles}
                onTriggerNativeImport={props.onImportMedia}
                onAddAssetToTimeline={props.onAddAssetToTimeline}
                onApplyEffectPreset={props.onApplyEffectPreset}
                onToggleAutoAdjustOnImport={props.onToggleAutoAdjustOnImport}
                onChangeTargetLufs={props.onChangeTargetLufs}
                onChangeDuckingDepth={props.onChangeDuckingDepth}
                onRunAiMixAll={props.onRunAiMixAll}
                onOpenVocalShifter={props.onOpenVocalShifter}
                onOpenAutoClone={props.onOpenAutoClone}
                onApplyAiToClip={props.onApplyAiToClip}
                onApplyBeatReactive={props.onApplyBeatReactive}
              />
            )}

            {drawerTab === 'ai_audio' && (
              <AiAudioPanel
                project={props.project}
                selectedClip={props.selectedClip}
                onToggleAutoAdjustOnImport={props.onToggleAutoAdjustOnImport}
                onChangeTargetLufs={props.onChangeTargetLufs}
                onChangeDuckingDepth={props.onChangeDuckingDepth}
                onRunAiMixAll={props.onRunAiMixAll}
                onOpenVocalShifter={props.onOpenVocalShifter}
                onOpenAutoClone={props.onOpenAutoClone}
                onApplyAiToClip={props.onApplyAiToClip}
                onApplyBeatReactive={props.onApplyBeatReactive}
              />
            )}

            {drawerTab === 'inspector' && (
              <InspectorPanel
                clip={props.selectedClip}
                currentTime={props.currentTime}
                onUpdateClip={props.onUpdateClip}
                onToggleKeyframe={props.onToggleKeyframe}
                onOpenGraphEditor={(prop) => {
                  if (prop) props.onChangeGraphProperty(prop)
                  setDrawerTab('graph')
                }}
                onApplyAiToClip={props.onApplyAiToClip}
              />
            )}

            {drawerTab === 'graph' && (
              <GraphEditor
                clip={props.selectedClip}
                currentTime={props.currentTime}
                activeProperty={props.graphProperty}
                onChangeProperty={props.onChangeGraphProperty}
                onUpdateKeyframes={props.onUpdateKeyframes}
                onSeek={props.onSeek}
              />
            )}
          </div>
        </section>
      )}

      {/* Fixed 5-Tab Bottom Android Navigation Bar */}
      <nav className="mobile-bottom-nav" aria-label="모바일 편집 도구 메뉴">
        <button
          id="mob-nav-media"
          type="button"
          className={`mobile-nav-btn ${drawerTab === 'media' ? 'active' : ''}`}
          onClick={() => toggleDrawerTab('media')}
        >
          <Film size={18} />
          <span>미디어</span>
        </button>
        <button
          id="mob-nav-inspector"
          type="button"
          className={`mobile-nav-btn ${drawerTab === 'inspector' ? 'active' : ''}`}
          onClick={() => toggleDrawerTab('inspector')}
        >
          <Sliders size={18} />
          <span>속성</span>
        </button>
        <button
          id="mob-nav-effects"
          type="button"
          className={`mobile-nav-btn ${drawerTab === 'effects' ? 'active' : ''}`}
          onClick={() => toggleDrawerTab('effects')}
        >
          <Sparkles size={18} />
          <span>이펙트</span>
        </button>
        <button
          id="mob-nav-ai"
          type="button"
          className={`mobile-nav-btn ai-nav ${drawerTab === 'ai_audio' ? 'active' : ''}`}
          onClick={() => toggleDrawerTab('ai_audio')}
        >
          <Wand2 size={18} />
          <span>AI 오디오</span>
        </button>
        <button
          id="mob-nav-graph"
          type="button"
          className={`mobile-nav-btn ${drawerTab === 'graph' ? 'active' : ''}`}
          onClick={() => toggleDrawerTab('graph')}
        >
          <LineChart size={18} />
          <span>그래프</span>
        </button>
      </nav>
    </div>
  )
}
