import type {
  ChromaKeySettings,
  EditorProject,
  MediaAsset,
  ShapeProperties,
  TextProperties,
  TimelineClip,
  Track,
} from '../types/editor'
import { evaluateProperty } from './keyframeEngine'

export interface RenderOptions {
  showSafeGuides?: boolean
  selectedClipId?: string | null
  showGizmos?: boolean
  isExport?: boolean
}

export interface ClipBounds {
  clipId: string
  cx: number
  cy: number
  width: number
  height: number
  rotationRad: number
}

interface HexRgb {
  r: number
  g: number
  b: number
}

function hexToRgb(hex: string): HexRgb {
  const clean = hex.replace('#', '')
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean
  const num = Number.parseInt(full, 16)
  if (Number.isNaN(num)) return { r: 0, g: 210, b: 91 }
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  }
}

function rgbToCbCr(r: number, g: number, b: number): [number, number] {
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b
  return [cb, cr]
}

/**
 * High-DPI Canvas 2D compositor with video/image/text/shape layers, keyframe transform evaluation,
 * blend modes, Vegas-style transitions, color grading, glow, vignette, YCbCr chroma keying,
 * and interactive selection gizmos.
 */
export class VideoCompositor {
  private videoElements = new Map<string, HTMLVideoElement>()
  private imageElements = new Map<string, HTMLImageElement>()
  private mediaReadyListeners = new Set<() => void>()
  private scratchCanvas: HTMLCanvasElement
  private scratchCtx: CanvasRenderingContext2D

  constructor() {
    this.scratchCanvas = document.createElement('canvas')
    this.scratchCanvas.width = 640
    this.scratchCanvas.height = 360
    const ctx = this.scratchCanvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) {
      throw new Error('Failed to initialize 2D scratch context for compositor')
    }
    this.scratchCtx = ctx
  }

  subscribeMediaReady(listener: () => void): () => void {
    this.mediaReadyListeners.add(listener)
    return () => {
      this.mediaReadyListeners.delete(listener)
    }
  }

  private notifyMediaReady(): void {
    for (const cb of this.mediaReadyListeners) cb()
  }

  preloadAsset(asset: MediaAsset): void {
    if (asset.type === 'video' && !this.videoElements.has(asset.id)) {
      const video = document.createElement('video')
      video.src = asset.url
      video.crossOrigin = 'anonymous'
      video.muted = true
      video.playsInline = true
      video.preload = 'auto'
      video.onloadeddata = () => this.notifyMediaReady()
      this.videoElements.set(asset.id, video)
    } else if (asset.type === 'image' && !this.imageElements.has(asset.id)) {
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => this.notifyMediaReady()
      img.src = asset.url
      this.imageElements.set(asset.id, img)
    }
  }

  async seekVideosForExport(project: EditorProject, time: number): Promise<void> {
    const promises: Promise<void>[] = []
    for (const clip of project.clips) {
      if (clip.kind !== 'video' || !clip.assetId) continue
      if (time < clip.startTime || time > clip.startTime + clip.duration) continue
      const video = this.videoElements.get(clip.assetId)
      if (!video || video.readyState < 1) continue

      const localT = (time - clip.startTime) * (clip.audio.playbackRate || 1) + clip.trimStart
      const clamped = Math.max(0, Math.min(video.duration || localT, localT))
      if (Math.abs(video.currentTime - clamped) > 0.015) {
        promises.push(
          new Promise<void>((resolve) => {
            const onSeeked = () => {
              video.removeEventListener('seeked', onSeeked)
              resolve()
            }
            video.addEventListener('seeked', onSeeked, { once: true })
            video.currentTime = clamped
            setTimeout(() => {
              video.removeEventListener('seeked', onSeeked)
              resolve()
            }, 180)
          })
        )
      }
    }
    await Promise.all(promises)
  }

  syncVideosPlayback(project: EditorProject, time: number, isPlaying: boolean): void {
    for (const clip of project.clips) {
      if (clip.kind !== 'video' || !clip.assetId) continue
      const video = this.videoElements.get(clip.assetId)
      if (!video) continue

      const active = time >= clip.startTime && time <= clip.startTime + clip.duration
      if (!active) {
        if (!video.paused) video.pause()
        continue
      }

      const rate = Math.max(0.5, Math.min(2.0, clip.audio.playbackRate || 1))
      const targetTime = Math.max(
        0,
        Math.min(video.duration || 9999, clip.trimStart + (time - clip.startTime) * rate)
      )

      if (isPlaying) {
        video.playbackRate = rate
        if (Math.abs(video.currentTime - targetTime) > 0.22) {
          video.currentTime = targetTime
        }
        if (video.paused) {
          void video.play().catch(() => {})
        }
      } else {
        if (!video.paused) video.pause()
        if (Math.abs(video.currentTime - targetTime) > 0.03) {
          video.currentTime = targetTime
        }
      }
    }
  }

  /**
   * Renders the composition at `time` onto `canvas` and returns interactive bounding boxes
   * for on-canvas drag/scale/rotate manipulation.
   */
  renderFrame(
    canvas: HTMLCanvasElement,
    project: EditorProject,
    time: number,
    options: RenderOptions = {}
  ): ClipBounds[] {
    const ctx = canvas.getContext('2d')
    if (!ctx) return []

    const width = project.width
    const height = project.height
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }

    // Clear composition backdrop
    ctx.save()
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
    ctx.filter = 'none'
    ctx.fillStyle = project.backgroundColor || '#0d0f13'
    ctx.fillRect(0, 0, width, height)

    const assetMap = new Map<string, MediaAsset>(project.assets.map((a) => [a.id, a]))
    const trackMap = new Map<string, Track>(project.tracks.map((t) => [t.id, t]))
    const hasSoloVisual = project.tracks.some((t) => t.type !== 'audio' && t.solo)

    // Track order in array: index 0 is topmost track (After Effects / Vegas layer stack)
    // So render from bottom index -> 0 so top tracks paint over lower tracks.
    const visualTrackOrder = new Map<string, number>()
    project.tracks.forEach((t, idx) => visualTrackOrder.set(t.id, project.tracks.length - idx))

    const activeVisualClips = project.clips
      .filter((clip) => {
        if (clip.kind === 'audio') return false
        if (time < clip.startTime || time > clip.startTime + clip.duration) return false
        const track = trackMap.get(clip.trackId)
        if (!track || track.videoHidden) return false
        if (hasSoloVisual && !track.solo) return false
        return true
      })
      .sort((a, b) => (visualTrackOrder.get(a.trackId) ?? 0) - (visualTrackOrder.get(b.trackId) ?? 0))

    const boundsList: ClipBounds[] = []

    for (const clip of activeVisualClips) {
      if (clip.assetId) {
        const asset = assetMap.get(clip.assetId)
        if (asset) this.preloadAsset(asset)
      }
      const bounds = this.drawClipLayer(ctx, clip, project, time)
      if (bounds) boundsList.push(bounds)
    }

    // Optional Title/Action Safe Guides
    if (options.showSafeGuides && !options.isExport) {
      this.drawSafeGuides(ctx, width, height)
    }

    // Optional Transform Gizmo for selected clip
    if (options.showGizmos && options.selectedClipId && !options.isExport) {
      const selectedBounds = boundsList.find((b) => b.clipId === options.selectedClipId)
      if (selectedBounds) {
        this.drawTransformGizmo(ctx, selectedBounds)
      }
    }

    ctx.restore()
    return boundsList
  }

  private drawClipLayer(
    ctx: CanvasRenderingContext2D,
    clip: TimelineClip,
    project: EditorProject,
    timelineTime: number
  ): ClipBounds | null {
    const localTime = Math.max(0, timelineTime - clip.startTime)
    let posX = evaluateProperty(clip, 'posX', localTime)
    let posY = evaluateProperty(clip, 'posY', localTime)
    let scaleX = evaluateProperty(clip, 'scaleX', localTime)
    let scaleY = evaluateProperty(clip, 'scaleY', localTime)
    const rotationDeg = evaluateProperty(clip, 'rotation', localTime)
    let opacity = evaluateProperty(clip, 'opacity', localTime)
    const brightness = evaluateProperty(clip, 'brightness', localTime)
    const blur = evaluateProperty(clip, 'blur', localTime)
    const glow = evaluateProperty(clip, 'glow', localTime)

    // Compute Vegas-style transitions & clip fades
    let wipeFraction = 1
    let dipOverlay = 0

    if (clip.transitionIn !== 'none' && clip.transitionInDuration > 0 && localTime < clip.transitionInDuration) {
      const p = Math.max(0, Math.min(1, localTime / clip.transitionInDuration))
      const eased = 1 - Math.pow(1 - p, 3)
      if (clip.transitionIn === 'crossDissolve') opacity *= eased
      else if (clip.transitionIn === 'dipToBlack') dipOverlay = Math.max(dipOverlay, 1 - eased)
      else if (clip.transitionIn === 'slideLeft') posX += (1 - eased) * project.width * 0.45
      else if (clip.transitionIn === 'zoomIn') {
        const z = 0.65 + 0.35 * eased
        scaleX *= z
        scaleY *= z
        opacity *= eased
      } else if (clip.transitionIn === 'wipeRight') wipeFraction = eased
    }

    const remaining = clip.duration - localTime
    if (clip.transitionOut !== 'none' && clip.transitionOutDuration > 0 && remaining < clip.transitionOutDuration) {
      const p = Math.max(0, Math.min(1, remaining / clip.transitionOutDuration))
      const eased = 1 - Math.pow(1 - p, 3)
      if (clip.transitionOut === 'crossDissolve') opacity *= eased
      else if (clip.transitionOut === 'dipToBlack') dipOverlay = Math.max(dipOverlay, 1 - eased)
      else if (clip.transitionOut === 'slideLeft') posX -= (1 - eased) * project.width * 0.45
      else if (clip.transitionOut === 'zoomIn') {
        const z = 1 + (1 - eased) * 0.3
        scaleX *= z
        scaleY *= z
        opacity *= eased
      } else if (clip.transitionOut === 'wipeRight') wipeFraction = Math.min(wipeFraction, eased)
    }

    opacity = Math.max(0, Math.min(1, opacity))
    if (opacity <= 0.002) return null

    ctx.save()
    ctx.globalCompositeOperation = clip.blendMode || 'source-over'
    ctx.globalAlpha = opacity

    if (wipeFraction < 0.999) {
      ctx.beginPath()
      ctx.rect(0, 0, project.width * wipeFraction, project.height)
      ctx.clip()
    }

    // Build Canvas 2D color grading filter string
    const filters: string[] = []
    if (Math.abs(brightness) > 0.5) filters.push(`brightness(${100 + brightness}%)`)
    if (Math.abs(clip.effects.contrast) > 0.5) filters.push(`contrast(${100 + clip.effects.contrast}%)`)
    if (Math.abs(clip.effects.saturation) > 0.5) filters.push(`saturate(${100 + clip.effects.saturation}%)`)
    if (Math.abs(clip.effects.hue) > 0.5) filters.push(`hue-rotate(${clip.effects.hue}deg)`)
    if (blur > 0.2) filters.push(`blur(${blur.toFixed(1)}px)`)
    if (clip.effects.sepia > 0.5) filters.push(`sepia(${clip.effects.sepia}%)`)
    if (clip.effects.grayscale > 0.5) filters.push(`grayscale(${clip.effects.grayscale}%)`)
    ctx.filter = filters.length > 0 ? filters.join(' ') : 'none'

    if (glow > 1) {
      ctx.shadowColor = 'rgba(130, 200, 255, 0.75)'
      ctx.shadowBlur = glow * 0.65
    }

    const rotationRad = (rotationDeg * Math.PI) / 180
    ctx.translate(posX, posY)
    ctx.rotate(rotationRad)
    ctx.scale(scaleX, scaleY)

    let naturalW = project.width
    let naturalH = project.height

    if (clip.kind === 'video' && clip.assetId) {
      const video = this.videoElements.get(clip.assetId)
      if (video && video.readyState >= 2 && video.videoWidth > 0) {
        const fitted = fitInside(video.videoWidth, video.videoHeight, project.width, project.height)
        naturalW = fitted.w
        naturalH = fitted.h
        this.drawMediaSource(ctx, video, naturalW, naturalH, clip.effects.chromaKey)
      } else {
        // Procedural dynamic cinema backdrop fallback for synthetic/loading video clips
        naturalW = project.width
        naturalH = project.height
        this.drawProceduralCinemaFootage(ctx, naturalW, naturalH, timelineTime, clip.name)
      }
    } else if (clip.kind === 'image' && clip.assetId) {
      const img = this.imageElements.get(clip.assetId)
      if (img && img.complete && img.naturalWidth > 0) {
        const fitted = fitInside(img.naturalWidth, img.naturalHeight, project.width, project.height)
        naturalW = fitted.w
        naturalH = fitted.h
        this.drawMediaSource(ctx, img, naturalW, naturalH, clip.effects.chromaKey)
      } else {
        naturalW = 640
        naturalH = 360
      }
    } else if (clip.kind === 'text' && clip.textProps) {
      const measured = this.drawTextLayer(ctx, clip.textProps, localTime, project.beatMarkers, timelineTime)
      naturalW = measured.w
      naturalH = measured.h
    } else if (clip.kind === 'shape' && clip.shapeProps) {
      this.drawShapeLayer(ctx, clip.shapeProps)
      naturalW = clip.shapeProps.width
      naturalH = clip.shapeProps.height
    }

    // Optional per-clip vignette
    if (clip.effects.vignette > 1 && (clip.kind === 'video' || clip.kind === 'image')) {
      ctx.filter = 'none'
      const vStrength = Math.min(0.92, clip.effects.vignette / 100)
      const rad = Math.max(naturalW, naturalH) * 0.72
      const grad = ctx.createRadialGradient(0, 0, rad * 0.35, 0, 0, rad)
      grad.addColorStop(0, 'rgba(0,0,0,0)')
      grad.addColorStop(1, `rgba(0,0,0,${vStrength})`)
      ctx.fillStyle = grad
      ctx.fillRect(-naturalW / 2, -naturalH / 2, naturalW, naturalH)
    }

    if (dipOverlay > 0.01) {
      ctx.filter = 'none'
      ctx.fillStyle = `rgba(0,0,0,${dipOverlay})`
      ctx.fillRect(-naturalW / 2, -naturalH / 2, naturalW, naturalH)
    }

    ctx.restore()

    return {
      clipId: clip.id,
      cx: posX,
      cy: posY,
      width: Math.max(40, naturalW * Math.abs(scaleX)),
      height: Math.max(40, naturalH * Math.abs(scaleY)),
      rotationRad,
    }
  }

  private drawMediaSource(
    ctx: CanvasRenderingContext2D,
    source: HTMLVideoElement | HTMLImageElement,
    drawW: number,
    drawH: number,
    chromaKey: ChromaKeySettings
  ): void {
    if (!chromaKey.enabled) {
      ctx.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH)
      return
    }

    // YCbCr pixel-accurate Chroma Key with feathering + spill suppression on scratch canvas
    const procW = Math.min(640, Math.max(64, Math.round(drawW)))
    const procH = Math.min(360, Math.max(64, Math.round(drawH)))
    if (this.scratchCanvas.width !== procW || this.scratchCanvas.height !== procH) {
      this.scratchCanvas.width = procW
      this.scratchCanvas.height = procH
    }

    const sctx = this.scratchCtx
    sctx.clearRect(0, 0, procW, procH)
    sctx.drawImage(source, 0, 0, procW, procH)

    try {
      const imgData = sctx.getImageData(0, 0, procW, procH)
      const data = imgData.data
      const keyRgb = hexToRgb(chromaKey.color)
      const [keyCb, keyCr] = rgbToCbCr(keyRgb.r, keyRgb.g, keyRgb.b)
      const isGreenKey = keyRgb.g >= keyRgb.r && keyRgb.g >= keyRgb.b

      const simThreshold = chromaKey.similarity * 140
      const smoothRange = Math.max(4, chromaKey.smoothness * 90)
      const spillAmt = chromaKey.spillSuppression

      for (let i = 0; i < data.length; i += 4) {
        const r = data[i]
        const g = data[i + 1]
        const b = data[i + 2]
        const a = data[i + 3]
        if (a === 0) continue

        const [cb, cr] = rgbToCbCr(r, g, b)
        const dist = Math.hypot(cb - keyCb, cr - keyCr)

        if (dist < simThreshold) {
          data[i + 3] = 0
        } else if (dist < simThreshold + smoothRange) {
          const factor = (dist - simThreshold) / smoothRange
          data[i + 3] = Math.round(a * factor)
          if (spillAmt > 0) {
            if (isGreenKey && g > Math.max(r, b)) {
              const avg = (r + b) * 0.5
              data[i + 1] = Math.round(g - (g - avg) * spillAmt)
            } else if (!isGreenKey && b > Math.max(r, g)) {
              const avg = (r + g) * 0.5
              data[i + 2] = Math.round(b - (b - avg) * spillAmt)
            }
          }
        } else if (spillAmt > 0.15) {
          // Subtle spill cleanup on semi-close pixels
          if (isGreenKey && g > r * 1.15 && g > b * 1.15) {
            const avg = (r + b) * 0.5
            data[i + 1] = Math.round(g - (g - avg) * spillAmt * 0.45)
          }
        }
      }
      sctx.putImageData(imgData, 0, 0)
      ctx.drawImage(this.scratchCanvas, -drawW / 2, -drawH / 2, drawW, drawH)
    } catch {
      ctx.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH)
    }
  }

  private drawProceduralCinemaFootage(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    t: number,
    label: string
  ): void {
    // Rich dark cinema light-sweep studio footage for demo background clip
    const grad = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2)
    grad.addColorStop(0, '#0f1722')
    grad.addColorStop(0.5, '#162432')
    grad.addColorStop(1, '#10141c')
    ctx.fillStyle = grad
    ctx.fillRect(-w / 2, -h / 2, w, h)

    // Smooth cinematic anamorphic light flares moving with time
    const sweepX = Math.sin(t * 0.65) * (w * 0.32)
    const sweepY = Math.cos(t * 0.42) * (h * 0.18)
    const flare1 = ctx.createRadialGradient(sweepX, sweepY, 20, sweepX, sweepY, w * 0.48)
    flare1.addColorStop(0, 'rgba(56, 152, 224, 0.34)')
    flare1.addColorStop(0.55, 'rgba(30, 92, 138, 0.14)')
    flare1.addColorStop(1, 'rgba(12, 18, 28, 0)')
    ctx.fillStyle = flare1
    ctx.fillRect(-w / 2, -h / 2, w, h)

    const flare2X = -sweepX * 0.85
    const flare2Y = h * 0.14 + Math.sin(t * 0.9) * 40
    const flare2 = ctx.createRadialGradient(flare2X, flare2Y, 10, flare2X, flare2Y, w * 0.36)
    flare2.addColorStop(0, 'rgba(226, 152, 54, 0.24)')
    flare2.addColorStop(0.6, 'rgba(180, 96, 36, 0.08)')
    flare2.addColorStop(1, 'rgba(0,0,0,0)')
    ctx.fillStyle = flare2
    ctx.fillRect(-w / 2, -h / 2, w, h)

    // Subtle geometric horizon ribbons
    ctx.save()
    ctx.strokeStyle = 'rgba(215, 232, 250, 0.09)'
    ctx.lineWidth = 2
    for (let i = -3; i <= 3; i++) {
      ctx.beginPath()
      const baseY = i * 68 + Math.sin(t * 0.9 + i) * 16
      ctx.moveTo(-w * 0.48, baseY)
      ctx.bezierCurveTo(
        -w * 0.18,
        baseY - Math.cos(t * 1.1 + i) * 54,
        w * 0.18,
        baseY + Math.sin(t * 0.8 + i) * 54,
        w * 0.48,
        baseY
      )
      ctx.stroke()
    }
    ctx.restore()

    // Subtle studio slate metadata watermark in corner
    ctx.save()
    ctx.font = '500 20px "JetBrains Mono", monospace'
    ctx.fillStyle = 'rgba(220, 232, 245, 0.28)'
    ctx.textAlign = 'left'
    ctx.fillText(`CAM A · ${label.toUpperCase()}`, -w / 2 + 48, h / 2 - 42)
    ctx.restore()
  }

  private drawTextLayer(
    ctx: CanvasRenderingContext2D,
    props: TextProperties,
    localTime: number,
    beatMarkers: Array<{ time: number; strength: number }>,
    timelineTime: number
  ): { w: number; h: number } {
    const dur = Math.max(0.15, props.animationDuration || 0.6)
    const p = Math.max(0, Math.min(1, localTime / dur))
    const easeOut = 1 - Math.pow(1 - p, 3)

    let textToRender = props.content
    let offsetX = 0
    let offsetY = 0
    let animScale = 1
    let animAlpha = 1

    switch (props.animation) {
      case 'fadeUp':
        offsetY = (1 - easeOut) * 48
        animAlpha = easeOut
        break
      case 'popScale': {
        const overshoot = p < 0.7 ? (p / 0.7) * 1.12 : 1.12 - ((p - 0.7) / 0.3) * 0.12
        animScale = Math.max(0.05, overshoot)
        animAlpha = Math.min(1, p * 2.5)
        break
      }
      case 'typewriter': {
        const chars = Math.max(1, Math.ceil(props.content.length * p))
        textToRender = props.content.slice(0, chars)
        break
      }
      case 'slideLeft':
        offsetX = (1 - easeOut) * 160
        animAlpha = easeOut
        break
      case 'glitchReveal':
        if (p < 0.85) {
          offsetX = Math.sin(localTime * 85) * (1 - p) * 26
          offsetY = Math.cos(localTime * 64) * (1 - p) * 10
        }
        animAlpha = Math.min(1, p * 1.6)
        break
      case 'beatPulse': {
        let nearest = 99
        for (const bm of beatMarkers) {
          const d = Math.abs(timelineTime - bm.time)
          if (d < nearest) nearest = d
        }
        if (nearest < 0.14) {
          animScale = 1 + (1 - nearest / 0.14) * 0.12
        }
        break
      }
      default:
        break
    }

    ctx.save()
    ctx.globalAlpha *= animAlpha
    ctx.translate(offsetX, offsetY)
    ctx.scale(animScale, animScale)
    ctx.font = `${props.fontWeight} ${props.fontSize}px ${props.fontFamily}`
    ctx.textAlign = props.align
    ctx.textBaseline = 'middle'

    const lines = (textToRender || ' ').split('\n')
    const lineHeight = props.fontSize * 1.24
    let maxW = 60
    for (const line of lines) {
      const m = ctx.measureText(line)
      if (m.width > maxW) maxW = m.width
    }
    const totalH = lines.length * lineHeight
    const padX = 28
    const padY = 16

    if (props.backgroundOpacity > 0.01) {
      ctx.save()
      ctx.globalAlpha *= props.backgroundOpacity
      ctx.fillStyle = props.backgroundColor
      const rectX =
        props.align === 'left' ? -padX : props.align === 'right' ? -maxW - padX : -maxW / 2 - padX
      roundRectPath(ctx, rectX, -totalH / 2 - padY, maxW + padX * 2, totalH + padY * 2, 12)
      ctx.fill()
      ctx.restore()
    }

    if (props.shadowBlur > 0) {
      ctx.shadowColor = props.shadowColor
      ctx.shadowBlur = props.shadowBlur
      ctx.shadowOffsetY = 4
    }

    lines.forEach((line, idx) => {
      const y = -totalH / 2 + lineHeight * (idx + 0.5)
      if (props.strokeWidth > 0) {
        ctx.lineWidth = props.strokeWidth * 2
        ctx.lineJoin = 'round'
        ctx.strokeStyle = props.strokeColor
        ctx.strokeText(line, 0, y)
      }
      ctx.fillStyle = props.color
      ctx.fillText(line, 0, y)
    })

    ctx.restore()
    return { w: maxW + padX * 2, h: totalH + padY * 2 }
  }

  private drawShapeLayer(ctx: CanvasRenderingContext2D, props: ShapeProperties): void {
    const hw = props.width / 2
    const hh = props.height / 2

    ctx.beginPath()
    switch (props.kind) {
      case 'rectangle':
        roundRectPath(ctx, -hw, -hh, props.width, props.height, props.cornerRadius)
        break
      case 'pill':
        roundRectPath(ctx, -hw, -hh, props.width, props.height, Math.min(hw, hh))
        break
      case 'circle':
      case 'ring':
        ctx.ellipse(0, 0, hw, hh, 0, 0, Math.PI * 2)
        break
      case 'triangle':
        ctx.moveTo(0, -hh)
        ctx.lineTo(hw, hh)
        ctx.lineTo(-hw, hh)
        ctx.closePath()
        break
      case 'star': {
        const spikes = 5
        const outerR = Math.min(hw, hh)
        const innerR = outerR * 0.45
        for (let i = 0; i < spikes * 2; i++) {
          const r = i % 2 === 0 ? outerR : innerR
          const angle = (i * Math.PI) / spikes - Math.PI / 2
          const sx = Math.cos(angle) * r
          const sy = Math.sin(angle) * r
          if (i === 0) ctx.moveTo(sx, sy)
          else ctx.lineTo(sx, sy)
        }
        ctx.closePath()
        break
      }
    }

    if (props.kind !== 'ring') {
      ctx.fillStyle = props.fillColor
      ctx.fill()
    }
    if (props.strokeWidth > 0 || props.kind === 'ring') {
      ctx.lineWidth = props.kind === 'ring' ? Math.max(8, props.strokeWidth) : props.strokeWidth
      ctx.strokeStyle = props.kind === 'ring' ? props.fillColor : props.strokeColor
      ctx.stroke()
    }
  }

  private drawSafeGuides(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    ctx.save()
    ctx.filter = 'none'
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)'
    ctx.lineWidth = 1.5
    ctx.setLineDash([8, 6])
    // Action safe 90%
    ctx.strokeRect(w * 0.05, h * 0.05, w * 0.9, h * 0.9)
    // Title safe 80%
    ctx.strokeStyle = 'rgba(46, 149, 234, 0.35)'
    ctx.strokeRect(w * 0.1, h * 0.1, w * 0.8, h * 0.8)
    // Center crosshair
    ctx.setLineDash([])
    ctx.beginPath()
    ctx.moveTo(w / 2 - 18, h / 2)
    ctx.lineTo(w / 2 + 18, h / 2)
    ctx.moveTo(w / 2, h / 2 - 18)
    ctx.lineTo(w / 2, h / 2 + 18)
    ctx.stroke()
    ctx.restore()
  }

  private drawTransformGizmo(ctx: CanvasRenderingContext2D, b: ClipBounds): void {
    ctx.save()
    ctx.filter = 'none'
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
    ctx.translate(b.cx, b.cy)
    ctx.rotate(b.rotationRad)

    const hw = b.width / 2
    const hh = b.height / 2

    ctx.strokeStyle = '#2e95ea'
    ctx.lineWidth = 2.5
    ctx.strokeRect(-hw, -hh, b.width, b.height)

    // Corner scale handles
    const handleSize = 14
    const corners = [
      [-hw, -hh],
      [hw, -hh],
      [hw, hh],
      [-hw, hh],
    ]
    ctx.fillStyle = '#f8fbff'
    ctx.strokeStyle = '#2e95ea'
    ctx.lineWidth = 2.5
    for (const [cx, cy] of corners) {
      ctx.fillRect(cx - handleSize / 2, cy - handleSize / 2, handleSize, handleSize)
      ctx.strokeRect(cx - handleSize / 2, cy - handleSize / 2, handleSize, handleSize)
    }

    // Rotation stem & knob
    ctx.beginPath()
    ctx.moveTo(0, -hh)
    ctx.lineTo(0, -hh - 36)
    ctx.stroke()

    ctx.beginPath()
    ctx.arc(0, -hh - 42, 8, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()

    // Anchor point center reticle
    ctx.beginPath()
    ctx.arc(0, 0, 6, 0, Math.PI * 2)
    ctx.stroke()

    ctx.restore()
  }
}

function fitInside(srcW: number, srcH: number, maxW: number, maxH: number) {
  const ratio = Math.min(maxW / srcW, maxH / srcH)
  return {
    w: srcW * ratio,
    h: srcH * ratio,
  }
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

export const videoCompositor = new VideoCompositor()
