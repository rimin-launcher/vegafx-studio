import type {
  AnimatableProperty,
  CubicBezier,
  EasingType,
  Keyframe,
  TimelineClip,
} from '../types/editor'

export const EASING_PRESETS: Record<
  Exclude<EasingType, 'bezier'>,
  { label: string; bezier?: CubicBezier }
> = {
  linear: { label: 'Linear (선형)', bezier: [0, 0, 1, 1] },
  easeIn: { label: 'Ease In (가속)', bezier: [0.42, 0, 1, 1] },
  easeOut: { label: 'Ease Out (감속)', bezier: [0, 0, 0.58, 1] },
  easeInOut: { label: 'Ease In-Out (부드럽게)', bezier: [0.42, 0, 0.58, 1] },
  bounce: { label: 'Bounce (바운스)' },
  elastic: { label: 'Elastic (탄성)' },
  hold: { label: 'Hold (계단/고정)' },
}

export const PROPERTY_META: Record<
  AnimatableProperty,
  { label: string; unit: string; min: number; max: number; step: number }
> = {
  posX: { label: '위치 X', unit: 'px', min: -1920, max: 3840, step: 1 },
  posY: { label: '위치 Y', unit: 'px', min: -1080, max: 2160, step: 1 },
  scaleX: { label: '크기 X', unit: '%', min: 0.05, max: 5, step: 0.01 },
  scaleY: { label: '크기 Y', unit: '%', min: 0.05, max: 5, step: 0.01 },
  rotation: { label: '회전', unit: '°', min: -720, max: 720, step: 0.5 },
  opacity: { label: '불투명도', unit: '%', min: 0, max: 1, step: 0.01 },
  volume: { label: '볼륨', unit: '%', min: 0, max: 2, step: 0.01 },
  brightness: { label: '밝기', unit: '', min: -100, max: 100, step: 1 },
  blur: { label: '블러', unit: 'px', min: 0, max: 40, step: 0.5 },
  glow: { label: '글로우', unit: '', min: 0, max: 100, step: 1 },
}

/**
 * Solves a 1D cubic bezier x(u) = targetX using Newton-Raphson with bisection fallback,
 * then returns y(u). Matches CSS / After Effects cubic-bezier easing precision.
 */
export function evaluateCubicBezier(t: number, bezier: CubicBezier): number {
  const clamped = Math.max(0, Math.min(1, t))
  if (clamped === 0 || clamped === 1) return clamped

  const [x1, y1, x2, y2] = bezier
  const cx = 3 * x1
  const bx = 3 * (x2 - x1) - cx
  const ax = 1 - cx - bx

  const cy = 3 * y1
  const by = 3 * (y2 - y1) - cy
  const ay = 1 - cy - by

  const sampleX = (u: number) => ((ax * u + bx) * u + cx) * u
  const sampleY = (u: number) => ((ay * u + by) * u + cy) * u
  const sampleDX = (u: number) => (3 * ax * u + 2 * bx) * u + cx

  let u = clamped
  for (let i = 0; i < 8; i++) {
    const err = sampleX(u) - clamped
    if (Math.abs(err) < 1e-6) return sampleY(u)
    const dx = sampleDX(u)
    if (Math.abs(dx) < 1e-6) break
    u -= err / dx
  }

  // Bisection fallback for steep slopes
  let lo = 0
  let hi = 1
  u = clamped
  for (let i = 0; i < 16; i++) {
    const x = sampleX(u)
    if (Math.abs(x - clamped) < 1e-6) break
    if (clamped > x) lo = u
    else hi = u
    u = 0.5 * (lo + hi)
  }
  return sampleY(u)
}

export function applyEasing(t: number, easing: EasingType, bezier?: CubicBezier): number {
  const x = Math.max(0, Math.min(1, t))
  switch (easing) {
    case 'linear':
      return x
    case 'hold':
      return x >= 1 ? 1 : 0
    case 'easeIn':
      return evaluateCubicBezier(x, [0.42, 0, 1, 1])
    case 'easeOut':
      return evaluateCubicBezier(x, [0, 0, 0.58, 1])
    case 'easeInOut':
      return evaluateCubicBezier(x, [0.42, 0, 0.58, 1])
    case 'bezier':
      return evaluateCubicBezier(x, bezier ?? [0.42, 0, 0.58, 1])
    case 'bounce': {
      const n1 = 7.5625
      const d1 = 2.75
      if (x < 1 / d1) {
        return n1 * x * x
      } else if (x < 2 / d1) {
        const u = x - 1.5 / d1
        return n1 * u * u + 0.75
      } else if (x < 2.5 / d1) {
        const u = x - 2.25 / d1
        return n1 * u * u + 0.9375
      } else {
        const u = x - 2.625 / d1
        return n1 * u * u + 0.984375
      }
    }
    case 'elastic': {
      if (x === 0 || x === 1) return x
      const c4 = (2 * Math.PI) / 3
      return Math.pow(2, -10 * x) * Math.sin((x * 10 - 0.75) * c4) + 1
    }
    default:
      return x
  }
}

export function getBaseClipProperty(clip: TimelineClip, prop: AnimatableProperty): number {
  switch (prop) {
    case 'posX':
      return clip.transform.posX
    case 'posY':
      return clip.transform.posY
    case 'scaleX':
      return clip.transform.scaleX
    case 'scaleY':
      return clip.transform.scaleY
    case 'rotation':
      return clip.transform.rotation
    case 'opacity':
      return clip.transform.opacity
    case 'volume':
      return clip.audio.volume
    case 'brightness':
      return clip.effects.brightness
    case 'blur':
      return clip.effects.blur
    case 'glow':
      return clip.effects.glow
  }
}

/**
 * Evaluates a keyframed property at localTime (seconds relative to clip.startTime).
 */
export function evaluateProperty(
  clip: TimelineClip,
  prop: AnimatableProperty,
  localTime: number
): number {
  const list = clip.keyframes[prop]
  if (!list || list.length === 0) {
    return getBaseClipProperty(clip, prop)
  }

  const sorted = [...list].sort((a, b) => a.time - b.time)
  if (localTime <= sorted[0].time) {
    return sorted[0].value
  }
  const last = sorted[sorted.length - 1]
  if (localTime >= last.time) {
    return last.value
  }

  for (let i = 0; i < sorted.length - 1; i++) {
    const kfA = sorted[i]
    const kfB = sorted[i + 1]
    if (localTime >= kfA.time && localTime <= kfB.time) {
      const span = kfB.time - kfA.time
      if (span <= 1e-6) return kfB.value
      const rawT = (localTime - kfA.time) / span
      const easedT = applyEasing(rawT, kfA.easing, kfA.bezier)
      return kfA.value + (kfB.value - kfA.value) * easedT
    }
  }
  return last.value
}

export function upsertKeyframe(
  existing: Keyframe[] | undefined,
  time: number,
  value: number,
  easing: EasingType = 'easeInOut',
  bezier?: CubicBezier
): Keyframe[] {
  const list = existing ? [...existing] : []
  const roundedTime = Math.max(0, Math.round(time * 1000) / 1000)
  const nearIdx = list.findIndex((k) => Math.abs(k.time - roundedTime) < 0.03)
  if (nearIdx >= 0) {
    list[nearIdx] = {
      ...list[nearIdx],
      time: roundedTime,
      value,
    }
  } else {
    list.push({
      id: `kf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      time: roundedTime,
      value,
      easing,
      bezier,
    })
  }
  return list.sort((a, b) => a.time - b.time)
}

export function formatTimecode(seconds: number, fps = 30): string {
  const safe = Math.max(0, seconds)
  const hrs = Math.floor(safe / 3600)
  const mins = Math.floor((safe % 3600) / 60)
  const secs = Math.floor(safe % 60)
  const frames = Math.floor((safe - Math.floor(safe)) * fps)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(hrs)}:${pad(mins)}:${pad(secs)}:${pad(frames)}`
}
