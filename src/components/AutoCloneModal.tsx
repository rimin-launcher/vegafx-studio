import {
  Check,
  Clapperboard,
  Film,
  Image as ImageIcon,
  Music,
  Palette,
  Sparkles,
  Upload,
  Wand2,
  X,
} from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import {
  DEFAULT_AUTO_CLONE_OPTIONS,
  analyzeReferenceVideoAsset,
  buildAutoClonedTimeline,
  type AutoCloneMode,
  type AutoCloneOptions,
  type ReferenceVideoAnalysis,
} from '../engine/aiVideoCloneEngine'
import { loadMediaAssetFromUrl } from '../engine/mediaLoader'
import type { EditorProject, MediaAsset } from '../types/editor'

interface AutoCloneModalProps {
  project: EditorProject
  onClose: () => void
  onApplyAutoProject: (nextProject: EditorProject, summary: string) => void
}

const MODE_CARDS: Array<{ id: AutoCloneMode; title: string; desc: string }> = [
  {
    id: 'style_remake',
    title: '원본 스타일 리메이크',
    desc: '원본 영상의 장면 컷·색감·전환·카메라 모션을 그대로 복제해 내 소스로 자동 제작',
  },
  {
    id: 'otomad_remix',
    title: '음MAD · 밈 자동 합성',
    desc: '원본의 멜로디·비트에 맞춰 내 소스를 TD-PSOLA 음조절 + 리듬 컷·좌우 반전으로 합성',
  },
  {
    id: 'pip_overlay',
    title: '원본 + 소스 오버레이',
    desc: '원본 영상을 배경으로 유지하고 내 소스의 색감을 맞춰 리듬감 있게 합성',
  },
]

export function AutoCloneModal({
  project,
  onClose,
  onApplyAutoProject,
}: AutoCloneModalProps) {
  const refInputRef = useRef<HTMLInputElement | null>(null)
  const srcInputRef = useRef<HTMLInputElement | null>(null)

  const [localUploadedAssets, setLocalUploadedAssets] = useState<MediaAsset[]>([])
  const allAssets = useMemo(() => {
    const map = new Map<string, MediaAsset>()
    for (const a of project.assets) map.set(a.id, a)
    for (const a of localUploadedAssets) map.set(a.id, a)
    return Array.from(map.values())
  }, [project.assets, localUploadedAssets])

  const [referenceAssetId, setReferenceAssetId] = useState<string>('')
  const [selectedSourceIds, setSelectedSourceIds] = useState<string[]>(() =>
    project.assets.slice(0, 3).map((a) => a.id)
  )
  const [analysis, setAnalysis] = useState<ReferenceVideoAnalysis | null>(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [analyzePct, setAnalyzePct] = useState(0)
  const [analyzeMsg, setAnalyzeMsg] = useState('')
  const [options, setOptions] = useState<AutoCloneOptions>(DEFAULT_AUTO_CLONE_OPTIONS)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const referenceAsset = useMemo(
    () => allAssets.find((a) => a.id === referenceAssetId) || null,
    [allAssets, referenceAssetId]
  )

  const runAnalysisForAsset = async (asset: MediaAsset) => {
    setErrorMsg(null)
    setReferenceAssetId(asset.id)
    setAnalyzing(true)
    setAnalyzePct(5)
    setAnalyzeMsg('원본 영상 로딩 중...')
    try {
      const result = await analyzeReferenceVideoAsset(asset, (pct, msg) => {
        setAnalyzePct(pct)
        setAnalyzeMsg(msg)
      })
      setAnalysis(result)
      setOptions((prev) => ({
        ...prev,
        captionTitle: asset.name.replace(/\.[^/.]+$/, '').slice(0, 20) || 'AI REMAKE STUDIO',
      }))
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '원본 영상 분석 중 오류가 발생했습니다.')
    } finally {
      setAnalyzing(false)
    }
  }

  const handleUploadReferenceFile = async (files: FileList | null) => {
    const file = files?.[0]
    if (!file) return
    const url = URL.createObjectURL(file)
    const loaded = await loadMediaAssetFromUrl({
      name: file.name,
      url,
      mimeType: file.type,
    })
    if (!loaded) {
      setErrorMsg('지원하는 영상 또는 음원 파일(.mp4, .mov, .webm, .mp3, .wav)을 선택해 주세요.')
      return
    }
    setLocalUploadedAssets((prev) => [...prev, loaded])
    await runAnalysisForAsset(loaded)
  }

  const handleUploadSourceFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    const loadedList: MediaAsset[] = []
    for (const file of Array.from(files)) {
      const url = URL.createObjectURL(file)
      const asset = await loadMediaAssetFromUrl({
        name: file.name,
        url,
        mimeType: file.type,
      })
      if (asset) loadedList.push(asset)
    }
    if (loadedList.length > 0) {
      setLocalUploadedAssets((prev) => [...prev, ...loadedList])
      setSelectedSourceIds((prev) => [...prev, ...loadedList.map((a) => a.id)])
    }
  }

  const handleUseDemoReference = async () => {
    const demoRef =
      allAssets.find((a) => a.id === 'asset_demo_bgm') ||
      allAssets.find((a) => a.type === 'video') ||
      allAssets[0]
    if (!demoRef) {
      setErrorMsg('먼저 원본 영상을 업로드하거나 상단 데모 샘플을 불러와 주세요.')
      return
    }
    const defaultSources = allAssets
      .filter((a) => a.id !== demoRef.id)
      .map((a) => a.id)
    if (defaultSources.length > 0) setSelectedSourceIds(defaultSources)
    await runAnalysisForAsset(demoRef)
  }

  const toggleSourceSelection = (id: string) => {
    setSelectedSourceIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    )
  }

  const handleGenerateAutoVideo = () => {
    if (!analysis || !referenceAsset) return
    const chosenSources = allAssets.filter((a) => selectedSourceIds.includes(a.id))
    const finalSources = chosenSources.length > 0 ? chosenSources : [referenceAsset]

    const result = buildAutoClonedTimeline({
      project,
      referenceAnalysis: analysis,
      referenceAsset,
      sourceAssets: finalSources,
      options,
    })

    onApplyAutoProject(result.project, result.summaryKo)
    onClose()
  }

  return (
    <div
      id="autoclone-modal"
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="autoclone-title"
    >
      <input
        ref={refInputRef}
        type="file"
        accept="video/*,audio/*"
        style={{ display: 'none' }}
        onChange={(e) => {
          void handleUploadReferenceFile(e.target.files)
          e.target.value = ''
        }}
      />
      <input
        ref={srcInputRef}
        type="file"
        multiple
        accept="video/*,image/*,audio/*"
        style={{ display: 'none' }}
        onChange={(e) => {
          void handleUploadSourceFiles(e.target.files)
          e.target.value = ''
        }}
      />

      <div className="modal-card autoclone-card">
        <div className="modal-header">
          <h2 id="autoclone-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <Clapperboard size={15} color="#2e95ea" />
            AI 원본영상 자동 합성 제작 <span className="tag-pill ai">AUTO REMAKE</span>
          </h2>
          <button
            id="btn-close-autoclone"
            className="btn btn-icon btn-sm"
            onClick={onClose}
            aria-label="닫기"
          >
            <X size={14} />
          </button>
        </div>

        <div className="autoclone-body">
          {/* Step 1: Upload Reference Video */}
          <section className="ac-step-box">
            <div className="ac-step-head">
              <span className="ac-step-title">
                <span className="ac-step-num">1</span>
                원본(레퍼런스) 영상 업로드 — 따라 만들 기준 영상
              </span>
              <div style={{ display: 'flex', gap: 5 }}>
                <button
                  id="ac-btn-demo-ref"
                  type="button"
                  className="btn btn-sm"
                  disabled={analyzing}
                  onClick={() => void handleUseDemoReference()}
                >
                  <Sparkles size={11} />데모 원본으로 체험
                </button>
                <button
                  id="ac-btn-upload-ref"
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={analyzing}
                  onClick={() => refInputRef.current?.click()}
                >
                  <Upload size={11} />원본 영상 업로드
                </button>
              </div>
            </div>

            {analyzing ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 2px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                  <span>{analyzeMsg}</span>
                  <span className="mono">{analyzePct}%</span>
                </div>
                <div className="progress-bar-track">
                  <div className="progress-bar-fill" style={{ width: `${analyzePct}%` }} />
                </div>
              </div>
            ) : !analysis ? (
              <div
                className="dropzone-box"
                style={{ marginBottom: 0, padding: '14px 10px' }}
                onClick={() => refInputRef.current?.click()}
              >
                <Clapperboard size={20} color="#2e95ea" />
                <div style={{ fontSize: 11.5, fontWeight: 600 }}>
                  따라 만들고 싶은 원본 영상(.mp4 / .mov / .webm)을 선택하세요
                </div>
                <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                  AI가 장면 컷 타이밍, 색감/비네팅, 모션 리듬, BPM, 멜로디 음정을 자동으로 추출합니다.
                </div>
              </div>
            ) : (
              <div className="ac-analysis-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontWeight: 600, fontSize: 12 }}>{analysis.name}</span>
                    <span className="tag-pill ai">{analysis.overallStyleLabelKo}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <Palette size={12} color="var(--text-muted)" />
                    {analysis.dominantPalette.map((hex, i) => (
                      <span
                        key={i}
                        title={`추출 색감 ${hex}`}
                        style={{
                          width: 14,
                          height: 14,
                          borderRadius: 3,
                          background: hex,
                          border: '1px solid rgba(255,255,255,0.28)',
                          display: 'inline-block',
                        }}
                      />
                    ))}
                  </div>
                </div>

                {/* Visual Scene Cut Rhythm Strip */}
                <div className="ac-scene-strip" title="감지된 원본 영상 장면 컷 구조">
                  {analysis.scenes.map((sc) => (
                    <div
                      key={sc.index}
                      className="ac-scene-block"
                      style={{
                        flexGrow: sc.duration,
                        background: sc.dominantHex,
                      }}
                      title={`씬 ${sc.index + 1}: ${sc.start.toFixed(1)}s ~ ${sc.end.toFixed(1)}s (${sc.duration.toFixed(1)}s)`}
                    >
                      <span>S{sc.index + 1}</span>
                    </div>
                  ))}
                </div>

                <div className="ac-stats-row mono">
                  <span>감지 씬: {analysis.scenes.length}컷 (평균 {analysis.avgCutDuration.toFixed(1)}s)</span>
                  <span>템포: {analysis.bpm} BPM ({analysis.beats.length}비트)</span>
                  <span>추출 멜로디: {analysis.melodyNotes.length}음</span>
                  <span>
                    색감: 밝기 {analysis.matchedColorGrade.brightness} / 대비 {analysis.matchedColorGrade.contrast} / 비네팅 {analysis.matchedColorGrade.vignette}%
                  </span>
                </div>
              </div>
            )}
          </section>

          {/* Step 2: Select / Upload My Source Clips */}
          <section className="ac-step-box">
            <div className="ac-step-head">
              <span className="ac-step-title">
                <span className="ac-step-num">2</span>
                합성할 내 소스 선택 / 업로드 ({selectedSourceIds.length}개 선택됨)
              </span>
              <button
                id="ac-btn-upload-sources"
                type="button"
                className="btn btn-sm"
                onClick={() => srcInputRef.current?.click()}
              >
                <Upload size={11} />+ 내 영상·사진·음성 추가
              </button>
            </div>

            <div className="ac-source-grid">
              {allAssets.map((asset) => {
                const checked = selectedSourceIds.includes(asset.id)
                const isRef = asset.id === referenceAssetId
                return (
                  <button
                    key={asset.id}
                    type="button"
                    className={`ac-source-chip ${checked ? 'selected' : ''}`}
                    onClick={() => toggleSourceSelection(asset.id)}
                  >
                    {asset.type === 'video' ? (
                      <Film size={12} color="#389ab8" />
                    ) : asset.type === 'image' ? (
                      <ImageIcon size={12} color="#5496ba" />
                    ) : (
                      <Music size={12} color="#35a87a" />
                    )}
                    <span className="ac-source-name">{asset.name}</span>
                    {isRef && <span className="tag-pill ai">원본</span>}
                    {checked && <Check size={12} color="#6ce0ae" style={{ flexShrink: 0 }} />}
                  </button>
                )
              })}
            </div>
          </section>

          {/* Step 3: Synthesis Mode & Cloning Options */}
          <section className="ac-step-box">
            <div className="ac-step-head">
              <span className="ac-step-title">
                <span className="ac-step-num">3</span>
                합성 제작 방식 &amp; 복제 옵션
              </span>
            </div>

            <div className="ac-mode-grid">
              {MODE_CARDS.map((card) => (
                <button
                  key={card.id}
                  id={`ac-mode-${card.id}`}
                  type="button"
                  className={`ac-mode-card ${options.mode === card.id ? 'active' : ''}`}
                  onClick={() => setOptions((o) => ({ ...o, mode: card.id }))}
                >
                  <div style={{ fontWeight: 600, fontSize: 11.5 }}>{card.title}</div>
                  <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginTop: 3 }}>
                    {card.desc}
                  </div>
                </button>
              ))}
            </div>

            <div className="ac-toggles-grid">
              <label className="ac-check-row">
                <input
                  type="checkbox"
                  checked={options.cloneColorGrade}
                  onChange={(e) => setOptions((o) => ({ ...o, cloneColorGrade: e.target.checked }))}
                />
                <span>원본 색감 · 조명 · 비네팅 자동 복제</span>
              </label>
              <label className="ac-check-row">
                <input
                  type="checkbox"
                  checked={options.cloneMotionAndTransitions}
                  onChange={(e) =>
                    setOptions((o) => ({ ...o, cloneMotionAndTransitions: e.target.checked }))
                  }
                />
                <span>장면 전환 · 줌/비트 모션 키프레임 자동 복제</span>
              </label>
              <label className="ac-check-row">
                <input
                  type="checkbox"
                  checked={options.cloneMelodyVocalTune}
                  onChange={(e) =>
                    setOptions((o) => ({ ...o, cloneMelodyVocalTune: e.target.checked }))
                  }
                />
                <span>TD-PSOLA AI 음조절 (내 음성 → 원본 멜로디 합성)</span>
              </label>
              <label className="ac-check-row">
                <input
                  type="checkbox"
                  checked={options.keepReferenceBgm}
                  onChange={(e) => setOptions((o) => ({ ...o, keepReferenceBgm: e.target.checked }))}
                />
                <span>원본 영상 배경음(BGM) 유지 및 싱크</span>
              </label>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
              <label className="ac-check-row" style={{ flexShrink: 0 }}>
                <input
                  type="checkbox"
                  checked={options.addAutoCaptions}
                  onChange={(e) => setOptions((o) => ({ ...o, addAutoCaptions: e.target.checked }))}
                />
                <span>오프닝 자막:</span>
              </label>
              <input
                type="text"
                value={options.captionTitle}
                disabled={!options.addAutoCaptions}
                onChange={(e) => setOptions((o) => ({ ...o, captionTitle: e.target.value }))}
                style={{ flex: 1 }}
                placeholder="자동 생성할 오프닝 타이틀 문구"
              />
            </div>
          </section>

          {errorMsg && (
            <div style={{ color: '#f19996', fontSize: 11.5, background: 'rgba(217,83,79,0.14)', padding: '7px 10px', borderRadius: 4 }}>
              {errorMsg}
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-sm" onClick={onClose}>
            닫기
          </button>
          <button
            id="ac-btn-generate"
            type="button"
            className="btn btn-primary"
            disabled={!analysis || analyzing}
            onClick={handleGenerateAutoVideo}
          >
            <Wand2 size={13} />
            AI 영상 자동 제작 시작
          </button>
        </div>
      </div>
    </div>
  )
}
