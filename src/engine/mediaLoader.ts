import type { MediaAsset, MediaType } from '../types/editor'
import { studioAudioEngine } from './audioEngine'

const VIDEO_EXTS = new Set(['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v'])
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a'])
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg'])

export function detectMediaType(fileName: string, mimeType?: string): MediaType | null {
  if (mimeType) {
    if (mimeType.startsWith('video/')) return 'video'
    if (mimeType.startsWith('audio/')) return 'audio'
    if (mimeType.startsWith('image/')) return 'image'
  }
  const ext = fileName.split('.').pop()?.toLowerCase() || ''
  if (VIDEO_EXTS.has(ext)) return 'video'
  if (AUDIO_EXTS.has(ext)) return 'audio'
  if (IMAGE_EXTS.has(ext)) return 'image'
  return null
}

function captureVideoMetadata(
  url: string
): Promise<{ duration: number; width: number; height: number; thumbnailUrl?: string }> {
  return new Promise((resolve) => {
    const video = document.createElement('video')
    video.crossOrigin = 'anonymous'
    video.preload = 'metadata'
    video.muted = true
    video.src = url

    const finish = (thumb?: string) => {
      resolve({
        duration: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 10,
        width: video.videoWidth || 1920,
        height: video.videoHeight || 1080,
        thumbnailUrl: thumb,
      })
    }

    video.onloadeddata = () => {
      try {
        const c = document.createElement('canvas')
        c.width = 240
        c.height = 135
        const ctx = c.getContext('2d')
        if (ctx && video.videoWidth > 0) {
          ctx.drawImage(video, 0, 0, c.width, c.height)
          finish(c.toDataURL('image/jpeg', 0.72))
          return
        }
      } catch {
        // Ignore cross-origin canvas taint
      }
      finish()
    }
    video.onerror = () => finish()
  })
}

function captureImageMetadata(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve({ width: img.naturalWidth || 1280, height: img.naturalHeight || 720 })
    img.onerror = () => resolve({ width: 1280, height: 720 })
    img.src = url
  })
}

export async function loadMediaAssetFromUrl(params: {
  name: string
  url: string
  mimeType?: string
  localPath?: string
}): Promise<MediaAsset | null> {
  const mediaType = detectMediaType(params.name, params.mimeType)
  if (!mediaType) return null

  const id = `asset_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`

  if (mediaType === 'image') {
    const dims = await captureImageMetadata(params.url)
    return {
      id,
      name: params.name,
      type: 'image',
      url: params.url,
      localPath: params.localPath,
      duration: 6,
      width: dims.width,
      height: dims.height,
      thumbnailUrl: params.url,
      hasAudio: false,
    }
  }

  if (mediaType === 'audio') {
    try {
      const decoded = await studioAudioEngine.decodeAndAnalyzeUrl(id, params.url)
      return {
        id,
        name: params.name,
        type: 'audio',
        url: params.url,
        localPath: params.localPath,
        duration: decoded.duration,
        sampleRate: decoded.sampleRate,
        waveform: decoded.waveform,
        hasAudio: true,
        aiProfile: decoded.aiProfile,
      }
    } catch {
      return {
        id,
        name: params.name,
        type: 'audio',
        url: params.url,
        localPath: params.localPath,
        duration: 10,
        hasAudio: true,
      }
    }
  }

  // Video: capture video dimensions/thumbnail AND attempt Web Audio decoding for waveform + AI audio analysis
  const meta = await captureVideoMetadata(params.url)
  let waveform: number[] | undefined
  let aiProfile: MediaAsset['aiProfile']
  let sampleRate: number | undefined
  let hasAudio = false

  try {
    const decoded = await studioAudioEngine.decodeAndAnalyzeUrl(id, params.url)
    waveform = decoded.waveform
    aiProfile = decoded.aiProfile
    sampleRate = decoded.sampleRate
    hasAudio = true
  } catch {
    // Video without audio stream or codec not decodable by Web Audio
    hasAudio = false
  }

  return {
    id,
    name: params.name,
    type: 'video',
    url: params.url,
    localPath: params.localPath,
    duration: meta.duration,
    width: meta.width,
    height: meta.height,
    thumbnailUrl: meta.thumbnailUrl,
    waveform,
    sampleRate,
    hasAudio,
    aiProfile,
  }
}
