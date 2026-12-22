import {
  Clapperboard,
  Download,
  Film,
  FolderOpen,
  Layers,
  Music,
  Plus,
  Redo2,
  Save,
  Shapes,
  Smartphone,
  Sparkles,
  Type,
  Undo2,
  Wand2,
} from 'lucide-react'

interface TopBarProps {
  projectName: string
  onRenameProject: (name: string) => void
  canUndo: boolean
  canRedo: boolean
  onUndo: () => void
  onRedo: () => void
  onNewProject: () => void
  onOpenProject: () => void
  onSaveProject: () => void
  onImportMedia: () => void
  onAddText: () => void
  onAddShape: () => void
  onLoadDemo: () => void
  onRunAiMixAll: () => void
  onOpenVocalShifter: () => void
  onOpenAutoClone: () => void
  onOpenExport: () => void
  onSwitchToMobile: () => void
  isElectron: boolean
}

export function TopBar({
  projectName,
  onRenameProject,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onNewProject,
  onOpenProject,
  onSaveProject,
  onImportMedia,
  onAddText,
  onAddShape,
  onLoadDemo,
  onRunAiMixAll,
  onOpenVocalShifter,
  onOpenAutoClone,
  onOpenExport,
  onSwitchToMobile,
  isElectron,
}: TopBarProps) {
  return (
    <header className="studio-topbar">
      <div className="brand-group">
        <div className="brand-mark">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2" y="3" width="20" height="18" rx="4" fill="#1e2836" stroke="#2e95ea" strokeWidth="1.7" />
            <path d="M7.5 8L12 16L16.5 8" stroke="#e8edf4" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
            <circle cx="17.5" cy="15.5" r="2.1" fill="#e2a336" />
          </svg>
          <h1>VegaFX Studio</h1>
          <span className="brand-badge">{isElectron ? 'DESKTOP v1.3' : 'v1.3'}</span>
        </div>

        <div className="topbar-divider" />

        <input
          id="project-name-input"
          type="text"
          className="project-name-input"
          value={projectName}
          onChange={(e) => onRenameProject(e.target.value)}
          aria-label="프로젝트 이름"
        />

        <div className="topbar-cluster">
          <button id="btn-new-project" className="btn btn-sm" onClick={onNewProject} title="새 프로젝트">
            <Plus size={13} />새 프로젝트
          </button>
          <button id="btn-open-project" className="btn btn-sm" onClick={onOpenProject} title="프로젝트 열기 (.vegafx)">
            <FolderOpen size={13} />열기
          </button>
          <button id="btn-save-project" className="btn btn-sm" onClick={onSaveProject} title="프로젝트 저장 (Ctrl+S)">
            <Save size={13} />저장
          </button>
        </div>

        <div className="topbar-divider" />

        <div className="topbar-cluster">
          <button
            id="btn-undo"
            className="btn btn-icon btn-sm"
            onClick={onUndo}
            disabled={!canUndo}
            title="실행 취소 (Ctrl+Z)"
          >
            <Undo2 size={14} />
          </button>
          <button
            id="btn-redo"
            className="btn btn-icon btn-sm"
            onClick={onRedo}
            disabled={!canRedo}
            title="다시 실행 (Ctrl+Y)"
          >
            <Redo2 size={14} />
          </button>
        </div>
      </div>

      <div className="topbar-cluster">
        <button id="btn-import-media" className="btn btn-sm" onClick={onImportMedia} title="영상, 음원, 이미지 파일 가져오기">
          <Film size={13} />미디어
        </button>
        <button id="btn-add-text" className="btn btn-sm" onClick={onAddText} title="애니메이션 자막/텍스트 추가">
          <Type size={13} />자막
        </button>
        <button id="btn-add-shape" className="btn btn-sm" onClick={onAddShape} title="도형 모션 레이어 추가">
          <Shapes size={13} />도형
        </button>
        <button id="btn-load-demo" className="btn btn-sm" onClick={onLoadDemo} title="멀티트랙 데모 프로젝트 불러오기">
          <Layers size={13} />데모
        </button>

        <div className="topbar-divider" />

        <button
          id="btn-topbar-autoclone"
          className="btn btn-sm btn-active"
          onClick={onOpenAutoClone}
          title="원본 레퍼런스 영상을 업로드해 컷·색감·모션·멜로디를 복제한 영상 자동 제작"
        >
          <Clapperboard size={13} />AI 자동제작
        </button>

        <button
          id="btn-topbar-vocalshifter"
          className="btn btn-sm btn-ai"
          onClick={onOpenVocalShifter}
          title="소스의 음성을 노래 멜로디에 맞춰 피치 합성 (VocalShifter / 음MAD 스타일)"
        >
          <Music size={13} />AI 음조절
        </button>

        <button
          id="btn-topbar-ai-mix"
          className="btn btn-sm"
          onClick={onRunAiMixAll}
          title="모든 음원 분석 후 EQ·라우드니스 최적화 및 보컬 구간 오토 덕킹 적용"
        >
          <Wand2 size={13} />AI 믹싱
        </button>

        <button
          id="btn-switch-mobile"
          className="btn btn-icon btn-sm"
          onClick={onSwitchToMobile}
          title="안드로이드 / 모바일 터치 UI 모드로 전환"
        >
          <Smartphone size={13} />
        </button>

        <button id="btn-open-export" className="btn btn-sm btn-primary" onClick={onOpenExport}>
          <Download size={13} />내보내기
        </button>
      </div>
    </header>
  )
}

export function AiAudioBadgeIcon() {
  return <Sparkles size={11} />
}
