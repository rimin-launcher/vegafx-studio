import { Sparkles } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AutoCloneModal } from './components/AutoCloneModal'
import { ExportModal } from './components/ExportModal'
import { InspectorPanel } from './components/InspectorPanel'
import { MediaEffectsPanel, type LeftTabId } from './components/MediaEffectsPanel'
import { MobileStudioShell } from './components/MobileStudioShell'
import { PreviewMonitor } from './components/PreviewMonitor'
import { SimpleAiStudio } from './components/SimpleAiStudio'
import { TimelinePanel } from './components/TimelinePanel'
import { TopBar } from './components/TopBar'
import { VocalShifterModal } from './components/VocalShifterModal'
import { studioAudioEngine } from './engine/audioEngine'
import { buildDemoProject, createEmptyProject } from './engine/demoGenerator'
import { getProjectDuration } from './engine/exportEngine'
import { upsertKeyframe } from './engine/keyframeEngine'
import { loadMediaAssetFromUrl } from './engine/mediaLoader'
import {
  initMobileSystemUI,
  isNativeMobile,
  saveProjectOnMobile,
} from './engine/mobileBridge'
import {
  EFFECT_PRESETS,
  applyAiAudioToSingleClip,
  applyBeatReactiveAnimation,
  createClipFromAsset,
  createShapeClip,
  createTextClip,
  deleteClipFromProject,
  runAiAutoMixAll,
  splitClipAtTime,
} from './store/editorStore'
import type {
  AiAudioMode,
  AnimatableProperty,
  EditorProject,
  MediaAsset,
  TimelineClip,
  ToolMode,
  Track,
  TrackType,
} from './types/editor'

const MAX_HISTORY = 40

export function App() {
  // Default v2.0 experience: Clean 3-step AI Auto-Synthesis Studio (switchable to Pro Timeline Editor anytime)
  const [studioView, setStudioView] = useState<'ai_simple' | 'pro_editor'>('ai_simple')
  const [project, setProject] = useState<EditorProject>(() => buildDemoProject())
  const [undoStack, setUndoStack] = useState<EditorProject[]>([])
  const [redoStack, setRedoStack] = useState<EditorProject[]>([])

  const [selectedClipId, setSelectedClipId] = useState<string | null>('clip_demo_title')
  const [currentTime, setCurrentTime] = useState(2.4)
  const [isPlaying, setIsPlaying] = useState(false)
  const [loopPlayback, setLoopPlayback] = useState(true)

  const [leftTab, setLeftTab] = useState<LeftTabId>('ai_audio')
  const [toolMode, setToolMode] = useState<ToolMode>('select')
  const [snapEnabled, setSnapEnabled] = useState(true)
  const [showGraphEditor, setShowGraphEditor] = useState(false)
  const [graphProperty, setGraphProperty] = useState<AnimatableProperty>('posY')
  const [showExportModal, setShowExportModal] = useState(false)
  const [showVocalShifter, setShowVocalShifter] = useState(false)
  const [showAutoClone, setShowAutoClone] = useState(false)

  // Responsive layout mode: auto-activates Mobile Touch Studio on Android or viewports <= 900px
  const [layoutOverride, setLayoutOverride] = useState<'auto' | 'mobile' | 'desktop'>('auto')
  const [isNarrowViewport, setIsNarrowViewport] = useState(
    () => isNativeMobile() || window.innerWidth <= 900
  )

  useEffect(() => {
    void initMobileSystemUI()
    const onResize = () => setIsNarrowViewport(isNativeMobile() || window.innerWidth <= 900)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const isMobileLayout =
    layoutOverride === 'mobile' || (layoutOverride === 'auto' && isNarrowViewport)

  // Resizable docking dimensions
  const [leftWidth, setLeftWidth] = useState(312)
  const [rightWidth, setRightWidth] = useState(324)
  const [upperHeightPct, setUpperHeightPct] = useState(50)

  const [toast, setToast] = useState<{ message: string; isAi?: boolean } | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const projectFileInputRef = useRef<HTMLInputElement | null>(null)
  const workspaceRef = useRef<HTMLDivElement | null>(null)

  const isElectron = Boolean(window.electronAPI?.isElectron)
  const totalDuration = useMemo(() => getProjectDuration(project), [project])
  const selectedClip = useMemo(
    () => project.clips.find((c) => c.id === selectedClipId) || null,
    [project.clips, selectedClipId]
  )

  const showToast = useCallback((message: string, isAi = false) => {
    setToast({ message, isAi })
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4200)
  }, [])

  const commitProjectChange = useCallback((updater: (prev: EditorProject) => EditorProject) => {
    setProject((prev) => {
      const next = updater(prev)
      if (next === prev) return prev
      setUndoStack((hist) => [...hist.slice(-(MAX_HISTORY - 1)), prev])
      setRedoStack([])
      return next
    })
  }, [])

  const handleUndo = useCallback(() => {
    setUndoStack((hist) => {
      if (hist.length === 0) return hist
      const previous = hist[hist.length - 1]
      setRedoStack((r) => [...r, project])
      setProject(previous)
      return hist.slice(0, -1)
    })
  }, [project])

  const handleRedo = useCallback(() => {
    setRedoStack((r) => {
      if (r.length === 0) return r
      const next = r[r.length - 1]
      setUndoStack((hist) => [...hist, project])
      setProject(next)
      return r.slice(0, -1)
    })
  }, [project])

  // Synchronized RAF playback loop + Web Audio scheduler
  const playStartPerfRef = useRef(0)
  const playStartTimelineRef = useRef(0)
  const projectRef = useRef(project)
  useEffect(() => {
    projectRef.current = project
  }, [project])

  const stopPlayback = useCallback(() => {
    studioAudioEngine.stopAll()
    setIsPlaying(false)
  }, [])

  const startPlayback = useCallback(
    (fromTime?: number) => {
      const startT = fromTime ?? (currentTime >= totalDuration - 0.05 ? 0 : currentTime)
      playStartTimelineRef.current = startT
      playStartPerfRef.current = performance.now()
      studioAudioEngine.startPlayback(projectRef.current, startT)
      setIsPlaying(true)
    },
    [currentTime, totalDuration]
  )

  const handleTogglePlay = useCallback(() => {
    if (isPlaying) stopPlayback()
    else startPlayback()
  }, [isPlaying, startPlayback, stopPlayback])

  const handleSeek = useCallback(
    (nextTime: number) => {
      const clamped = Math.max(0, Math.min(totalDuration + 10, nextTime))
      setCurrentTime(clamped)
      if (isPlaying) {
        playStartTimelineRef.current = clamped
        playStartPerfRef.current = performance.now()
        studioAudioEngine.startPlayback(projectRef.current, clamped)
      }
    },
    [isPlaying, totalDuration]
  )

  useEffect(() => {
    if (!isPlaying) return
    let raf = 0
    const tick = () => {
      const elapsed = (performance.now() - playStartPerfRef.current) / 1000
      const nextT = playStartTimelineRef.current + elapsed
      if (nextT >= totalDuration) {
        if (loopPlayback) {
          playStartTimelineRef.current = 0
          playStartPerfRef.current = performance.now()
          setCurrentTime(0)
          studioAudioEngine.startPlayback(projectRef.current, 0)
        } else {
          setCurrentTime(totalDuration)
          stopPlayback()
          return
        }
      } else {
        setCurrentTime(nextT)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [isPlaying, totalDuration, loopPlayback, stopPlayback])

  // Media Importing (supports both Electron native dialogs & browser FileList)
  const addImportedAssets = useCallback(
    (newAssets: MediaAsset[]) => {
      if (newAssets.length === 0) return
      let autoAdjustedCount = 0
      commitProjectChange((prev) => {
        const addedClips: TimelineClip[] = []
        let cursor = currentTime
        const beatMarkers = [...prev.beatMarkers]

        for (const asset of newAssets) {
          const clip = createClipFromAsset(prev, asset, cursor)
          if (clip.audio.aiAutoAdjusted) autoAdjustedCount++
          addedClips.push(clip)
          cursor = clip.startTime + 0.2
          if (asset.aiProfile && asset.aiProfile.beats.length > 2 && beatMarkers.length === 0) {
            for (const b of asset.aiProfile.beats) {
              beatMarkers.push({
                time: Math.round((clip.startTime + b) * 1000) / 1000,
                strength: 1,
                sourceClipId: clip.id,
              })
            }
          }
        }
        if (addedClips[0]) setSelectedClipId(addedClips[0].id)
        return {
          ...prev,
          assets: [...prev.assets, ...newAssets],
          clips: [...prev.clips, ...addedClips],
          beatMarkers,
        }
      })

      if (autoAdjustedCount > 0) {
        showToast(
          `${newAssets.length}개 미디어 가져오기 완료 · AI가 ${autoAdjustedCount}개 음원의 라우드니스/EQ를 자동 보정했습니다.`,
          true
        )
      } else {
        showToast(`${newAssets.length}개 미디어 파일을 타임라인에 추가했습니다.`)
      }
    },
    [commitProjectChange, currentTime, showToast]
  )

  const handleImportFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files)
      const loaded: MediaAsset[] = []
      for (const file of list) {
        const url = URL.createObjectURL(file)
        const asset = await loadMediaAssetFromUrl({
          name: file.name,
          url,
          mimeType: file.type,
        })
        if (asset) loaded.push(asset)
      }
      addImportedAssets(loaded)
    },
    [addImportedAssets]
  )

  const handleTriggerNativeImport = useCallback(async () => {
    if (window.electronAPI?.isElectron) {
      const files = await window.electronAPI.openMediaDialog()
      if (!files || files.length === 0) return
      const loaded: MediaAsset[] = []
      for (const f of files) {
        const asset = await loadMediaAssetFromUrl({
          name: f.name,
          url: f.mediaUrl,
          localPath: f.filePath,
        })
        if (asset) loaded.push(asset)
      }
      addImportedAssets(loaded)
      return
    }
    fileInputRef.current?.click()
  }, [addImportedAssets])

  // Save / Open .vegafx project JSON
  const handleSaveProject = useCallback(async () => {
    const serialized = JSON.stringify(project, null, 2)
    const defaultName = `${project.name.replace(/[^\w가-힣-]+/g, '_') || 'project'}.vegafx`

    if (window.electronAPI?.isElectron) {
      const res = await window.electronAPI.saveProjectDialog(defaultName, serialized)
      if (!res.canceled && res.filePath) {
        showToast(`프로젝트 저장 완료: ${res.filePath}`)
      }
      return
    }

    if (isNativeMobile()) {
      const saved = await saveProjectOnMobile(defaultName, serialized)
      showToast(`안드로이드 저장 완료: Documents/VegaFX/${saved.fileName}`)
      return
    }

    const blob = new Blob([serialized], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = defaultName
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
    showToast(`프로젝트 파일 저장 완료: ${defaultName}`)
  }, [project, showToast])

  const loadProjectJson = useCallback(
    (raw: string) => {
      try {
        const parsed = JSON.parse(raw) as EditorProject
        if (!parsed.tracks || !parsed.clips) throw new Error('올바른 프로젝트 형식이 아닙니다.')
        stopPlayback()
        setProject(parsed)
        setUndoStack([])
        setRedoStack([])
        setSelectedClipId(parsed.clips[0]?.id || null)
        setCurrentTime(0)
        showToast(`프로젝트 불러오기 완료: ${parsed.name}`)
      } catch (err) {
        showToast(err instanceof Error ? err.message : '프로젝트를 열 수 없습니다.')
      }
    },
    [showToast, stopPlayback]
  )

  const handleOpenProject = useCallback(async () => {
    if (window.electronAPI?.isElectron) {
      const res = await window.electronAPI.openProjectDialog()
      if (!res.canceled && res.content) {
        loadProjectJson(res.content)
      }
      return
    }
    projectFileInputRef.current?.click()
  }, [loadProjectJson])

  // Clip actions
  const handleUpdateClip = useCallback(
    (clipId: string, updater: (clip: TimelineClip) => TimelineClip) => {
      commitProjectChange((prev) => ({
        ...prev,
        clips: prev.clips.map((c) => (c.id === clipId ? updater(c) : c)),
      }))
    },
    [commitProjectChange]
  )

  const handleUpdateClipTransformLive = useCallback(
    (
      clipId: string,
      patch: Partial<{ posX: number; posY: number; scaleX: number; scaleY: number; rotation: number }>
    ) => {
      setProject((prev) => ({
        ...prev,
        clips: prev.clips.map((c) => {
          if (c.id !== clipId) return c
          const localTime = Math.max(0, currentTime - c.startTime)
          const nextKfs = { ...c.keyframes }
          for (const [k, val] of Object.entries(patch) as Array<[AnimatableProperty, number | undefined]>) {
            if (typeof val === 'number' && c.keyframes[k] && c.keyframes[k]!.length > 0) {
              nextKfs[k] = upsertKeyframe(c.keyframes[k], localTime, val)
            }
          }
          return {
            ...c,
            transform: { ...c.transform, ...patch },
            keyframes: nextKfs,
          }
        }),
      }))
    },
    [currentTime]
  )

  const handleToggleKeyframe = useCallback(
    (clipId: string, prop: AnimatableProperty, currentValue: number) => {
      commitProjectChange((prev) => ({
        ...prev,
        clips: prev.clips.map((c) => {
          if (c.id !== clipId) return c
          const localTime = Math.max(0, Math.min(c.duration, currentTime - c.startTime))
          const existing = c.keyframes[prop] || []
          const hit = existing.find((k) => Math.abs(k.time - localTime) < 0.04)
          const nextList = hit
            ? existing.filter((k) => k.id !== hit.id)
            : upsertKeyframe(existing, localTime, currentValue, 'easeInOut')
          return {
            ...c,
            keyframes: {
              ...c.keyframes,
              [prop]: nextList,
            },
          }
        }),
      }))
    },
    [commitProjectChange, currentTime]
  )

  const handleSplitClip = useCallback(
    (clipId: string, time: number) => {
      commitProjectChange((prev) => {
        const res = splitClipAtTime(prev, clipId, time)
        if (res.rightClipId) {
          setSelectedClipId(res.rightClipId)
          showToast('클립을 분할했습니다.')
        }
        return res.project
      })
    },
    [commitProjectChange, showToast]
  )

  const handleSplitAtPlayhead = useCallback(() => {
    if (!selectedClipId) return
    handleSplitClip(selectedClipId, currentTime)
  }, [currentTime, handleSplitClip, selectedClipId])

  const handleDeleteClip = useCallback(
    (clipId: string, ripple = false) => {
      commitProjectChange((prev) => deleteClipFromProject(prev, clipId, ripple))
      setSelectedClipId((cur) => (cur === clipId ? null : cur))
      showToast(ripple ? '클립 리플 삭제 완료' : '클립 삭제 완료')
    },
    [commitProjectChange, showToast]
  )

  const handleRunAiMixAll = useCallback(() => {
    commitProjectChange((prev) => {
      const res = runAiAutoMixAll(prev)
      showToast(res.summary, true)
      return res.project
    })
  }, [commitProjectChange, showToast])

  const handleApplyAiToClip = useCallback(
    (clipId: string, mode: AiAudioMode) => {
      commitProjectChange((prev) => applyAiAudioToSingleClip(prev, clipId, mode))
      showToast('선택 클립에 음원 분석 기반 AI 음조절을 적용했습니다.', true)
    },
    [commitProjectChange, showToast]
  )

  const handleApplyBeatReactive = useCallback(
    (clipId: string, intensity: number) => {
      commitProjectChange((prev) => applyBeatReactiveAnimation(prev, clipId, intensity))
      setGraphProperty('scaleX')
      showToast('음악 비트에 맞춘 Scale + Glow 리듬 키프레임을 생성했습니다!', true)
    },
    [commitProjectChange, showToast]
  )

  const handleApplyEffectPreset = useCallback(
    (presetId: string) => {
      if (!selectedClipId) return
      const preset = EFFECT_PRESETS.find((p) => p.id === presetId)
      if (!preset) return
      commitProjectChange((prev) => ({
        ...prev,
        clips: prev.clips.map((c) => (c.id === selectedClipId ? preset.apply(c) : c)),
      }))
      showToast(`"${preset.name}" 이펙트 프리셋을 적용했습니다.`)
    },
    [commitProjectChange, selectedClipId, showToast]
  )

  const handleAddTrack = useCallback(
    (type: TrackType) => {
      commitProjectChange((prev) => {
        const count = prev.tracks.filter((t) => t.type === type).length + 1
        const label = type === 'video' ? `비디오 ${count}` : type === 'audio' ? `오디오 ${count}` : `자막/모션 ${count}`
        const newTrack: Track = {
          id: `track_${type}_${Date.now()}`,
          name: label,
          type,
          muted: false,
          videoHidden: false,
          solo: false,
          locked: false,
          volume: 1,
          height: 66,
          expandedKeyframes: false,
        }
        // Insert overlay/video near top, audio near bottom
        const tracks = type === 'audio' ? [...prev.tracks, newTrack] : [newTrack, ...prev.tracks]
        return { ...prev, tracks }
      })
    },
    [commitProjectChange]
  )

  // Global NLE Keyboard Shortcuts (Vegas + After Effects conventions)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) handleRedo()
        else handleUndo()
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault()
        handleRedo()
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void handleSaveProject()
        return
      }

      if (e.code === 'Space') {
        e.preventDefault()
        handleTogglePlay()
      } else if (e.key.toLowerCase() === 'v') {
        setToolMode('select')
      } else if (e.key.toLowerCase() === 'c') {
        setToolMode('razor')
      } else if (e.key.toLowerCase() === 's') {
        handleSplitAtPlayhead()
      } else if (e.key.toLowerCase() === 'n') {
        setSnapEnabled((s) => !s)
      } else if (e.key.toLowerCase() === 'g') {
        setShowGraphEditor((g) => !g)
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedClipId) {
          e.preventDefault()
          handleDeleteClip(selectedClipId, e.shiftKey)
        }
      } else if (e.key === ',') {
        handleSeek(currentTime - 1 / project.fps)
      } else if (e.key === '.') {
        handleSeek(currentTime + 1 / project.fps)
      } else if (e.key === 'Home') {
        handleSeek(0)
      } else if (e.key === 'End') {
        handleSeek(totalDuration)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    currentTime,
    handleDeleteClip,
    handleRedo,
    handleSaveProject,
    handleSeek,
    handleSplitAtPlayhead,
    handleTogglePlay,
    handleUndo,
    project.fps,
    selectedClipId,
    totalDuration,
  ])

  // Splitter Drag Handlers
  const startVerticalSplitter = (side: 'left' | 'right', startX: number) => {
    const startVal = side === 'left' ? leftWidth : rightWidth
    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startX
      if (side === 'left') setLeftWidth(Math.max(230, Math.min(440, startVal + dx)))
      else setRightWidth(Math.max(240, Math.min(460, startVal - dx)))
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const startHorizontalSplitter = (startY: number) => {
    const startPct = upperHeightPct
    const wsH = workspaceRef.current?.clientHeight || 700
    const onMove = (ev: MouseEvent) => {
      const dyPct = ((ev.clientY - startY) / wsH) * 100
      setUpperHeightPct(Math.max(32, Math.min(72, startPct + dyPct)))
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const sharedOverlays = (
    <>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="video/*,audio/*,image/*"
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files) void handleImportFiles(e.target.files)
          e.target.value = ''
        }}
      />
      <input
        ref={projectFileInputRef}
        type="file"
        accept=".vegafx,.json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) {
            void file.text().then(loadProjectJson)
          }
          e.target.value = ''
        }}
      />

      {showExportModal && (
        <ExportModal
          project={project}
          onClose={() => setShowExportModal(false)}
          onExportComplete={(msg) => showToast(msg, true)}
        />
      )}

      {showVocalShifter && (
        <VocalShifterModal
          project={project}
          initialSourceClipId={selectedClipId}
          onClose={() => setShowVocalShifter(false)}
          onApplyResult={({ asset, audioClip, syncedVideoClips, notesCount }) => {
            commitProjectChange((prev) => ({
              ...prev,
              assets: [...prev.assets, asset],
              clips: [...prev.clips, audioClip, ...syncedVideoClips],
            }))
            setSelectedClipId(audioClip.id)
            showToast(
              `AI 음조절 합성 완료: "${asset.name}" (${notesCount}개 멜로디 음정 싱크${
                syncedVideoClips.length > 0 ? ` + 영상 ${syncedVideoClips.length}컷 생성` : ''
              })`,
              true
            )
          }}
        />
      )}

      {showAutoClone && (
        <AutoCloneModal
          project={project}
          onClose={() => setShowAutoClone(false)}
          onApplyAutoProject={(nextProject, summary) => {
            stopPlayback()
            commitProjectChange(() => nextProject)
            setSelectedClipId(nextProject.clips[0]?.id || null)
            setCurrentTime(0)
            showToast(summary, true)
          }}
        />
      )}

      {toast && (
        <div
          className={`studio-toast ${toast.isAi ? 'ai' : ''} ${isMobileLayout ? 'mobile-toast' : ''}`}
          role="status"
          aria-live="polite"
        >
          {toast.isAi && <Sparkles size={14} color="#e2a336" style={{ flexShrink: 0 }} />}
          <span>{toast.message}</span>
        </div>
      )}
    </>
  )

  const handleOpenAiResultInTimeline = async (videoUrl: string, filename: string) => {
    stopPlayback()
    try {
      const res = await fetch(videoUrl)
      const blob = await res.blob()
      const objectUrl = URL.createObjectURL(blob)
      const asset = await loadMediaAssetFromUrl({
        name: filename,
        url: objectUrl,
        mimeType: 'video/mp4',
      })
      if (asset) {
        const fresh = createEmptyProject()
        const clip = createClipFromAsset(fresh, asset, 0)
        setProject({
          ...fresh,
          name: `${filename.replace(/\.[^/.]+$/, '')} (AI 합성)`,
          assets: [asset],
          clips: [clip],
        })
        setSelectedClipId(clip.id)
        setCurrentTime(0)
        showToast(`AI 완성 영상 "${filename}"을(를) 타임라인에 불러왔습니다.`, true)
      }
    } catch {
      showToast('완성 영상을 타임라인으로 가져오는 중 오류가 발생했습니다.')
    }
    setStudioView('pro_editor')
  }

  if (studioView === 'ai_simple') {
    return (
      <SimpleAiStudio
        onSwitchToProEditor={() => setStudioView('pro_editor')}
        onOpenResultInTimeline={(url, name) => void handleOpenAiResultInTimeline(url, name)}
      />
    )
  }

  if (isMobileLayout) {
    return (
      <>
        <MobileStudioShell
          project={project}
          currentTime={currentTime}
          totalDuration={totalDuration}
          isPlaying={isPlaying}
          loopPlayback={loopPlayback}
          selectedClip={selectedClip}
          selectedClipId={selectedClipId}
          toolMode={toolMode}
          snapEnabled={snapEnabled}
          graphProperty={graphProperty}
          canUndo={undoStack.length > 0}
          canRedo={redoStack.length > 0}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onSwitchToDesktop={() => setLayoutOverride('desktop')}
          onImportMedia={() => void handleTriggerNativeImport()}
          onImportFiles={(files) => void handleImportFiles(files)}
          onAddAssetToTimeline={(asset) => {
            commitProjectChange((prev) => {
              const clip = createClipFromAsset(prev, asset, currentTime)
              setSelectedClipId(clip.id)
              return { ...prev, clips: [...prev.clips, clip] }
            })
            showToast(`"${asset.name}"을(를) 타임라인에 추가했습니다.`)
          }}
          onAddText={() => {
            commitProjectChange((prev) => {
              const clip = createTextClip(prev, currentTime)
              setSelectedClipId(clip.id)
              return { ...prev, clips: [...prev.clips, clip] }
            })
            showToast('애니메이션 자막 레이어를 추가했습니다.')
          }}
          onAddShape={() => {
            commitProjectChange((prev) => {
              const clip = createShapeClip(prev, currentTime, 'ring')
              setSelectedClipId(clip.id)
              return { ...prev, clips: [...prev.clips, clip] }
            })
            showToast('도형 모션 레이어를 추가했습니다.')
          }}
          onLoadDemo={() => {
            stopPlayback()
            const demo = buildDemoProject()
            setProject(demo)
            setUndoStack([])
            setRedoStack([])
            setSelectedClipId('clip_demo_title')
            setCurrentTime(2.4)
            showToast('데모 멀티트랙 프로젝트를 불러왔습니다.', true)
          }}
          onSaveProject={() => void handleSaveProject()}
          onRunAiMixAll={handleRunAiMixAll}
          onOpenVocalShifter={() => {
            stopPlayback()
            setShowVocalShifter(true)
          }}
          onOpenAutoClone={() => {
            stopPlayback()
            setStudioView('ai_simple')
          }}
          onOpenExport={() => {
            stopPlayback()
            setShowExportModal(true)
          }}
          onTogglePlay={handleTogglePlay}
          onSeek={handleSeek}
          onStepFrame={(delta) => handleSeek(currentTime + delta / project.fps)}
          onToggleLoop={() => setLoopPlayback((v) => !v)}
          onSelectClip={setSelectedClipId}
          onUpdateClipTransformLive={handleUpdateClipTransformLive}
          onUpdateClip={handleUpdateClip}
          onToggleKeyframe={handleToggleKeyframe}
          onChangeToolMode={setToolMode}
          onToggleSnap={() => setSnapEnabled((s) => !s)}
          onChangeGraphProperty={setGraphProperty}
          onMoveOrTrimClip={(clipId, patch) => {
            setProject((prev) => ({
              ...prev,
              clips: prev.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)),
            }))
          }}
          onSplitClip={handleSplitClip}
          onSplitAtPlayhead={handleSplitAtPlayhead}
          onDeleteClip={handleDeleteClip}
          onAddTrack={handleAddTrack}
          onUpdateTrack={(trackId, patch) => {
            setProject((prev) => ({
              ...prev,
              tracks: prev.tracks.map((t) => (t.id === trackId ? { ...t, ...patch } : t)),
            }))
          }}
          onDropAssetOnTrack={(assetId, trackId, startTime) => {
            const asset = project.assets.find((a) => a.id === assetId)
            if (!asset) return
            commitProjectChange((prev) => {
              const clip = createClipFromAsset(prev, asset, startTime, trackId)
              setSelectedClipId(clip.id)
              return { ...prev, clips: [...prev.clips, clip] }
            })
          }}
          onUpdateKeyframes={(clipId, prop, next) => {
            commitProjectChange((prev) => ({
              ...prev,
              clips: prev.clips.map((c) =>
                c.id === clipId ? { ...c, keyframes: { ...c.keyframes, [prop]: next } } : c
              ),
            }))
          }}
          onApplyEffectPreset={handleApplyEffectPreset}
          onToggleAutoAdjustOnImport={(enabled) =>
            setProject((p) => ({ ...p, aiAutoAdjustOnImport: enabled }))
          }
          onChangeTargetLufs={(lufs) => setProject((p) => ({ ...p, aiTargetLufs: lufs }))}
          onChangeDuckingDepth={(depthDb) =>
            setProject((p) => ({ ...p, aiDuckingDepthDb: depthDb }))
          }
          onApplyAiToClip={handleApplyAiToClip}
          onApplyBeatReactive={handleApplyBeatReactive}
        />
        {sharedOverlays}
      </>
    )
  }

  return (
    <div className="studio-shell">
      <TopBar
        projectName={project.name}
        onRenameProject={(name) => setProject((p) => ({ ...p, name }))}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onNewProject={() => {
          stopPlayback()
          setProject(createEmptyProject())
          setUndoStack([])
          setRedoStack([])
          setSelectedClipId(null)
          setCurrentTime(0)
          showToast('새 프로젝트를 시작했습니다.')
        }}
        onOpenProject={() => void handleOpenProject()}
        onSaveProject={() => void handleSaveProject()}
        onImportMedia={() => void handleTriggerNativeImport()}
        onAddText={() => {
          commitProjectChange((prev) => {
            const clip = createTextClip(prev, currentTime)
            setSelectedClipId(clip.id)
            return { ...prev, clips: [...prev.clips, clip] }
          })
          showToast('애니메이션 자막 레이어를 추가했습니다.')
        }}
        onAddShape={() => {
          commitProjectChange((prev) => {
            const clip = createShapeClip(prev, currentTime, 'ring')
            setSelectedClipId(clip.id)
            return { ...prev, clips: [...prev.clips, clip] }
          })
          showToast('도형 모션 레이어를 추가했습니다.')
        }}
        onLoadDemo={() => {
          stopPlayback()
          const demo = buildDemoProject()
          setProject(demo)
          setUndoStack([])
          setRedoStack([])
          setSelectedClipId('clip_demo_title')
          setCurrentTime(2.4)
          showToast('데모 멀티트랙 프로젝트(크로마키 · 키프레임 · 120BPM 음원 · 나레이션)를 불러왔습니다.', true)
        }}
        onRunAiMixAll={handleRunAiMixAll}
        onOpenVocalShifter={() => {
          stopPlayback()
          setShowVocalShifter(true)
        }}
        onOpenAutoClone={() => {
          stopPlayback()
          setStudioView('ai_simple')
        }}
        onOpenExport={() => {
          stopPlayback()
          setShowExportModal(true)
        }}
        onSwitchToMobile={() => setLayoutOverride('mobile')}
        isElectron={isElectron}
      />

      <main className="studio-workspace" ref={workspaceRef}>
        {/* Upper 3-column Studio Dock */}
        <div className="studio-upper" style={{ height: `${upperHeightPct}%` }}>
          <div style={{ width: leftWidth, minWidth: 0, overflow: 'hidden', display: 'flex', flexShrink: 0 }}>
            <MediaEffectsPanel
              activeTab={leftTab}
              onChangeTab={setLeftTab}
              project={project}
              selectedClip={selectedClip}
              onImportFiles={(files) => void handleImportFiles(files)}
              onTriggerNativeImport={() => void handleTriggerNativeImport()}
              onAddAssetToTimeline={(asset) => {
                commitProjectChange((prev) => {
                  const clip = createClipFromAsset(prev, asset, currentTime)
                  setSelectedClipId(clip.id)
                  return { ...prev, clips: [...prev.clips, clip] }
                })
                showToast(`"${asset.name}"을(를) 타임라인에 추가했습니다.`)
              }}
              onApplyEffectPreset={handleApplyEffectPreset}
              onToggleAutoAdjustOnImport={(enabled) =>
                setProject((p) => ({ ...p, aiAutoAdjustOnImport: enabled }))
              }
              onChangeTargetLufs={(lufs) => setProject((p) => ({ ...p, aiTargetLufs: lufs }))}
              onChangeDuckingDepth={(depthDb) =>
                setProject((p) => ({ ...p, aiDuckingDepthDb: depthDb }))
              }
              onRunAiMixAll={handleRunAiMixAll}
              onOpenVocalShifter={() => {
                stopPlayback()
                setShowVocalShifter(true)
              }}
              onOpenAutoClone={() => {
                stopPlayback()
                setStudioView('ai_simple')
              }}
              onApplyAiToClip={handleApplyAiToClip}
              onApplyBeatReactive={handleApplyBeatReactive}
            />
          </div>

          <div
            className="splitter-v"
            onMouseDown={(e) => startVerticalSplitter('left', e.clientX)}
            title="좌측 패널 너비 조절"
          />

          <PreviewMonitor
            project={project}
            currentTime={currentTime}
            totalDuration={totalDuration}
            isPlaying={isPlaying}
            loopPlayback={loopPlayback}
            selectedClipId={selectedClipId}
            onTogglePlay={handleTogglePlay}
            onSeek={handleSeek}
            onStepFrame={(delta) => handleSeek(currentTime + delta / project.fps)}
            onToggleLoop={() => setLoopPlayback((v) => !v)}
            onSelectClip={setSelectedClipId}
            onUpdateClipTransformLive={handleUpdateClipTransformLive}
          />

          <div
            className="splitter-v"
            onMouseDown={(e) => startVerticalSplitter('right', e.clientX)}
            title="우측 인스펙터 너비 조절"
          />

          <div style={{ width: rightWidth, minWidth: 0, overflow: 'hidden', display: 'flex', flexShrink: 0 }}>
            <InspectorPanel
              clip={selectedClip}
              currentTime={currentTime}
              onUpdateClip={handleUpdateClip}
              onToggleKeyframe={handleToggleKeyframe}
              onOpenGraphEditor={(prop) => {
                if (prop) setGraphProperty(prop)
                setShowGraphEditor(true)
              }}
              onApplyAiToClip={handleApplyAiToClip}
            />
          </div>
        </div>

        <div
          className="splitter-h"
          onMouseDown={(e) => startHorizontalSplitter(e.clientY)}
          title="타임라인 높이 조절"
        />

        {/* Bottom Multi-Track Timeline & Keyframe Graph Editor */}
        <TimelinePanel
          project={project}
          currentTime={currentTime}
          totalDuration={totalDuration}
          selectedClipId={selectedClipId}
          toolMode={toolMode}
          snapEnabled={snapEnabled}
          showGraphEditor={showGraphEditor}
          graphProperty={graphProperty}
          onChangeToolMode={setToolMode}
          onToggleSnap={() => setSnapEnabled((s) => !s)}
          onToggleGraphEditor={() => setShowGraphEditor((g) => !g)}
          onChangeGraphProperty={setGraphProperty}
          onSeek={handleSeek}
          onSelectClip={setSelectedClipId}
          onMoveOrTrimClip={(clipId, patch) => {
            setProject((prev) => ({
              ...prev,
              clips: prev.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)),
            }))
          }}
          onSplitClip={handleSplitClip}
          onSplitAtPlayhead={handleSplitAtPlayhead}
          onDeleteClip={handleDeleteClip}
          onAddTrack={handleAddTrack}
          onUpdateTrack={(trackId, patch) => {
            setProject((prev) => ({
              ...prev,
              tracks: prev.tracks.map((t) => (t.id === trackId ? { ...t, ...patch } : t)),
            }))
          }}
          onDropAssetOnTrack={(assetId, trackId, startTime) => {
            const asset = project.assets.find((a) => a.id === assetId)
            if (!asset) return
            commitProjectChange((prev) => {
              const clip = createClipFromAsset(prev, asset, startTime, trackId)
              setSelectedClipId(clip.id)
              return { ...prev, clips: [...prev.clips, clip] }
            })
          }}
          onUpdateKeyframes={(clipId, prop, next) => {
            commitProjectChange((prev) => ({
              ...prev,
              clips: prev.clips.map((c) =>
                c.id === clipId ? { ...c, keyframes: { ...c.keyframes, [prop]: next } } : c
              ),
            }))
          }}
        />
      </main>

      {sharedOverlays}
    </div>
  )
}

export default App
