export type MediaType = 'video' | 'audio' | 'image'
export type ClipKind = 'video' | 'audio' | 'image' | 'text' | 'shape'
export type TrackType = 'video' | 'audio' | 'overlay'

export type EasingType =
  | 'linear'
  | 'easeIn'
  | 'easeOut'
  | 'easeInOut'
  | 'bounce'
  | 'elastic'
  | 'hold'
  | 'bezier'

export type CubicBezier = [number, number, number, number]

export type AnimatableProperty =
  | 'posX'
  | 'posY'
  | 'scaleX'
  | 'scaleY'
  | 'rotation'
  | 'opacity'
  | 'volume'
  | 'brightness'
  | 'blur'
  | 'glow'

export interface Keyframe {
  id: string
  /** Seconds relative to the start of the clip */
  time: number
  value: number
  easing: EasingType
  /** Custom cubic-bezier [x1, y1, x2, y2] when easing === 'bezier' */
  bezier?: CubicBezier
}

export type BlendMode =
  | 'source-over'
  | 'screen'
  | 'multiply'
  | 'overlay'
  | 'lighten'
  | 'darken'
  | 'difference'
  | 'lighter'

export type TransitionType =
  | 'none'
  | 'crossDissolve'
  | 'dipToBlack'
  | 'slideLeft'
  | 'zoomIn'
  | 'wipeRight'

export interface TransformState {
  posX: number
  posY: number
  scaleX: number
  scaleY: number
  rotation: number
  opacity: number
  anchorX: number
  anchorY: number
  uniformScale: boolean
}

export interface ChromaKeySettings {
  enabled: boolean
  color: string
  /** 0.0 to 1.0 distance threshold */
  similarity: number
  /** 0.0 to 1.0 edge softness */
  smoothness: number
  /** 0.0 to 1.0 green/blue spill desaturation */
  spillSuppression: number
}

export interface VisualEffects {
  /** -100 to 100 */
  brightness: number
  /** -100 to 100 */
  contrast: number
  /** -100 to 100 */
  saturation: number
  /** -180 to 180 deg */
  hue: number
  /** 0 to 40 px */
  blur: number
  /** 0 to 100 */
  glow: number
  /** 0 to 100 */
  vignette: number
  /** 0 to 100 */
  sepia: number
  /** 0 to 100 */
  grayscale: number
  chromaKey: ChromaKeySettings
}

export type TextAnimationPreset =
  | 'none'
  | 'fadeUp'
  | 'popScale'
  | 'typewriter'
  | 'slideLeft'
  | 'glitchReveal'
  | 'beatPulse'

export interface TextProperties {
  content: string
  fontFamily: string
  fontSize: number
  fontWeight: number
  color: string
  backgroundColor: string
  backgroundOpacity: number
  strokeColor: string
  strokeWidth: number
  shadowBlur: number
  shadowColor: string
  letterSpacing: number
  align: 'left' | 'center' | 'right'
  animation: TextAnimationPreset
  animationDuration: number
}

export type ShapeKind = 'rectangle' | 'circle' | 'triangle' | 'star' | 'pill' | 'ring'

export interface ShapeProperties {
  kind: ShapeKind
  width: number
  height: number
  fillColor: string
  strokeColor: string
  strokeWidth: number
  cornerRadius: number
}

export interface AudioEqSettings {
  /** dB: -12 to +12 (120Hz Low Shelf) */
  lowGain: number
  /** dB: -12 to +12 (1kHz Peaking) */
  midGain: number
  /** dB: -12 to +12 (8kHz High Shelf) */
  highGain: number
  compressorEnabled: boolean
  /** dB: -40 to 0 */
  compressorThreshold: number
  /** 1 to 20 */
  compressorRatio: number
}

export type AiAudioCategory =
  | 'dialogue'
  | 'beat_edm'
  | 'ambient_bgm'
  | 'cinematic'
  | 'vocal_music'

export type AiAudioMode =
  | 'auto'
  | 'broadcast_voice'
  | 'cinematic_warm'
  | 'punchy_beat'
  | 'calm_vlog_bgm'
  | 'podcast_clean'

export interface SpeechSegment {
  /** Seconds from clip/asset start */
  start: number
  end: number
  energy: number
}

export interface AiAudioProfile {
  category: AiAudioCategory
  categoryLabelKo: string
  bpm: number
  /** Detected beat times in seconds from asset start */
  beats: number[]
  /** Approximate integrated loudness in LUFS */
  lufs: number
  /** Peak level in dBFS */
  peakDb: number
  /** Peak-to-RMS dynamic range in dB */
  dynamicRangeDb: number
  /** 0..1 ratio of speech-band active frames */
  speechRatio: number
  /** Normalized 0..1 spectral band proportions */
  spectralBalance: {
    low: number
    mid: number
    high: number
  }
  speechSegments: SpeechSegment[]
  recommendedMode: AiAudioMode
  aiSummaryKo: string
  analyzedAt: number
}

export interface ClipAudioSettings {
  /** 0 to 2.0 (1.0 = 100% / 0 dB) */
  volume: number
  /** -1.0 (L) to +1.0 (R) */
  pan: number
  /** 0.5 to 2.0 (affects speed/pitch) */
  playbackRate: number
  muted: boolean
  fadeIn: number
  fadeOut: number
  eq: AudioEqSettings
  aiMode: AiAudioMode
  aiAutoAdjusted: boolean
  aiNotes: string[]
}

export interface MediaAsset {
  id: string
  name: string
  type: MediaType
  url: string
  localPath?: string
  duration: number
  width?: number
  height?: number
  thumbnailUrl?: string
  /** Normalized 0..1 waveform peaks for fast timeline rendering */
  waveform?: number[]
  sampleRate?: number
  hasAudio: boolean
  aiProfile?: AiAudioProfile
}

export interface TimelineClip {
  id: string
  trackId: string
  assetId?: string
  kind: ClipKind
  name: string
  /** Position on timeline in seconds */
  startTime: number
  /** Visible duration on timeline in seconds */
  duration: number
  /** Offset into source media in seconds */
  trimStart: number
  /** Max duration of underlying source media */
  sourceDuration: number
  transform: TransformState
  effects: VisualEffects
  blendMode: BlendMode
  transitionIn: TransitionType
  transitionInDuration: number
  transitionOut: TransitionType
  transitionOutDuration: number
  audio: ClipAudioSettings
  keyframes: Partial<Record<AnimatableProperty, Keyframe[]>>
  textProps?: TextProperties
  shapeProps?: ShapeProperties
  aiProfile?: AiAudioProfile
  colorTag?: string
}

export interface Track {
  id: string
  name: string
  type: TrackType
  muted: boolean
  videoHidden: boolean
  solo: boolean
  locked: boolean
  volume: number
  height: number
  expandedKeyframes: boolean
}

export interface BeatMarker {
  time: number
  strength: number
  sourceClipId?: string
}

export interface EditorProject {
  id: string
  name: string
  width: number
  height: number
  fps: number
  backgroundColor: string
  tracks: Track[]
  clips: TimelineClip[]
  assets: MediaAsset[]
  beatMarkers: BeatMarker[]
  aiAutoAdjustOnImport: boolean
  aiTargetLufs: number
  aiDuckingDepthDb: number
}

export type ToolMode = 'select' | 'razor'

export interface ExportOptions {
  format: 'mp4' | 'webm'
  width: number
  height: number
  fps: number
  videoBitrateKbps: number
  audioBitrateKbps: number
  normalizeAudio: boolean
  targetLufs: number
  fileName: string
}

export interface ExportProgress {
  phase: 'preparing' | 'rendering' | 'encoding' | 'done' | 'error'
  percent: number
  currentFrame: number
  totalFrames: number
  message: string
}

export interface ElectronAPI {
  isElectron: boolean
  platform: string
  openMediaDialog: () => Promise<Array<{ filePath: string; name: string; mediaUrl: string }>>
  saveProjectDialog: (
    defaultName: string,
    jsonContent: string
  ) => Promise<{ canceled: boolean; filePath?: string }>
  openProjectDialog: () => Promise<{ canceled: boolean; filePath?: string; content?: string }>
  chooseExportPath: (
    defaultName: string,
    format: 'mp4' | 'webm'
  ) => Promise<{ canceled: boolean; filePath?: string }>
  startFfmpegExport: (config: {
    outputPath: string
    width: number
    height: number
    fps: number
    format: 'mp4' | 'webm'
    videoBitrateKbps: number
    audioBitrateKbps: number
    totalFrames: number
    audioWavBase64?: string
  }) => Promise<{ jobId: string }>
  sendExportFrame: (jobId: string, frameIndex: number, jpegBase64: string) => Promise<void>
  finishFfmpegExport: (jobId: string) => Promise<{ outputPath: string }>
  cancelFfmpegExport: (jobId: string) => Promise<void>
  onExportProgress: (callback: (progress: ExportProgress) => void) => () => void
  checkFfmpegAvailable: () => Promise<{ available: boolean; path?: string }>
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI
  }
}

export function createDefaultTransform(width = 1920, height = 1080): TransformState {
  return {
    posX: width / 2,
    posY: height / 2,
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    opacity: 1,
    anchorX: 0.5,
    anchorY: 0.5,
    uniformScale: true,
  }
}

export function createDefaultEffects(): VisualEffects {
  return {
    brightness: 0,
    contrast: 0,
    saturation: 0,
    hue: 0,
    blur: 0,
    glow: 0,
    vignette: 0,
    sepia: 0,
    grayscale: 0,
    chromaKey: {
      enabled: false,
      color: '#00d25b',
      similarity: 0.32,
      smoothness: 0.12,
      spillSuppression: 0.65,
    },
  }
}

export function createDefaultAudioSettings(): ClipAudioSettings {
  return {
    volume: 1,
    pan: 0,
    playbackRate: 1,
    muted: false,
    fadeIn: 0,
    fadeOut: 0,
    eq: {
      lowGain: 0,
      midGain: 0,
      highGain: 0,
      compressorEnabled: false,
      compressorThreshold: -18,
      compressorRatio: 4,
    },
    aiMode: 'auto',
    aiAutoAdjusted: false,
    aiNotes: [],
  }
}

export function createDefaultTextProps(content = 'VegaFX 타이틀 자막'): TextProperties {
  return {
    content,
    fontFamily: '"Noto Sans KR", "Inter", sans-serif',
    fontSize: 78,
    fontWeight: 700,
    color: '#f4f7fb',
    backgroundColor: '#0e1116',
    backgroundOpacity: 0,
    strokeColor: '#090b0f',
    strokeWidth: 4,
    shadowBlur: 18,
    shadowColor: 'rgba(0, 0, 0, 0.72)',
    letterSpacing: 1,
    align: 'center',
    animation: 'fadeUp',
    animationDuration: 0.65,
  }
}

export function createDefaultShapeProps(kind: ShapeKind = 'rectangle'): ShapeProperties {
  return {
    kind,
    width: 340,
    height: 180,
    fillColor: '#2e95ea',
    strokeColor: '#e8f1fa',
    strokeWidth: 4,
    cornerRadius: 18,
  }
}
