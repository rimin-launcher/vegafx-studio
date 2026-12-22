import type {
  AiAudioMode,
  AnimatableProperty,
  BeatMarker,
  EditorProject,
  Keyframe,
  MediaAsset,
  ShapeKind,
  TimelineClip,
  Track,
  TrackType,
} from '../types/editor'
import {
  createDefaultAudioSettings,
  createDefaultEffects,
  createDefaultShapeProps,
  createDefaultTextProps,
  createDefaultTransform,
} from '../types/editor'
import {
  computeAiAudioAdjustment,
  generateBeatReactiveKeyframes,
  generateSmartDuckingKeyframes,
} from '../engine/aiAudioEngine'
import { evaluateProperty } from '../engine/keyframeEngine'

export interface EffectPreset {
  id: string
  name: string
  category: 'color' | 'keying' | 'stylize' | 'transition'
  description: string
  apply: (clip: TimelineClip) => TimelineClip
}

export const EFFECT_PRESETS: EffectPreset[] = [
  {
    id: 'chroma_green',
    name: '크로마키 (그린스크린)',
    category: 'keying',
    description: '녹색 배경 자동 제거 + 스필 억제',
    apply: (clip) => ({
      ...clip,
      effects: {
        ...clip.effects,
        chromaKey: {
          enabled: true,
          color: '#00d25b',
          similarity: 0.34,
          smoothness: 0.14,
          spillSuppression: 0.7,
        },
      },
    }),
  },
  {
    id: 'chroma_blue',
    name: '크로마키 (블루스크린)',
    category: 'keying',
    description: '파란색 스튜디오 배경 제거',
    apply: (clip) => ({
      ...clip,
      effects: {
        ...clip.effects,
        chromaKey: {
          enabled: true,
          color: '#0d47ff',
          similarity: 0.35,
          smoothness: 0.14,
          spillSuppression: 0.65,
        },
      },
    }),
  },
  {
    id: 'cinematic_teal',
    name: '시네마틱 딥 콘트라스트',
    category: 'color',
    description: '영화 같은 대비, 절제된 채도, 비네팅',
    apply: (clip) => ({
      ...clip,
      effects: {
        ...clip.effects,
        brightness: -4,
        contrast: 22,
        saturation: -12,
        hue: -8,
        vignette: 42,
      },
    }),
  },
  {
    id: 'warm_sunset',
    name: '골든아워 웜 톤',
    category: 'color',
    description: '따뜻한 황금빛 색감과 부드러운 글로우',
    apply: (clip) => ({
      ...clip,
      effects: {
        ...clip.effects,
        brightness: 6,
        contrast: 10,
        saturation: 18,
        sepia: 22,
        glow: 18,
      },
    }),
  },
  {
    id: 'film_noir',
    name: '필름 느와르 (고대비 흑백)',
    category: 'color',
    description: '강렬한 흑백 톤과 진한 비네팅',
    apply: (clip) => ({
      ...clip,
      effects: {
        ...clip.effects,
        grayscale: 100,
        contrast: 34,
        brightness: -6,
        vignette: 55,
      },
    }),
  },
  {
    id: 'dream_glow',
    name: '드림 글로우 & 블룸',
    category: 'stylize',
    description: '하이라이트 확산과 부드러운 포커스',
    apply: (clip) => ({
      ...clip,
      effects: {
        ...clip.effects,
        glow: 58,
        brightness: 8,
        blur: 1.5,
      },
    }),
  },
  {
    id: 'gaussian_bg',
    name: '배경 아웃포커스 블러',
    category: 'stylize',
    description: '자막/인물 강조용 배경 흐림 효과',
    apply: (clip) => ({
      ...clip,
      effects: {
        ...clip.effects,
        blur: 12,
        brightness: -14,
      },
    }),
  },
  {
    id: 'trans_dissolve',
    name: '크로스 디졸브 인/아웃',
    category: 'transition',
    description: '자연스러운 0.7초 페이드 전환',
    apply: (clip) => ({
      ...clip,
      transitionIn: 'crossDissolve',
      transitionInDuration: 0.7,
      transitionOut: 'crossDissolve',
      transitionOutDuration: 0.7,
    }),
  },
  {
    id: 'trans_zoom',
    name: '줌 인 + 슬라이드 아웃',
    category: 'transition',
    description: '역동적인 모션 전환 효과',
    apply: (clip) => ({
      ...clip,
      transitionIn: 'zoomIn',
      transitionInDuration: 0.55,
      transitionOut: 'slideLeft',
      transitionOutDuration: 0.55,
    }),
  },
  {
    id: 'reset_fx',
    name: '이펙트 전체 초기화',
    category: 'stylize',
    description: '색보정·필터·크로마키 기본값 복원',
    apply: (clip) => ({
      ...clip,
      effects: createDefaultEffects(),
      blendMode: 'source-over',
    }),
  },
]

/**
 * Splits a clip cleanly at `timelineTime` (Sony Vegas 'S' / Razor tool),
 * preserving trim offsets and splitting keyframes accurately across left & right clips.
 */
export function splitClipAtTime(
  project: EditorProject,
  clipId: string,
  timelineTime: number
): { project: EditorProject; rightClipId: string | null } {
  const target = project.clips.find((c) => c.id === clipId)
  if (!target) return { project, rightClipId: null }

  const localSplit = timelineTime - target.startTime
  if (localSplit <= 0.1 || localSplit >= target.duration - 0.1) {
    return { project, rightClipId: null }
  }

  const leftDuration = Math.round(localSplit * 1000) / 1000
  const rightDuration = Math.round((target.duration - leftDuration) * 1000) / 1000
  const rate = target.audio.playbackRate || 1

  const leftKfs: Partial<Record<AnimatableProperty, Keyframe[]>> = {}
  const rightKfs: Partial<Record<AnimatableProperty, Keyframe[]>> = {}

  for (const [propKey, kfList] of Object.entries(target.keyframes) as Array<
    [AnimatableProperty, Keyframe[] | undefined]
  >) {
    if (!kfList || kfList.length === 0) continue
    const valAtSplit = evaluateProperty(target, propKey, leftDuration)

    const leftPart = kfList.filter((k) => k.time < leftDuration - 0.01)
    leftPart.push({
      id: `kf_spl_l_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      time: leftDuration,
      value: valAtSplit,
      easing: 'linear',
    })
    leftKfs[propKey] = leftPart

    const rightPart: Keyframe[] = [
      {
        id: `kf_spl_r_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        time: 0,
        value: valAtSplit,
        easing: 'easeInOut',
      },
      ...kfList
        .filter((k) => k.time > leftDuration + 0.01)
        .map((k) => ({
          ...k,
          id: `kf_spl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          time: Math.round((k.time - leftDuration) * 1000) / 1000,
        })),
    ]
    rightKfs[propKey] = rightPart
  }

  const rightClipId = `clip_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
  const leftClip: TimelineClip = {
    ...target,
    duration: leftDuration,
    transitionOut: 'none',
    transitionOutDuration: 0,
    audio: { ...target.audio, fadeOut: Math.min(target.audio.fadeOut, 0.05) },
    keyframes: leftKfs,
  }

  const rightClip: TimelineClip = {
    ...target,
    id: rightClipId,
    name: `${target.name} (2)`,
    startTime: Math.round((target.startTime + leftDuration) * 1000) / 1000,
    duration: rightDuration,
    trimStart: Math.round((target.trimStart + leftDuration * rate) * 1000) / 1000,
    transitionIn: 'none',
    transitionInDuration: 0,
    audio: { ...target.audio, fadeIn: Math.min(target.audio.fadeIn, 0.05) },
    keyframes: rightKfs,
  }

  return {
    project: {
      ...project,
      clips: project.clips.flatMap((c) => (c.id === clipId ? [leftClip, rightClip] : [c])),
    },
    rightClipId,
  }
}

/**
 * Deletes a clip and optionally shifts subsequent clips on the same track left (Ripple Delete).
 */
export function deleteClipFromProject(
  project: EditorProject,
  clipId: string,
  ripple = false
): EditorProject {
  const target = project.clips.find((c) => c.id === clipId)
  if (!target) return project

  const remaining = project.clips.filter((c) => c.id !== clipId)
  if (!ripple) {
    return { ...project, clips: remaining }
  }

  return {
    ...project,
    clips: remaining.map((c) => {
      if (c.trackId === target.trackId && c.startTime >= target.startTime + target.duration - 0.01) {
        return {
          ...c,
          startTime: Math.max(0, Math.round((c.startTime - target.duration) * 1000) / 1000),
        }
      }
      return c
    }),
  }
}

export function createClipFromAsset(
  project: EditorProject,
  asset: MediaAsset,
  startTime: number,
  explicitTrackId?: string
): TimelineClip {
  const preferredTrackType: TrackType = asset.type === 'audio' ? 'audio' : 'video'
  const track =
    (explicitTrackId && project.tracks.find((t) => t.id === explicitTrackId)) ||
    project.tracks.find((t) => t.type === preferredTrackType && !t.locked) ||
    project.tracks[0]

  const baseAudio = createDefaultAudioSettings()
  let audio = baseAudio

  // Automatic AI audio adjustment on import when enabled and asset has analyzed audio!
  if (project.aiAutoAdjustOnImport && asset.hasAudio && asset.aiProfile) {
    const isBgm =
      asset.type === 'audio' &&
      asset.aiProfile.category !== 'dialogue' &&
      project.clips.some((c) => c.aiProfile?.category === 'dialogue' || c.kind === 'video')
    const adj = computeAiAudioAdjustment(
      asset.aiProfile,
      'auto',
      project.aiTargetLufs,
      isBgm
    )
    audio = {
      ...baseAudio,
      ...adj.audio,
      eq: adj.eq,
      aiAutoAdjusted: true,
      aiNotes: adj.notes,
    }
  }

  return {
    id: `clip_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    trackId: track.id,
    assetId: asset.id,
    kind: asset.type,
    name: asset.name,
    startTime: Math.max(0, Math.round(startTime * 1000) / 1000),
    duration: Math.max(0.5, Math.round(asset.duration * 1000) / 1000),
    trimStart: 0,
    sourceDuration: Math.max(0.5, asset.duration),
    transform: createDefaultTransform(project.width, project.height),
    effects: createDefaultEffects(),
    blendMode: 'source-over',
    transitionIn: 'none',
    transitionInDuration: 0,
    transitionOut: 'none',
    transitionOutDuration: 0,
    audio,
    keyframes: {},
    aiProfile: asset.aiProfile,
  }
}

export function createTextClip(project: EditorProject, startTime: number, text?: string): TimelineClip {
  const track =
    project.tracks.find((t) => t.type === 'overlay' && !t.locked) ||
    project.tracks.find((t) => t.type === 'video' && !t.locked) ||
    project.tracks[0]

  return {
    id: `clip_txt_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    trackId: track.id,
    kind: 'text',
    name: text ? text.slice(0, 18) : '새 애니메이션 자막',
    startTime: Math.max(0, Math.round(startTime * 1000) / 1000),
    duration: 4.5,
    trimStart: 0,
    sourceDuration: 120,
    transform: createDefaultTransform(project.width, project.height),
    effects: createDefaultEffects(),
    blendMode: 'source-over',
    transitionIn: 'none',
    transitionInDuration: 0,
    transitionOut: 'crossDissolve',
    transitionOutDuration: 0.4,
    audio: createDefaultAudioSettings(),
    keyframes: {},
    textProps: createDefaultTextProps(text || '새로운 자막 타이틀'),
  }
}

export function createShapeClip(
  project: EditorProject,
  startTime: number,
  kind: ShapeKind = 'rectangle'
): TimelineClip {
  const track =
    project.tracks.find((t) => t.type === 'overlay' && !t.locked) ||
    project.tracks.find((t) => t.type === 'video' && !t.locked) ||
    project.tracks[0]

  return {
    id: `clip_shp_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    trackId: track.id,
    kind: 'shape',
    name: `도형 레이어 (${kind})`,
    startTime: Math.max(0, Math.round(startTime * 1000) / 1000),
    duration: 5.0,
    trimStart: 0,
    sourceDuration: 120,
    transform: createDefaultTransform(project.width, project.height),
    effects: createDefaultEffects(),
    blendMode: 'source-over',
    transitionIn: 'zoomIn',
    transitionInDuration: 0.4,
    transitionOut: 'crossDissolve',
    transitionOutDuration: 0.4,
    audio: createDefaultAudioSettings(),
    keyframes: {},
    shapeProps: createDefaultShapeProps(kind),
  }
}

export function applyAiAudioToSingleClip(
  project: EditorProject,
  clipId: string,
  mode: AiAudioMode
): EditorProject {
  return {
    ...project,
    clips: project.clips.map((clip) => {
      if (clip.id !== clipId || !clip.aiProfile) return clip
      const adj = computeAiAudioAdjustment(clip.aiProfile, mode, project.aiTargetLufs, false)
      return {
        ...clip,
        audio: {
          ...clip.audio,
          ...adj.audio,
          eq: adj.eq,
          aiMode: mode,
          aiAutoAdjusted: true,
          aiNotes: adj.notes,
        },
      }
    }),
  }
}

/**
 * Runs full timeline AI Audio Mastering:
 * 1. Normalizes loudness & applies spectral-adaptive 3-band EQ + compressor to all audio-bearing clips.
 * 2. Distinguishes dialogue/vocal clips from background music tracks.
 * 3. Automatically writes smooth volume Auto-Ducking keyframes onto BGM clips whenever speech occurs.
 * 4. Populates timeline beat markers from the dominant music track.
 */
export function runAiAutoMixAll(project: EditorProject): {
  project: EditorProject
  summary: string
  adjustedCount: number
  duckedCount: number
  beatsFound: number
} {
  const audioBearing = project.clips.filter((c) => c.aiProfile && !c.audio.muted)
  if (audioBearing.length === 0) {
    return {
      project,
      summary: '분석 가능한 오디오 클립이 타임라인에 없습니다. 영상이나 음악을 추가해 주세요.',
      adjustedCount: 0,
      duckedCount: 0,
      beatsFound: 0,
    }
  }

  // Classify foreground dialogue clips vs. background music clips
  const dialogueClips = audioBearing.filter(
    (c) => c.aiProfile!.category === 'dialogue' || (c.kind === 'video' && c.aiProfile!.speechRatio >= 0.48)
  )
  const bgmClips = audioBearing.filter((c) => !dialogueClips.some((d) => d.id === c.id))

  let adjustedCount = 0
  let updatedClips = project.clips.map((clip) => {
    if (!clip.aiProfile || clip.audio.muted) return clip
    const isBgm = dialogueClips.length > 0 && bgmClips.some((b) => b.id === clip.id)
    const preferredMode: AiAudioMode =
      clip.audio.aiMode && clip.audio.aiMode !== 'auto'
        ? clip.audio.aiMode
        : isBgm
          ? 'calm_vlog_bgm'
          : 'auto'

    const adj = computeAiAudioAdjustment(
      clip.aiProfile,
      preferredMode,
      project.aiTargetLufs,
      isBgm
    )
    adjustedCount++
    return {
      ...clip,
      audio: {
        ...clip.audio,
        ...adj.audio,
        eq: adj.eq,
        aiAutoAdjusted: true,
        aiNotes: adj.notes,
      },
    }
  })

  // Step 2: Generate Smart Auto-Ducking keyframes on BGM clips underneath dialogue clips
  let duckedCount = 0
  if (dialogueClips.length > 0 && bgmClips.length > 0) {
    const updatedDialogue = updatedClips.filter((c) => dialogueClips.some((d) => d.id === c.id))
    updatedClips = updatedClips.map((clip) => {
      if (!bgmClips.some((b) => b.id === clip.id)) return clip
      const duckKfs = generateSmartDuckingKeyframes(
        clip,
        updatedDialogue,
        project.aiDuckingDepthDb
      )
      if (duckKfs.length === 0) return clip
      duckedCount++
      return {
        ...clip,
        keyframes: {
          ...clip.keyframes,
          volume: duckKfs,
        },
        audio: {
          ...clip.audio,
          aiNotes: [
            ...clip.audio.aiNotes,
            `AI 오토 덕킹 적용: 보컬/대사 구간에서 자동으로 ${project.aiDuckingDepthDb} dB 감쇠 (${duckKfs.length}개 키프레임 생성)`,
          ],
        },
      }
    })
  }

  // Step 3: Extract timeline beat markers from the best rhythmic music track
  const beatSource =
    bgmClips.find((c) => (c.aiProfile?.beats.length || 0) > 2) ||
    audioBearing.find((c) => (c.aiProfile?.beats.length || 0) > 2)

  const beatMarkers: BeatMarker[] = []
  if (beatSource?.aiProfile) {
    for (const b of beatSource.aiProfile.beats) {
      const timelineT = beatSource.startTime + (b - beatSource.trimStart)
      if (timelineT >= beatSource.startTime && timelineT <= beatSource.startTime + beatSource.duration) {
        beatMarkers.push({
          time: Math.round(timelineT * 1000) / 1000,
          strength: 1,
          sourceClipId: beatSource.id,
        })
      }
    }
  }

  // Expand audio track keyframe lane if ducking was generated so user immediately sees the ducking curve
  const updatedTracks: Track[] = project.tracks.map((t) => {
    const hasDuckedClip =
      duckedCount > 0 &&
      updatedClips.some((c) => c.trackId === t.id && (c.keyframes.volume?.length || 0) > 0)
    return hasDuckedClip ? { ...t, expandedKeyframes: true } : t
  })

  return {
    project: {
      ...project,
      tracks: updatedTracks,
      clips: updatedClips,
      beatMarkers,
    },
    summary: `AI 자동 믹싱 완료: ${adjustedCount}개 음원 EQ·라우드니스(${project.aiTargetLufs} LUFS) 최적화${
      duckedCount > 0 ? `, ${duckedCount}개 BGM 오토 덕킹 적용` : ''
    }${beatMarkers.length > 0 ? `, ${beatMarkers.length}개 비트 마커 추출` : ''}.`,
    adjustedCount,
    duckedCount,
    beatsFound: beatMarkers.length,
  }
}

export function applyBeatReactiveAnimation(
  project: EditorProject,
  clipId: string,
  intensity = 0.09
): EditorProject {
  const beatTimes = project.beatMarkers.map((b) => b.time)
  if (beatTimes.length === 0) return project

  return {
    ...project,
    clips: project.clips.map((clip) => {
      if (clip.id !== clipId || clip.kind === 'audio') return clip
      const reactive = generateBeatReactiveKeyframes(clip, beatTimes, intensity)
      return {
        ...clip,
        keyframes: {
          ...clip.keyframes,
          scaleX: reactive.scaleX,
          scaleY: reactive.scaleY,
          glow: reactive.glow,
        },
      }
    }),
  }
}
