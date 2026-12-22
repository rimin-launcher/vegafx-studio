import type { EditorProject, MediaAsset, TimelineClip } from '../types/editor'
import {
  createDefaultAudioSettings,
  createDefaultEffects,
  createDefaultShapeProps,
  createDefaultTextProps,
  createDefaultTransform,
} from '../types/editor'
import { analyzeAudioSamples, extractWaveform } from './aiAudioEngine'
import { encodeAudioBufferToWav, studioAudioEngine } from './audioEngine'

/**
 * Generates a realistic green-screen studio HUD badge PNG as a Blob URL so users
 * can test real-time Chroma Key removal & spill suppression immediately.
 */
function createChromaKeyDemoAsset(): MediaAsset {
  const c = document.createElement('canvas')
  c.width = 960
  c.height = 540
  const ctx = c.getContext('2d')!

  // Pure chroma green screen backdrop
  ctx.fillStyle = '#00d25b'
  ctx.fillRect(0, 0, c.width, c.height)

  // Broadcast floating lower-third / camera telemetry graphic in center-bottom
  ctx.save()
  ctx.fillStyle = '#141922'
  ctx.strokeStyle = '#2e95ea'
  ctx.lineWidth = 4
  ctx.beginPath()
  ctx.roundRect(120, 320, 720, 130, 18)
  ctx.fill()
  ctx.stroke()

  // Signal badge
  ctx.fillStyle = '#e04848'
  ctx.beginPath()
  ctx.arc(174, 385, 14, 0, Math.PI * 2)
  ctx.fill()

  ctx.fillStyle = '#f1f5fb'
  ctx.font = '700 32px "Noto Sans KR", "Inter", sans-serif'
  ctx.fillText('CHROMA KEY STUDIO LAYER', 212, 376)

  ctx.fillStyle = '#9bb0c9'
  ctx.font = '500 22px "JetBrains Mono", monospace'
  ctx.fillText('GREEN SCREEN #00D25B · SPILL SUPPRESSION READY', 212, 418)
  ctx.restore()

  const url = c.toDataURL('image/png')
  return {
    id: 'asset_demo_chroma',
    name: '크로마키_스튜디오_배지.png',
    type: 'image',
    url,
    duration: 14,
    width: 960,
    height: 540,
    thumbnailUrl: url,
    hasAudio: false,
  }
}

/**
 * Synthesizes a 14-second 120 BPM electronic synth + kick/snare/hi-hat BGM AudioBuffer.
 * Produces real waveforms and detectable 120 BPM beat onsets!
 */
function synthesizeBgmBuffer(ctx: AudioContext, durationSec = 14): AudioBuffer {
  const sr = ctx.sampleRate
  const len = Math.floor(sr * durationSec)
  const buffer = ctx.createBuffer(2, len, sr)
  const left = buffer.getChannelData(0)
  const right = buffer.getChannelData(1)

  const beatDur = 0.5 // 120 BPM
  const chordRoots = [110.0, 130.81, 146.83, 98.0] // A2, C3, D3, G2
  // Recognizable catchy synth melody (MIDI notes per half-beat) so AI 음조절 extracts crisp notes!
  const melodyMidi = [
    69, 69, 72, 74, 76, 76, 74, 72, // A4 A4 C5 D5 E5 E5 D5 C5
    67, 67, 69, 72, 74, 74, 72, 69, // G4 G4 A4 C5 D5 D5 C5 A4
    65, 65, 69, 72, 76, 74, 72, 69, // F4 F4 A4 C5 E5 D5 C5 A4
    67, 71, 74, 76, 74, 72, 71, 69, // G4 B4 D5 E5 D5 C5 B4 A4
  ]

  for (let i = 0; i < len; i++) {
    const t = i / sr
    const beatIndex = Math.floor(t / beatDur)
    const beatPhase = (t % beatDur) / beatDur
    const barIndex = Math.floor(beatIndex / 4) % chordRoots.length
    const root = chordRoots[barIndex]

    // Punchy 4-on-the-floor kick drum
    const kickEnv = Math.exp(-beatPhase * 18)
    const kickFreq = 46 + 110 * Math.exp(-beatPhase * 28)
    const kick = Math.sin(2 * Math.PI * kickFreq * (t % beatDur)) * kickEnv * 0.42

    // Snare clap on beats 2 and 4
    let snare = 0
    if (beatIndex % 2 === 1 && beatPhase < 0.25) {
      const snEnv = Math.exp(-beatPhase * 26)
      const noise = Math.sin(i * 12.9898) * 43758.5453
      const white = (noise - Math.floor(noise)) * 2 - 1
      snare = white * snEnv * 0.16
    }

    // Crisp offbeat hi-hat
    let hat = 0
    const halfPhase = ((t + beatDur * 0.5) % beatDur) / beatDur
    if (halfPhase < 0.08) {
      const hEnv = Math.exp(-halfPhase * 55)
      const pseudo = Math.sin(i * 78.233) * 43758.5453
      hat = ((pseudo - Math.floor(pseudo)) * 2 - 1) * hEnv * 0.08
    }

    // Warm stereo synth pad chord
    const padEnv = 0.65 + 0.35 * Math.sin(t * Math.PI * 0.5)
    const padL =
      (Math.sin(2 * Math.PI * root * 2 * t) * 0.11 +
        Math.sin(2 * Math.PI * root * 2.5 * t) * 0.08) *
      padEnv
    const padR =
      (Math.sin(2 * Math.PI * (root * 2 + 0.7) * t) * 0.11 +
        Math.sin(2 * Math.PI * (root * 2.5 - 0.5) * t) * 0.08) *
      padEnv

    // Clear foreground synth lead melody (ideal guide track for AI 음조절 / VocalShifter!)
    const noteDur = beatDur * 0.75
    const noteStep = Math.floor(t / noteDur) % melodyMidi.length
    const notePhase = (t % noteDur) / noteDur
    const leadHz = 440 * Math.pow(2, (melodyMidi[noteStep] - 69) / 12)
    const leadEnv = Math.min(1, notePhase / 0.06) * Math.exp(-notePhase * 2.2)
    const lead =
      (Math.sin(2 * Math.PI * leadHz * t) * 0.34 +
        Math.sin(2 * Math.PI * leadHz * 2 * t) * 0.12) *
      leadEnv

    const fadeOut = t > durationSec - 0.5 ? (durationSec - t) / 0.5 : 1
    left[i] = Math.max(-0.95, Math.min(0.95, (kick + snare + hat + padL + lead) * fadeOut))
    right[i] = Math.max(-0.95, Math.min(0.95, (kick + snare + hat + padR + lead * 0.96) * fadeOut))
  }

  return buffer
}

/**
 * Synthesizes a human speech-band narration cadence AudioBuffer with clear active speech phrases
 * (2.0s–5.4s and 8.0s–11.4s) and silent gaps so AI Smart Auto-Ducking demonstrates realistic
 * dialogue-aware volume ducking keyframes!
 */
function synthesizeNarrationBuffer(ctx: AudioContext, durationSec = 13): AudioBuffer {
  const sr = ctx.sampleRate
  const len = Math.floor(sr * durationSec)
  const buffer = ctx.createBuffer(1, len, sr)
  const data = buffer.getChannelData(0)

  const phrases: Array<[number, number]> = [
    [2.0, 5.4],
    [8.0, 11.4],
  ]

  // Vowel formant centers (F1, F2, F3) for warm spoken syllables ("아-어-오-이")
  const vowels: Array<[number, number, number]> = [
    [730, 1150, 2500], // 아
    [550, 1750, 2550], // 어
    [450, 880, 2450],  // 오
    [320, 2150, 2850], // 이
  ]

  let phase = 0
  for (let i = 0; i < len; i++) {
    const t = i / sr
    let activeEnv = 0
    let syllableIdx = 0
    for (const [start, end] of phrases) {
      if (t >= start && t <= end) {
        const edgeIn = Math.min(1, (t - start) / 0.1)
        const edgeOut = Math.min(1, (end - t) / 0.14)
        const sylTime = (t - start) * 2.8
        syllableIdx = Math.floor(sylTime) % vowels.length
        const sylPhase = sylTime % 1
        const sylEnv = Math.min(1, sylPhase / 0.1) * (0.72 + 0.28 * Math.sin(Math.PI * sylPhase))
        activeEnv = edgeIn * edgeOut * sylEnv
      }
    }

    // Natural spoken fundamental (~185Hz F#3 with smooth intonation)
    const f0 = 185 + 14 * Math.sin(t * 2.1)
    phase += (2 * Math.PI * f0) / sr

    if (activeEnv > 0.001) {
      const [f1, f2, f3] = vowels[syllableIdx]
      // True integer harmonics 1..14 weighted by Gaussian vowel formant resonances!
      let sample = 0
      for (let h = 1; h <= 14; h++) {
        const freq = f0 * h
        const g1 = Math.exp(-Math.pow((freq - f1) / 140, 2))
        const g2 = Math.exp(-Math.pow((freq - f2) / 220, 2)) * 0.72
        const g3 = Math.exp(-Math.pow((freq - f3) / 320, 2)) * 0.35
        const baseSlope = 1 / Math.pow(h, 0.75)
        const amp = (0.14 * baseSlope + g1 * 0.45 + g2 * 0.35 + g3 * 0.2) * baseSlope
        sample += Math.sin(phase * h) * amp
      }
      data[i] = Math.max(-0.88, Math.min(0.88, sample * activeEnv * 0.65))
    } else {
      data[i] = 0
    }
  }
  return buffer
}

export function createEmptyProject(): EditorProject {
  return {
    id: `proj_${Date.now()}`,
    name: '새 프로젝트',
    width: 1920,
    height: 1080,
    fps: 30,
    backgroundColor: '#0e1116',
    tracks: [
      {
        id: 'track_overlay_1',
        name: '자막 / 모션 그래픽',
        type: 'overlay',
        muted: false,
        videoHidden: false,
        solo: false,
        locked: false,
        volume: 1,
        height: 54,
        expandedKeyframes: false,
      },
      {
        id: 'track_video_2',
        name: '비디오 2 (크로마키/합성)',
        type: 'video',
        muted: false,
        videoHidden: false,
        solo: false,
        locked: false,
        volume: 1,
        height: 54,
        expandedKeyframes: false,
      },
      {
        id: 'track_video_1',
        name: '비디오 1 (메인)',
        type: 'video',
        muted: false,
        videoHidden: false,
        solo: false,
        locked: false,
        volume: 1,
        height: 54,
        expandedKeyframes: false,
      },
      {
        id: 'track_audio_1',
        name: '오디오 1 (나레이션/보컬)',
        type: 'audio',
        muted: false,
        videoHidden: false,
        solo: false,
        locked: false,
        volume: 1,
        height: 58,
        expandedKeyframes: false,
      },
      {
        id: 'track_audio_2',
        name: '오디오 2 (배경음악 BGM)',
        type: 'audio',
        muted: false,
        videoHidden: false,
        solo: false,
        locked: false,
        volume: 1,
        height: 62,
        expandedKeyframes: false,
      },
    ],
    clips: [],
    assets: [],
    beatMarkers: [],
    aiAutoAdjustOnImport: true,
    aiTargetLufs: -14,
    aiDuckingDepthDb: -12,
  }
}

/**
 * Creates a complete, immediately playable multi-track demo project showcasing
 * Vegas-style tracks, After Effects keyframes, Chroma Key, waveforms, and AI Auto-Audio.
 */
export function buildDemoProject(): EditorProject {
  const base = createEmptyProject()
  base.name = 'VegaFX 데모 프로젝트'

  const ctx = studioAudioEngine.ensureContext()
  const bgmBuffer = synthesizeBgmBuffer(ctx, 14)
  const voiceBuffer = synthesizeNarrationBuffer(ctx, 13)

  const bgmMono = bgmBuffer.getChannelData(0)
  const bgmWaveform = extractWaveform(bgmMono, 180)
  const bgmProfile = analyzeAudioSamples(bgmMono, bgmBuffer.sampleRate)
  const bgmWavBlob = new Blob([encodeAudioBufferToWav(bgmBuffer)], { type: 'audio/wav' })
  const bgmUrl = URL.createObjectURL(bgmWavBlob)

  const voiceMono = voiceBuffer.getChannelData(0)
  const voiceWaveform = extractWaveform(voiceMono, 180)
  const voiceProfile = analyzeAudioSamples(voiceMono, voiceBuffer.sampleRate)
  const voiceWavBlob = new Blob([encodeAudioBufferToWav(voiceBuffer)], { type: 'audio/wav' })
  const voiceUrl = URL.createObjectURL(voiceWavBlob)

  const bgmAssetId = 'asset_demo_bgm'
  const voiceAssetId = 'asset_demo_voice'
  const footageAssetId = 'asset_demo_footage'

  studioAudioEngine.registerBuffer(bgmAssetId, bgmBuffer)
  studioAudioEngine.registerBuffer(voiceAssetId, voiceBuffer)

  const chromaAsset = createChromaKeyDemoAsset()

  const assets: MediaAsset[] = [
    {
      id: footageAssetId,
      name: '시네마틱_스튜디오_배경.mp4',
      type: 'video',
      url: '',
      duration: 14,
      width: 1920,
      height: 1080,
      hasAudio: false,
    },
    chromaAsset,
    {
      id: voiceAssetId,
      name: '나레이션_보이스_샘플.wav',
      type: 'audio',
      url: voiceUrl,
      duration: voiceBuffer.duration,
      sampleRate: voiceBuffer.sampleRate,
      waveform: voiceWaveform,
      hasAudio: true,
      aiProfile: voiceProfile,
    },
    {
      id: bgmAssetId,
      name: '일렉트로_비트_120BPM.wav',
      type: 'audio',
      url: bgmUrl,
      duration: bgmBuffer.duration,
      sampleRate: bgmBuffer.sampleRate,
      waveform: bgmWaveform,
      hasAudio: true,
      aiProfile: bgmProfile,
    },
  ]

  const mainVideoClip: TimelineClip = {
    id: 'clip_demo_video',
    trackId: 'track_video_1',
    assetId: footageAssetId,
    kind: 'video',
    name: '시네마틱_스튜디오_배경.mp4',
    startTime: 0,
    duration: 14,
    trimStart: 0,
    sourceDuration: 14,
    transform: createDefaultTransform(1920, 1080),
    effects: {
      ...createDefaultEffects(),
      contrast: 12,
      vignette: 34,
    },
    blendMode: 'source-over',
    transitionIn: 'crossDissolve',
    transitionInDuration: 0.8,
    transitionOut: 'dipToBlack',
    transitionOutDuration: 1.0,
    audio: createDefaultAudioSettings(),
    keyframes: {},
  }

  const chromaClip: TimelineClip = {
    id: 'clip_demo_chroma',
    trackId: 'track_video_2',
    assetId: chromaAsset.id,
    kind: 'image',
    name: '크로마키_배지 (그린스크린)',
    startTime: 1.5,
    duration: 10.5,
    trimStart: 0,
    sourceDuration: 14,
    transform: {
      ...createDefaultTransform(1920, 1080),
      posX: 960,
      posY: 820,
      scaleX: 0.68,
      scaleY: 0.68,
    },
    effects: {
      ...createDefaultEffects(),
      chromaKey: {
        enabled: true,
        color: '#00d25b',
        similarity: 0.34,
        smoothness: 0.14,
        spillSuppression: 0.7,
      },
    },
    blendMode: 'source-over',
    transitionIn: 'slideLeft',
    transitionInDuration: 0.6,
    transitionOut: 'crossDissolve',
    transitionOutDuration: 0.5,
    audio: createDefaultAudioSettings(),
    keyframes: {},
  }

  const titleClip: TimelineClip = {
    id: 'clip_demo_title',
    trackId: 'track_overlay_1',
    kind: 'text',
    name: '메인 오프닝 타이틀',
    startTime: 0.4,
    duration: 6.2,
    trimStart: 0,
    sourceDuration: 60,
    transform: {
      ...createDefaultTransform(1920, 1080),
      posX: 960,
      posY: 420,
      scaleX: 1,
      scaleY: 1,
    },
    effects: {
      ...createDefaultEffects(),
      glow: 18,
    },
    blendMode: 'source-over',
    transitionIn: 'none',
    transitionInDuration: 0,
    transitionOut: 'crossDissolve',
    transitionOutDuration: 0.6,
    audio: createDefaultAudioSettings(),
    keyframes: {
      posY: [
        { id: 'kf_t1', time: 0, value: 470, easing: 'easeOut' },
        { id: 'kf_t2', time: 0.9, value: 420, easing: 'easeInOut' },
        { id: 'kf_t3', time: 5.5, value: 405, easing: 'easeIn' },
      ],
      scaleX: [
        { id: 'kf_s1', time: 0, value: 0.86, easing: 'easeOut' },
        { id: 'kf_s2', time: 0.9, value: 1.0, easing: 'easeInOut' },
      ],
      scaleY: [
        { id: 'kf_sy1', time: 0, value: 0.86, easing: 'easeOut' },
        { id: 'kf_sy2', time: 0.9, value: 1.0, easing: 'easeInOut' },
      ],
    },
    textProps: {
      ...createDefaultTextProps('VEGAFX STUDIO\n하이브리드 영상 & AI 오디오'),
      fontSize: 82,
      animation: 'fadeUp',
    },
  }

  const motionRingClip: TimelineClip = {
    id: 'clip_demo_shape',
    trackId: 'track_overlay_1',
    kind: 'shape',
    name: '모션 그래픽 링',
    startTime: 6.8,
    duration: 6.5,
    trimStart: 0,
    sourceDuration: 60,
    transform: {
      ...createDefaultTransform(1920, 1080),
      posX: 960,
      posY: 430,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    },
    effects: {
      ...createDefaultEffects(),
      glow: 26,
    },
    blendMode: 'screen',
    transitionIn: 'zoomIn',
    transitionInDuration: 0.5,
    transitionOut: 'crossDissolve',
    transitionOutDuration: 0.5,
    audio: createDefaultAudioSettings(),
    keyframes: {
      rotation: [
        { id: 'kf_r1', time: 0, value: 0, easing: 'easeInOut' },
        { id: 'kf_r2', time: 6.5, value: 240, easing: 'linear' },
      ],
      scaleX: [
        { id: 'kf_shx1', time: 0, value: 0.7, easing: 'elastic' },
        { id: 'kf_shx2', time: 1.5, value: 1.12, easing: 'easeInOut' },
        { id: 'kf_shx3', time: 5.5, value: 0.95, easing: 'easeOut' },
      ],
      scaleY: [
        { id: 'kf_shy1', time: 0, value: 0.7, easing: 'elastic' },
        { id: 'kf_shy2', time: 1.5, value: 1.12, easing: 'easeInOut' },
        { id: 'kf_shy3', time: 5.5, value: 0.95, easing: 'easeOut' },
      ],
    },
    shapeProps: {
      ...createDefaultShapeProps('star'),
      width: 260,
      height: 260,
      fillColor: '#e2a336',
      strokeColor: '#fff5e0',
      strokeWidth: 6,
    },
  }

  const voiceClip: TimelineClip = {
    id: 'clip_demo_voice',
    trackId: 'track_audio_1',
    assetId: voiceAssetId,
    kind: 'audio',
    name: '나레이션_보이스_샘플.wav',
    startTime: 0,
    duration: voiceBuffer.duration,
    trimStart: 0,
    sourceDuration: voiceBuffer.duration,
    transform: createDefaultTransform(1920, 1080),
    effects: createDefaultEffects(),
    blendMode: 'source-over',
    transitionIn: 'none',
    transitionInDuration: 0,
    transitionOut: 'none',
    transitionOutDuration: 0,
    audio: {
      ...createDefaultAudioSettings(),
      volume: 1.1,
      fadeIn: 0.1,
      fadeOut: 0.2,
    },
    keyframes: {},
    aiProfile: voiceProfile,
  }

  const bgmClip: TimelineClip = {
    id: 'clip_demo_bgm',
    trackId: 'track_audio_2',
    assetId: bgmAssetId,
    kind: 'audio',
    name: '일렉트로_비트_120BPM.wav',
    startTime: 0,
    duration: bgmBuffer.duration,
    trimStart: 0,
    sourceDuration: bgmBuffer.duration,
    transform: createDefaultTransform(1920, 1080),
    effects: createDefaultEffects(),
    blendMode: 'source-over',
    transitionIn: 'none',
    transitionInDuration: 0,
    transitionOut: 'none',
    transitionOutDuration: 0,
    audio: {
      ...createDefaultAudioSettings(),
      volume: 0.85,
      fadeIn: 0.4,
      fadeOut: 0.9,
    },
    keyframes: {},
    aiProfile: bgmProfile,
  }

  base.assets = assets
  base.clips = [mainVideoClip, chromaClip, titleClip, motionRingClip, voiceClip, bgmClip]
  base.beatMarkers = bgmProfile.beats.map((t) => ({
    time: t,
    strength: 1,
    sourceClipId: bgmClip.id,
  }))
  base.tracks[0].expandedKeyframes = true

  return base
}
