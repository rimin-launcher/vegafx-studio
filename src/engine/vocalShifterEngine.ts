import type { EditorProject, MediaAsset, TimelineClip } from '../types/editor'
import {
  createDefaultAudioSettings,
  createDefaultEffects,
  createDefaultTransform,
} from '../types/editor'
import { analyzeAudioSamples, extractWaveform } from './aiAudioEngine'
import { encodeAudioBufferToWav, mixToMono, studioAudioEngine } from './audioEngine'

export type VocalTuneMode = 'pitch_transfer' | 'otomad_sampler'
export type GuideMelodyPreset = 'guide_track' | 'twinkle' | 'canon' | 'scale_c'

export interface PitchFrame {
  /** Time in seconds */
  time: number
  /** Detected frequency in Hz (0 if unvoiced/silent) */
  hz: number
  /** Continuous MIDI note number (e.g., 60 = C4, 69 = A4), 0 if unvoiced */
  midi: number
  /** RMS frame energy [0..1] */
  energy: number
  voiced: boolean
}

export interface MelodyNote {
  start: number
  end: number
  duration: number
  midi: number
  hz: number
  energy: number
}

export interface PitchMark {
  /** Sample index of glottal epoch peak (or frame center if unvoiced) */
  pos: number
  /** Local fundamental period in samples */
  period: number
  voiced: boolean
  hz: number
}

export interface VocalShifterParams {
  mode: VocalTuneMode
  /** 0..1: how strongly source pitch snaps to guide melody (1 = full VocalShifter paste) */
  pitchStrength: number
  /** 0..1: flattens pitch wobble toward exact semitone / straight line */
  flattenAmount: number
  /** Automatically shifts melody by whole octaves to match speaker's natural vocal range */
  autoOctaveFit: boolean
  /** Global transpose in semitones (-12..+12) */
  transposeSemitones: number
  /** Formant / timbre shift (-12..+12, VocalShifter FOR tab: 0 = natural formant preservation) */
  formantShift: number
  /** Time stretch multiplier (0.5..2.0, VocalShifter TIME tab) */
  timeStretch: number
  /** Breathiness / softness (-100..0, VocalShifter BRE tab) */
  breathiness: number
  /** Vibrato depth in semitones (0..1.2, VocalShifter Ctrl+B) */
  vibratoDepth: number
  /** Vibrato rate in Hz (3..9) */
  vibratoRateHz: number
  /** When true with a video source, generates rhythm-synced YTPMV video cuts */
  syncVideoCuts: boolean
  /** Output duration cap in seconds */
  maxDurationSec?: number
}

export const DEFAULT_VOCAL_SHIFTER_PARAMS: VocalShifterParams = {
  mode: 'pitch_transfer',
  pitchStrength: 1.0,
  flattenAmount: 0.85,
  autoOctaveFit: true,
  transposeSemitones: 0,
  formantShift: 0,
  timeStretch: 1.0,
  breathiness: -20,
  vibratoDepth: 0.12,
  vibratoRateHz: 5.4,
  syncVideoCuts: true,
}

export function hzToMidi(hz: number): number {
  if (hz <= 1) return 0
  return 69 + 12 * Math.log2(hz / 440)
}

export function midiToHz(midi: number): number {
  if (midi <= 0) return 0
  return 440 * Math.pow(2, (midi - 69) / 12)
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

export function midiToNoteName(midi: number): string {
  if (midi <= 0) return '--'
  const rounded = Math.round(midi)
  const octave = Math.floor(rounded / 12) - 1
  const name = NOTE_NAMES[((rounded % 12) + 12) % 12]
  return `${name}${octave}`
}

/**
 * Generates clean built-in reference melody contours (C major scale, Twinkle Star, Canon)
 * so users can immediately verify & audition their voice singing recognizable tunes.
 */
export function buildPresetMelodyContour(
  preset: Exclude<GuideMelodyPreset, 'guide_track'>,
  durationSec = 8,
  hopSec = 0.035
): PitchFrame[] {
  const sequences: Record<Exclude<GuideMelodyPreset, 'guide_track'>, Array<{ midi: number; dur: number }>> = {
    scale_c: [
      { midi: 60, dur: 0.65 },
      { midi: 62, dur: 0.65 },
      { midi: 64, dur: 0.65 },
      { midi: 65, dur: 0.65 },
      { midi: 67, dur: 0.65 },
      { midi: 69, dur: 0.65 },
      { midi: 71, dur: 0.65 },
      { midi: 72, dur: 0.9 },
    ],
    twinkle: [
      { midi: 60, dur: 0.48 },
      { midi: 60, dur: 0.48 },
      { midi: 67, dur: 0.48 },
      { midi: 67, dur: 0.48 },
      { midi: 69, dur: 0.48 },
      { midi: 69, dur: 0.48 },
      { midi: 67, dur: 0.92 },
      { midi: 65, dur: 0.48 },
      { midi: 65, dur: 0.48 },
      { midi: 64, dur: 0.48 },
      { midi: 64, dur: 0.48 },
      { midi: 62, dur: 0.48 },
      { midi: 62, dur: 0.48 },
      { midi: 60, dur: 0.96 },
    ],
    canon: [
      { midi: 76, dur: 0.65 },
      { midi: 74, dur: 0.65 },
      { midi: 72, dur: 0.65 },
      { midi: 71, dur: 0.65 },
      { midi: 69, dur: 0.65 },
      { midi: 67, dur: 0.65 },
      { midi: 69, dur: 0.65 },
      { midi: 71, dur: 0.65 },
      { midi: 72, dur: 1.1 },
    ],
  }

  const seq = sequences[preset]
  const totalLen = Math.min(durationSec, seq.reduce((s, n) => s + n.dur, 0))
  const frames: PitchFrame[] = []
  let t = 0
  while (t <= totalLen) {
    let acc = 0
    let activeMidi = 0
    for (const item of seq) {
      if (t >= acc && t < acc + item.dur - 0.04) {
        activeMidi = item.midi
        break
      }
      acc += item.dur
    }
    frames.push({
      time: Math.round(t * 1000) / 1000,
      midi: activeMidi,
      hz: activeMidi > 0 ? midiToHz(activeMidi) : 0,
      energy: activeMidi > 0 ? 0.85 : 0,
      voiced: activeMidi > 0,
    })
    t += hopSec
  }
  return frames
}

/**
 * 2nd-order Biquad filter helper (Butterworth HPF / LPF) for clean melody band isolation
 * and smooth fundamental extraction prior to epoch detection.
 */
function applyBiquadFilter(
  samples: Float32Array,
  sampleRate: number,
  type: 'highpass' | 'lowpass',
  cutoffHz: number,
  q = 0.7071
): Float32Array {
  const out = new Float32Array(samples.length)
  const w0 = (2 * Math.PI * Math.max(20, Math.min(sampleRate * 0.45, cutoffHz))) / sampleRate
  const cosW0 = Math.cos(w0)
  const sinW0 = Math.sin(w0)
  const alpha = sinW0 / (2 * q)

  let b0 = 0
  let b1 = 0
  let b2 = 0
  if (type === 'lowpass') {
    b0 = (1 - cosW0) / 2
    b1 = 1 - cosW0
    b2 = (1 - cosW0) / 2
  } else {
    b0 = (1 + cosW0) / 2
    b1 = -(1 + cosW0)
    b2 = (1 + cosW0) / 2
  }
  const a0 = 1 + alpha
  const a1 = -2 * cosW0
  const a2 = 1 - alpha

  const nb0 = b0 / a0
  const nb1 = b1 / a0
  const nb2 = b2 / a0
  const na1 = a1 / a0
  const na2 = a2 / a0

  let x1 = 0
  let x2 = 0
  let y1 = 0
  let y2 = 0
  for (let i = 0; i < samples.length; i++) {
    const x0 = samples[i]
    const y0 = nb0 * x0 + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2
    x2 = x1
    x1 = x0
    y2 = y1
    y1 = y0
    out[i] = y0
  }
  return out
}

/**
 * YIN fundamental frequency estimator on a single frame.
 */
export function estimatePitchYin(
  frame: Float32Array,
  sampleRate: number,
  minHz = 80,
  maxHz = 950,
  threshold = 0.18
): { hz: number; confidence: number } {
  const halfLen = Math.floor(frame.length / 2)
  const minTau = Math.max(2, Math.floor(sampleRate / maxHz))
  const maxTau = Math.min(halfLen - 2, Math.ceil(sampleRate / minHz))
  if (maxTau <= minTau) return { hz: 0, confidence: 0 }

  let sumSq = 0
  for (let i = 0; i < frame.length; i++) sumSq += frame[i] * frame[i]
  const rms = Math.sqrt(sumSq / frame.length)
  if (rms < 0.012) return { hz: 0, confidence: 0 }

  const cmndf = new Float32Array(maxTau + 1)
  cmndf[0] = 1
  let runningSum = 0

  for (let tau = 1; tau <= maxTau; tau++) {
    let diffSum = 0
    for (let j = 0; j < halfLen; j++) {
      const d = frame[j] - frame[j + tau]
      diffSum += d * d
    }
    runningSum += diffSum
    cmndf[tau] = runningSum > 1e-9 ? (diffSum * tau) / runningSum : 1
  }

  let bestTau = -1
  for (let tau = minTau; tau < maxTau; tau++) {
    if (cmndf[tau] < threshold) {
      while (tau + 1 < maxTau && cmndf[tau + 1] < cmndf[tau]) {
        tau++
      }
      bestTau = tau
      break
    }
  }

  if (bestTau === -1) {
    let minVal = 1
    for (let tau = minTau; tau < maxTau; tau++) {
      if (cmndf[tau] < minVal) {
        minVal = cmndf[tau]
        bestTau = tau
      }
    }
    if (minVal > 0.36) return { hz: 0, confidence: 0 }
  }

  const prev = cmndf[Math.max(1, bestTau - 1)]
  const curr = cmndf[bestTau]
  const next = cmndf[Math.min(maxTau, bestTau + 1)]
  const denom = 2 * (2 * curr - next - prev)
  const refinedTau = Math.abs(denom) > 1e-7 ? bestTau + (next - prev) / denom : bestTau
  if (refinedTau <= 0) return { hz: 0, confidence: 0 }

  return {
    hz: sampleRate / refinedTau,
    confidence: Math.max(0, Math.min(1, 1 - curr)),
  }
}

/**
 * Extracts a clean, octave-stabilized pitch contour (F0 / MIDI curve) across PCM samples.
 * Uses 2nd-order Butterworth vocal bandpass filtering, 5-point median smoothing, and
 * octave-continuity correction so extracted melodies never zigzag wildly!
 */
export function extractPitchContour(
  samples: Float32Array,
  sampleRate: number,
  options: { hopSec?: number; isolateMelody?: boolean; maxSec?: number } = {}
): PitchFrame[] {
  const safeRate = Math.max(8000, sampleRate || 44100)
  const hopSec = options.hopSec ?? 0.03
  const maxSamples = options.maxSec
    ? Math.min(samples.length, Math.floor(options.maxSec * safeRate))
    : samples.length

  const slice = samples.subarray(0, maxSamples)
  // For full songs (music with kick/bass/hi-hat), isolate the vocal/lead melody band (190Hz..1450Hz)
  // For clean dialogue/voice, gentle high-pass (75Hz) + low-pass (1400Hz) removes rumble & sibilants
  const working = options.isolateMelody
    ? applyBiquadFilter(applyBiquadFilter(slice, safeRate, 'highpass', 195), safeRate, 'lowpass', 1450)
    : applyBiquadFilter(applyBiquadFilter(slice, safeRate, 'highpass', 75), safeRate, 'lowpass', 1400)

  const minHz = options.isolateMelody ? 175 : 80
  const maxHz = options.isolateMelody ? 920 : 620
  const winSize = Math.min(2048, Math.max(1024, Math.floor(safeRate * 0.046)))
  const hopSize = Math.max(256, Math.floor(safeRate * hopSec))
  const rawFrames: PitchFrame[] = []
  const frameBuf = new Float32Array(winSize)

  for (let pos = 0; pos + winSize <= working.length; pos += hopSize) {
    let sq = 0
    for (let i = 0; i < winSize; i++) {
      const v = working[pos + i]
      frameBuf[i] = v
      sq += v * v
    }
    const rms = Math.sqrt(sq / winSize)
    const { hz } = estimatePitchYin(frameBuf, safeRate, minHz, maxHz, 0.19)
    const midi = hz > 0 ? hzToMidi(hz) : 0
    rawFrames.push({
      time: Math.round((pos / safeRate) * 1000) / 1000,
      hz,
      midi,
      energy: Math.min(1, rms * 3.5),
      voiced: hz > 0,
    })
  }

  // Pass 1: Compute global median voiced MIDI so we can fold stray +/-12st octave glitches cleanly
  const allVoicedMidis = rawFrames.filter((f) => f.voiced && f.midi > 0).map((f) => f.midi)
  allVoicedMidis.sort((a, b) => a - b)
  const globalMedianMidi =
    allVoicedMidis.length > 0 ? allVoicedMidis[Math.floor(allVoicedMidis.length / 2)] : 64

  // Pass 2: Octave-continuity stabilizer (pulls stray 1-octave jumps toward local/global contour)
  let runningMidi = globalMedianMidi
  const octaveFixed = rawFrames.map((f) => {
    if (!f.voiced || f.midi <= 0) return f
    let m = f.midi
    while (m - runningMidi > 8.5 && m - 12 >= 42) m -= 12
    while (runningMidi - m > 8.5 && m + 12 <= 84) m += 12
    runningMidi = runningMidi * 0.65 + m * 0.35
    return { ...f, midi: m, hz: midiToHz(m) }
  })

  // Pass 3: 5-point median filter on voiced frames to eliminate transient jitter
  return octaveFixed.map((f, idx) => {
    if (!f.voiced) return f
    const neighbors: number[] = []
    for (let k = Math.max(0, idx - 2); k <= Math.min(octaveFixed.length - 1, idx + 2); k++) {
      if (octaveFixed[k].voiced) neighbors.push(octaveFixed[k].midi)
    }
    if (neighbors.length >= 3) {
      neighbors.sort((a, b) => a - b)
      const medMidi = neighbors[Math.floor(neighbors.length / 2)]
      return {
        ...f,
        midi: Math.round(medMidi * 100) / 100,
        hz: midiToHz(medMidi),
      }
    }
    return {
      ...f,
      midi: Math.round(f.midi * 100) / 100,
    }
  })
}

/**
 * Segments a continuous pitch contour into clean discrete musical notes.
 */
export function segmentContourToNotes(contour: PitchFrame[], minNoteDurSec = 0.09): MelodyNote[] {
  const notes: MelodyNote[] = []
  let activeStart = -1
  let midiSum = 0
  let energySum = 0
  let count = 0
  let anchorSemi = 0

  const flush = (endTime: number) => {
    if (count > 0 && endTime - activeStart >= minNoteDurSec) {
      const avgMidi = Math.round(midiSum / count)
      notes.push({
        start: Math.round(activeStart * 1000) / 1000,
        end: Math.round(endTime * 1000) / 1000,
        duration: Math.round((endTime - activeStart) * 1000) / 1000,
        midi: avgMidi,
        hz: midiToHz(avgMidi),
        energy: Math.min(1, energySum / count),
      })
    }
    activeStart = -1
    midiSum = 0
    energySum = 0
    count = 0
  }

  const hopEst =
    contour.length >= 2 ? Math.max(0.02, contour[1].time - contour[0].time) : 0.03

  for (let i = 0; i < contour.length; i++) {
    const f = contour[i]
    if (!f.voiced || f.midi <= 0) {
      flush(f.time)
      continue
    }
    const semi = Math.round(f.midi)
    if (activeStart < 0) {
      activeStart = f.time
      anchorSemi = semi
      midiSum = f.midi
      energySum = f.energy
      count = 1
    } else if (Math.abs(semi - anchorSemi) <= 0.85) {
      midiSum += f.midi
      energySum += f.energy
      count++
    } else {
      flush(f.time)
      activeStart = f.time
      anchorSemi = semi
      midiSum = f.midi
      energySum = f.energy
      count = 1
    }
  }
  if (contour.length > 0) {
    flush(contour[contour.length - 1].time + hopEst)
  }

  return notes
}

export function computeMedianVoicedHz(contour: PitchFrame[]): number {
  const voiced = contour.filter((f) => f.voiced && f.hz > 60).map((f) => f.hz)
  if (voiced.length === 0) return 220
  voiced.sort((a, b) => a - b)
  return voiced[Math.floor(voiced.length / 2)]
}

/**
 * Computes optimal whole-octave shift (multiple of 12 semitones) so a guide melody
 * sits comfortably in the speaker's natural vocal range without changing musical key!
 */
export function computeAutoOctaveShiftSemitones(
  sourceContour: PitchFrame[],
  targetContour: PitchFrame[]
): number {
  const srcHz = computeMedianVoicedHz(sourceContour)
  const tgtHz = computeMedianVoicedHz(targetContour)
  if (srcHz <= 60 || tgtHz <= 60) return 0
  const diffSemis = hzToMidi(srcHz) - hzToMidi(tgtHz)
  const octaves = Math.round(diffSemis / 12)
  return Math.max(-24, Math.min(24, octaves * 12))
}

/**
 * Extracts pitch-synchronous glottal epoch marks (TD-PSOLA analysis marks) from source audio.
 * Finding exact positive fundamental peaks guarantees every synthesized overlap-add pulse
 * adds 100% IN PHASE — eliminating metallic buzzing and preserving natural voice formants!
 */
export function extractPitchMarks(
  samples: Float32Array,
  sampleRate: number,
  contour: PitchFrame[]
): PitchMark[] {
  const n = samples.length
  if (n === 0) return []

  const hop = contour.length >= 2 ? Math.max(0.005, contour[1].time - contour[0].time) : 0.03
  const lookup = (tSec: number): PitchFrame | null => {
    if (contour.length === 0) return null
    const idx = Math.max(0, Math.min(contour.length - 1, Math.round(tSec / hop)))
    return contour[idx]
  }

  // Low-pass smooth signal near median F0 to locate clean fundamental glottal peaks without harmonic jitter
  const medianHz = computeMedianVoicedHz(contour)
  const lpfCutoff = Math.min(900, Math.max(240, medianHz * 1.9))
  const smoothed = applyBiquadFilter(samples, sampleRate, 'lowpass', lpfCutoff)

  const marks: PitchMark[] = []
  const unvoicedHop = Math.max(128, Math.floor(sampleRate * 0.014))
  let pos = 0

  while (pos < n - 64) {
    const f = lookup(pos / sampleRate)
    if (f && f.voiced && f.hz >= 65 && f.hz <= 950) {
      const nomPeriod = Math.max(20, Math.min(Math.floor(sampleRate / 65), Math.round(sampleRate / f.hz)))
      const searchStart = Math.min(n - 1, pos + Math.floor(nomPeriod * 0.65))
      const searchEnd = Math.min(n - 1, pos + Math.ceil(nomPeriod * 1.35))

      let peakIdx = Math.min(n - 1, pos + nomPeriod)
      let maxVal = -Infinity
      for (let i = searchStart; i <= searchEnd; i++) {
        if (smoothed[i] > maxVal) {
          maxVal = smoothed[i]
          peakIdx = i
        }
      }

      // Snap to exact nearby waveform maximum within +/- 15% of period for rock-solid phase lock
      const refineRad = Math.max(4, Math.floor(nomPeriod * 0.14))
      let exactPeak = peakIdx
      let bestRaw = -Infinity
      for (let i = Math.max(0, peakIdx - refineRad); i <= Math.min(n - 1, peakIdx + refineRad); i++) {
        if (samples[i] > bestRaw) {
          bestRaw = samples[i]
          exactPeak = i
        }
      }

      const actualPeriod = Math.max(
        Math.floor(nomPeriod * 0.6),
        Math.min(Math.ceil(nomPeriod * 1.4), exactPeak - pos || nomPeriod)
      )
      marks.push({
        pos: exactPeak,
        period: actualPeriod,
        voiced: true,
        hz: sampleRate / actualPeriod,
      })
      pos = exactPeak
    } else {
      const nextPos = pos + unvoicedHop
      marks.push({
        pos,
        period: unvoicedHop,
        voiced: false,
        hz: 0,
      })
      pos = nextPos
    }
  }

  return marks
}

function sampleLinear(src: Float32Array, index: number): number {
  if (index <= 0) return src[0] || 0
  if (index >= src.length - 1) return src[src.length - 1] || 0
  const i0 = Math.floor(index)
  const frac = index - i0
  return src[i0] * (1 - frac) + src[i0 + 1] * frac
}

/**
 * Finds the nearest pitch mark to `srcPos` via binary search.
 */
function findNearestMark(marks: PitchMark[], srcPos: number): PitchMark {
  let lo = 0
  let hi = marks.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (marks[mid].pos < srcPos) lo = mid + 1
    else hi = mid
  }
  if (lo > 0 && Math.abs(marks[lo - 1].pos - srcPos) < Math.abs(marks[lo].pos - srcPos)) {
    return marks[lo - 1]
  }
  return marks[lo]
}

/**
 * Finds the cleanest sustained voiced region inside source marks (used for OtoMAD Note Sampler).
 */
function findBestVoicedMarkRange(
  samples: Float32Array,
  sampleRate: number,
  marks: PitchMark[]
): { startMarkIdx: number; endMarkIdx: number } {
  const voicedIndices = marks
    .map((m, idx) => ({ m, idx }))
    .filter((item) => item.m.voiced)

  if (voicedIndices.length === 0) {
    return { startMarkIdx: 0, endMarkIdx: Math.max(0, marks.length - 1) }
  }

  // Score each voiced mark by local RMS energy to pick the clearest vowel nucleus
  let bestIdx = voicedIndices[0].idx
  let bestEnergy = -1
  for (const { m, idx } of voicedIndices) {
    const rad = Math.min(256, m.period)
    let sq = 0
    let cnt = 0
    for (let i = Math.max(0, m.pos - rad); i < Math.min(samples.length, m.pos + rad); i++) {
      sq += samples[i] * samples[i]
      cnt++
    }
    const rms = cnt > 0 ? Math.sqrt(sq / cnt) : 0
    if (rms > bestEnergy) {
      bestEnergy = rms
      bestIdx = idx
    }
  }

  // Expand around bestIdx across contiguous voiced marks (~0.25s vowel body)
  const maxSpanSamples = Math.floor(sampleRate * 0.28)
  let startIdx = bestIdx
  let endIdx = bestIdx
  while (
    startIdx > 0 &&
    marks[startIdx - 1].voiced &&
    marks[bestIdx].pos - marks[startIdx - 1].pos < maxSpanSamples * 0.4
  ) {
    startIdx--
  }
  while (
    endIdx + 1 < marks.length &&
    marks[endIdx + 1].voiced &&
    marks[endIdx + 1].pos - marks[startIdx].pos < maxSpanSamples
  ) {
    endIdx++
  }

  return { startMarkIdx: startIdx, endMarkIdx: endIdx }
}

/**
 * Applies smooth VocalShifter BRE softening filter in-place (optional gentle vocal warmth).
 */
function applyBreathinessSoften(buf: Float32Array, sampleRate: number, breathiness: number): void {
  if (breathiness >= -5) return
  const amt = Math.min(1, Math.abs(breathiness) / 100)
  const cutoffHz = 9200 - amt * 4800
  const lpf = applyBiquadFilter(buf, sampleRate, 'lowpass', cutoffHz)
  const blend = amt * 0.55
  for (let i = 0; i < buf.length; i++) {
    buf[i] = buf[i] * (1 - blend) + lpf[i] * blend
  }
}

/**
 * Places a single pitch-synchronous Hann-windowed vocal pulse (TD-PSOLA grain) into `out`.
 * Keeping formantRatio = 1.0 preserves the speaker's real voice formants (no chipmunk effect!),
 * while varying pulse spacing `targetPeriod` synthesizes dead-on exact musical pitches with
 * ZERO phase cancellation!
 */
function overlapAddPsolaGrain(
  sourceSamples: Float32Array,
  out: Float32Array,
  normAccum: Float32Array,
  centerSrc: number,
  centerOut: number,
  halfWidth: number,
  formantRatio: number,
  gain: number
): void {
  const hw = Math.max(12, Math.round(halfWidth))
  const outCenterInt = Math.round(centerOut)
  for (let k = -hw; k <= hw; k++) {
    const oi = outCenterInt + k
    if (oi < 0 || oi >= out.length) continue
    const w = 0.5 * (1 + Math.cos((Math.PI * k) / hw))
    const srcIdx = centerSrc + k * formantRatio
    const sample =
      srcIdx >= 0 && srcIdx < sourceSamples.length - 1 ? sampleLinear(sourceSamples, srcIdx) : 0
    out[oi] += sample * w * gain
    normAccum[oi] += w
  }
}

/**
 * Core TD-PSOLA VocalShifter / OtoMAD Pitch-Singing Synthesizer!
 *
 * - `pitch_transfer` mode (VocalShifter PIT Copy->Paste):
 *   Uses true Pitch-Synchronous Overlap-Add (TD-PSOLA) centered on glottal peaks so the
 *   source voice sings the target melody with exact Hz pitch accuracy, natural formants,
 *   crisp consonants, and zero metallic buzzing!
 * - `otomad_sampler` mode (OtoMAD / YTPMV Note Instrument):
 *   Loops smoothly (ping-pong) over the source's clearest voiced vowel epochs via TD-PSOLA,
 *   singing every extracted melody note cleanly in tune like UTAU / VocalShifter!
 */
export function synthesizeVocalShifterSamples(params: {
  sourceSamples: Float32Array
  sampleRate: number
  sourceContour: PitchFrame[]
  targetContour: PitchFrame[]
  settings: VocalShifterParams
}): { samples: Float32Array; notesUsed: MelodyNote[]; appliedOctaveShift: number } {
  const { sourceSamples, sampleRate, sourceContour, targetContour, settings } = params
  const safeRate = Math.max(8000, sampleRate || 44100)
  const notes = segmentContourToNotes(targetContour, 0.08)

  const marks = extractPitchMarks(sourceSamples, safeRate, sourceContour)
  if (marks.length === 0) {
    return { samples: new Float32Array(1024), notesUsed: notes, appliedOctaveShift: 0 }
  }

  const targetDurFromContour =
    targetContour.length > 0 ? targetContour[targetContour.length - 1].time + 0.1 : sourceSamples.length / safeRate
  const stretch = Math.max(0.5, Math.min(2.0, settings.timeStretch || 1))
  const desiredDur =
    settings.mode === 'otomad_sampler'
      ? Math.max(1.0, Math.min(settings.maxDurationSec ?? 24, targetDurFromContour))
      : Math.max(
          0.5,
          Math.min(
            settings.maxDurationSec ?? 24,
            Math.max((sourceSamples.length / safeRate) * stretch, targetDurFromContour)
          )
        )

  const outLen = Math.max(1024, Math.floor(desiredDur * safeRate))
  const out = new Float32Array(outLen)
  const normAccum = new Float32Array(outLen)

  const autoOctShift = settings.autoOctaveFit
    ? computeAutoOctaveShiftSemitones(sourceContour, targetContour)
    : 0
  const totalTranspose = (settings.transposeSemitones || 0) + autoOctShift
  const formantRatio = Math.pow(2, Math.max(-12, Math.min(12, settings.formantShift || 0)) / 12)

  const hopTarget =
    targetContour.length >= 2 ? Math.max(0.005, targetContour[1].time - targetContour[0].time) : 0.03
  const lookupTarget = (tSec: number): PitchFrame | null => {
    if (targetContour.length === 0) return null
    const idx = Math.max(0, Math.min(targetContour.length - 1, Math.round(tSec / hopTarget)))
    return targetContour[idx]
  }

  if (settings.mode === 'otomad_sampler') {
    // Mode B: TD-PSOLA OtoMAD Singing Sampler (ping-pong over vowel glottal marks -> 0 clicks, exact pitch!)
    const { startMarkIdx, endMarkIdx } = findBestVoicedMarkRange(sourceSamples, safeRate, marks)
    const spanCount = Math.max(1, endMarkIdx - startMarkIdx + 1)
    const activeNotes =
      notes.length > 0
        ? notes
        : [
            {
              start: 0,
              end: Math.min(desiredDur, 2),
              duration: Math.min(desiredDur, 2),
              midi: 60,
              hz: midiToHz(60),
              energy: 0.8,
            },
          ]

    for (const note of activeNotes) {
      const noteStartSample = Math.floor(note.start * safeRate)
      const noteLenSamples = Math.max(256, Math.floor(note.duration * safeRate))
      if (noteStartSample >= outLen) continue

      const attackSamples = Math.min(Math.floor(safeRate * 0.018), Math.floor(noteLenSamples * 0.25))
      const releaseSamples = Math.min(Math.floor(safeRate * 0.04), Math.floor(noteLenSamples * 0.35))

      let localPos = 0
      let stepIdx = 0

      while (localPos < noteLenSamples) {
        const absOutPos = noteStartSample + localPos
        if (absOutPos >= outLen) break

        const tNote = localPos / safeRate
        const vibSemis =
          settings.vibratoDepth > 0.01 && tNote > 0.1
            ? Math.sin(2 * Math.PI * settings.vibratoRateHz * tNote) * settings.vibratoDepth
            : 0
        const targetMidi = Math.max(36, Math.min(86, note.midi + totalTranspose + vibSemis))
        const targetHz = midiToHz(targetMidi)
        const targetPeriod = Math.max(24, safeRate / targetHz)

        // Smooth ping-pong index through vowel epochs so sustained notes never click or reset!
        let offset = 0
        if (spanCount > 1) {
          const cycle = (spanCount - 1) * 2
          const phase = stepIdx % cycle
          offset = phase < spanCount ? phase : cycle - phase
        }
        const mark = marks[startMarkIdx + offset]

        let adsr = 1
        if (localPos < attackSamples) adsr = localPos / Math.max(1, attackSamples)
        else if (localPos > noteLenSamples - releaseSamples) {
          adsr = Math.max(0, (noteLenSamples - localPos) / Math.max(1, releaseSamples))
        }

        const halfW = Math.min(mark.period * 1.05, Math.max(targetPeriod * 0.95, mark.period * 0.85))
        overlapAddPsolaGrain(
          sourceSamples,
          out,
          normAccum,
          mark.pos,
          absOutPos,
          halfW,
          formantRatio,
          adsr * (0.6 + note.energy * 0.4)
        )

        localPos += targetPeriod
        stepIdx++
      }
    }
  } else {
    // Mode A: True TD-PSOLA Dialogue Pitch Transfer (VocalShifter PIT Paste!)
    let lastValidMidi = computeMedianVoicedHz(targetContour) > 60 ? hzToMidi(computeMedianVoicedHz(targetContour)) : 60
    let synPos = 0

    while (synPos < outLen) {
      const outTimeSec = synPos / safeRate
      const srcPos = (synPos / stretch) % Math.max(1, sourceSamples.length)
      const mark = findNearestMark(marks, srcPos)

      if (!mark.voiced) {
        // Keep unvoiced consonants (s, t, k, breaths) & silence 100% crisp without pitch warble
        overlapAddPsolaGrain(
          sourceSamples,
          out,
          normAccum,
          mark.pos,
          synPos,
          mark.period,
          1.0,
          1.0
        )
        synPos += Math.max(64, mark.period)
        continue
      }

      const tgtFrame = lookupTarget(outTimeSec)
      if (tgtFrame && tgtFrame.voiced && tgtFrame.midi > 0) {
        lastValidMidi = tgtFrame.midi
      }

      let targetMidi = lastValidMidi
      if (settings.flattenAmount > 0.01) {
        const nearestSemi = Math.round(targetMidi)
        targetMidi = targetMidi * (1 - settings.flattenAmount) + nearestSemi * settings.flattenAmount
      }
      targetMidi += totalTranspose

      if (settings.vibratoDepth > 0.01) {
        targetMidi += Math.sin(2 * Math.PI * settings.vibratoRateHz * outTimeSec) * settings.vibratoDepth
      }

      const srcMidi = hzToMidi(mark.hz)
      const blendedMidi = Math.max(
        36,
        Math.min(86, srcMidi + (targetMidi - srcMidi) * settings.pitchStrength)
      )
      const targetHz = midiToHz(blendedMidi)
      const targetPeriod = Math.max(24, safeRate / targetHz)

      // Clamp window width cleanly so high shifts never smear and low shifts keep natural pulse shape
      const halfW = Math.max(
        Math.min(mark.period, targetPeriod * 1.15),
        Math.min(mark.period * 1.05, targetPeriod * 1.35)
      )

      overlapAddPsolaGrain(
        sourceSamples,
        out,
        normAccum,
        mark.pos,
        synPos,
        halfW,
        formantRatio,
        1.0
      )

      synPos += targetPeriod
    }
  }

  // Smooth overlap normalization (prevents gain surges when pitching up without boosting quiet gaps)
  for (let i = 0; i < outLen; i++) {
    if (normAccum[i] > 1.0) {
      out[i] /= normAccum[i]
    }
  }

  // Apply VocalShifter BRE softening if requested
  applyBreathinessSoften(out, safeRate, settings.breathiness)

  // Clean normalization to -1.5 dBFS headroom
  let finalPeak = 1e-4
  for (let i = 0; i < outLen; i++) {
    const a = Math.abs(out[i])
    if (a > finalPeak) finalPeak = a
  }
  const normGain = Math.min(2.6, 0.84 / finalPeak)
  for (let i = 0; i < outLen; i++) {
    out[i] = Math.max(-0.98, Math.min(0.98, out[i] * normGain))
  }

  return { samples: out, notesUsed: notes, appliedOctaveShift: autoOctShift }
}

/**
 * End-to-end Web Audio helper: synthesizes the TD-PSOLA tuned WAV asset, registers it into
 * studioAudioEngine, and returns a ready-to-insert MediaAsset + TimelineClip (+ optional YTPMV video clips).
 */
export function buildTunedVocalTrack(params: {
  project: EditorProject
  sourceClip: TimelineClip
  guideClip: TimelineClip | null
  customTargetContour?: PitchFrame[]
  settings: VocalShifterParams
}): {
  asset: MediaAsset
  audioClip: TimelineClip
  syncedVideoClips: TimelineClip[]
  notesCount: number
  appliedOctaveShift: number
} | null {
  const { project, sourceClip, guideClip, customTargetContour, settings } = params
  if (!sourceClip.assetId) return null

  const srcBuf = studioAudioEngine.getBuffer(sourceClip.assetId)
  if (!srcBuf) return null

  const guideBuf = guideClip?.assetId ? studioAudioEngine.getBuffer(guideClip.assetId) : undefined
  const sr = srcBuf.sampleRate
  const srcMono = mixToMono(srcBuf)
  const targetMaxDur = Math.min(20, guideClip?.duration ?? sourceClip.duration)

  const srcContour = extractPitchContour(srcMono, sr, {
    hopSec: 0.03,
    isolateMelody: false,
    maxSec: Math.min(20, sourceClip.duration),
  })

  const targetContour =
    customTargetContour && customTargetContour.length > 0
      ? customTargetContour
      : guideBuf
        ? extractPitchContour(mixToMono(guideBuf), guideBuf.sampleRate, {
            hopSec: 0.03,
            isolateMelody: true,
            maxSec: targetMaxDur,
          })
        : buildPresetMelodyContour('twinkle', targetMaxDur)

  const { samples, notesUsed, appliedOctaveShift } = synthesizeVocalShifterSamples({
    sourceSamples: srcMono,
    sampleRate: sr,
    sourceContour: srcContour,
    targetContour,
    settings: {
      ...settings,
      maxDurationSec: targetMaxDur,
    },
  })

  const ctx = studioAudioEngine.ensureContext()
  const outBuf = ctx.createBuffer(2, samples.length, sr)
  outBuf.getChannelData(0).set(samples)
  outBuf.getChannelData(1).set(samples)

  const assetId = `asset_vocaltune_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`
  studioAudioEngine.registerBuffer(assetId, outBuf)

  const wavBlob = new Blob([encodeAudioBufferToWav(outBuf)], { type: 'audio/wav' })
  const url = URL.createObjectURL(wavBlob)
  const waveform = extractWaveform(samples, 180)
  const aiProfile = analyzeAudioSamples(samples, sr)

  const modeLabel = settings.mode === 'otomad_sampler' ? '음MAD합성' : 'AI음조절'
  const cleanSrcName = sourceClip.name.replace(/\.[^/.]+$/, '').slice(0, 16)
  const assetName = `${cleanSrcName}_${modeLabel}.wav`

  const asset: MediaAsset = {
    id: assetId,
    name: assetName,
    type: 'audio',
    url,
    duration: outBuf.duration,
    sampleRate: sr,
    waveform,
    hasAudio: true,
    aiProfile,
  }

  const targetAudioTrack =
    project.tracks.find((t) => t.type === 'audio' && t.id !== guideClip?.trackId && !t.locked) ||
    project.tracks.find((t) => t.type === 'audio' && !t.locked) ||
    project.tracks[0]

  const startOffset = guideClip ? guideClip.startTime : sourceClip.startTime

  const audioClip: TimelineClip = {
    id: `clip_vt_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    trackId: targetAudioTrack.id,
    assetId,
    kind: 'audio',
    name: assetName,
    startTime: startOffset,
    duration: Math.min(targetMaxDur, outBuf.duration),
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
      volume: 1.05,
      aiAutoAdjusted: true,
      aiNotes: [
        `TD-PSOLA ${modeLabel}: ${notesUsed.length}개 멜로디 음정 합성${
          appliedOctaveShift !== 0 ? ` (자연 음역 자동 옥타브 ${appliedOctaveShift > 0 ? '+' : ''}${appliedOctaveShift}st)` : ''
        }`,
        `포먼트(FOR) ${settings.formantShift > 0 ? '+' : ''}${settings.formantShift} · 평탄화 ${Math.round(settings.flattenAmount * 100)}% · 바이브라토 ${settings.vibratoDepth.toFixed(2)}st`,
      ],
    },
    keyframes: {},
    aiProfile,
  }

  const syncedVideoClips: TimelineClip[] = []
  if (settings.syncVideoCuts && sourceClip.kind === 'video' && sourceClip.assetId && notesUsed.length > 0) {
    const videoTrack =
      project.tracks.find((t) => t.type === 'video' && !t.locked) || project.tracks[0]
    const cappedNotes = notesUsed.slice(0, 32)
    cappedNotes.forEach((n, idx) => {
      const pitchNorm = Math.max(-1, Math.min(1, (n.midi - 60) / 14))
      syncedVideoClips.push({
        id: `clip_ytpmv_${Date.now()}_${idx}`,
        trackId: videoTrack.id,
        assetId: sourceClip.assetId,
        kind: 'video',
        name: `${cleanSrcName} [${midiToNoteName(n.midi)}]`,
        startTime: Math.round((startOffset + n.start) * 1000) / 1000,
        duration: Math.max(0.1, n.duration),
        trimStart: sourceClip.trimStart,
        sourceDuration: sourceClip.sourceDuration,
        transform: {
          ...createDefaultTransform(project.width, project.height),
          scaleX: idx % 2 === 0 ? 1.04 : -1.04,
          scaleY: 1.04 + pitchNorm * 0.06,
        },
        effects: {
          ...createDefaultEffects(),
          hue: Math.round(pitchNorm * 30),
        },
        blendMode: 'source-over',
        transitionIn: 'none',
        transitionInDuration: 0,
        transitionOut: 'none',
        transitionOutDuration: 0,
        audio: { ...createDefaultAudioSettings(), muted: true },
        keyframes: {},
      })
    })
  }

  return {
    asset,
    audioClip,
    syncedVideoClips,
    notesCount: notesUsed.length,
    appliedOctaveShift,
  }
}
