import { describe, expect, it } from 'vitest'
import {
  analyzeAudioSamples,
  computeAiAudioAdjustment,
  extractWaveform,
  generateBeatReactiveKeyframes,
  generateSmartDuckingKeyframes,
} from '../aiAudioEngine'
import { applyEasing, evaluateCubicBezier, evaluateProperty, formatTimecode } from '../keyframeEngine'
import {
  createEmptyProject,
  buildDemoProject as _unused,
} from '../demoGenerator'
import {
  deleteClipFromProject,
  runAiAutoMixAll,
  splitClipAtTime,
} from '../../store/editorStore'
import {
  createDefaultAudioSettings,
  createDefaultEffects,
  createDefaultTransform,
  type TimelineClip,
} from '../../types/editor'

// Keep unused reference tree-shakable without lint error
void _unused

function makeClip(overrides: Partial<TimelineClip> = {}): TimelineClip {
  return {
    id: 'clip_1',
    trackId: 'track_video_1',
    kind: 'video',
    name: 'Test Clip',
    startTime: 0,
    duration: 10,
    trimStart: 0,
    sourceDuration: 20,
    transform: createDefaultTransform(1920, 1080),
    effects: createDefaultEffects(),
    blendMode: 'source-over',
    transitionIn: 'none',
    transitionInDuration: 0,
    transitionOut: 'none',
    transitionOutDuration: 0,
    audio: createDefaultAudioSettings(),
    keyframes: {},
    ...overrides,
  }
}

describe('Keyframe & Cubic-Bezier Easing Engine', () => {
  it('evaluates linear and cubic-bezier easing accurately at endpoints and midpoint', () => {
    expect(evaluateCubicBezier(0, [0.42, 0, 0.58, 1])).toBe(0)
    expect(evaluateCubicBezier(1, [0.42, 0, 0.58, 1])).toBe(1)
    expect(evaluateCubicBezier(0.5, [0.42, 0, 0.58, 1])).toBeCloseTo(0.5, 2)
    expect(applyEasing(0.5, 'hold')).toBe(0)
    expect(applyEasing(1, 'hold')).toBe(1)
  })

  it('interpolates keyframed clip properties over local time', () => {
    const clip = makeClip({
      keyframes: {
        posX: [
          { id: 'k1', time: 0, value: 100, easing: 'linear' },
          { id: 'k2', time: 4, value: 500, easing: 'linear' },
        ],
      },
    })
    expect(evaluateProperty(clip, 'posX', 0)).toBe(100)
    expect(evaluateProperty(clip, 'posX', 2)).toBeCloseTo(300, 1)
    expect(evaluateProperty(clip, 'posX', 6)).toBe(500)
  })

  it('formats SMPTE timecode accurately', () => {
    expect(formatTimecode(0, 30)).toBe('00:00:00:00')
    expect(formatTimecode(65.5, 30)).toBe('00:01:05:15')
  })
})

describe('AI Audio DSP Analysis, Auto-Mix, Auto-Ducking, and Beat Sync', () => {
  it('detects 120 BPM beat pulses and low-heavy spectrum from synthetic rhythm audio', () => {
    const sr = 22050
    const dur = 6
    const samples = new Float32Array(sr * dur)
    const beatDur = 0.5 // 120 BPM
    for (let i = 0; i < samples.length; i++) {
      const t = i / sr
      const phase = (t % beatDur) / beatDur
      const kick = Math.sin(2 * Math.PI * 80 * (t % beatDur)) * Math.exp(-phase * 18) * 0.8
      samples[i] = kick
    }

    const wave = extractWaveform(samples, 60)
    expect(wave.length).toBe(60)
    expect(Math.max(...wave)).toBeGreaterThan(0.8)

    const profile = analyzeAudioSamples(samples, sr)
    expect(profile.beats.length).toBeGreaterThanOrEqual(8)
    expect(profile.bpm).toBeGreaterThanOrEqual(116)
    expect(profile.bpm).toBeLessThanOrEqual(124)
    expect(profile.spectralBalance.low).toBeGreaterThan(0.5)

    const adj = computeAiAudioAdjustment(profile, 'auto', -14, false)
    expect(adj.audio.volume).toBeGreaterThan(0.15)
    expect(adj.notes.length).toBeGreaterThan(0)
  })

  it('detects dialogue speech segments and generates Smart Auto-Ducking keyframes on BGM', () => {
    const sr = 22050
    const dur = 8
    const voiceSamples = new Float32Array(sr * dur)
    // Active vocal-band speech from 2.0s to 5.0s
    for (let i = 0; i < voiceSamples.length; i++) {
      const t = i / sr
      if (t >= 2.0 && t <= 5.0) {
        voiceSamples[i] =
          (Math.sin(2 * Math.PI * 900 * t) * 0.4 + Math.sin(2 * Math.PI * 1600 * t) * 0.3) * 0.6
      }
    }
    const voiceProfile = analyzeAudioSamples(voiceSamples, sr)
    expect(voiceProfile.category).toBe('dialogue')
    expect(voiceProfile.speechSegments.length).toBeGreaterThanOrEqual(1)

    const bgmClip = makeClip({
      id: 'bgm',
      trackId: 'track_audio_2',
      kind: 'audio',
      duration: 8,
      audio: { ...createDefaultAudioSettings(), volume: 1.0 },
    })
    const voiceClip = makeClip({
      id: 'voice',
      trackId: 'track_audio_1',
      kind: 'audio',
      duration: 8,
      aiProfile: voiceProfile,
    })

    const duckKfs = generateSmartDuckingKeyframes(bgmClip, [voiceClip], -12)
    expect(duckKfs.length).toBeGreaterThanOrEqual(4)
    // Volume during speech (3.5s) should be significantly lower than outside speech (0.5s)
    const duckedBgm = { ...bgmClip, keyframes: { volume: duckKfs } }
    const volBefore = evaluateProperty(duckedBgm, 'volume', 0.5)
    const volDuring = evaluateProperty(duckedBgm, 'volume', 3.5)
    const volAfter = evaluateProperty(duckedBgm, 'volume', 7.2)
    expect(volDuring).toBeLessThan(volBefore * 0.4)
    expect(volAfter).toBeGreaterThan(volDuring * 2)
  })

  it('runs full timeline AI Auto-Mix and generates beat-reactive keyframes', () => {
    const project = createEmptyProject()
    const sr = 22050
    const voicePcm = new Float32Array(sr * 6)
    const beatPcm = new Float32Array(sr * 6)
    for (let i = 0; i < sr * 6; i++) {
      const t = i / sr
      if (t >= 1.5 && t <= 4.0) voicePcm[i] = Math.sin(2 * Math.PI * 1200 * t) * 0.45
      const phase = (t % 0.5) / 0.5
      beatPcm[i] = Math.sin(2 * Math.PI * 95 * (t % 0.5)) * Math.exp(-phase * 18) * 0.75
    }

    const voiceClip = makeClip({
      id: 'v1',
      trackId: 'track_audio_1',
      kind: 'audio',
      duration: 6,
      aiProfile: analyzeAudioSamples(voicePcm, sr),
    })
    const bgmClip = makeClip({
      id: 'b1',
      trackId: 'track_audio_2',
      kind: 'audio',
      duration: 6,
      aiProfile: analyzeAudioSamples(beatPcm, sr),
    })
    const visualClip = makeClip({ id: 'vis1', trackId: 'track_video_1', kind: 'video', duration: 6 })
    project.clips = [visualClip, voiceClip, bgmClip]

    const result = runAiAutoMixAll(project)
    expect(result.adjustedCount).toBe(2)
    expect(result.duckedCount).toBe(1)
    expect(result.beatsFound).toBeGreaterThan(5)

    const reactive = generateBeatReactiveKeyframes(
      visualClip,
      result.project.beatMarkers.map((b) => b.time),
      0.1
    )
    expect(reactive.scaleX.length).toBeGreaterThan(10)
    expect(reactive.glow.length).toBeGreaterThan(10)
  })
})

describe('NLE Timeline Split and Ripple Delete Operations', () => {
  it('splits a clip cleanly while preserving trimStart and interpolating split keyframes', () => {
    const project = createEmptyProject()
    const clip = makeClip({
      id: 'c1',
      startTime: 2,
      duration: 8,
      trimStart: 1,
      keyframes: {
        opacity: [
          { id: 'o1', time: 0, value: 0, easing: 'linear' },
          { id: 'o2', time: 8, value: 1, easing: 'linear' },
        ],
      },
    })
    project.clips = [clip]

    const { project: next, rightClipId } = splitClipAtTime(project, 'c1', 6)
    expect(rightClipId).toBeTruthy()
    expect(next.clips.length).toBe(2)

    const [left, right] = next.clips
    expect(left.duration).toBe(4)
    expect(right.startTime).toBe(6)
    expect(right.duration).toBe(4)
    expect(right.trimStart).toBe(5)
    expect(evaluateProperty(left, 'opacity', 4)).toBeCloseTo(0.5, 2)
    expect(evaluateProperty(right, 'opacity', 0)).toBeCloseTo(0.5, 2)
    expect(evaluateProperty(right, 'opacity', 4)).toBeCloseTo(1.0, 2)
  })

  it('ripple-deletes a clip and shifts subsequent clips on the same track left', () => {
    const project = createEmptyProject()
    project.clips = [
      makeClip({ id: 'a', trackId: 'track_video_1', startTime: 0, duration: 3 }),
      makeClip({ id: 'b', trackId: 'track_video_1', startTime: 3, duration: 4 }),
      makeClip({ id: 'c', trackId: 'track_video_2', startTime: 3, duration: 4 }),
    ]
    const next = deleteClipFromProject(project, 'a', true)
    expect(next.clips.length).toBe(2)
    expect(next.clips.find((c) => c.id === 'b')?.startTime).toBe(0)
    // Clip on another track should not be affected
    expect(next.clips.find((c) => c.id === 'c')?.startTime).toBe(3)
  })
})

describe('VocalShifter / OtoMAD Pitch Detection and Melody Synthesis Engine', () => {
  it('estimates exact fundamental frequencies via YIN pitch detector', async () => {
    const { estimatePitchYin, midiToNoteName } = await import('../vocalShifterEngine')
    const sr = 22050
    const makeTone = (hz: number) => {
      const buf = new Float32Array(1024)
      for (let i = 0; i < buf.length; i++) {
        // Fundamental + 2nd harmonic (tests true F0 recovery rather than harmonic confusion)
        buf[i] = Math.sin(2 * Math.PI * hz * (i / sr)) * 0.6 + Math.sin(2 * Math.PI * hz * 2 * (i / sr)) * 0.35
      }
      return buf
    }

    const a4 = estimatePitchYin(makeTone(440), sr)
    expect(a4.hz).toBeGreaterThan(436)
    expect(a4.hz).toBeLessThan(444)

    const c4 = estimatePitchYin(makeTone(261.63), sr)
    expect(c4.hz).toBeGreaterThan(258)
    expect(c4.hz).toBeLessThan(265)
    expect(midiToNoteName(60)).toBe('C4')
    expect(midiToNoteName(69)).toBe('A4')
  })

  it('synthesizes clean in-tune multi-note singing via TD-PSOLA in both pitch_transfer and otomad_sampler modes', async () => {
    const {
      DEFAULT_VOCAL_SHIFTER_PARAMS,
      computeAutoOctaveShiftSemitones,
      computeMedianVoicedHz,
      estimatePitchYin,
      extractPitchContour,
      segmentContourToNotes,
      synthesizeVocalShifterSamples,
    } = await import('../vocalShifterEngine')

    const sr = 22050
    const durSec = 1.8
    const len = Math.floor(sr * durSec)
    const srcVoice = new Float32Array(len)
    const guideMelody = new Float32Array(len)

    for (let i = 0; i < len; i++) {
      const t = i / sr
      // Realistic integer-harmonic vocal source at 220Hz (A3)
      srcVoice[i] =
        Math.sin(2 * Math.PI * 220 * t) * 0.5 +
        Math.sin(2 * Math.PI * 440 * t) * 0.25 +
        Math.sin(2 * Math.PI * 660 * t) * 0.12
      // Guide melody: 0.0–0.9s @ 329.63Hz (E4), 0.9–1.8s @ 440Hz (A4)
      const gHz = t < 0.9 ? 329.63 : 440.0
      guideMelody[i] = Math.sin(2 * Math.PI * gHz * t) * 0.6
    }

    const srcContour = extractPitchContour(srcVoice, sr, { hopSec: 0.03, isolateMelody: false })
    const guideContour = extractPitchContour(guideMelody, sr, { hopSec: 0.03, isolateMelody: false })
    const notes = segmentContourToNotes(guideContour, 0.15)
    expect(notes.length).toBeGreaterThanOrEqual(2)

    // Mode A: TD-PSOLA Pitch Transfer (autoOctaveFit disabled to verify exact raw target E4 -> A4)
    const { samples: tuned } = synthesizeVocalShifterSamples({
      sourceSamples: srcVoice,
      sampleRate: sr,
      sourceContour: srcContour,
      targetContour: guideContour,
      settings: {
        ...DEFAULT_VOCAL_SHIFTER_PARAMS,
        mode: 'pitch_transfer',
        autoOctaveFit: false,
        pitchStrength: 1.0,
        flattenAmount: 1.0,
        vibratoDepth: 0,
        breathiness: 0,
      },
    })

    // First half (0.2s..0.7s) must sing accurately near E4 (329.63 Hz)
    const firstHalf = tuned.subarray(Math.floor(0.2 * sr), Math.floor(0.7 * sr))
    const sungE4 = computeMedianVoicedHz(extractPitchContour(firstHalf, sr, { hopSec: 0.03 }))
    expect(sungE4).toBeGreaterThan(316)
    expect(sungE4).toBeLessThan(344)

    // Second half (1.1s..1.6s) must sing accurately near A4 (440 Hz) with clean periodicity (no phase buzz!)
    const secondHalf = tuned.subarray(Math.floor(1.1 * sr), Math.floor(1.6 * sr))
    const sungA4 = computeMedianVoicedHz(extractPitchContour(secondHalf, sr, { hopSec: 0.03 }))
    expect(sungA4).toBeGreaterThan(425)
    expect(sungA4).toBeLessThan(455)
    const clarityCheck = estimatePitchYin(secondHalf.subarray(1000, 2024), sr)
    expect(clarityCheck.confidence).toBeGreaterThan(0.7)

    // Mode B: TD-PSOLA OtoMAD Note Sampler also hits target A4 cleanly
    const { samples: otomadOut, notesUsed } = synthesizeVocalShifterSamples({
      sourceSamples: srcVoice,
      sampleRate: sr,
      sourceContour: srcContour,
      targetContour: guideContour,
      settings: {
        ...DEFAULT_VOCAL_SHIFTER_PARAMS,
        mode: 'otomad_sampler',
        autoOctaveFit: false,
        vibratoDepth: 0,
      },
    })
    expect(notesUsed.length).toBeGreaterThanOrEqual(2)
    const otoSecondHalf = otomadOut.subarray(Math.floor(1.1 * sr), Math.floor(1.6 * sr))
    const otoA4 = computeMedianVoicedHz(extractPitchContour(otoSecondHalf, sr, { hopSec: 0.03 }))
    expect(otoA4).toBeGreaterThan(425)
    expect(otoA4).toBeLessThan(455)

    // Auto-Octave Fit brings a high 523Hz melody down -12st to fit a 220Hz voice naturally
    const highGuide = guideContour.map((f) => ({ ...f, hz: f.hz * 1.6, midi: f.midi + 8 }))
    expect(computeAutoOctaveShiftSemitones(srcContour, highGuide)).toBe(-12)
  })
})

describe('AI Reference Video Scene Detection, Color Matching, and Auto-Remake Engine', () => {
  it('detects scene cuts, extracts matched color grading, and auto-generates multi-track remake timelines', async () => {
    const {
      DEFAULT_AUTO_CLONE_OPTIONS,
      analyzeRgbaFrame,
      buildAutoClonedTimeline,
      buildReferenceAnalysisFromSamples,
    } = await import('../aiVideoCloneEngine')

    const makeSolidRgba = (r: number, g: number, b: number, w = 16, h = 9) => {
      const buf = new Uint8ClampedArray(w * h * 4)
      for (let i = 0; i < w * h; i++) {
        buf[i * 4] = r
        buf[i * 4 + 1] = g
        buf[i * 4 + 2] = b
        buf[i * 4 + 3] = 255
      }
      return buf
    }

    // Simulate 3 distinct visual scenes (dark blue -> bright orange -> deep teal) over 6 seconds
    const rawColors: Array<[number, number, number]> = [
      [20, 35, 65],
      [22, 36, 68],
      [21, 35, 66],
      [230, 145, 45],
      [228, 142, 48],
      [232, 148, 44],
      [18, 88, 92],
      [20, 90, 95],
      [19, 86, 90],
    ]

    const samples = []
    let prevRgba: Uint8ClampedArray | undefined
    let prevHist: Float32Array | undefined
    for (let i = 0; i < rawColors.length; i++) {
      const [r, g, b] = rawColors[i]
      const rgba = makeSolidRgba(r, g, b)
      const s = analyzeRgbaFrame(rgba, 16, 9, i * 0.7, prevRgba, prevHist)
      samples.push(s)
      prevRgba = rgba
      prevHist = s.hist
    }

    const analysis = buildReferenceAnalysisFromSamples({
      assetId: 'ref_vid',
      name: '원본_뮤비.mp4',
      duration: 6.3,
      width: 1920,
      height: 1080,
      frames: samples,
      bpm: 128,
      beats: [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0, 5.5],
      melodyNotes: [
        { start: 0, end: 1.5, duration: 1.5, midi: 60, hz: 261.63, energy: 0.8 },
        { start: 1.5, end: 3.0, duration: 1.5, midi: 64, hz: 329.63, energy: 0.8 },
        { start: 3.0, end: 4.5, duration: 1.5, midi: 67, hz: 392.0, energy: 0.8 },
        { start: 4.5, end: 6.0, duration: 1.5, midi: 72, hz: 523.25, energy: 0.8 },
      ],
      hasAudio: false,
    })

    // Must detect all 3 distinct scenes!
    expect(analysis.scenes.length).toBe(3)
    expect(analysis.dominantPalette.length).toBeGreaterThanOrEqual(2)

    const baseProject = createEmptyProject()
    const refAsset = {
      id: 'ref_vid',
      name: '원본_뮤비.mp4',
      type: 'video' as const,
      url: '',
      duration: 6.3,
      width: 1920,
      height: 1080,
      hasAudio: false,
    }
    const srcAsset = {
      id: 'my_src',
      name: '내_영상소스.mp4',
      type: 'video' as const,
      url: '',
      duration: 8.0,
      width: 1920,
      height: 1080,
      hasAudio: false,
    }

    // Test Mode 1: style_remake clones all 3 scenes + title + motion keyframes
    const remake = buildAutoClonedTimeline({
      project: baseProject,
      referenceAnalysis: analysis,
      referenceAsset: refAsset,
      sourceAssets: [srcAsset],
      options: { ...DEFAULT_AUTO_CLONE_OPTIONS, mode: 'style_remake' },
    })
    expect(remake.generatedClipsCount).toBe(4) // 3 scene cuts + 1 opening title
    expect(remake.project.clips[0].keyframes.scaleX?.length).toBeGreaterThanOrEqual(2)

    // Test Mode 2: otomad_remix generates rhythm-synced note cuts with mirror flip
    const otomad = buildAutoClonedTimeline({
      project: baseProject,
      referenceAnalysis: analysis,
      referenceAsset: refAsset,
      sourceAssets: [srcAsset],
      options: { ...DEFAULT_AUTO_CLONE_OPTIONS, mode: 'otomad_remix' },
    })
    expect(otomad.project.clips.length).toBe(5) // 4 melody note cuts + 1 title
    expect(otomad.project.clips[0].transform.scaleX).toBeGreaterThan(0)
    expect(otomad.project.clips[1].transform.scaleX).toBeLessThan(0) // Alternating YTPMV flip!
  })
})


