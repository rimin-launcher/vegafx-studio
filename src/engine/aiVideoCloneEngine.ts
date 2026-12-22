import type {
  BeatMarker,
  EditorProject,
  MediaAsset,
  TimelineClip,
  Track,
  TransitionType,
  VisualEffects,
} from '../types/editor'
import {
  createDefaultAudioSettings,
  createDefaultEffects,
  createDefaultTextProps,
  createDefaultTransform,
} from '../types/editor'
import { computeAiAudioAdjustment, generateBeatReactiveKeyframes } from './aiAudioEngine'
import { mixToMono, studioAudioEngine } from './audioEngine'
import {
  DEFAULT_VOCAL_SHIFTER_PARAMS,
  extractPitchContour,
  midiToNoteName,
  segmentContourToNotes,
  synthesizeVocalShifterSamples,
  type MelodyNote,
} from './vocalShifterEngine'
import { encodeAudioBufferToWav } from './audioEngine'
import { analyzeAudioSamples, extractWaveform } from './aiAudioEngine'

export type AutoCloneMode = 'style_remake' | 'otomad_remix' | 'pip_overlay'

export interface FrameVisualSample {
  time: number
  /** Mean perceived brightness [0..1] */
  luminance: number
  /** Contrast (luminance std dev) [0..0.5] */
  contrast: number
  /** Mean HSV saturation [0..1] */
  saturation: number
  /** Average RGB [0..255] */
  meanR: number
  meanG: number
  meanB: number
  /** Center brightness minus corner brightness [0..1] */
  vignetteRatio: number
  /** Normalized pixel difference vs previous frame [0..1] */
  frameDiff: number
  /** Histogram difference vs previous frame [0..1] */
  histDiff: number
  /** 16-bin grayscale histogram for cut detection */
  hist: Float32Array
}

export interface DetectedScene {
  index: number
  start: number
  end: number
  duration: number
  avgMotion: number
  luminance: number
  contrast: number
  saturation: number
  dominantHex: string
  recommendedTransition: TransitionType
  hasFlashHit: boolean
  matchedEffects: VisualEffects
}

export interface ReferenceVideoAnalysis {
  assetId: string
  name: string
  duration: number
  width: number
  height: number
  scenes: DetectedScene[]
  overallStyleLabelKo: string
  avgCutDuration: number
  avgMotion: number
  dominantPalette: string[]
  matchedColorGrade: VisualEffects
  bpm: number
  beats: number[]
  melodyNotes: MelodyNote[]
  hasAudio: boolean
  summaryKo: string
}

export interface AutoCloneOptions {
  mode: AutoCloneMode
  cloneColorGrade: boolean
  cloneMotionAndTransitions: boolean
  cloneMelodyVocalTune: boolean
  keepReferenceBgm: boolean
  addAutoCaptions: boolean
  captionTitle: string
  /** Optional audio volume for kept reference BGM [0..1] */
  bgmVolume: number
}

export const DEFAULT_AUTO_CLONE_OPTIONS: AutoCloneOptions = {
  mode: 'style_remake',
  cloneColorGrade: true,
  cloneMotionAndTransitions: true,
  cloneMelodyVocalTune: true,
  keepReferenceBgm: true,
  addAutoCaptions: true,
  captionTitle: 'AI REMAKE STUDIO',
  bgmVolume: 0.65,
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)))
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
  )
}

/**
 * Extracts perceptual luminance, contrast, saturation, warm/cool hue, vignette ratio,
 * and 16-bin luminance histogram from raw RGBA ImageData pixels.
 */
export function analyzeRgbaFrame(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  time: number,
  prevRgba?: Uint8ClampedArray,
  prevHist?: Float32Array
): FrameVisualSample {
  const pixelCount = Math.max(1, width * height)
  const hist = new Float32Array(16)
  let lumSum = 0
  let lumSqSum = 0
  let satSum = 0
  let rSum = 0
  let gSum = 0
  let bSum = 0

  let centerLum = 0
  let centerCount = 0
  let edgeLum = 0
  let edgeCount = 0
  let diffSum = 0

  const cx = width * 0.5
  const cy = height * 0.5
  const maxRad = Math.hypot(cx, cy) || 1

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4
      const r = rgba[idx]
      const g = rgba[idx + 1]
      const b = rgba[idx + 2]

      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255
      lumSum += lum
      lumSqSum += lum * lum
      rSum += r
      gSum += g
      bSum += b

      const maxC = Math.max(r, g, b)
      const minC = Math.min(r, g, b)
      satSum += maxC > 0 ? (maxC - minC) / maxC : 0

      const bin = Math.min(15, Math.floor(lum * 16))
      hist[bin] += 1 / pixelCount

      const distNorm = Math.hypot(x - cx, y - cy) / maxRad
      if (distNorm < 0.45) {
        centerLum += lum
        centerCount++
      } else if (distNorm > 0.78) {
        edgeLum += lum
        edgeCount++
      }

      if (prevRgba) {
        const dr = Math.abs(r - prevRgba[idx])
        const dg = Math.abs(g - prevRgba[idx + 1])
        const db = Math.abs(b - prevRgba[idx + 2])
        diffSum += (dr + dg + db) / (3 * 255)
      }
    }
  }

  const luminance = lumSum / pixelCount
  const variance = Math.max(0, lumSqSum / pixelCount - luminance * luminance)
  const contrast = Math.sqrt(variance)
  const saturation = satSum / pixelCount
  const meanR = rSum / pixelCount
  const meanG = gSum / pixelCount
  const meanB = bSum / pixelCount
  const cAvg = centerCount > 0 ? centerLum / centerCount : luminance
  const eAvg = edgeCount > 0 ? edgeLum / edgeCount : luminance
  const vignetteRatio = Math.max(0, Math.min(1, cAvg - eAvg))

  // 1D Earth Mover's Distance (cumulative histogram L1) avoids false cuts on 1-bin brightness drift
  let histDiff = 0
  if (prevHist) {
    let cdfCur = 0
    let cdfPrev = 0
    for (let i = 0; i < 15; i++) {
      cdfCur += hist[i]
      cdfPrev += prevHist[i]
      histDiff += Math.abs(cdfCur - cdfPrev)
    }
    histDiff = Math.min(1, histDiff / 15)
  }

  return {
    time: Math.round(time * 1000) / 1000,
    luminance,
    contrast,
    saturation,
    meanR,
    meanG,
    meanB,
    vignetteRatio,
    frameDiff: prevRgba ? Math.min(1, diffSum / pixelCount) : 0,
    histDiff,
    hist,
  }
}

/**
 * Converts measured visual stats from a reference video scene into VegaFX color-grading settings
 * so source clips adopt the same brightness, contrast, saturation, color tint, and vignette!
 */
export function buildMatchedColorEffects(sample: {
  luminance: number
  contrast: number
  saturation: number
  meanR: number
  meanG: number
  meanB: number
  vignetteRatio: number
}): VisualEffects {
  const base = createDefaultEffects()

  // Map reference luminance (~0.45 neutral) to brightness (-35..+35)
  const brightness = Math.max(-35, Math.min(35, Math.round((sample.luminance - 0.46) * 95)))
  // Map contrast (~0.22 neutral) to contrast (-25..+45)
  const contrast = Math.max(-25, Math.min(45, Math.round((sample.contrast - 0.21) * 165)))
  // Map saturation (~0.35 neutral) to saturation (-65..+45)
  const saturation = Math.max(-65, Math.min(45, Math.round((sample.saturation - 0.34) * 120)))

  // Warm vs cool color cast approximation into subtle hue/sepia shift
  const warmth = (sample.meanR - sample.meanB) / 255
  const sepia = warmth > 0.14 ? Math.min(35, Math.round((warmth - 0.12) * 110)) : 0
  const hue = warmth < -0.1 ? Math.max(-22, Math.round(warmth * 65)) : 0
  const grayscale = sample.saturation < 0.08 ? 92 : 0
  const vignette = Math.max(0, Math.min(68, Math.round(sample.vignetteRatio * 185)))
  const glow = sample.luminance > 0.62 && sample.contrast > 0.24 ? 22 : 0

  return {
    ...base,
    brightness,
    contrast,
    saturation,
    hue,
    sepia,
    grayscale,
    vignette,
    glow,
  }
}

/**
 * Pure vision/audio analyzer that turns sampled frames + beats + melody notes into structured
 * scene cuts, color palettes, motion scores, and an overall editing style diagnosis.
 */
export function buildReferenceAnalysisFromSamples(params: {
  assetId: string
  name: string
  duration: number
  width: number
  height: number
  frames: FrameVisualSample[]
  bpm?: number
  beats?: number[]
  melodyNotes?: MelodyNote[]
  hasAudio?: boolean
}): ReferenceVideoAnalysis {
  const {
    assetId,
    name,
    duration,
    width,
    height,
    frames,
    bpm = 120,
    beats = [],
    melodyNotes = [],
    hasAudio = false,
  } = params

  const safeDur = Math.max(1, duration)

  // Detect scene cuts where combined pixel + histogram jump exceeds adaptive threshold
  const cutTimes: number[] = [0]
  if (frames.length >= 3) {
    const scores = frames.map((f) => f.frameDiff * 0.65 + f.histDiff * 0.35)
    const meanScore = scores.reduce((a, b) => a + b, 0) / scores.length
    const cutThreshold = Math.max(0.22, meanScore * 1.95)
    const minSceneGap = 0.65

    for (let i = 1; i < frames.length; i++) {
      const score = scores[i]
      const prevCut = cutTimes[cutTimes.length - 1]
      if (score >= cutThreshold && frames[i].time - prevCut >= minSceneGap && safeDur - frames[i].time >= 0.45) {
        cutTimes.push(frames[i].time)
      }
    }
  }

  // If no sharp scene cuts found (continuous single-take video), create rhythmic cuts from beats or 2.5s cadence
  if (cutTimes.length === 1 && safeDur > 2.6) {
    if (beats.length >= 4) {
      // Every 4 beats (1 musical bar)
      for (let i = 4; i < beats.length; i += 4) {
        if (beats[i] - cutTimes[cutTimes.length - 1] >= 1.2 && safeDur - beats[i] >= 0.6) {
          cutTimes.push(Math.round(beats[i] * 1000) / 1000)
        }
      }
    } else {
      const step = Math.max(1.8, Math.min(3.0, safeDur / 5))
      for (let t = step; t < safeDur - 0.6; t += step) {
        cutTimes.push(Math.round(t * 100) / 100)
      }
    }
  }
  cutTimes.push(Math.round(safeDur * 1000) / 1000)

  const scenes: DetectedScene[] = []
  const paletteSet: string[] = []

  for (let i = 0; i < cutTimes.length - 1; i++) {
    const start = cutTimes[i]
    const end = cutTimes[i + 1]
    const segFrames = frames.filter((f) => f.time >= start && f.time < end)
    const useFrames = segFrames.length > 0 ? segFrames : frames.slice(0, 1)

    // When reference has no video frames (audio-only / demo music reference), derive
    // varied cinematic section moods synced to musical phrase energy
    const phraseMoods: Array<[number, number, number, number, number, number]> = [
      [26, 46, 74, 0.34, 0.28, 0.38],   // Deep studio navy
      [34, 92, 118, 0.48, 0.25, 0.52],  // Cool cyan keylight
      [148, 86, 42, 0.54, 0.30, 0.56],  // Warm tungsten amber
      [36, 94, 86, 0.45, 0.24, 0.46],   // Cinematic teal
      [96, 48, 62, 0.39, 0.29, 0.44],   // Dramatic crimson shadow
    ]
    const mood = phraseMoods[i % phraseMoods.length]
    let lum = mood[3]
    let con = mood[4]
    let sat = mood[5]
    let r = mood[0]
    let g = mood[1]
    let b = mood[2]
    let vig = 0.16 + (i % 3) * 0.05
    let motion = 0.12 + (i % 2) * 0.08
    let hasFlash = i > 0 && i % 4 === 0

    if (useFrames.length > 0) {
      const inv = 1 / useFrames.length
      lum = useFrames.reduce((s, f) => s + f.luminance, 0) * inv
      con = useFrames.reduce((s, f) => s + f.contrast, 0) * inv
      sat = useFrames.reduce((s, f) => s + f.saturation, 0) * inv
      r = useFrames.reduce((s, f) => s + f.meanR, 0) * inv
      g = useFrames.reduce((s, f) => s + f.meanG, 0) * inv
      b = useFrames.reduce((s, f) => s + f.meanB, 0) * inv
      vig = useFrames.reduce((s, f) => s + f.vignetteRatio, 0) * inv
      motion = useFrames.reduce((s, f) => s + f.frameDiff, 0) * inv
      hasFlash = useFrames.some((f) => f.luminance > 0.78)
    }

    const dominantHex = rgbToHex(r, g, b)
    if (paletteSet.length < 5 && !paletteSet.includes(dominantHex)) {
      paletteSet.push(dominantHex)
    }

    const dur = Math.max(0.25, Math.round((end - start) * 1000) / 1000)
    const recommendedTransition: TransitionType =
      i === 0
        ? 'crossDissolve'
        : dur < 1.3 || motion > 0.18
          ? 'zoomIn'
          : lum < 0.22
            ? 'dipToBlack'
            : i % 2 === 0
              ? 'crossDissolve'
              : 'slideLeft'

    scenes.push({
      index: i,
      start,
      end,
      duration: dur,
      avgMotion: Math.round(motion * 1000) / 1000,
      luminance: Math.round(lum * 100) / 100,
      contrast: Math.round(con * 100) / 100,
      saturation: Math.round(sat * 100) / 100,
      dominantHex,
      recommendedTransition,
      hasFlashHit: hasFlash,
      matchedEffects: buildMatchedColorEffects({
        luminance: lum,
        contrast: con,
        saturation: sat,
        meanR: r,
        meanG: g,
        meanB: b,
        vignetteRatio: vig,
      }),
    })
  }

  const avgCutDuration =
    scenes.length > 0
      ? Math.round((scenes.reduce((s, sc) => s + sc.duration, 0) / scenes.length) * 100) / 100
      : safeDur
  const avgMotion =
    scenes.length > 0
      ? Math.round((scenes.reduce((s, sc) => s + sc.avgMotion, 0) / scenes.length) * 1000) / 1000
      : 0.1

  const overallSample =
    frames.length > 0
      ? {
          luminance: frames.reduce((s, f) => s + f.luminance, 0) / frames.length,
          contrast: frames.reduce((s, f) => s + f.contrast, 0) / frames.length,
          saturation: frames.reduce((s, f) => s + f.saturation, 0) / frames.length,
          meanR: frames.reduce((s, f) => s + f.meanR, 0) / frames.length,
          meanG: frames.reduce((s, f) => s + f.meanG, 0) / frames.length,
          meanB: frames.reduce((s, f) => s + f.meanB, 0) / frames.length,
          vignetteRatio: frames.reduce((s, f) => s + f.vignetteRatio, 0) / frames.length,
        }
      : {
          luminance: 0.42,
          contrast: 0.24,
          saturation: 0.35,
          meanR: 42,
          meanG: 64,
          meanB: 88,
          vignetteRatio: 0.18,
        }

  const matchedColorGrade = buildMatchedColorEffects(overallSample)

  let overallStyleLabelKo = '밸런스 컷 편집 스타일'
  if (avgCutDuration <= 1.35 || avgMotion >= 0.18) {
    overallStyleLabelKo = '빠른 비트 · 다이나믹/음MAD 편집'
  } else if (overallSample.contrast >= 0.26 && overallSample.luminance <= 0.45) {
    overallStyleLabelKo = '시네마틱 고대비 무드 편집'
  } else if (overallSample.saturation <= 0.12) {
    overallStyleLabelKo = '모노크롬 / 필름 느와르 스타일'
  } else if (avgCutDuration >= 2.8) {
    overallStyleLabelKo = '감성 브이로그 · 부드러운 디졸브 편집'
  }

  return {
    assetId,
    name,
    duration: safeDur,
    width,
    height,
    scenes,
    overallStyleLabelKo,
    avgCutDuration,
    avgMotion,
    dominantPalette: paletteSet.length > 0 ? paletteSet : ['#182636', '#2e95ea', '#e2a336'],
    matchedColorGrade,
    bpm,
    beats,
    melodyNotes,
    hasAudio,
    summaryKo: `${overallStyleLabelKo} 감지 · 총 ${scenes.length}개 장면(평균 ${avgCutDuration.toFixed(1)}초/컷), ${bpm} BPM (${beats.length}비트${
      melodyNotes.length > 0 ? `, 멜로디 ${melodyNotes.length}음` : ''
    }).`,
  }
}

/**
 * Browser-side video frame sampler: steps through an uploaded Reference Video on a fast 64×36
 * offscreen canvas to extract real scene cuts, motion, and color grading + audio beats/melody.
 */
export async function analyzeReferenceVideoAsset(
  asset: MediaAsset,
  onProgress?: (pct: number, message: string) => void
): Promise<ReferenceVideoAnalysis> {
  onProgress?.(8, '원본 영상 메타데이터 및 오디오 분석 준비 중...')

  const maxAnalyzeSec = Math.min(24, Math.max(2, asset.duration || 12))
  const frames: FrameVisualSample[] = []

  // Extract visual frames when asset is a playable video URL
  if (asset.type === 'video' && asset.url) {
    await new Promise<void>((resolve) => {
      const video = document.createElement('video')
      video.src = asset.url
      video.crossOrigin = 'anonymous'
      video.muted = true
      video.playsInline = true
      video.preload = 'auto'

      const finish = () => {
        video.src = ''
        resolve()
      }

      video.onerror = () => finish()
      video.onloadeddata = async () => {
        const w = 64
        const h = 36
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) {
          finish()
          return
        }

        const totalDur = Math.min(maxAnalyzeSec, Number.isFinite(video.duration) && video.duration > 0 ? video.duration : maxAnalyzeSec)
        const sampleCount = Math.min(48, Math.max(12, Math.floor(totalDur * 3.5)))
        let prevRgba: Uint8ClampedArray | undefined
        let prevHist: Float32Array | undefined

        for (let i = 0; i < sampleCount; i++) {
          const t = (i / Math.max(1, sampleCount - 1)) * Math.max(0.1, totalDur - 0.05)
          await new Promise<void>((seekDone) => {
            const onSeeked = () => {
              video.removeEventListener('seeked', onSeeked)
              seekDone()
            }
            video.addEventListener('seeked', onSeeked, { once: true })
            video.currentTime = t
            setTimeout(() => {
              video.removeEventListener('seeked', onSeeked)
              seekDone()
            }, 220)
          })

          try {
            ctx.drawImage(video, 0, 0, w, h)
            const imgData = ctx.getImageData(0, 0, w, h)
            const sample = analyzeRgbaFrame(imgData.data, w, h, t, prevRgba, prevHist)
            frames.push(sample)
            prevRgba = new Uint8ClampedArray(imgData.data)
            prevHist = sample.hist
          } catch {
            // Skip tainted frame if any
          }

          onProgress?.(
            Math.round(12 + ((i + 1) / sampleCount) * 62),
            `장면 전환 · 색감 · 모션 분석 중 (${i + 1}/${sampleCount})`
          )
        }
        finish()
      }
      setTimeout(() => finish(), 9000)
    })
  } else {
    // Fallback for procedural/audio-only reference demo asset
    onProgress?.(45, '레퍼런스 비트 · 씬 템플릿 구성 중...')
  }

  // Analyze reference audio for beats + YIN melody notes!
  onProgress?.(80, '원본 음원 비트 및 멜로디 음정(F0) 추출 중...')
  let bpm = asset.aiProfile?.bpm || 120
  let beats = asset.aiProfile?.beats || []
  let melodyNotes: MelodyNote[] = []
  let hasAudio = asset.hasAudio

  const refBuf = studioAudioEngine.getBuffer(asset.id)
  if (refBuf) {
    hasAudio = true
    const mono = mixToMono(refBuf)
    if (!asset.aiProfile) {
      const profile = analyzeAudioSamples(mono, refBuf.sampleRate)
      bpm = profile.bpm
      beats = profile.beats
    }
    const contour = extractPitchContour(mono, refBuf.sampleRate, {
      hopSec: 0.035,
      isolateMelody: true,
      maxSec: maxAnalyzeSec,
    })
    melodyNotes = segmentContourToNotes(contour, 0.09)
  }

  onProgress?.(100, 'AI 원본 영상 분석 완료!')

  return buildReferenceAnalysisFromSamples({
    assetId: asset.id,
    name: asset.name,
    duration: maxAnalyzeSec,
    width: asset.width || 1920,
    height: asset.height || 1080,
    frames,
    bpm,
    beats,
    melodyNotes,
    hasAudio,
  })
}

/**
 * Automatically synthesizes a complete multi-track VegaFX EditorProject timeline that mirrors
 * the Reference Video's scene cuts, color grading, motion/transitions, beat markers, and melody
 * using the user's source media clips!
 */
export function buildAutoClonedTimeline(params: {
  project: EditorProject
  referenceAnalysis: ReferenceVideoAnalysis
  referenceAsset: MediaAsset
  sourceAssets: MediaAsset[]
  options: AutoCloneOptions
}): {
  project: EditorProject
  generatedClipsCount: number
  vocalSynthesized: boolean
  summaryKo: string
} {
  const { project, referenceAnalysis, referenceAsset, sourceAssets, options } = params
  const visualSources = sourceAssets.filter((a) => a.type === 'video' || a.type === 'image')
  const audioSources = sourceAssets.filter((a) => a.hasAudio && studioAudioEngine.getBuffer(a.id))

  // Ensure standard tracks exist
  const overlayTrack: Track =
    project.tracks.find((t) => t.type === 'overlay') || {
      id: 'track_overlay_1',
      name: '자막 / 모션 그래픽',
      type: 'overlay',
      muted: false,
      videoHidden: false,
      solo: false,
      locked: false,
      volume: 1,
      height: 54,
      expandedKeyframes: true,
    }

  const videoTopTrack: Track =
    project.tracks.filter((t) => t.type === 'video')[0] || {
      id: 'track_video_2',
      name: '비디오 2 (합성 레이어)',
      type: 'video',
      muted: false,
      videoHidden: false,
      solo: false,
      locked: false,
      volume: 1,
      height: 54,
      expandedKeyframes: false,
    }

  const videoMainTrack: Track =
    project.tracks.filter((t) => t.type === 'video')[1] ||
    project.tracks.find((t) => t.type === 'video') || {
      id: 'track_video_1',
      name: '비디오 1 (메인 리메이크)',
      type: 'video',
      muted: false,
      videoHidden: false,
      solo: false,
      locked: false,
      volume: 1,
      height: 54,
      expandedKeyframes: false,
    }

  const audioVoiceTrack: Track =
    project.tracks.filter((t) => t.type === 'audio')[0] || {
      id: 'track_audio_1',
      name: '오디오 1 (AI 합성 보컬/소스)',
      type: 'audio',
      muted: false,
      videoHidden: false,
      solo: false,
      locked: false,
      volume: 1,
      height: 58,
      expandedKeyframes: false,
    }

  const audioBgmTrack: Track =
    project.tracks.filter((t) => t.type === 'audio')[1] ||
    project.tracks.find((t) => t.type === 'audio') || {
      id: 'track_audio_2',
      name: '오디오 2 (원본 BGM)',
      type: 'audio',
      muted: false,
      videoHidden: false,
      solo: false,
      locked: false,
      volume: 1,
      height: 62,
      expandedKeyframes: false,
    }

  const nextAssets: MediaAsset[] = [...project.assets]
  const ensureAsset = (a: MediaAsset) => {
    if (!nextAssets.some((x) => x.id === a.id)) nextAssets.push(a)
  }
  ensureAsset(referenceAsset)
  sourceAssets.forEach(ensureAsset)

  const newClips: TimelineClip[] = []
  const beatMarkers: BeatMarker[] = referenceAnalysis.beats.map((t) => ({
    time: t,
    strength: 1,
  }))

  // 1. Visual Track Generation based on selected AutoCloneMode
  if (options.mode === 'pip_overlay') {
    // Base = Original Reference Video; Overlay = Color-matched Source Clips in PiP / Split motion!
    const refClip: TimelineClip = {
      id: `clip_clone_ref_${Date.now()}`,
      trackId: videoMainTrack.id,
      assetId: referenceAsset.id,
      kind: referenceAsset.type === 'image' ? 'image' : 'video',
      name: `[원본] ${referenceAsset.name}`,
      startTime: 0,
      duration: referenceAnalysis.duration,
      trimStart: 0,
      sourceDuration: referenceAsset.duration,
      transform: createDefaultTransform(project.width, project.height),
      effects: createDefaultEffects(),
      blendMode: 'source-over',
      transitionIn: 'none',
      transitionInDuration: 0,
      transitionOut: 'dipToBlack',
      transitionOutDuration: 0.5,
      audio: { ...createDefaultAudioSettings(), muted: true },
      keyframes: {},
    }
    newClips.push(refClip)

    if (visualSources.length > 0) {
      referenceAnalysis.scenes.forEach((scene, idx) => {
        const src = visualSources[idx % visualSources.length]
        const trimOffset =
          src.type === 'video' && src.duration > scene.duration
            ? ((idx * 1.3) % Math.max(0.5, src.duration - scene.duration))
            : 0

        const clip: TimelineClip = {
          id: `clip_clone_pip_${Date.now()}_${idx}`,
          trackId: videoTopTrack.id,
          assetId: src.id,
          kind: src.type === 'image' ? 'image' : 'video',
          name: `[합성 PiP #${idx + 1}] ${src.name}`,
          startTime: scene.start,
          duration: scene.duration,
          trimStart: Math.round(trimOffset * 100) / 100,
          sourceDuration: src.duration,
          transform: {
            ...createDefaultTransform(project.width, project.height),
            posX: project.width * 0.72,
            posY: project.height * 0.68,
            scaleX: 0.42,
            scaleY: 0.42,
          },
          effects: options.cloneColorGrade ? { ...scene.matchedEffects } : createDefaultEffects(),
          blendMode: 'source-over',
          transitionIn: options.cloneMotionAndTransitions ? scene.recommendedTransition : 'none',
          transitionInDuration: 0.35,
          transitionOut: 'crossDissolve',
          transitionOutDuration: 0.25,
          audio: { ...createDefaultAudioSettings(), muted: true },
          keyframes: {},
        }
        newClips.push(clip)
      })
    }
  } else if (options.mode === 'otomad_remix') {
    // OtoMAD / YTPMV Rhythm-Synced Video Cuts matched to Melody Notes or Beats!
    const rhythmSlots =
      referenceAnalysis.melodyNotes.length >= 4
        ? referenceAnalysis.melodyNotes.slice(0, 36).map((n) => ({
            start: n.start,
            duration: Math.max(0.14, n.duration),
            label: midiToNoteName(n.midi),
            pitchNorm: Math.max(-1, Math.min(1, (n.midi - 62) / 12)),
          }))
        : referenceAnalysis.scenes.map((sc, idx) => ({
            start: sc.start,
            duration: sc.duration,
            label: `CUT ${idx + 1}`,
            pitchNorm: (idx % 3 - 1) * 0.4,
          }))

    const pool = visualSources.length > 0 ? visualSources : [referenceAsset]
    rhythmSlots.forEach((slot, idx) => {
      const src = pool[idx % pool.length]
      const trimOff =
        src.type === 'video' && src.duration > slot.duration + 0.2
          ? ((idx * 0.45) % Math.max(0.2, src.duration - slot.duration))
          : 0

      const baseScale = 1.05 + slot.pitchNorm * 0.06
      const flipDir = idx % 2 === 0 ? 1 : -1
      const clip: TimelineClip = {
        id: `clip_clone_mad_${Date.now()}_${idx}`,
        trackId: videoMainTrack.id,
        assetId: src.id,
        kind: src.type === 'image' ? 'image' : 'video',
        name: `[음MAD ${slot.label}] ${src.name}`,
        startTime: Math.round(slot.start * 1000) / 1000,
        duration: Math.round(slot.duration * 1000) / 1000,
        trimStart: Math.round(trimOff * 100) / 100,
        sourceDuration: src.duration,
        transform: {
          ...createDefaultTransform(project.width, project.height),
          scaleX: flipDir * baseScale,
          scaleY: baseScale,
          rotation: options.cloneMotionAndTransitions ? flipDir * 2.2 : 0,
        },
        effects: options.cloneColorGrade
          ? {
              ...referenceAnalysis.matchedColorGrade,
              hue: Math.round(referenceAnalysis.matchedColorGrade.hue + slot.pitchNorm * 28),
              glow: Math.max(referenceAnalysis.matchedColorGrade.glow, 18),
            }
          : createDefaultEffects(),
        blendMode: 'source-over',
        transitionIn: 'none',
        transitionInDuration: 0,
        transitionOut: 'none',
        transitionOutDuration: 0,
        audio: { ...createDefaultAudioSettings(), muted: true },
        keyframes: options.cloneMotionAndTransitions
          ? {
              scaleX: [
                { id: `ck_sx1_${idx}`, time: 0, value: flipDir * (baseScale + 0.1), easing: 'easeOut' },
                { id: `ck_sx2_${idx}`, time: Math.min(0.18, slot.duration), value: flipDir * baseScale, easing: 'linear' },
              ],
              scaleY: [
                { id: `ck_sy1_${idx}`, time: 0, value: baseScale + 0.1, easing: 'easeOut' },
                { id: `ck_sy2_${idx}`, time: Math.min(0.18, slot.duration), value: baseScale, easing: 'linear' },
              ],
            }
          : {},
      }
      newClips.push(clip)
    })
  } else {
    // Mode: Style & Cut Auto-Remake — clones every scene cut, color look, transition & motion curve!
    const pool = visualSources.length > 0 ? visualSources : [referenceAsset]
    referenceAnalysis.scenes.forEach((scene, idx) => {
      const src = pool[idx % pool.length]
      const trimOff =
        src.type === 'video' && src.duration > scene.duration + 0.3
          ? ((idx * 1.7) % Math.max(0.3, src.duration - scene.duration))
          : 0

      // Synthesize smooth After Effects camera zoom/motion matching the reference scene's motion energy
      const zoomBoost = options.cloneMotionAndTransitions ? 1 + Math.min(0.16, 0.05 + scene.avgMotion * 0.45) : 1
      const clip: TimelineClip = {
        id: `clip_clone_sc_${Date.now()}_${idx}`,
        trackId: videoMainTrack.id,
        assetId: src.id,
        kind: src.type === 'image' ? 'image' : 'video',
        name: `[씬 ${idx + 1}] ${src.name}`,
        startTime: scene.start,
        duration: scene.duration,
        trimStart: Math.round(trimOff * 100) / 100,
        sourceDuration: src.duration,
        transform: createDefaultTransform(project.width, project.height),
        effects: options.cloneColorGrade ? { ...scene.matchedEffects } : createDefaultEffects(),
        blendMode: 'source-over',
        transitionIn: options.cloneMotionAndTransitions && idx > 0 ? scene.recommendedTransition : 'none',
        transitionInDuration: idx > 0 ? Math.min(0.45, scene.duration * 0.3) : 0,
        transitionOut:
          options.cloneMotionAndTransitions && idx === referenceAnalysis.scenes.length - 1
            ? 'dipToBlack'
            : 'none',
        transitionOutDuration: idx === referenceAnalysis.scenes.length - 1 ? 0.6 : 0,
        audio: { ...createDefaultAudioSettings(), muted: true },
        keyframes: options.cloneMotionAndTransitions
          ? {
              scaleX: [
                { id: `rk_sx1_${idx}`, time: 0, value: idx % 2 === 0 ? 1.0 : zoomBoost, easing: 'easeInOut' },
                { id: `rk_sx2_${idx}`, time: scene.duration, value: idx % 2 === 0 ? zoomBoost : 1.0, easing: 'easeInOut' },
              ],
              scaleY: [
                { id: `rk_sy1_${idx}`, time: 0, value: idx % 2 === 0 ? 1.0 : zoomBoost, easing: 'easeInOut' },
                { id: `rk_sy2_${idx}`, time: scene.duration, value: idx % 2 === 0 ? zoomBoost : 1.0, easing: 'easeInOut' },
              ],
              ...(scene.hasFlashHit
                ? {
                    brightness: [
                      { id: `rk_br1_${idx}`, time: 0, value: 42, easing: 'easeOut' },
                      { id: `rk_br2_${idx}`, time: Math.min(0.3, scene.duration), value: scene.matchedEffects.brightness, easing: 'linear' },
                    ],
                  }
                : {}),
            }
          : {},
      }

      // Add subtle beat-reactive glow on high-energy scenes
      if (options.cloneMotionAndTransitions && referenceAnalysis.beats.length > 0 && idx === 0) {
        const reactive = generateBeatReactiveKeyframes(clip, referenceAnalysis.beats, 0.04)
        clip.keyframes.glow = reactive.glow
      }

      newClips.push(clip)
    })
  }

  // 2. Auto-Caption / Opening Title matching reference accent palette & pacing
  if (options.addAutoCaptions && options.captionTitle.trim()) {
    const titleDur = Math.min(4.2, referenceAnalysis.duration * 0.45)
    const titleClip: TimelineClip = {
      id: `clip_clone_title_${Date.now()}`,
      trackId: overlayTrack.id,
      kind: 'text',
      name: `AI 타이틀 · ${options.captionTitle.slice(0, 14)}`,
      startTime: 0,
      duration: Math.max(1.5, titleDur),
      trimStart: 0,
      sourceDuration: 30,
      transform: {
        ...createDefaultTransform(project.width, project.height),
        posY: project.height * 0.78,
      },
      effects: {
        ...createDefaultEffects(),
        glow: 18,
      },
      blendMode: 'source-over',
      transitionIn: 'none',
      transitionInDuration: 0,
      transitionOut: 'crossDissolve',
      transitionOutDuration: 0.45,
      audio: createDefaultAudioSettings(),
      keyframes: {},
      textProps: {
        ...createDefaultTextProps(options.captionTitle),
        fontSize: 68,
        backgroundColor: referenceAnalysis.dominantPalette[0] || '#10141c',
        backgroundOpacity: 0.52,
        animation: options.mode === 'otomad_remix' ? 'beatPulse' : 'fadeUp',
      },
    }
    newClips.push(titleClip)
  }

  // 3. Audio Track Synthesis: Reference BGM + Optional TD-PSOLA AI VocalShifter Singing Track!
  let vocalSynthesized = false
  const refAudioBuf = studioAudioEngine.getBuffer(referenceAsset.id)

  if (options.keepReferenceBgm && refAudioBuf) {
    const bgmClip: TimelineClip = {
      id: `clip_clone_bgm_${Date.now()}`,
      trackId: audioBgmTrack.id,
      assetId: referenceAsset.id,
      kind: 'audio',
      name: `[원본 사운드] ${referenceAsset.name}`,
      startTime: 0,
      duration: Math.min(referenceAnalysis.duration, refAudioBuf.duration),
      trimStart: 0,
      sourceDuration: refAudioBuf.duration,
      transform: createDefaultTransform(project.width, project.height),
      effects: createDefaultEffects(),
      blendMode: 'source-over',
      transitionIn: 'none',
      transitionInDuration: 0,
      transitionOut: 'none',
      transitionOutDuration: 0,
      audio: {
        ...createDefaultAudioSettings(),
        volume: options.bgmVolume,
        fadeIn: 0.25,
        fadeOut: 0.6,
        aiAutoAdjusted: true,
        aiNotes: [`원본 영상 오디오 동기화 (${referenceAnalysis.bpm} BPM)`],
      },
      keyframes: {},
      aiProfile: referenceAsset.aiProfile,
    }
    newClips.push(bgmClip)
  }

  // If user enabled AI Melody Vocal Tune AND we have both a source audio clip & reference audio
  const primaryAudioSource = audioSources[0]
  if (options.cloneMelodyVocalTune && primaryAudioSource && refAudioBuf) {
    const srcBuf = studioAudioEngine.getBuffer(primaryAudioSource.id)
    if (srcBuf) {
      const sr = srcBuf.sampleRate
      const srcMono = mixToMono(srcBuf)
      const refMono = mixToMono(refAudioBuf)
      const srcContour = extractPitchContour(srcMono, sr, {
        hopSec: 0.035,
        isolateMelody: false,
        maxSec: Math.min(18, srcBuf.duration),
      })
      const refContour = extractPitchContour(refMono, refAudioBuf.sampleRate, {
        hopSec: 0.035,
        isolateMelody: true,
        maxSec: referenceAnalysis.duration,
      })

      const { samples } = synthesizeVocalShifterSamples({
        sourceSamples: srcMono,
        sampleRate: sr,
        sourceContour: srcContour,
        targetContour: refContour,
        settings: {
          ...DEFAULT_VOCAL_SHIFTER_PARAMS,
          mode: options.mode === 'otomad_remix' ? 'otomad_sampler' : 'pitch_transfer',
          autoOctaveFit: true,
          maxDurationSec: referenceAnalysis.duration,
        },
      })

      const ctx = studioAudioEngine.ensureContext()
      const outBuf = ctx.createBuffer(2, samples.length, sr)
      outBuf.getChannelData(0).set(samples)
      outBuf.getChannelData(1).set(samples)

      const tunedAssetId = `asset_clone_vocal_${Date.now()}`
      studioAudioEngine.registerBuffer(tunedAssetId, outBuf)
      const wavBlob = new Blob([encodeAudioBufferToWav(outBuf)], { type: 'audio/wav' })
      const url = URL.createObjectURL(wavBlob)
      const waveform = extractWaveform(samples, 180)
      const aiProfile = analyzeAudioSamples(samples, sr)
      const adj = computeAiAudioAdjustment(aiProfile, 'auto', project.aiTargetLufs, false)

      const tunedAsset: MediaAsset = {
        id: tunedAssetId,
        name: `${primaryAudioSource.name.replace(/\.[^/.]+$/, '').slice(0, 14)}_원본싱크음조절.wav`,
        type: 'audio',
        url,
        duration: outBuf.duration,
        sampleRate: sr,
        waveform,
        hasAudio: true,
        aiProfile,
      }
      nextAssets.push(tunedAsset)

      newClips.push({
        id: `clip_clone_vocal_${Date.now()}`,
        trackId: audioVoiceTrack.id,
        assetId: tunedAssetId,
        kind: 'audio',
        name: tunedAsset.name,
        startTime: 0,
        duration: Math.min(referenceAnalysis.duration, outBuf.duration),
        trimStart: 0,
        sourceDuration: outBuf.duration,
        transform: createDefaultTransform(project.width, project.height),
        effects: createDefaultEffects(),
        blendMode: 'source-over',
        transitionIn: 'none',
        transitionInDuration: 0,
        transitionOut: 'none',
        transitionOutDuration: 0,
        audio: {
          ...createDefaultAudioSettings(),
          ...adj.audio,
          eq: adj.eq,
          volume: 1.0,
          aiAutoAdjusted: true,
          aiNotes: [
            `원본 영상 멜로디 자동 TD-PSOLA 합성 (${referenceAnalysis.melodyNotes.length}음정 싱크)`,
          ],
        },
        keyframes: {},
        aiProfile,
      })
      vocalSynthesized = true
    }
  }

  const nextTracks = [overlayTrack, videoTopTrack, videoMainTrack, audioVoiceTrack, audioBgmTrack]
    .filter((t, idx, arr) => arr.findIndex((x) => x.id === t.id) === idx)

  const modeNameKo =
    options.mode === 'otomad_remix'
      ? '음MAD·리듬 합성'
      : options.mode === 'pip_overlay'
        ? '원본+소스 오버레이'
        : '원본 스타일 리메이크'

  return {
    project: {
      ...project,
      name: `${referenceAnalysis.name.replace(/\.[^/.]+$/, '').slice(0, 18)} (AI 자동 제작)`,
      tracks: nextTracks,
      clips: newClips,
      assets: nextAssets,
      beatMarkers,
    },
    generatedClipsCount: newClips.length,
    vocalSynthesized,
    summaryKo: `AI 자동 제작 완료 (${modeNameKo}): ${referenceAnalysis.scenes.length}개 씬 구조·색감·모션 복제, 총 ${newClips.length}개 클립 생성${
      vocalSynthesized ? ' + 원본 멜로디 TD-PSOLA 음조절 합성 포함' : ''
    }!`,
  }
}
