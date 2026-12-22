import type { EditorProject, MediaAsset, TimelineClip } from '../types/editor'
import {
  createDefaultAudioSettings,
  createDefaultEffects,
  createDefaultTransform,
} from '../types/editor'
import { analyzeAudioSamples, extractWaveform } from './aiAudioEngine'
import { encodeAudioBufferToWav, mixToMono, studioAudioEngine } from './audioEngine'

export type VocalTuneMode = 'pitch_transfer' | 'otomad_sampler'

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

export interface VocalShifterParams {
  mode: VocalTuneMode
  /** 0..1: how strongly source pitch snaps to guide melody (1 = full VocalShifter paste) */
  pitchStrength: number
  /** 0..1: flattens pitch wobble toward exact semitone / straight line (VocalShifter line tool) */
  flattenAmount: number
  /** Global transpose in semitones (-12..+12) */
  transposeSemitones: number
  /** Formant / timbre shift (-12..+12, VocalShifter FOR tab) */
  formantShift: number
  /** Time stretch multiplier (0.5..2.0, VocalShifter TIME tab) */
  timeStretch: number
  /** Breathiness / softness (-100..0, VocalShifter BRE tab: -100 = smoothest/softest) */
  breathiness: number
  /** Vibrato depth in semitones (0..1.5, VocalShifter Ctrl+B) */
  vibratoDepth: number
  /** Vibrato rate in Hz (3..9) */
  vibratoRateHz: number
  /** When true in otomad_sampler mode, also generates rhythm-synced video cuts */
  syncVideoCuts: boolean
  /** Output duration cap in seconds */
  maxDurationSec?: number
}

export const DEFAULT_VOCAL_SHIFTER_PARAMS: VocalShifterParams = {
  mode: 'pitch_transfer',
  pitchStrength: 1.0,
  flattenAmount: 0.75,
  transposeSemitones: 0,
  formantShift: 0,
  timeStretch: 1.0,
  breathiness: -35,
  vibratoDepth: 0.18,
  vibratoRateHz: 5.5,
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
 * YIN fundamental frequency estimator on a single frame.
 * Accurately recovers F0 in [minHz, maxHz] even when upper harmonics dominate.
 */
export function estimatePitchYin(
  frame: Float32Array,
  sampleRate: number,
  minHz = 75,
  maxHz = 1050,
  threshold = 0.22
): { hz: number; confidence: number } {
  const halfLen = Math.floor(frame.length / 2)
  const minTau = Math.max(2, Math.floor(sampleRate / maxHz))
  const maxTau = Math.min(halfLen - 2, Math.ceil(sampleRate / minHz))
  if (maxTau <= minTau) return { hz: 0, confidence: 0 }

  // Check RMS energy first to reject silence/noise floor
  let sumSq = 0
  for (let i = 0; i < frame.length; i++) sumSq += frame[i] * frame[i]
  const rms = Math.sqrt(sumSq / frame.length)
  if (rms < 0.012) return { hz: 0, confidence: 0 }

  // Step 1 & 2: Difference function d(tau) + Cumulative Mean Normalized Difference d'(tau)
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

  // Step 3: Absolute threshold (first local minimum below threshold)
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

  // Fallback: global minimum if still reasonably periodic (for dense music mixes)
  if (bestTau === -1) {
    let minVal = 1
    for (let tau = minTau; tau < maxTau; tau++) {
      if (cmndf[tau] < minVal) {
        minVal = cmndf[tau]
        bestTau = tau
      }
    }
    if (minVal > 0.48) return { hz: 0, confidence: 0 }
  }

  // Step 4: Parabolic interpolation around bestTau for sub-sample pitch precision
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
 * Simple band-pass pre-filter (200Hz..2200Hz) to isolate vocal/lead melody from heavy kick/sub-bass
 * and hi-hat noise before YIN pitch tracking.
 */
function isolateMelodyBand(samples: Float32Array, sampleRate: number): Float32Array {
  const out = new Float32Array(samples.length)
  // 1-pole high-pass (~180Hz) + 1-pole low-pass (~2000Hz)
  const rcHp = 1 / (2 * Math.PI * 180)
  const dt = 1 / sampleRate
  const alphaHp = rcHp / (rcHp + dt)

  const rcLp = 1 / (2 * Math.PI * 2000)
  const alphaLp = dt / (rcLp + dt)

  let prevIn = 0
  let hp = 0
  let lp = 0
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i]
    hp = alphaHp * (hp + x - prevIn)
    prevIn = x
    lp = lp + alphaLp * (hp - lp)
    out[i] = lp
  }
  return out
}

/**
 * Extracts a time-aligned pitch contour (F0 / MIDI curve) across PCM samples.
 * Runs median smoothing to clean octave spikes.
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

  const working = options.isolateMelody
    ? isolateMelodyBand(samples.subarray(0, maxSamples), safeRate)
    : samples.subarray(0, maxSamples)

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
    const { hz } = estimatePitchYin(frameBuf, safeRate, 80, 1050, 0.24)
    const midi = hz > 0 ? hzToMidi(hz) : 0
    rawFrames.push({
      time: Math.round((pos / safeRate) * 1000) / 1000,
      hz,
      midi,
      energy: Math.min(1, rms * 3.2),
      voiced: hz > 0,
    })
  }

  // 3-point median smoothing on voiced MIDI values to eliminate stray octave jumps
  return rawFrames.map((f, idx) => {
    if (!f.voiced) return f
    const neighbors: number[] = []
    for (let k = Math.max(0, idx - 1); k <= Math.min(rawFrames.length - 1, idx + 1); k++) {
      if (rawFrames[k].voiced) neighbors.push(rawFrames[k].midi)
    }
    if (neighbors.length === 3) {
      neighbors.sort((a, b) => a - b)
      const medMidi = neighbors[1]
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
 * Segments a continuous pitch contour into discrete musical notes (for OtoMAD sampler & timeline notes).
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
    } else if (Math.abs(semi - anchorSemi) <= 0.75) {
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

/**
 * Computes the median fundamental frequency (Hz) of the voiced portions of a source audio clip.
 */
export function computeMedianVoicedHz(contour: PitchFrame[]): number {
  const voiced = contour.filter((f) => f.voiced && f.hz > 60).map((f) => f.hz)
  if (voiced.length === 0) return 220 // Sensible fallback A3
  voiced.sort((a, b) => a - b)
  return voiced[Math.floor(voiced.length / 2)]
}

/**
 * Finds the cleanest sustained voiced nucleus slice inside a source sample (used for OtoMAD Note Sampler).
 */
function findBestVoicedSlice(
  samples: Float32Array,
  sampleRate: number,
  sourceContour: PitchFrame[]
): { startIdx: number; length: number; baseHz: number } {
  const fallbackLen = Math.min(samples.length, Math.floor(sampleRate * 0.45))
  if (sourceContour.length === 0) {
    return { startIdx: 0, length: fallbackLen, baseHz: 220 }
  }

  // Pick the highest-energy voiced frame as the syllable nucleus
  let bestFrame = sourceContour[0]
  for (const f of sourceContour) {
    if (f.voiced && f.energy > bestFrame.energy) bestFrame = f
  }
  const centerSec = bestFrame.voiced ? bestFrame.time : 0.1
  const startSec = Math.max(0, centerSec - 0.06)
  const startIdx = Math.min(Math.max(0, Math.floor(startSec * sampleRate)), Math.max(0, samples.length - 2048))
  const maxLen = Math.min(samples.length - startIdx, Math.floor(sampleRate * 0.65))
  return {
    startIdx,
    length: Math.max(1024, maxLen),
    baseHz: bestFrame.voiced && bestFrame.hz > 65 ? bestFrame.hz : computeMedianVoicedHz(sourceContour),
  }
}

/**
 * Applies biquad spectral formant/softness shaping (VocalShifter FOR + BRE tabs) in-place.
 */
function applyFormantAndBreathiness(
  buf: Float32Array,
  sampleRate: number,
  formantShift: number,
  breathiness: number
): void {
  // 1. Formant tilt filter: positive formantShift brightens upper vocal formants, negative warms/deepens
  if (Math.abs(formantShift) > 0.25) {
    const gainDb = Math.max(-9, Math.min(9, formantShift * 0.75))
    const a = Math.pow(10, gainDb / 40)
    const w0 = (2 * Math.PI * 1600) / sampleRate
    const cosW0 = Math.cos(w0)
    const sinW0 = Math.sin(w0)
    const alpha = (sinW0 / 2) * Math.sqrt((a + 1 / a) * (1 / 0.85 - 1) + 2)
    const sqA = 2 * Math.sqrt(a) * alpha

    const b0 = a * ((a + 1) + (a - 1) * cosW0 + sqA)
    const b1 = -2 * a * ((a - 1) + (a + 1) * cosW0)
    const b2 = a * ((a + 1) + (a - 1) * cosW0 - sqA)
    const a0 = (a + 1) - (a - 1) * cosW0 + sqA
    const a1 = 2 * ((a - 1) - (a + 1) * cosW0)
    const a2 = (a + 1) - (a - 1) * cosW0 - sqA

    let x1 = 0
    let x2 = 0
    let y1 = 0
    let y2 = 0
    for (let i = 0; i < buf.length; i++) {
      const x0 = buf[i]
      const y0 = (b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0
      x2 = x1
      x1 = x0
      y2 = y1
      y1 = y0
      buf[i] = y0
    }
  }

  // 2. Breathiness / Soften (VocalShifter BRE: -100 softens harsh consonants & smooths harsh highs)
  if (breathiness < -5) {
    const amt = Math.min(1, Math.abs(breathiness) / 100)
    const cutoffHz = 9500 - amt * 5200
    const rc = 1 / (2 * Math.PI * cutoffHz)
    const dt = 1 / sampleRate
    const alpha = dt / (rc + dt)
    let lp = 0
    for (let i = 0; i < buf.length; i++) {
      lp += alpha * (buf[i] - lp)
      // Gentle soft-clipping warmth + low-pass blend
      buf[i] = Math.tanh((buf[i] * (1 - amt * 0.55) + lp * (amt * 0.55)) * 1.08)
    }
  }
}

/**
 * Samples a Float32Array with linear interpolation (safe clamped bounds).
 */
function sampleLinear(src: Float32Array, index: number): number {
  if (index <= 0) return src[0] || 0
  if (index >= src.length - 1) return src[src.length - 1] || 0
  const i0 = Math.floor(index)
  const frac = index - i0
  return src[i0] * (1 - frac) + src[i0 + 1] * frac
}

/**
 * Core VocalShifter / OtoMAD Pitch-Singing Synthesizer!
 *
 * - `pitch_transfer` mode (VocalShifter PIT Copy->Paste):
 *   Time-warps & pitch-shifts the source speech/voice frame-by-frame using 4x Hann Overlap-Add
 *   granular pitch shifting so the dialogue smoothly sings the exact guide melody contour!
 * - `otomad_sampler` mode (OtoMAD / YTPMV Note Synthesis):
 *   Slices the cleanest voiced nucleus of the source clip and plays it as a pitched vocal instrument
 *   across every detected note of the guide song!
 */
export function synthesizeVocalShifterSamples(params: {
  sourceSamples: Float32Array
  sampleRate: number
  sourceContour: PitchFrame[]
  targetContour: PitchFrame[]
  settings: VocalShifterParams
}): { samples: Float32Array; notesUsed: MelodyNote[] } {
  const { sourceSamples, sampleRate, sourceContour, targetContour, settings } = params
  const safeRate = Math.max(8000, sampleRate || 44100)
  const notes = segmentContourToNotes(targetContour, 0.08)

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
  const weightSum = new Float32Array(outLen)

  const medianSrcHz = computeMedianVoicedHz(sourceContour)
  const transposeMult = Math.pow(2, (settings.transposeSemitones || 0) / 12)

  // Helper to evaluate target MIDI at output time `tSec`
  const lookupContour = (contour: PitchFrame[], tSec: number): PitchFrame | null => {
    if (contour.length === 0) return null
    const hop = contour.length >= 2 ? Math.max(0.005, contour[1].time - contour[0].time) : 0.03
    const idx = Math.max(0, Math.min(contour.length - 1, Math.round(tSec / hop)))
    return contour[idx]
  }

  if (settings.mode === 'otomad_sampler') {
    // OtoMAD / YTPMV Note-by-Note Singing Synthesizer
    const slice = findBestVoicedSlice(sourceSamples, safeRate, sourceContour)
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
              energy: 0.7,
            },
          ]

    const grainLen = Math.floor(safeRate * 0.05) // 50ms sustain loop grains
    const grainHop = Math.floor(grainLen / 4)
    const hann = new Float32Array(grainLen)
    for (let i = 0; i < grainLen; i++) {
      hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (grainLen - 1)))
    }

    for (const note of activeNotes) {
      const startSample = Math.floor(note.start * safeRate)
      const noteSamples = Math.max(256, Math.floor(note.duration * safeRate))
      if (startSample >= outLen) continue

      const targetHzBase = note.hz * transposeMult
      const ratioBase = Math.max(0.35, Math.min(3.5, targetHzBase / Math.max(65, slice.baseHz)))

      const attackSamples = Math.min(Math.floor(safeRate * 0.014), Math.floor(noteSamples * 0.25))
      const releaseSamples = Math.min(Math.floor(safeRate * 0.03), Math.floor(noteSamples * 0.35))

      for (let gOut = 0; gOut < noteSamples; gOut += grainHop) {
        const absOutStart = startSample + gOut
        if (absOutStart >= outLen) break

        const tNote = gOut / safeRate
        const vibSemis =
          settings.vibratoDepth > 0.01 && tNote > 0.08
            ? Math.sin(2 * Math.PI * settings.vibratoRateHz * tNote) * settings.vibratoDepth
            : 0
        const ratio = Math.max(0.3, Math.min(3.8, ratioBase * Math.pow(2, vibSemis / 12)))

        // Loop smoothly within the sustained voiced nucleus of the source clip
        const loopSpan = Math.max(1024, Math.floor(slice.length * 0.65))
        const srcAnchor = slice.startIdx + (gOut % loopSpan)

        for (let i = 0; i < grainLen; i++) {
          const oi = absOutStart + i
          if (oi >= outLen || gOut + i >= noteSamples) break
          const localPos = gOut + i
          let adsr = 1
          if (localPos < attackSamples) adsr = localPos / Math.max(1, attackSamples)
          else if (localPos > noteSamples - releaseSamples) {
            adsr = Math.max(0, (noteSamples - localPos) / Math.max(1, releaseSamples))
          }

          const srcPos = srcAnchor + i * ratio
          const wrappedSrc =
            srcPos < slice.startIdx + slice.length
              ? srcPos
              : slice.startIdx + ((srcPos - slice.startIdx) % Math.max(512, slice.length))
          const w = hann[i]
          out[oi] += sampleLinear(sourceSamples, wrappedSrc) * w * adsr * (0.55 + note.energy * 0.55)
          weightSum[oi] += w
        }
      }
    }
  } else {
    // Mode A: VocalShifter Pitch Transfer (Continuous Dialogue Singing!)
    // Uses 4x Overlapping Hann-windowed Pitch-Shifting Grains (constant duration, variable pitch!)
    const grainLen = Math.floor(safeRate * 0.048) // 48ms smooth vocal grain
    const grainHop = Math.floor(grainLen / 4) // 75% overlap
    const hann = new Float32Array(grainLen)
    for (let i = 0; i < grainLen; i++) {
      hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (grainLen - 1)))
    }

    // Track last valid target MIDI so short unvoiced melody gaps hold pitch smoothly
    let lastValidTargetMidi = 60

    for (let outPos = 0; outPos + grainLen <= outLen; outPos += grainHop) {
      const outTimeSec = outPos / safeRate
      // Map output time into source audio (looping cleanly if source dialogue is shorter than song)
      const srcMappedIdx = (outPos / stretch) % Math.max(grainLen + 1, sourceSamples.length)
      const srcTimeSec = srcMappedIdx / safeRate

      const srcFrame = lookupContour(sourceContour, srcTimeSec)
      const tgtFrame = lookupContour(targetContour, outTimeSec)

      if (tgtFrame && tgtFrame.voiced && tgtFrame.midi > 0) {
        lastValidTargetMidi = tgtFrame.midi
      }

      const srcHz = srcFrame && srcFrame.voiced && srcFrame.hz > 60 ? srcFrame.hz : medianSrcHz
      const srcMidi = hzToMidi(srcHz)

      // Compute desired target MIDI combining guide melody + pitch flatten (auto-tune quantization) + vibrato
      let targetMidi = lastValidTargetMidi
      if (settings.flattenAmount > 0.01) {
        const nearestSemi = Math.round(targetMidi)
        targetMidi = targetMidi * (1 - settings.flattenAmount) + nearestSemi * settings.flattenAmount
      }
      targetMidi += settings.transposeSemitones || 0

      if (settings.vibratoDepth > 0.01) {
        targetMidi += Math.sin(2 * Math.PI * settings.vibratoRateHz * outTimeSec) * settings.vibratoDepth
      }

      // Blend between original source pitch and target melody pitch using pitchStrength
      const blendedMidi = srcMidi + (targetMidi - srcMidi) * settings.pitchStrength
      const desiredHz = midiToHz(blendedMidi)
      const pitchRatio = Math.max(0.38, Math.min(3.2, desiredHz / Math.max(60, srcHz)))

      // Subtle formant compensation keeps voices natural during large pitch shifts
      const centerGrainOffset = (grainLen * 0.5) * (1 - pitchRatio)

      for (let i = 0; i < grainLen; i++) {
        const oi = outPos + i
        const srcIdx = srcMappedIdx + centerGrainOffset + i * pitchRatio
        const safeSrc =
          srcIdx >= 0 && srcIdx < sourceSamples.length - 1
            ? srcIdx
            : ((srcIdx % sourceSamples.length) + sourceSamples.length) % sourceSamples.length
        const w = hann[i]
        out[oi] += sampleLinear(sourceSamples, safeSrc) * w
        weightSum[oi] += w
      }
    }
  }

  // Normalize overlap-add weights & peak-limit cleanly
  let peak = 1e-4
  for (let i = 0; i < outLen; i++) {
    if (weightSum[i] > 1e-4) {
      out[i] /= weightSum[i]
    }
    const a = Math.abs(out[i])
    if (a > peak) peak = a
  }

  // Apply VocalShifter Formant & Breathiness (FOR + BRE)
  applyFormantAndBreathiness(out, safeRate, settings.formantShift, settings.breathiness)

  // Gentle final normalization to -1.5 dBFS headroom
  let finalPeak = 1e-4
  for (let i = 0; i < outLen; i++) {
    const a = Math.abs(out[i])
    if (a > finalPeak) finalPeak = a
  }
  const normGain = Math.min(2.4, 0.84 / finalPeak)
  for (let i = 0; i < outLen; i++) {
    out[i] = Math.max(-0.98, Math.min(0.98, out[i] * normGain))
  }

  return { samples: out, notesUsed: notes }
}

/**
 * End-to-end Web Audio helper: takes a Source Asset + Guide Music Asset + optional user-edited
 * Piano-Roll target contour, synthesizes the tuned WAV asset, registers it into studioAudioEngine,
 * and returns a ready-to-insert MediaAsset + TimelineClip (+ optional OtoMAD synced video clips!).
 */
export function buildTunedVocalTrack(params: {
  project: EditorProject
  sourceClip: TimelineClip
  guideClip: TimelineClip
  customTargetContour?: PitchFrame[]
  settings: VocalShifterParams
}): {
  asset: MediaAsset
  audioClip: TimelineClip
  syncedVideoClips: TimelineClip[]
  notesCount: number
} | null {
  const { project, sourceClip, guideClip, customTargetContour, settings } = params
  if (!sourceClip.assetId || !guideClip.assetId) return null

  const srcBuf = studioAudioEngine.getBuffer(sourceClip.assetId)
  const guideBuf = studioAudioEngine.getBuffer(guideClip.assetId)
  if (!srcBuf || !guideBuf) return null

  const sr = srcBuf.sampleRate
  const srcMono = mixToMono(srcBuf)
  const guideMono = mixToMono(guideBuf)

  const srcContour = extractPitchContour(srcMono, sr, { hopSec: 0.03, isolateMelody: false, maxSec: 20 })
  const targetContour =
    customTargetContour && customTargetContour.length > 0
      ? customTargetContour
      : extractPitchContour(guideMono, guideBuf.sampleRate, {
          hopSec: 0.03,
          isolateMelody: true,
          maxSec: Math.min(20, guideClip.duration),
        })

  const { samples, notesUsed } = synthesizeVocalShifterSamples({
    sourceSamples: srcMono,
    sampleRate: sr,
    sourceContour: srcContour,
    targetContour,
    settings: {
      ...settings,
      maxDurationSec: Math.min(20, guideClip.duration),
    },
  })

  // Wrap synthesized mono PCM into stereo AudioBuffer & Blob URL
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
    project.tracks.find((t) => t.type === 'audio' && t.id !== guideClip.trackId && !t.locked) ||
    project.tracks.find((t) => t.type === 'audio' && !t.locked) ||
    project.tracks[0]

  const audioClip: TimelineClip = {
    id: `clip_vt_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    trackId: targetAudioTrack.id,
    assetId,
    kind: 'audio',
    name: assetName,
    startTime: guideClip.startTime,
    duration: Math.min(guideClip.duration, outBuf.duration),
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
        `AI 음조절(${modeLabel}): "${guideClip.name}" 멜로디 ${notesUsed.length}개 음정 추출 및 피치 합성`,
        `포먼트 ${settings.formantShift > 0 ? '+' : ''}${settings.formantShift} · 평탄화 ${Math.round(settings.flattenAmount * 100)}% · 바이브라토 ${settings.vibratoDepth.toFixed(2)}st`,
      ],
    },
    keyframes: {},
    aiProfile,
  }

  // Optional OtoMAD / YTPMV Video Note-Sync cuts (alternates mirror flip + subtle zoom pulse on each sung note!)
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
        startTime: Math.round((guideClip.startTime + n.start) * 1000) / 1000,
        duration: Math.max(0.1, n.duration),
        trimStart: sourceClip.trimStart,
        sourceDuration: sourceClip.sourceDuration,
        transform: {
          ...createDefaultTransform(project.width, project.height),
          scaleX: idx % 2 === 0 ? 1.04 : -1.04, // Classic YTPMV / OtoMAD left-right flip on beat!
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
        audio: { ...createDefaultAudioSettings(), muted: true }, // Audio comes from synthesized singing track
        keyframes: {},
      })
    })
  }

  return {
    asset,
    audioClip,
    syncedVideoClips,
    notesCount: notesUsed.length,
  }
}
