import type {
  AiAudioCategory,
  AiAudioMode,
  AiAudioProfile,
  AudioEqSettings,
  ClipAudioSettings,
  Keyframe,
  SpeechSegment,
  TimelineClip,
} from '../types/editor'

export const AI_AUDIO_MODES: Array<{
  id: AiAudioMode
  label: string
  description: string
}> = [
  {
    id: 'auto',
    label: 'AI 자동 최적화',
    description: '음원 스펙트럼·라우드니스·비트를 분석해 자동 보정',
  },
  {
    id: 'broadcast_voice',
    label: '보컬 · 나레이션 선명화',
    description: '저역 노이즈 정리, 1~3kHz 대사 명료도 및 레벨 평탄화',
  },
  {
    id: 'cinematic_warm',
    label: '시네마틱 웅장함',
    description: '깊은 저음과 따뜻한 중역대, 부드러운 다이나믹 유지',
  },
  {
    id: 'punchy_beat',
    label: '펀치 비트 · EDM',
    description: '타격감 있는 베이스와 선명한 하이햇, 라우드니스 강화',
  },
  {
    id: 'calm_vlog_bgm',
    label: '브이로그 · 차분한 BGM',
    description: '대사를 방해하지 않는 부드러운 밸런스와 자연스러운 페이드',
  },
  {
    id: 'podcast_clean',
    label: '팟캐스트 · 인터뷰 클린',
    description: '일정한 음량(-16 LUFS)과 안정적인 컴프레서 적용',
  },
]

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20)
}

export function gainToDb(gain: number): number {
  if (gain <= 1e-6) return -96
  return 20 * Math.log10(gain)
}

/**
 * Extracts normalized [0..1] peak amplitude buckets for fast timeline waveform rendering.
 */
export function extractWaveform(samples: Float32Array, buckets = 180): number[] {
  if (samples.length === 0 || buckets <= 0) return []
  const step = Math.max(1, Math.floor(samples.length / buckets))
  const peaks: number[] = []
  let maxPeak = 0.001

  for (let b = 0; b < buckets; b++) {
    const start = b * step
    if (start >= samples.length) break
    const end = Math.min(samples.length, start + step)
    let peak = 0
    // Sample stride for very large files while keeping visual fidelity
    const stride = Math.max(1, Math.floor((end - start) / 256))
    for (let i = start; i < end; i += stride) {
      const v = Math.abs(samples[i])
      if (v > peak) peak = v
    }
    peaks.push(peak)
    if (peak > maxPeak) maxPeak = peak
  }

  return peaks.map((p) => Math.min(1, p / Math.max(0.15, maxPeak)))
}

/**
 * In-place iterative Cooley-Tukey radix-2 FFT for real spectral analysis.
 */
function fftRadix2(re: Float32Array, im: Float32Array): void {
  const n = re.length
  let j = 0
  for (let i = 1; i < n; i++) {
    let bit = n >> 1
    while (j & bit) {
      j ^= bit
      bit >>= 1
    }
    j ^= bit
    if (i < j) {
      const tr = re[i]
      re[i] = re[j]
      re[j] = tr
      const ti = im[i]
      im[i] = im[j]
      im[j] = ti
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1
    const ang = (-2 * Math.PI) / len
    const wLenRe = Math.cos(ang)
    const wLenIm = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let wRe = 1
      let wIm = 0
      for (let k = 0; k < half; k++) {
        const uRe = re[i + k]
        const uIm = im[i + k]
        const vRe = re[i + k + half] * wRe - im[i + k + half] * wIm
        const vIm = re[i + k + half] * wIm + im[i + k + half] * wRe
        re[i + k] = uRe + vRe
        im[i + k] = uIm + vIm
        re[i + k + half] = uRe - vRe
        im[i + k + half] = uIm - vIm
        const nextWRe = wRe * wLenRe - wIm * wLenIm
        wIm = wRe * wLenIm + wIm * wLenRe
        wRe = nextWRe
      }
    }
  }
}

/**
 * Analyzes mono PCM samples using real FFT spectral bands, RMS/LUFS loudness estimation,
 * speech-activity detection (VAD), and rhythmic beat onset detection.
 */
export function analyzeAudioSamples(
  samples: Float32Array,
  sampleRate: number
): AiAudioProfile {
  const safeRate = Math.max(8000, sampleRate || 44100)
  const duration = samples.length / safeRate

  // 1. Frame-level RMS, peak, and zero-crossing analysis (50ms frames)
  const frameSize = Math.max(256, Math.floor(safeRate * 0.05))
  const frameCount = Math.max(1, Math.floor(samples.length / frameSize))
  const frameRms = new Float32Array(frameCount)
  const frameZcr = new Float32Array(frameCount)
  let peakAmp = 1e-6
  let activeMeanSqSum = 0
  let activeFrames = 0

  for (let f = 0; f < frameCount; f++) {
    const offset = f * frameSize
    let sumSq = 0
    let zc = 0
    let prev = samples[offset] || 0
    for (let i = 0; i < frameSize; i++) {
      const v = samples[offset + i] || 0
      const abs = Math.abs(v)
      if (abs > peakAmp) peakAmp = abs
      sumSq += v * v
      if ((v >= 0 && prev < 0) || (v < 0 && prev >= 0)) zc++
      prev = v
    }
    const rms = Math.sqrt(sumSq / frameSize)
    frameRms[f] = rms
    frameZcr[f] = zc / frameSize
    if (rms > 0.003) {
      activeMeanSqSum += sumSq / frameSize
      activeFrames++
    }
  }

  const gatedMeanSq = activeFrames > 0 ? activeMeanSqSum / activeFrames : 1e-7
  const lufs = Math.max(-60, Math.min(0, -0.691 + 10 * Math.log10(Math.max(1e-7, gatedMeanSq))))
  const peakDb = Math.max(-60, Math.min(0, gainToDb(peakAmp)))
  const rmsDb = Math.max(-60, Math.min(0, 10 * Math.log10(Math.max(1e-7, gatedMeanSq))))
  const dynamicRangeDb = Math.max(1, Math.round((peakDb - rmsDb) * 10) / 10)

  // 2. Spectral band analysis via Radix-2 FFT across representative windows
  const fftSize = 1024
  const maxWindows = 48
  const windowStep = Math.max(fftSize, Math.floor(samples.length / maxWindows))
  const re = new Float32Array(fftSize)
  const im = new Float32Array(fftSize)
  const hann = new Float32Array(fftSize)
  for (let i = 0; i < fftSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)))
  }

  let lowEnergy = 0
  let midEnergy = 0
  let highEnergy = 0
  const binHz = safeRate / fftSize

  for (let pos = 0; pos + fftSize <= samples.length; pos += windowStep) {
    for (let i = 0; i < fftSize; i++) {
      re[i] = samples[pos + i] * hann[i]
      im[i] = 0
    }
    fftRadix2(re, im)
    for (let b = 1; b < fftSize / 2; b++) {
      const freq = b * binHz
      const magSq = re[b] * re[b] + im[b] * im[b]
      if (freq < 250) lowEnergy += magSq
      else if (freq < 3400) midEnergy += magSq
      else if (freq < 16000) highEnergy += magSq
    }
  }

  const totalSpec = Math.max(1e-9, lowEnergy + midEnergy + highEnergy)
  const spectralBalance = {
    low: Math.round((lowEnergy / totalSpec) * 1000) / 1000,
    mid: Math.round((midEnergy / totalSpec) * 1000) / 1000,
    high: Math.round((highEnergy / totalSpec) * 1000) / 1000,
  }

  // 3. Speech Activity Detection (VAD) segments
  const sortedRms = Array.from(frameRms).sort((a, b) => a - b)
  const medianRms = sortedRms[Math.floor(sortedRms.length * 0.5)] || 0.01
  const speechThreshold = Math.max(0.018, medianRms * 0.85)
  const rawSegments: SpeechSegment[] = []
  let speechFrameCount = 0
  let inSeg = false
  let segStart = 0
  let segEnergySum = 0
  let segFrames = 0

  for (let f = 0; f < frameCount; f++) {
    const t = (f * frameSize) / safeRate
    // Speech typically has moderate ZCR and distinct rhythmic pauses or mid-band focus
    const isActive = frameRms[f] >= speechThreshold && frameZcr[f] >= 0.01 && frameZcr[f] <= 0.35
    if (isActive) {
      speechFrameCount++
      if (!inSeg) {
        inSeg = true
        segStart = t
        segEnergySum = frameRms[f]
        segFrames = 1
      } else {
        segEnergySum += frameRms[f]
        segFrames++
      }
    } else if (inSeg) {
      const segEnd = t
      if (segEnd - segStart >= 0.15) {
        rawSegments.push({
          start: Math.round(segStart * 100) / 100,
          end: Math.round(segEnd * 100) / 100,
          energy: segEnergySum / Math.max(1, segFrames),
        })
      }
      inSeg = false
    }
  }
  if (inSeg) {
    rawSegments.push({
      start: Math.round(segStart * 100) / 100,
      end: Math.round(duration * 100) / 100,
      energy: segEnergySum / Math.max(1, segFrames),
    })
  }

  // Merge segments with gaps shorter than 0.35s
  const speechSegments: SpeechSegment[] = []
  for (const seg of rawSegments) {
    const prev = speechSegments[speechSegments.length - 1]
    if (prev && seg.start - prev.end < 0.35) {
      prev.end = seg.end
      prev.energy = (prev.energy + seg.energy) * 0.5
    } else {
      speechSegments.push({ ...seg })
    }
  }

  // 4. Beat Onset & BPM Detection (23ms hop energy flux)
  const hop = Math.max(256, Math.floor(safeRate * 0.023))
  const envLen = Math.max(1, Math.floor(samples.length / hop))
  const env = new Float32Array(envLen)
  for (let i = 0; i < envLen; i++) {
    const base = i * hop
    let s = 0
    for (let k = 0; k < hop && base + k < samples.length; k++) {
      const v = samples[base + k]
      s += v * v
    }
    env[i] = Math.sqrt(s / hop)
  }

  const flux = new Float32Array(envLen)
  for (let i = 1; i < envLen; i++) {
    flux[i] = Math.max(0, env[i] - env[i - 1])
  }

  // Adaptive threshold peak picking
  const beats: number[] = []
  const minBeatGapSec = 0.28 // Up to ~214 BPM max onset spacing
  let lastBeatTime = -1
  for (let i = 2; i < envLen - 2; i++) {
    let localAvg = 0
    const winStart = Math.max(0, i - 10)
    const winEnd = Math.min(envLen - 1, i + 10)
    for (let w = winStart; w <= winEnd; w++) localAvg += flux[w]
    localAvg /= winEnd - winStart + 1

    const val = flux[i]
    const isPeak =
      val > localAvg * 1.85 &&
      val > 0.015 &&
      val >= flux[i - 1] &&
      val >= flux[i + 1] &&
      val >= flux[i - 2]
    if (isPeak) {
      const timeSec = (i * hop) / safeRate
      if (timeSec - lastBeatTime >= minBeatGapSec) {
        beats.push(Math.round(timeSec * 1000) / 1000)
        lastBeatTime = timeSec
      }
    }
  }

  // Estimate BPM from inter-onset interval histogram folded into 72..168 BPM
  let bpm = 120
  if (beats.length >= 4) {
    const hist = new Map<number, number>()
    for (let i = 1; i < beats.length; i++) {
      const dt = beats[i] - beats[i - 1]
      if (dt < 0.22 || dt > 1.8) continue
      let candidate = 60 / dt
      while (candidate < 72) candidate *= 2
      while (candidate > 168) candidate /= 2
      const bucket = Math.round(candidate / 2) * 2
      hist.set(bucket, (hist.get(bucket) ?? 0) + 1)
    }
    let bestBpm = 120
    let bestVotes = 0
    for (const [k, votes] of hist.entries()) {
      if (votes > bestVotes) {
        bestVotes = votes
        bestBpm = k
      }
    }
    bpm = bestBpm
  }

  // 5. Intelligent Category Classification
  const pauseRatio = 1 - speechFrameCount / Math.max(1, frameCount)
  const beatDensity = duration > 0.5 ? beats.length / duration : 0
  const speechRatio = Math.min(1, Math.max(0, spectralBalance.mid * 0.75 + (pauseRatio > 0.12 && pauseRatio < 0.75 ? 0.35 : 0.1)))

  let category: AiAudioCategory = 'vocal_music'
  let categoryLabelKo = '보컬 음악 / 일반 음원'
  let recommendedMode: AiAudioMode = 'auto'

  if (spectralBalance.mid > 0.52 && spectralBalance.low < 0.34 && (pauseRatio > 0.15 || beatDensity < 1.3)) {
    category = 'dialogue'
    categoryLabelKo = '보컬 / 나레이션 중심'
    recommendedMode = 'broadcast_voice'
  } else if (beatDensity >= 1.35 && spectralBalance.low >= 0.28) {
    category = 'beat_edm'
    categoryLabelKo = '강렬한 비트 / 리듬 트랙'
    recommendedMode = 'punchy_beat'
  } else if (dynamicRangeDb >= 14.5) {
    category = 'cinematic'
    categoryLabelKo = '시네마틱 / 다이나믹 사운드'
    recommendedMode = 'cinematic_warm'
  } else if (lufs <= -18 || (beatDensity < 0.9 && spectralBalance.high < 0.28)) {
    category = 'ambient_bgm'
    categoryLabelKo = '잔잔한 브이로그 / 앰비언트 BGM'
    recommendedMode = 'calm_vlog_bgm'
  }

  const biasHint =
    spectralBalance.low > 0.48
      ? '저역대 비중이 높아 깔끔한 저음 정리를 권장합니다.'
      : spectralBalance.high < 0.14
        ? '고역 선명도가 다소 부족해 에어(Air) 대역 보강을 권장합니다.'
        : '전반적인 주파수 밸런스가 안정적입니다.'

  const loudnessHint =
    lufs < -19
      ? `음량이 작은 편(${lufs.toFixed(1)} LUFS)이라 자동 게인 업이 필요합니다.`
      : lufs > -10.5
        ? `음량이 매우 큰 편(${lufs.toFixed(1)} LUFS)이라 클리핑 방지 감쇠를 권장합니다.`
        : `라우드니스 ${lufs.toFixed(1)} LUFS로 표준 범위에 근접합니다.`

  return {
    category,
    categoryLabelKo,
    bpm,
    beats,
    lufs: Math.round(lufs * 10) / 10,
    peakDb: Math.round(peakDb * 10) / 10,
    dynamicRangeDb,
    speechRatio: Math.round(speechRatio * 100) / 100,
    spectralBalance,
    speechSegments,
    recommendedMode,
    aiSummaryKo: `${categoryLabelKo} 감지 (${bpm} BPM). ${loudnessHint} ${biasHint}`,
    analyzedAt: Date.now(),
  }
}

export interface AiAudioAdjustmentResult {
  audio: Partial<ClipAudioSettings>
  eq: AudioEqSettings
  notes: string[]
}

/**
 * Computes optimal volume, 3-band adaptive EQ, dynamics compressor, and fade envelopes
 * tailored to the analyzed audio profile and chosen AI mode.
 */
export function computeAiAudioAdjustment(
  profile: AiAudioProfile,
  mode: AiAudioMode,
  targetLufs = -14,
  isBackgroundMusic = false
): AiAudioAdjustmentResult {
  const effectiveMode: AiAudioMode = mode === 'auto' ? profile.recommendedMode : mode
  const notes: string[] = []

  // Target loudness adjustment (with automatic BGM headroom when backing dialogue)
  let effectiveTarget = targetLufs
  if (effectiveMode === 'podcast_clean') effectiveTarget = Math.min(targetLufs, -16)
  if (effectiveMode === 'calm_vlog_bgm' || isBackgroundMusic) effectiveTarget = targetLufs - 4.5

  const neededGainDb = Math.max(-14, Math.min(10, effectiveTarget - profile.lufs))
  // Headroom limiter so we never push peaks over -0.8 dBFS
  const maxSafeGainDb = -0.8 - profile.peakDb
  const appliedGainDb = Math.min(neededGainDb, Math.max(-12, maxSafeGainDb))
  const volume = Math.max(0.15, Math.min(1.9, Math.round(dbToGain(appliedGainDb) * 100) / 100))

  notes.push(
    `라우드니스 보정: ${profile.lufs.toFixed(1)} → ${effectiveTarget.toFixed(1)} LUFS (${appliedGainDb >= 0 ? '+' : ''}${appliedGainDb.toFixed(1)} dB)`
  )

  // Spectral-adaptive base EQ corrections
  let lowGain = 0
  let midGain = 0
  let highGain = 0

  if (profile.spectralBalance.low > 0.48) {
    lowGain -= 2.5
    notes.push('과도한 저음 공명 감지 → Low -2.5 dB 정리')
  } else if (profile.spectralBalance.low < 0.18 && profile.category !== 'dialogue') {
    lowGain += 2.0
    notes.push('저역대 보강 → Low +2.0 dB')
  }

  if (profile.spectralBalance.high < 0.14) {
    highGain += 2.2
    notes.push('고역 명료도 향상 → High +2.2 dB')
  } else if (profile.spectralBalance.high > 0.42) {
    highGain -= 2.0
    notes.push('치찰음·고역 날카로움 완화 → High -2.0 dB')
  }

  // Mode-specific tonal shaping
  let compressorEnabled = profile.dynamicRangeDb > 12
  let compressorThreshold = -18
  let compressorRatio = 3.5
  let fadeIn = 0.25
  let fadeOut = 0.45

  switch (effectiveMode) {
    case 'broadcast_voice':
      lowGain = Math.max(-8, lowGain - 3.5)
      midGain += 2.8
      highGain += 1.5
      compressorEnabled = true
      compressorThreshold = -20
      compressorRatio = 4.5
      fadeIn = 0.08
      fadeOut = 0.15
      notes.push('대사 명료도 프리셋 적용 (저역 컷 + 중역대 포커스 + 보컬 컴프레서)')
      break
    case 'cinematic_warm':
      lowGain += 2.4
      midGain -= 0.8
      highGain += 1.0
      compressorEnabled = profile.dynamicRangeDb > 16
      compressorThreshold = -16
      compressorRatio = 2.5
      fadeIn = 0.6
      fadeOut = 1.0
      notes.push('시네마틱 웜 톤 적용 (깊은 저음과 넓은 다이나믹 유지)')
      break
    case 'punchy_beat':
      lowGain += 3.0
      midGain -= 1.2
      highGain += 2.2
      compressorEnabled = true
      compressorThreshold = -15
      compressorRatio = 4.0
      fadeIn = 0.15
      fadeOut = 0.65
      notes.push(`펀치 비트 쉐이핑 적용 (${profile.bpm} BPM 리듬 타격감 강화)`)
      break
    case 'calm_vlog_bgm':
      lowGain -= 1.5
      midGain -= 2.2
      highGain += 0.5
      compressorEnabled = true
      compressorThreshold = -22
      compressorRatio = 3.0
      fadeIn = 0.9
      fadeOut = 1.2
      notes.push('브이로그 BGM 공간 확보 (대사 대역 -2.2 dB 포켓 + 부드러운 페이드)')
      break
    case 'podcast_clean':
      lowGain -= 4.0
      midGain += 2.5
      highGain += 1.2
      compressorEnabled = true
      compressorThreshold = -22
      compressorRatio = 5.5
      fadeIn = 0.05
      fadeOut = 0.12
      notes.push('팟캐스트 클린 레벨링 (강한 컴프레션으로 균일한 발성 유지)')
      break
    default:
      notes.push('음원 스펙트럼 기반 밸런스 EQ 자동 산출')
      break
  }

  const clampEq = (v: number) => Math.max(-12, Math.min(12, Math.round(v * 10) / 10))
  const eq: AudioEqSettings = {
    lowGain: clampEq(lowGain),
    midGain: clampEq(midGain),
    highGain: clampEq(highGain),
    compressorEnabled,
    compressorThreshold,
    compressorRatio,
  }

  return {
    audio: {
      volume,
      fadeIn,
      fadeOut,
      aiMode: mode,
      aiAutoAdjusted: true,
      aiNotes: notes,
    },
    eq,
    notes,
  }
}

/**
 * Generates smooth volume automation keyframes on a background music clip so it
 * automatically ducks underneath dialogue / foreground clips.
 */
export function generateSmartDuckingKeyframes(
  bgmClip: TimelineClip,
  foregroundClips: TimelineClip[],
  duckingDepthDb = -12
): Keyframe[] {
  const baseVol = bgmClip.audio.volume
  const duckedVol = Math.max(0.05, Math.round(baseVol * dbToGain(duckingDepthDb) * 1000) / 1000)

  // Collect timeline-space active intervals where dialogue/foreground is active
  const intervals: Array<{ start: number; end: number }> = []
  const bgmEnd = bgmClip.startTime + bgmClip.duration

  for (const fg of foregroundClips) {
    if (fg.id === bgmClip.id || fg.audio.muted) continue
    const fgEnd = fg.startTime + fg.duration
    if (fgEnd <= bgmClip.startTime || fg.startTime >= bgmEnd) continue

    const segments = fg.aiProfile?.speechSegments
    if (segments && segments.length > 0) {
      for (const seg of segments) {
        // Convert asset-space segment to timeline space
        const tStart = fg.startTime + (seg.start - fg.trimStart)
        const tEnd = fg.startTime + (seg.end - fg.trimStart)
        const clippedStart = Math.max(bgmClip.startTime, fg.startTime, tStart)
        const clippedEnd = Math.min(bgmEnd, fgEnd, tEnd)
        if (clippedEnd - clippedStart > 0.08) {
          intervals.push({ start: clippedStart, end: clippedEnd })
        }
      }
    } else {
      // Fallback: duck during the entire overlapping foreground clip
      intervals.push({
        start: Math.max(bgmClip.startTime, fg.startTime),
        end: Math.min(bgmEnd, fgEnd),
      })
    }
  }

  if (intervals.length === 0) return []

  // Sort & merge nearby speech regions (within 0.6s) to prevent pumping
  intervals.sort((a, b) => a.start - b.start)
  const merged: Array<{ start: number; end: number }> = []
  for (const iv of intervals) {
    const prev = merged[merged.length - 1]
    if (prev && iv.start - prev.end < 0.65) {
      prev.end = Math.max(prev.end, iv.end)
    } else {
      merged.push({ ...iv })
    }
  }

  const attackSec = 0.22
  const releaseSec = 0.45
  const keyframes: Keyframe[] = []
  let seq = 0
  const pushKf = (localTime: number, value: number) => {
    const t = Math.max(0, Math.min(bgmClip.duration, Math.round(localTime * 1000) / 1000))
    const prev = keyframes[keyframes.length - 1]
    if (prev && Math.abs(prev.time - t) < 0.04) {
      prev.value = Math.min(prev.value, value)
      return
    }
    keyframes.push({
      id: `duck_${Date.now()}_${seq++}`,
      time: t,
      value,
      easing: 'easeInOut',
    })
  }

  pushKf(0, baseVol)
  for (const iv of merged) {
    const localStart = iv.start - bgmClip.startTime
    const localEnd = iv.end - bgmClip.startTime
    if (localStart > attackSec) {
      pushKf(localStart - attackSec, baseVol)
    }
    pushKf(localStart, duckedVol)
    pushKf(localEnd, duckedVol)
    if (localEnd + releaseSec < bgmClip.duration) {
      pushKf(localEnd + releaseSec, baseVol)
    }
  }
  pushKf(bgmClip.duration, baseVol)

  return keyframes
}

/**
 * Generates After Effects-style beat-reactive scale & glow keyframes on a visual clip
 * synchronized to detected music beats.
 */
export function generateBeatReactiveKeyframes(
  clip: TimelineClip,
  beatTimesTimeline: number[],
  intensity = 0.08
): { scaleX: Keyframe[]; scaleY: Keyframe[]; glow: Keyframe[] } {
  const baseSX = clip.transform.scaleX
  const baseSY = clip.transform.scaleY
  const baseGlow = clip.effects.glow

  const relevantBeats = beatTimesTimeline
    .filter((bt) => bt >= clip.startTime + 0.05 && bt <= clip.startTime + clip.duration - 0.1)
    .slice(0, 64)

  const scaleX: Keyframe[] = []
  const scaleY: Keyframe[] = []
  const glow: Keyframe[] = []

  const addAll = (localTime: number, sx: number, sy: number, gl: number, easing: Keyframe['easing']) => {
    const t = Math.max(0, Math.min(clip.duration, Math.round(localTime * 1000) / 1000))
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    scaleX.push({ id: `br_sx_${suffix}`, time: t, value: sx, easing })
    scaleY.push({ id: `br_sy_${suffix}`, time: t, value: sy, easing })
    glow.push({ id: `br_gl_${suffix}`, time: t, value: gl, easing })
  }

  addAll(0, baseSX, baseSY, baseGlow, 'easeOut')
  for (const bt of relevantBeats) {
    const local = bt - clip.startTime
    addAll(Math.max(0, local - 0.04), baseSX, baseSY, baseGlow, 'easeIn')
    addAll(local, baseSX * (1 + intensity), baseSY * (1 + intensity), Math.min(100, baseGlow + intensity * 260), 'easeOut')
    addAll(Math.min(clip.duration, local + 0.16), baseSX, baseSY, baseGlow, 'easeOut')
  }
  addAll(clip.duration, baseSX, baseSY, baseGlow, 'linear')

  return { scaleX, scaleY, glow }
}
