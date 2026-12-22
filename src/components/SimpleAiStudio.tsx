import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Cpu,
  Download,
  Film,
  Image as ImageIcon,
  Layers,
  Mic,
  Music,
  Play,
  RefreshCw,
  Server,
  Sliders,
  Sparkles,
  Upload,
  Wand2,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
  analyzeWaveformOnServer,
  checkLocalAiHealth,
  getSavedServerUrl,
  installOptionalAiEngine,
  pollLocalAiJob,
  saveServerUrl,
  startDemoSynthesisOnServer,
  startLocalAiSynthesis,
  type LocalAiMode,
  type LocalVoiceMode,
  type ServerHealthResponse,
  type SynthesisJobResponse,
  type WaveformAnalysisResponse,
} from '../engine/localAiClient'
import { isNativeMobile, saveAndShareVideoOnMobile } from '../engine/mobileBridge'

interface SimpleAiStudioProps {
  onSwitchToProEditor: () => void
  onOpenResultInTimeline: (videoUrl: string, filename: string) => void
}

const MODE_OPTIONS: Array<{
  id: LocalAiMode
  title: string
  desc: string
  icon: 'all' | 'face' | 'voice' | 'otomad'
}> = [
  {
    id: 'full_remake',
    title: '올인원 자동 합성',
    desc: '원본 영상 인물·모션·색감 + 보컬 분리·AI 음조절까지 한 번에 완성',
    icon: 'all',
  },
  {
    id: 'face_motion',
    title: 'AI 인물·표정·동작 합성',
    desc: 'LivePortrait / 모션·누끼로 내 인물을 원본 영상 움직임대로 합성',
    icon: 'face',
  },
  {
    id: 'voice_only',
    title: 'AI 노래 따라부르기 (음조절)',
    desc: '원본 영상은 유지하고 Demucs 보컬분리 + WORLD/Seed-VC 노래 합성',
    icon: 'voice',
  },
  {
    id: 'mv_stage_otomad',
    title: 'MV 무대 음MAD · 흑백카툰',
    desc: '원본 MV 배경 위에 내 소스를 1930s 흑백 카툰·멜로디 바운스·WORLD 음조절로 합성',
    icon: 'otomad',
  },
]

const ENGINE_NAME_KO: Record<string, string> = {
  official_studio_stems: '공식 스튜디오 보컬·MR 스템',
  demucs_htdemucs: 'Demucs v4 AI 보컬분리',
  spectral_hpss: '스펙트럴 하모닉 보컬분리',
  seed_vc_gpu: 'Seed-VC GPU AI 커버',
  world_vocoder: 'WORLD 보코더 정밀 음조절',
  original_reference_audio: '원본 오디오 유지',
  liveportrait_gpu: 'LivePortrait GPU 표정·립싱크',
  rembg_motion_clone: 'rembg AI 누끼 + 모션 합성',
  opencv_motion_color_clone: 'Optical-Flow 모션 + Lab 색감 합성',
  otomad_rhythm_opencv: '음MAD 멜로디 리듬 컷 합성',
  mv_stage_1930s_cartoon_otomad: '1930s 흑백 카툰 MV 무대 음MAD',
  ffmpeg_voice_mux: '원본 영상 + AI 오디오 합성',
}

export function SimpleAiStudio({
  onSwitchToProEditor,
  onOpenResultInTimeline,
}: SimpleAiStudioProps) {
  const refInputRef = useRef<HTMLInputElement | null>(null)
  const refVocalsInputRef = useRef<HTMLInputElement | null>(null)
  const refBgmInputRef = useRef<HTMLInputElement | null>(null)
  const visInputRef = useRef<HTMLInputElement | null>(null)
  const voiceInputRef = useRef<HTMLInputElement | null>(null)

  // PC AI Server connection state
  const [serverUrl, setServerUrl] = useState<string>(() => getSavedServerUrl())
  const [urlInput, setUrlInput] = useState<string>(() => getSavedServerUrl())
  const [health, setHealth] = useState<ServerHealthResponse | null>(null)
  const [checkingServer, setCheckingServer] = useState(false)
  const [showServerDrawer, setShowServerDrawer] = useState(false)
  const [installingId, setInstallingId] = useState<string | null>(null)
  const [installNotice, setInstallNotice] = useState<string | null>(null)

  // Step 1 & 2 media files
  const [refFile, setRefFile] = useState<File | null>(null)
  const [refPreviewUrl, setRefPreviewUrl] = useState<string | null>(null)
  const [refVocalsFile, setRefVocalsFile] = useState<File | null>(null)
  const [refBgmFile, setRefBgmFile] = useState<File | null>(null)
  const [visualFile, setVisualFile] = useState<File | null>(null)
  const [visualPreviewUrl, setVisualPreviewUrl] = useState<string | null>(null)
  const [voiceFile, setVoiceFile] = useState<File | null>(null)
  const [waveformInfo, setWaveformInfo] = useState<WaveformAnalysisResponse | null>(null)
  const [sliceStart, setSliceStart] = useState<number>(0)
  const [sliceEnd, setSliceEnd] = useState<number>(0.6)
  const [analyzingWave, setAnalyzingWave] = useState(false)

  // Step 3 mode & fine-tune parameters
  const [mode, setMode] = useState<LocalAiMode>('full_remake')
  const [voiceMode, setVoiceMode] = useState<LocalVoiceMode>('otomad_vocal')
  const [showFineTune, setShowFineTune] = useState(false)
  const [semitoneShift, setSemitoneShift] = useState(0)
  const [formantShift, setFormantShift] = useState(1.0)
  const [vocalGain, setVocalGain] = useState(1.15)
  const [bgmGain, setBgmGain] = useState(0.72)
  const [colorMatch, setColorMatch] = useState(0.65)
  const [maxDuration, setMaxDuration] = useState(15)

  // Job & output state
  const [job, setJob] = useState<SynthesisJobResponse | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [downloadingMp4, setDownloadingMp4] = useState(false)

  const refreshServerHealth = async (targetUrl: string) => {
    setCheckingServer(true)
    try {
      const data = await checkLocalAiHealth(targetUrl)
      setHealth(data)
    } catch {
      setHealth(null)
    } finally {
      setCheckingServer(false)
    }
  }

  // Initial server health probe on mount
  useEffect(() => {
    let active = true
    const probe = async () => {
      try {
        const data = await checkLocalAiHealth(serverUrl)
        if (active) setHealth(data)
      } catch {
        if (active) {
          setHealth(null)
          setShowServerDrawer(true)
        }
      }
    }
    void probe()
    return () => {
      active = false
    }
  }, [serverUrl])

  // Poll active synthesis job cleanly
  const activeJobId = job && (job.status === 'queued' || job.status === 'running') ? job.job_id : null
  useEffect(() => {
    if (!activeJobId) return
    let active = true
    const timer = window.setInterval(() => {
      void pollLocalAiJob(serverUrl, activeJobId)
        .then((next) => {
          if (active) setJob(next)
        })
        .catch(() => {
          // keep polling briefly if network blips
        })
    }, 450)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [activeJobId, serverUrl])

  const handleSaveAndTestServer = async () => {
    const saved = saveServerUrl(urlInput)
    setServerUrl(saved)
    await refreshServerHealth(saved)
  }

  const handlePickRefVideo = (file: File | undefined) => {
    if (!file) return
    if (refPreviewUrl) URL.revokeObjectURL(refPreviewUrl)
    setRefFile(file)
    setRefPreviewUrl(URL.createObjectURL(file))
    setErrorMsg(null)
  }

  const handlePickVisualSource = (file: File | undefined) => {
    if (!file) return
    if (visualPreviewUrl) URL.revokeObjectURL(visualPreviewUrl)
    setVisualFile(file)
    setVisualPreviewUrl(URL.createObjectURL(file))
    setErrorMsg(null)
    // If user uploaded a video and hasn't picked a separate voice file, analyze its audio waveform too!
    if (!voiceFile && file.type.startsWith('video/') && health?.ok) {
      void loadWaveformFromServer(file)
    }
  }

  const loadWaveformFromServer = async (file: File) => {
    if (!health?.ok) return
    setAnalyzingWave(true)
    try {
      const info = await analyzeWaveformOnServer(serverUrl, file)
      setWaveformInfo(info)
      setSliceStart(info.best_start)
      setSliceEnd(info.best_end)
    } catch {
      setWaveformInfo(null)
    } finally {
      setAnalyzingWave(false)
    }
  }

  const handlePickVoiceSource = (file: File | undefined) => {
    if (!file) return
    setVoiceFile(file)
    setErrorMsg(null)
    void loadWaveformFromServer(file)
  }

  const handleRunSynthesis = async () => {
    setErrorMsg(null)
    if (!health?.ok) {
      setShowServerDrawer(true)
      setErrorMsg('먼저 PC AI 서버(start_ai_server.bat)를 실행하고 연결해 주세요.')
      return
    }
    if (!refFile) {
      setErrorMsg('1단계에서 따라 만들 원본 영상(.mp4 / .mov)을 먼저 올려 주세요.')
      return
    }
    if (mode !== 'voice_only' && !visualFile) {
      setErrorMsg('2단계에서 합성할 내 인물 사진 또는 영상을 올려 주세요.')
      return
    }
    if (mode === 'voice_only' && !voiceFile && !visualFile) {
      setErrorMsg('2단계에서 노래를 따라 부를 내 목소리(또는 대사 영상)를 올려 주세요.')
      return
    }

    try {
      const started = await startLocalAiSynthesis(serverUrl, {
        referenceVideo: refFile,
        sourceVisual: visualFile,
        sourceVoice: voiceFile,
        referenceVocals: refVocalsFile,
        referenceBgm: refBgmFile,
        mode,
        voiceMode,
        sliceStart: waveformInfo ? sliceStart : null,
        sliceEnd: waveformInfo ? sliceEnd : null,
        semitoneShift,
        formantShift,
        vocalGain,
        bgmGain,
        colorMatchStrength: colorMatch,
        maxDuration,
      })
      setJob(started)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '합성 요청 중 오류가 발생했습니다.')
    }
  }

  const handleRunDemoTest = async () => {
    setErrorMsg(null)
    if (!health?.ok) {
      setShowServerDrawer(true)
      setErrorMsg('먼저 PC AI 서버를 실행해 연결해 주세요.')
      return
    }
    try {
      const started = await startDemoSynthesisOnServer(serverUrl, mode, voiceMode)
      setJob(started)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '샘플 테스트 중 오류가 발생했습니다.')
    }
  }

  const handleInstallEngine = async (engineId: string) => {
    setInstallingId(engineId)
    setInstallNotice(null)
    try {
      const res = await installOptionalAiEngine(serverUrl, engineId)
      setInstallNotice(res.message)
      setHealth((prev) => (prev ? { ...prev, engines: res.engines } : prev))
    } catch (err) {
      setInstallNotice(err instanceof Error ? err.message : '설치 요청 실패')
    } finally {
      setInstallingId(null)
    }
  }

  const fullResultUrl = job?.status === 'completed' && job.output_url ? `${serverUrl}${job.output_url}` : null

  const handleDownloadResultMp4 = async () => {
    if (!fullResultUrl || !job?.output_filename) return
    setDownloadingMp4(true)
    try {
      const res = await fetch(fullResultUrl)
      const blob = await res.blob()
      if (isNativeMobile()) {
        await saveAndShareVideoOnMobile(blob, job.output_filename)
      } else {
        const dlUrl = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = dlUrl
        a.download = job.output_filename
        document.body.appendChild(a)
        a.click()
        a.remove()
        window.setTimeout(() => URL.revokeObjectURL(dlUrl), 3000)
      }
    } catch {
      window.open(fullResultUrl, '_blank')
    } finally {
      setDownloadingMp4(false)
    }
  }

  const isRunning = job?.status === 'queued' || job?.status === 'running'

  return (
    <div id="simple-ai-studio" className="simple-shell">
      {/* Hidden File Inputs */}
      <input
        ref={refInputRef}
        type="file"
        accept="video/*"
        style={{ display: 'none' }}
        onChange={(e) => {
          handlePickRefVideo(e.target.files?.[0])
          e.target.value = ''
        }}
      />
      <input
        ref={visInputRef}
        type="file"
        accept="image/*,video/*"
        style={{ display: 'none' }}
        onChange={(e) => {
          handlePickVisualSource(e.target.files?.[0])
          e.target.value = ''
        }}
      />
      <input
        ref={refVocalsInputRef}
        type="file"
        accept="audio/*"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) setRefVocalsFile(f)
          e.target.value = ''
        }}
      />
      <input
        ref={refBgmInputRef}
        type="file"
        accept="audio/*"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) setRefBgmFile(f)
          e.target.value = ''
        }}
      />
      <input
        ref={voiceInputRef}
        type="file"
        accept="audio/*,video/*"
        style={{ display: 'none' }}
        onChange={(e) => {
          handlePickVoiceSource(e.target.files?.[0])
          e.target.value = ''
        }}
      />

      {/* Ultra-Clean Header */}
      <header className="simple-header">
        <div className="simple-brand">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2" y="3" width="20" height="18" rx="4" fill="#1b2636" stroke="#2e95ea" strokeWidth="1.7" />
            <path d="M7.5 8L12 16L16.5 8" stroke="#e8edf4" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
            <circle cx="17.5" cy="15.5" r="2.1" fill="#35b57e" />
          </svg>
          <h1>VegaFX AI Studio</h1>
          <span className="brand-badge">v2.0</span>
        </div>

        <div className="simple-header-right">
          <button
            id="btn-server-pill"
            type="button"
            className={`server-pill ${health?.ok ? 'online' : 'offline'}`}
            onClick={() => setShowServerDrawer((v) => !v)}
          >
            <span className={`status-dot ${health?.ok ? 'online' : 'offline'}`} />
            <span>
              {health?.ok
                ? `PC AI 연결됨 · ${health.gpu.has_cuda ? health.gpu.gpu_name : '로컬 엔진'}`
                : 'PC AI 서버 연결 설정'}
            </span>
            {showServerDrawer ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>

          <button
            id="btn-open-pro-editor"
            type="button"
            className="btn btn-sm"
            onClick={onSwitchToProEditor}
            title="멀티트랙 타임라인·키프레임 고급 편집기로 전환"
          >
            <Layers size={13} />고급 편집
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="simple-body">
        <div className="simple-container">
          {/* Collapsible PC Local GPU AI Server Panel */}
          {showServerDrawer && (
            <section id="server-config-drawer" className="server-drawer">
              <div className="simple-card-head">
                <span className="simple-step-label">
                  <Server size={15} color="#2e95ea" />
                  PC 로컬 Python / NVIDIA GPU AI 서버 연결
                </span>
                {health?.ok && (
                  <span className="mono" style={{ fontSize: 11, color: '#7ee3b6' }}>
                    {health.gpu.gpu_name} {health.gpu.vram_gb > 0 ? `(${health.gpu.vram_gb}GB VRAM)` : ''} · 폰 접속 주소: {health.lan_url}
                  </span>
                )}
              </div>

              <div className="server-url-row">
                <input
                  id="input-ai-server-url"
                  type="text"
                  className="server-url-input mono"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="예: http://127.0.0.1:8765 또는 폰에서는 http://192.168.0.10:8765"
                />
                <button
                  id="btn-test-ai-server"
                  type="button"
                  className="btn btn-primary"
                  disabled={checkingServer}
                  onClick={() => void handleSaveAndTestServer()}
                >
                  <RefreshCw size={13} />
                  {checkingServer ? '연결 확인 중...' : '연결 테스트'}
                </button>
              </div>

              {!health?.ok && (
                <div className="server-help-strip">
                  <strong>PC에서 무료 오픈소스 AI 엔진 켜는 법:</strong> 프로젝트 폴더의{' '}
                  <code>ai-backend\start_ai_server.bat</code> 를 더블클릭하면 자동으로 로컬 서버가 실행됩니다.
                  <br />
                  <strong>딥러닝 GPU 모델(Demucs 보컬분리 · Seed-VC AI커버 · LivePortrait 표정/립싱크 · rembg 누끼):</strong>{' '}
                  <code>ai-backend\install_gpu_models.bat</code> 를 한 번 실행하면 NVIDIA GPU 가속이 자동 활성화됩니다.
                  <br />
                  <strong>안드로이드 폰에서 사용:</strong> 같은 Wi-Fi에서 PC 콘솔에 표시되는 <code>http://192.168.x.x:8765</code> 주소를 위에 입력하세요.
                </div>
              )}

              {health?.ok && (
                <>
                  <div className="engine-cap-grid">
                    {health.engines.map((eng) => (
                      <div key={eng.id} className={`engine-cap-card ${eng.installed ? 'installed' : ''}`}>
                        <div className="engine-cap-top">
                          <span>{eng.name}</span>
                          {eng.installed ? (
                            <span className="cap-badge ok">활성</span>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-sm"
                              style={{ height: 20, fontSize: 10 }}
                              disabled={installingId !== null}
                              onClick={() => void handleInstallEngine(eng.id)}
                            >
                              {installingId === eng.id ? '설치 중...' : '원클릭 설치'}
                            </button>
                          )}
                        </div>
                        <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                          현재: {eng.active_backend}
                        </div>
                      </div>
                    ))}
                  </div>
                  {installNotice && (
                    <div className="server-help-strip">{installNotice}</div>
                  )}
                </>
              )}
            </section>
          )}

          {/* Core 2-Column Workspace */}
          <div className="simple-main-grid">
            {/* LEFT: 3-Step Simple Input Builder */}
            <div className="simple-col">
              {/* STEP 1: Reference Video */}
              <section className="simple-card">
                <div className="simple-card-head">
                  <span className="simple-step-label">
                    <span className="simple-step-badge">1</span>
                    원본 영상 올리기 (따라 만들 영상)
                  </span>
                  {refFile && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => refInputRef.current?.click()}
                    >
                      <Upload size={11} />변경
                    </button>
                  )}
                </div>

                {!refFile ? (
                  <div
                    id="simple-drop-ref"
                    className="simple-upload-box"
                    onClick={() => refInputRef.current?.click()}
                  >
                    <Clapperboard size={24} color="#2e95ea" />
                    <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                      따라 만들고 싶은 원본 영상(.mp4 / .mov / .webm)을 선택하세요
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      원본의 보컬 멜로디·반주(MR)·표정/동작·색감을 AI가 자동으로 추출합니다.
                    </div>
                  </div>
                ) : (
                  <div className="simple-upload-box filled">
                    {refPreviewUrl && (
                      <video
                        src={refPreviewUrl}
                        controls
                        muted
                        playsInline
                        className="simple-media-preview"
                      />
                    )}
                    <div className="simple-file-meta">
                      <span className="simple-file-name">{refFile.name}</span>
                      <span className="mono">{(refFile.size / (1024 * 1024)).toFixed(1)} MB</span>
                    </div>
                  </div>
                )}

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <button
                    type="button"
                    className={`btn btn-sm ${refVocalsFile ? 'btn-active' : ''}`}
                    onClick={() => refVocalsInputRef.current?.click()}
                    title="공식 아카펠라(순수 보컬)가 있으면 올려주세요 — 음정 추출 정확도가 극대화됩니다"
                  >
                    <Music size={11} />
                    {refVocalsFile ? `아카펠라: ${refVocalsFile.name.slice(0, 16)}` : '+ 공식 아카펠라(선택)'}
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${refBgmFile ? 'btn-active' : ''}`}
                    onClick={() => refBgmInputRef.current?.click()}
                    title="공식 반주(Instrumental MR)가 있으면 올려주세요"
                  >
                    <Music size={11} />
                    {refBgmFile ? `반주 MR: ${refBgmFile.name.slice(0, 16)}` : '+ 공식 반주 MR(선택)'}
                  </button>
                </div>
              </section>

              {/* STEP 2: My Source Visual & Voice */}
              <section className="simple-card">
                <div className="simple-card-head">
                  <span className="simple-step-label">
                    <span className="simple-step-badge">2</span>
                    내 소스 올리기 (바꿀 인물 사진·영상 / 내 목소리)
                  </span>
                </div>

                <div className="simple-source-pair">
                  {/* Visual source */}
                  {!visualFile ? (
                    <div
                      id="simple-drop-visual"
                      className="simple-upload-box"
                      onClick={() => visInputRef.current?.click()}
                    >
                      <ImageIcon size={20} color="#58a6ff" />
                      <div style={{ fontSize: 12, fontWeight: 600 }}>내 인물 사진 · 영상</div>
                      <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                        PNG / JPG / MP4 (표정·모션·리듬 합성)
                      </div>
                    </div>
                  ) : (
                    <div className="simple-upload-box filled">
                      {visualPreviewUrl && visualFile.type.startsWith('image/') ? (
                        <img src={visualPreviewUrl} alt="내 소스" className="simple-media-preview" />
                      ) : visualPreviewUrl ? (
                        <video src={visualPreviewUrl} controls muted playsInline className="simple-media-preview" />
                      ) : null}
                      <div className="simple-file-meta">
                        <span className="simple-file-name">{visualFile.name}</span>
                        <button type="button" className="btn btn-sm" onClick={() => visInputRef.current?.click()}>
                          변경
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Voice source */}
                  {!voiceFile ? (
                    <div
                      id="simple-drop-voice"
                      className="simple-upload-box"
                      onClick={() => voiceInputRef.current?.click()}
                    >
                      <Mic size={20} color="#e2a336" />
                      <div style={{ fontSize: 12, fontWeight: 600 }}>내 목소리 · 대사 음원</div>
                      <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                        WAV / MP3 / MP4 (비워두면 영상 소리 사용)
                      </div>
                    </div>
                  ) : (
                    <div className="simple-upload-box filled">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600 }}>
                        <Music size={14} color="#e2a336" />
                        <span className="simple-file-name">{voiceFile.name}</span>
                      </div>
                      <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                        {analyzingWave
                          ? 'WORLD 피치/파형 분석 중...'
                          : waveformInfo
                            ? `길이 ${waveformInfo.duration.toFixed(1)}s · 기본음 ${waveformInfo.detected_pitch_hz}Hz 감지됨`
                            : '음원 준비 완료'}
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button type="button" className="btn btn-sm" onClick={() => voiceInputRef.current?.click()}>
                          변경
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Interactive Vowel Slice Waveform Selector */}
                {waveformInfo && waveformInfo.duration > 0 && (
                  <div className="waveform-slice-box">
                    <div className="simple-field-row" style={{ fontSize: 11 }}>
                      <span style={{ fontWeight: 600, color: '#84c7ff' }}>
                        음조절에 사용할 모음 구간 직접 선택 (자동 추천됨)
                      </span>
                      <span className="mono" style={{ color: 'var(--text-secondary)' }}>
                        {sliceStart.toFixed(2)}s ~ {sliceEnd.toFixed(2)}s
                      </span>
                    </div>
                    <div className="waveform-bars" aria-label="내 목소리 파형">
                      {waveformInfo.peaks.map((pk, idx) => {
                        const frac = idx / Math.max(1, waveformInfo.peaks.length - 1)
                        const t = frac * waveformInfo.duration
                        const inSlice = t >= sliceStart && t <= sliceEnd
                        return (
                          <span
                            key={idx}
                            className={`waveform-bar ${inSlice ? 'in-slice' : ''}`}
                            style={{ height: `${Math.max(8, Math.round(pk * 100))}%` }}
                          />
                        )
                      })}
                    </div>
                    <div className="slice-sliders">
                      <label className="simple-field">
                        <span>구간 시작 ({sliceStart.toFixed(2)}s)</span>
                        <input
                          type="range"
                          min={0}
                          max={Math.max(0.1, waveformInfo.duration - 0.15)}
                          step={0.02}
                          value={sliceStart}
                          onChange={(e) => {
                            const v = Number(e.target.value)
                            setSliceStart(v)
                            if (sliceEnd < v + 0.12) setSliceEnd(Math.min(waveformInfo.duration, v + 0.25))
                          }}
                        />
                      </label>
                      <label className="simple-field">
                        <span>구간 끝 ({sliceEnd.toFixed(2)}s)</span>
                        <input
                          type="range"
                          min={0.15}
                          max={waveformInfo.duration}
                          step={0.02}
                          value={sliceEnd}
                          onChange={(e) => {
                            const v = Number(e.target.value)
                            setSliceEnd(Math.max(sliceStart + 0.12, v))
                          }}
                        />
                      </label>
                    </div>
                  </div>
                )}
              </section>

              {/* STEP 3: Mode Selection & Generate */}
              <section className="simple-card">
                <div className="simple-card-head">
                  <span className="simple-step-label">
                    <span className="simple-step-badge">3</span>
                    합성 방식 선택
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setShowFineTune((v) => !v)}
                  >
                    <Sliders size={11} />
                    세부 설정 {showFineTune ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                  </button>
                </div>

                <div className="simple-mode-grid">
                  {MODE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      id={`simple-mode-${opt.id}`}
                      type="button"
                      className={`simple-mode-btn ${mode === opt.id ? 'active' : ''}`}
                      onClick={() => setMode(opt.id)}
                    >
                      <span className="simple-mode-title">
                        {opt.icon === 'all' && <Sparkles size={13} color="#2e95ea" />}
                        {opt.icon === 'face' && <Film size={13} color="#58a6ff" />}
                        {opt.icon === 'voice' && <Music size={13} color="#e2a336" />}
                        {opt.icon === 'otomad' && <Wand2 size={13} color="#35b57e" />}
                        {opt.title}
                      </span>
                      <span className="simple-mode-desc">{opt.desc}</span>
                    </button>
                  ))}
                </div>

                {showFineTune && (
                  <div className="simple-tune-grid">
                    <label className="simple-field">
                      <span>음조절 엔진 방식</span>
                      <select
                        value={voiceMode}
                        onChange={(e) => setVoiceMode(e.target.value as LocalVoiceMode)}
                      >
                        <option value="otomad_vocal">음MAD 모음 악기 (WORLD 보코더)</option>
                        <option value="sing_cover">가사 유지 AI 커버 (Seed-VC / 피치 전이)</option>
                      </select>
                    </label>

                    <label className="simple-field">
                      <span>최대 합성 길이</span>
                      <select
                        value={maxDuration}
                        onChange={(e) => setMaxDuration(Number(e.target.value))}
                      >
                        <option value={6}>6초 (빠른 미리보기)</option>
                        <option value={15}>15초 (쇼츠/릴스 기본)</option>
                        <option value={25}>25초 (표준)</option>
                        <option value={45}>45초 (긴 영상)</option>
                      </select>
                    </label>

                    <label className="simple-field">
                      <span className="simple-field-row">
                        <span>음정 반음 이동</span>
                        <span className="mono">{semitoneShift > 0 ? `+${semitoneShift}` : semitoneShift} st</span>
                      </span>
                      <input
                        type="range"
                        min={-12}
                        max={12}
                        step={1}
                        value={semitoneShift}
                        onChange={(e) => setSemitoneShift(Number(e.target.value))}
                      />
                    </label>

                    <label className="simple-field">
                      <span className="simple-field-row">
                        <span>포먼트 (목소리 굵기)</span>
                        <span className="mono">{formantShift.toFixed(2)}x</span>
                      </span>
                      <input
                        type="range"
                        min={0.8}
                        max={1.25}
                        step={0.05}
                        value={formantShift}
                        onChange={(e) => setFormantShift(Number(e.target.value))}
                      />
                    </label>

                    <label className="simple-field">
                      <span className="simple-field-row">
                        <span>AI 보컬 볼륨</span>
                        <span className="mono">{Math.round(vocalGain * 100)}%</span>
                      </span>
                      <input
                        type="range"
                        min={0.4}
                        max={1.6}
                        step={0.05}
                        value={vocalGain}
                        onChange={(e) => setVocalGain(Number(e.target.value))}
                      />
                    </label>

                    <label className="simple-field">
                      <span className="simple-field-row">
                        <span>원곡 반주(MR) 볼륨</span>
                        <span className="mono">{Math.round(bgmGain * 100)}%</span>
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={1.3}
                        step={0.05}
                        value={bgmGain}
                        onChange={(e) => setBgmGain(Number(e.target.value))}
                      />
                    </label>

                    <label className="simple-field" style={{ gridColumn: '1 / -1' }}>
                      <span className="simple-field-row">
                        <span>원본 색감 매칭 강도</span>
                        <span className="mono">{Math.round(colorMatch * 100)}%</span>
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={colorMatch}
                        onChange={(e) => setColorMatch(Number(e.target.value))}
                      />
                    </label>
                  </div>
                )}

                {errorMsg && <div className="simple-error-banner">{errorMsg}</div>}

                <div className="simple-cta-row">
                  <button
                    id="btn-simple-synthesize"
                    type="button"
                    className="btn btn-primary btn-cta-xl"
                    disabled={isRunning}
                    onClick={() => void handleRunSynthesis()}
                  >
                    <Wand2 size={16} />
                    {isRunning ? `AI 합성 진행 중 (${job?.progress || 0}%)...` : 'AI 자동 합성 시작'}
                  </button>

                  <button
                    id="btn-simple-demo"
                    type="button"
                    className="btn"
                    style={{ height: 44, padding: '0 14px' }}
                    disabled={isRunning}
                    onClick={() => void handleRunDemoTest()}
                    title="파일 업로드 없이 서버의 WORLD 보코더 + 영상 합성 파이프라인을 바로 시험 실행"
                  >
                    <Play size={14} />샘플 테스트
                  </button>
                </div>
              </section>
            </div>

            {/* RIGHT: Large Cinema Result Monitor & Pipeline Telemetry */}
            <div className="simple-col">
              <section className="simple-card">
                <div className="simple-card-head">
                  <span className="simple-step-label">
                    <Film size={15} color="#2e95ea" />
                    완성 영상 미리보기
                  </span>
                  {job?.status === 'completed' && (
                    <span className="cap-badge ok" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <CheckCircle2 size={11} />
                      완료 ({job.elapsed_sec}s)
                    </span>
                  )}
                </div>

                <div className="simple-stage">
                  {fullResultUrl ? (
                    <video
                      id="simple-result-video"
                      src={fullResultUrl}
                      controls
                      playsInline
                      autoPlay
                      className="simple-result-video"
                    />
                  ) : isRunning && job ? (
                    <div className="simple-progress-panel">
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, fontWeight: 600 }}>
                        <span>{job.stage}</span>
                        <span className="mono">{job.progress}%</span>
                      </div>
                      <div className="progress-bar-track" style={{ height: 8 }}>
                        <div className="progress-bar-fill" style={{ width: `${job.progress}%` }} />
                      </div>
                      <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', textAlign: 'right' }}>
                        경과 시간: {job.elapsed_sec.toFixed(1)}초
                      </div>
                    </div>
                  ) : job?.status === 'failed' ? (
                    <div className="simple-stage-empty">
                      <div className="simple-error-banner" style={{ width: '100%' }}>
                        합성 중 오류가 발생했습니다: {job.error}
                      </div>
                    </div>
                  ) : (
                    <div className="simple-stage-empty">
                      <Cpu size={28} color="#2e95ea" />
                      <div style={{ fontSize: 14, fontWeight: 600 }}>
                        원본 영상과 내 소스를 올리고 합성을 시작하세요
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
                        PC 로컬 Python/GPU AI 엔진이 보컬·반주 분리, WORLD/Seed-VC 음조절, LivePortrait/모션 영상 합성을 거쳐
                        고화질 H.264 MP4로 바로 완성해 줍니다.
                      </div>
                      <div className="pipeline-steps-row">
                        <div className="pipeline-mini-step">
                          <Music size={14} color="#e2a336" />
                          <strong>1. 보컬·반주 분리</strong>
                          <span>Demucs / HPSS</span>
                        </div>
                        <div className="pipeline-mini-step">
                          <Mic size={14} color="#35b57e" />
                          <strong>2. AI 음조절 합성</strong>
                          <span>WORLD / Seed-VC</span>
                        </div>
                        <div className="pipeline-mini-step">
                          <Clapperboard size={14} color="#2e95ea" />
                          <strong>3. 인물·동작 합성</strong>
                          <span>LivePortrait / MP4</span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {job?.status === 'completed' && fullResultUrl && (
                  <>
                    <div className="simple-engine-pills">
                      {Object.entries(job.engines_used).map(([k, v]) => (
                        <span key={k} className="tag-pill ai">
                          {ENGINE_NAME_KO[v] || v}
                        </span>
                      ))}
                      {job.notes_detected > 0 && (
                        <span className="tag-pill ai">감지 멜로디 {job.notes_detected}음</span>
                      )}
                    </div>

                    <div className="simple-result-actions">
                      <button
                        id="btn-simple-download-mp4"
                        type="button"
                        className="btn btn-primary"
                        style={{ flex: 1, height: 36 }}
                        disabled={downloadingMp4}
                        onClick={() => void handleDownloadResultMp4()}
                      >
                        <Download size={14} />
                        {downloadingMp4 ? '저장 중...' : '완성 MP4 저장 / 공유'}
                      </button>

                      <button
                        id="btn-simple-edit-timeline"
                        type="button"
                        className="btn"
                        style={{ height: 36 }}
                        onClick={() =>
                          onOpenResultInTimeline(fullResultUrl, job.output_filename || 'vegafx_ai_output.mp4')
                        }
                      >
                        <Layers size={14} />
                        타임라인에서 추가 편집
                      </button>
                    </div>
                  </>
                )}
              </section>

              {/* Compact Quick-Status Card (always visible on desktop below monitor) */}
              <section className="simple-card" style={{ padding: '12px 14px' }}>
                <div className="simple-card-head">
                  <span style={{ fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Cpu size={14} color="#35b57e" />
                    현재 활성 로컬 AI 엔진
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setShowServerDrawer((v) => !v)}
                  >
                    {showServerDrawer ? '설정 닫기' : 'GPU 모델 관리'}
                  </button>
                </div>

                {health?.ok ? (
                  <div className="simple-engine-pills">
                    {health.engines.map((e) => (
                      <span
                        key={e.id}
                        className={`cap-badge ${e.installed ? 'ok' : 'fallback'}`}
                        title={e.description}
                      >
                        {e.name.split(' ')[0]} · {e.installed ? '설치됨' : '기본 폴백'}
                      </span>
                    ))}
                  </div>
                ) : (
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    PC AI 서버가 꺼져 있습니다. PC에서{' '}
                    <code className="mono" style={{ color: '#93cef8' }}>
                      ai-backend\start_ai_server.bat
                    </code>{' '}
                    실행 후 상단 연결 버튼을 눌러주세요.
                  </div>
                )}
              </section>
            </div>
          </div>
        </div>
      </main>
    </div>
  )
}
