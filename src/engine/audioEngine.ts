import type { EditorProject, TimelineClip, Track } from '../types/editor'
import { analyzeAudioSamples, dbToGain, extractWaveform } from './aiAudioEngine'
import { evaluateProperty } from './keyframeEngine'

interface ActiveSourceNode {
  source: AudioBufferSourceNode
  gain: GainNode
}

/**
 * Multi-track Web Audio API mixer with per-clip 3-band EQ, dynamics compressor,
 * stereo panner, fade envelopes, keyframed volume automation (AI Auto-Ducking),
 * live stereo VU meters, and OfflineAudioContext WAV mixdown for export.
 */
export class StudioAudioEngine {
  private ctx: AudioContext | null = null
  private buffers = new Map<string, AudioBuffer>()
  private activeSources: ActiveSourceNode[] = []
  private masterGain: GainNode | null = null
  private analyserL: AnalyserNode | null = null
  private analyserR: AnalyserNode | null = null
  private streamDest: MediaStreamAudioDestinationNode | null = null
  private meterDataL = new Float32Array(256)
  private meterDataR = new Float32Array(256)

  ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      this.ctx = new AudioCtx()
      this.masterGain = this.ctx.createGain()
      this.masterGain.gain.value = 1

      const splitter = this.ctx.createChannelSplitter(2)
      this.analyserL = this.ctx.createAnalyser()
      this.analyserR = this.ctx.createAnalyser()
      this.analyserL.fftSize = 256
      this.analyserR.fftSize = 256

      this.masterGain.connect(this.ctx.destination)
      this.masterGain.connect(splitter)
      splitter.connect(this.analyserL, 0)
      splitter.connect(this.analyserR, 1)
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume()
    }
    return this.ctx
  }

  getBuffer(assetId: string): AudioBuffer | undefined {
    return this.buffers.get(assetId)
  }

  registerBuffer(assetId: string, buffer: AudioBuffer): void {
    this.buffers.set(assetId, buffer)
  }

  async decodeAndAnalyzeUrl(assetId: string, url: string) {
    const ctx = this.ensureContext()
    const res = await fetch(url)
    const arrayBuffer = await res.arrayBuffer()
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0))
    this.buffers.set(assetId, decoded)
    const mono = mixToMono(decoded)
    const waveform = extractWaveform(mono, 180)
    const aiProfile = analyzeAudioSamples(mono, decoded.sampleRate)
    return {
      buffer: decoded,
      duration: decoded.duration,
      sampleRate: decoded.sampleRate,
      waveform,
      aiProfile,
    }
  }

  getMediaStreamDestination(): MediaStreamAudioDestinationNode {
    const ctx = this.ensureContext()
    if (!this.streamDest) {
      this.streamDest = ctx.createMediaStreamDestination()
      this.masterGain?.connect(this.streamDest)
    }
    return this.streamDest
  }

  stopAll(): void {
    for (const item of this.activeSources) {
      try {
        item.source.stop()
        item.source.disconnect()
        item.gain.disconnect()
      } catch {
        // Already stopped
      }
    }
    this.activeSources = []
  }

  /**
   * Starts synchronized multi-track audio playback from `startTimelineSec`.
   */
  startPlayback(project: EditorProject, startTimelineSec: number): void {
    this.stopAll()
    const ctx = this.ensureContext()
    if (!this.masterGain) return

    const now = ctx.currentTime + 0.02
    const trackMap = new Map<string, Track>(project.tracks.map((t) => [t.id, t]))
    const hasSolo = project.tracks.some((t) => t.solo)

    for (const clip of project.clips) {
      if (!clip.assetId || clip.audio.muted) continue
      const buffer = this.buffers.get(clip.assetId)
      if (!buffer) continue

      const track = trackMap.get(clip.trackId)
      if (!track || track.muted) continue
      if (hasSolo && !track.solo) continue

      const clipEnd = clip.startTime + clip.duration
      if (clipEnd <= startTimelineSec) continue

      const delay = Math.max(0, clip.startTime - startTimelineSec)
      const localOffset = Math.max(0, startTimelineSec - clip.startTime)
      const playDuration = Math.max(0.01, clip.duration - localOffset)
      const rate = Math.max(0.5, Math.min(2.0, clip.audio.playbackRate || 1))
      const bufferOffset = clip.trimStart + localOffset * rate
      if (bufferOffset >= buffer.duration) continue

      const source = ctx.createBufferSource()
      source.buffer = buffer
      source.playbackRate.value = rate

      const { chainInput, gainNode, chainOutput } = buildClipDspChain(ctx, clip, track)
      source.connect(chainInput)
      chainOutput.connect(this.masterGain)

      // Schedule volume automation (keyframes + fade-in/out + track volume)
      scheduleClipGainAutomation(
        gainNode,
        clip,
        track.volume,
        now + delay,
        localOffset,
        playDuration
      )

      const maxBufDur = Math.max(0.01, (buffer.duration - bufferOffset) / rate)
      source.start(now + delay, bufferOffset, Math.min(playDuration, maxBufDur))
      this.activeSources.push({ source, gain: gainNode })
    }
  }

  /**
   * Returns current L/R stereo peak levels in normalized [0..1] for VU meters.
   */
  getStereoLevels(): { left: number; right: number; peakDb: number } {
    if (!this.analyserL || !this.analyserR) {
      return { left: 0, right: 0, peakDb: -60 }
    }
    this.analyserL.getFloatTimeDomainData(this.meterDataL)
    this.analyserR.getFloatTimeDomainData(this.meterDataR)

    let peakL = 0
    let peakR = 0
    for (let i = 0; i < this.meterDataL.length; i++) {
      const al = Math.abs(this.meterDataL[i])
      const ar = Math.abs(this.meterDataR[i])
      if (al > peakL) peakL = al
      if (ar > peakR) peakR = ar
    }
    const maxPeak = Math.max(peakL, peakR, 1e-4)
    const peakDb = Math.max(-60, Math.min(0, 20 * Math.log10(maxPeak)))
    const normL = Math.max(0, Math.min(1, (20 * Math.log10(Math.max(peakL, 1e-4)) + 54) / 54))
    const normR = Math.max(0, Math.min(1, (20 * Math.log10(Math.max(peakR, 1e-4)) + 54) / 54))
    return { left: normL, right: normR, peakDb }
  }

  /**
   * Renders the full mixed timeline audio offline (48kHz stereo 16-bit PCM WAV)
   * with all EQ, compression, pan, fades, AI ducking keyframes, and optional master LUFS normalization.
   */
  async renderMixdownWav(
    project: EditorProject,
    totalDurationSec: number,
    normalizeToLufs?: number
  ): Promise<ArrayBuffer | null> {
    const safeDur = Math.max(0.5, totalDurationSec)
    const sampleRate = 48000
    const length = Math.ceil(safeDur * sampleRate)

    const audioClips = project.clips.filter(
      (c) => c.assetId && !c.audio.muted && this.buffers.has(c.assetId)
    )
    if (audioClips.length === 0) return null

    const offline = new OfflineAudioContext(2, length, sampleRate)
    const master = offline.createGain()
    master.gain.value = 1
    master.connect(offline.destination)

    const trackMap = new Map<string, Track>(project.tracks.map((t) => [t.id, t]))
    const hasSolo = project.tracks.some((t) => t.solo)

    for (const clip of audioClips) {
      const track = trackMap.get(clip.trackId)
      if (!track || track.muted) continue
      if (hasSolo && !track.solo) continue
      const buf = this.buffers.get(clip.assetId!)
      if (!buf) continue

      const rate = Math.max(0.5, Math.min(2.0, clip.audio.playbackRate || 1))
      const src = offline.createBufferSource()
      src.buffer = buf
      src.playbackRate.value = rate

      const { chainInput, gainNode, chainOutput } = buildClipDspChain(offline, clip, track)
      src.connect(chainInput)
      chainOutput.connect(master)

      scheduleClipGainAutomation(gainNode, clip, track.volume, clip.startTime, 0, clip.duration)
      const maxDur = Math.max(0.01, (buf.duration - clip.trimStart) / rate)
      src.start(clip.startTime, clip.trimStart, Math.min(clip.duration, maxDur))
    }

    const rendered = await offline.startRendering()

    if (typeof normalizeToLufs === 'number') {
      const mono = mixToMono(rendered)
      const profile = analyzeAudioSamples(mono, rendered.sampleRate)
      const gainDb = Math.max(-12, Math.min(10, normalizeToLufs - profile.lufs))
      const maxSafe = -0.5 - profile.peakDb
      const mult = dbToGain(Math.min(gainDb, maxSafe))
      for (let ch = 0; ch < rendered.numberOfChannels; ch++) {
        const data = rendered.getChannelData(ch)
        for (let i = 0; i < data.length; i++) {
          data[i] = Math.max(-0.99, Math.min(0.99, data[i] * mult))
        }
      }
    }

    return encodeAudioBufferToWav(rendered)
  }
}

function buildClipDspChain(ctx: BaseAudioContext, clip: TimelineClip, _track: Track) {
  const lowEq = ctx.createBiquadFilter()
  lowEq.type = 'lowshelf'
  lowEq.frequency.value = 120
  lowEq.gain.value = clip.audio.eq.lowGain

  const midEq = ctx.createBiquadFilter()
  midEq.type = 'peaking'
  midEq.frequency.value = 1000
  midEq.Q.value = 1.1
  midEq.gain.value = clip.audio.eq.midGain

  const highEq = ctx.createBiquadFilter()
  highEq.type = 'highshelf'
  highEq.frequency.value = 8000
  highEq.gain.value = clip.audio.eq.highGain

  const gainNode = ctx.createGain()
  const panner = ctx.createStereoPanner()
  panner.pan.value = Math.max(-1, Math.min(1, clip.audio.pan || 0))

  lowEq.connect(midEq)
  midEq.connect(highEq)

  if (clip.audio.eq.compressorEnabled) {
    const comp = ctx.createDynamicsCompressor()
    comp.threshold.value = clip.audio.eq.compressorThreshold
    comp.ratio.value = clip.audio.eq.compressorRatio
    comp.knee.value = 12
    comp.attack.value = 0.008
    comp.release.value = 0.18
    highEq.connect(comp)
    comp.connect(gainNode)
  } else {
    highEq.connect(gainNode)
  }

  gainNode.connect(panner)

  return {
    chainInput: lowEq as AudioNode,
    gainNode,
    chainOutput: panner as AudioNode,
  }
}

function scheduleClipGainAutomation(
  gainNode: GainNode,
  clip: TimelineClip,
  trackVolume: number,
  ctxStartTime: number,
  localOffset: number,
  playDuration: number
): void {
  const steps = Math.max(4, Math.min(180, Math.ceil(playDuration * 12)))
  const computeGainAt = (localT: number): number => {
    let v = evaluateProperty(clip, 'volume', localT) * trackVolume
    if (clip.audio.fadeIn > 0 && localT < clip.audio.fadeIn) {
      v *= Math.max(0, localT / clip.audio.fadeIn)
    }
    const remaining = clip.duration - localT
    if (clip.audio.fadeOut > 0 && remaining < clip.audio.fadeOut) {
      v *= Math.max(0, remaining / clip.audio.fadeOut)
    }
    return Math.max(0, Math.min(2.5, v))
  }

  gainNode.gain.setValueAtTime(computeGainAt(localOffset), ctxStartTime)
  for (let i = 1; i <= steps; i++) {
    const frac = i / steps
    const localT = localOffset + frac * playDuration
    gainNode.gain.linearRampToValueAtTime(computeGainAt(localT), ctxStartTime + frac * playDuration)
  }
}

export function mixToMono(buffer: AudioBuffer): Float32Array {
  if (buffer.numberOfChannels === 1) return buffer.getChannelData(0)
  const len = buffer.length
  const out = new Float32Array(len)
  const scale = 1 / buffer.numberOfChannels
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch)
    for (let i = 0; i < len; i++) {
      out[i] += data[i] * scale
    }
  }
  return out
}

export function encodeAudioBufferToWav(buffer: AudioBuffer): ArrayBuffer {
  const numChannels = Math.min(2, buffer.numberOfChannels)
  const sampleRate = buffer.sampleRate
  const numFrames = buffer.length
  const bytesPerSample = 2
  const blockAlign = numChannels * bytesPerSample
  const dataSize = numFrames * blockAlign
  const arrayBuf = new ArrayBuffer(44 + dataSize)
  const view = new DataView(arrayBuf)

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i))
  }

  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, numChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, 16, true)
  writeStr(36, 'data')
  view.setUint32(40, dataSize, true)

  const channels = []
  for (let ch = 0; ch < numChannels; ch++) {
    channels.push(buffer.getChannelData(ch))
  }

  let offset = 44
  for (let i = 0; i < numFrames; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channels[ch][i]))
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
      offset += 2
    }
  }
  return arrayBuf
}

export const studioAudioEngine = new StudioAudioEngine()
