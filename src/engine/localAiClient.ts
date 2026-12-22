export interface GpuInfo {
  has_cuda: boolean
  device: string
  gpu_name: string
  vram_gb: number
  torch_installed: boolean
  platform: string
}

export interface AiEngineStatus {
  id: string
  name: string
  category: 'core' | 'audio' | 'video'
  installed: boolean
  active_backend: string
  description: string
  install_hint: string
}

export interface ServerHealthResponse {
  ok: boolean
  version: string
  gpu: GpuInfo
  lan_url: string
  engines: AiEngineStatus[]
}

export interface WaveformAnalysisResponse {
  file_id: string
  duration: number
  peaks: number[]
  best_start: number
  best_end: number
  detected_pitch_hz: number
}

export type LocalAiMode = 'full_remake' | 'face_motion' | 'voice_only' | 'otomad_video' | 'mv_stage_otomad'
export type LocalVoiceMode = 'otomad_vocal' | 'sing_cover'

export interface SynthesisJobResponse {
  job_id: string
  status: 'queued' | 'running' | 'completed' | 'failed'
  progress: number
  stage: string
  mode: LocalAiMode
  output_filename: string | null
  output_url: string | null
  engines_used: Record<string, string>
  notes_detected: number
  error: string | null
  elapsed_sec: number
}

const STORAGE_KEY = 'vegafx_local_ai_server_url'

export function getSavedServerUrl(): string {
  if (typeof window !== 'undefined' && window.location.port === '8765') {
    return window.location.origin
  }
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved && saved.trim()) return saved.trim().replace(/\/+$/, '')
  } catch {
    // ignore storage restrictions
  }
  return 'http://127.0.0.1:8765'
}

export function saveServerUrl(url: string): string {
  const clean = url.trim().replace(/\/+$/, '') || 'http://127.0.0.1:8765'
  try {
    localStorage.setItem(STORAGE_KEY, clean)
  } catch {
    // ignore
  }
  return clean
}

export async function checkLocalAiHealth(serverUrl: string): Promise<ServerHealthResponse> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 3500)
  try {
    const res = await fetch(`${serverUrl}/api/health`, {
      method: 'GET',
      signal: controller.signal,
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.json()) as ServerHealthResponse
  } finally {
    window.clearTimeout(timer)
  }
}

export async function analyzeWaveformOnServer(
  serverUrl: string,
  file: File
): Promise<WaveformAnalysisResponse> {
  const fd = new FormData()
  fd.append('file', file, file.name)
  const res = await fetch(`${serverUrl}/api/waveform`, {
    method: 'POST',
    body: fd,
  })
  if (!res.ok) throw new Error(`파형 분석 실패 (HTTP ${res.status})`)
  return (await res.json()) as WaveformAnalysisResponse
}

export interface StartSynthesisPayload {
  referenceVideo: File
  sourceVisual?: File | null
  sourceVoice?: File | null
  referenceVocals?: File | null
  referenceBgm?: File | null
  mode: LocalAiMode
  voiceMode: LocalVoiceMode
  voiceEngine?: 'auto' | 'world' | 'seedvc'
  visualStyle?: 'auto' | 'cartoon_1930s'
  audioOffsetSec?: number
  sliceStart?: number | null
  sliceEnd?: number | null
  semitoneShift: number
  formantShift: number
  vocalGain: number
  bgmGain: number
  colorMatchStrength: number
  maxDuration: number
}

export async function startLocalAiSynthesis(
  serverUrl: string,
  payload: StartSynthesisPayload
): Promise<SynthesisJobResponse> {
  const fd = new FormData()
  fd.append('reference_video', payload.referenceVideo, payload.referenceVideo.name)
  if (payload.sourceVisual) {
    fd.append('source_visual', payload.sourceVisual, payload.sourceVisual.name)
  }
  if (payload.sourceVoice) {
    fd.append('source_voice', payload.sourceVoice, payload.sourceVoice.name)
  }
  if (payload.referenceVocals) {
    fd.append('reference_vocals', payload.referenceVocals, payload.referenceVocals.name)
  }
  if (payload.referenceBgm) {
    fd.append('reference_bgm', payload.referenceBgm, payload.referenceBgm.name)
  }
  fd.append('mode', payload.mode)
  fd.append('voice_mode', payload.voiceMode)
  fd.append('voice_engine', payload.voiceEngine || 'auto')
  fd.append('visual_style', payload.visualStyle || 'auto')
  if (payload.audioOffsetSec && payload.audioOffsetSec > 0) {
    fd.append('audio_offset_sec', String(payload.audioOffsetSec))
  }
  if (payload.sliceStart != null && payload.sliceEnd != null) {
    fd.append('slice_start', String(payload.sliceStart))
    fd.append('slice_end', String(payload.sliceEnd))
  }
  fd.append('semitone_shift', String(payload.semitoneShift))
  fd.append('formant_shift', String(payload.formantShift))
  fd.append('vocal_gain', String(payload.vocalGain))
  fd.append('bgm_gain', String(payload.bgmGain))
  fd.append('color_match_strength', String(payload.colorMatchStrength))
  fd.append('max_duration', String(payload.maxDuration))

  const res = await fetch(`${serverUrl}/api/synthesize`, {
    method: 'POST',
    body: fd,
  })
  if (!res.ok) {
    const txt = await res.text().catch(() => '')
    throw new Error(`합성 요청 실패 (${res.status}): ${txt.slice(0, 140)}`)
  }
  return (await res.json()) as SynthesisJobResponse
}

export async function startDemoSynthesisOnServer(
  serverUrl: string,
  mode: LocalAiMode,
  voiceMode: LocalVoiceMode
): Promise<SynthesisJobResponse> {
  const fd = new FormData()
  fd.append('mode', mode)
  fd.append('voice_mode', voiceMode)
  const res = await fetch(`${serverUrl}/api/demo-synthesize`, {
    method: 'POST',
    body: fd,
  })
  if (!res.ok) throw new Error(`샘플 테스트 요청 실패 (HTTP ${res.status})`)
  return (await res.json()) as SynthesisJobResponse
}

export async function pollLocalAiJob(
  serverUrl: string,
  jobId: string
): Promise<SynthesisJobResponse> {
  const res = await fetch(`${serverUrl}/api/jobs/${jobId}`)
  if (!res.ok) throw new Error(`작업 상태 조회 실패 (HTTP ${res.status})`)
  return (await res.json()) as SynthesisJobResponse
}

export async function installOptionalAiEngine(
  serverUrl: string,
  engineId: string
): Promise<{ ok: boolean; engine_id: string; message: string; engines: AiEngineStatus[] }> {
  const res = await fetch(`${serverUrl}/api/install-engine/${engineId}`, {
    method: 'POST',
  })
  if (!res.ok) throw new Error(`엔진 설치 요청 실패 (HTTP ${res.status})`)
  return (await res.json()) as {
    ok: boolean
    engine_id: string
    message: string
    engines: AiEngineStatus[]
  }
}
