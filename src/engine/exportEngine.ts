import type { EditorProject, ExportOptions, ExportProgress } from '../types/editor'
import { studioAudioEngine } from './audioEngine'
import { videoCompositor } from './compositor'
import { isNativeMobile, saveAndShareVideoOnMobile } from './mobileBridge'

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize)
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

export function getProjectDuration(project: EditorProject): number {
  let maxEnd = 5
  for (const clip of project.clips) {
    const end = clip.startTime + clip.duration
    if (end > maxEnd) maxEnd = end
  }
  return Math.ceil(maxEnd * 10) / 10
}

/**
 * Dual video export engine:
 * 1) In Electron with FFmpeg available: renders exact frame-by-frame PNG/JPEG frames + 48kHz WAV mixdown
 *    and pipes them to native FFmpeg for H.264 MP4 or VP9 WebM encoding.
 * 2) In browser preview (or fallback): captures live compositor canvas + mixed Web Audio via MediaRecorder.
 */
export async function exportProjectVideo(
  project: EditorProject,
  options: ExportOptions,
  onProgress: (progress: ExportProgress) => void,
  abortSignal?: AbortSignal
): Promise<{ outputPath?: string; downloadedFileName?: string }> {
  const totalDuration = getProjectDuration(project)
  const totalFrames = Math.max(1, Math.ceil(totalDuration * options.fps))

  // Path A: Native Electron FFmpeg export
  if (window.electronAPI?.isElectron) {
    const ffmpegStatus = await window.electronAPI.checkFfmpegAvailable()
    if (ffmpegStatus.available) {
      const saveDialog = await window.electronAPI.chooseExportPath(
        options.fileName,
        options.format
      )
      if (saveDialog.canceled || !saveDialog.filePath) {
        throw new Error('내보내기가 취소되었습니다.')
      }

      onProgress({
        phase: 'preparing',
        percent: 5,
        currentFrame: 0,
        totalFrames,
        message: '오디오 트랙(EQ·AI 덕킹 포함) 믹스다운 중...',
      })

      const wavBuf = await studioAudioEngine.renderMixdownWav(
        project,
        totalDuration,
        options.normalizeAudio ? options.targetLufs : undefined
      )
      const audioWavBase64 = wavBuf ? arrayBufferToBase64(wavBuf) : undefined

      const { jobId } = await window.electronAPI.startFfmpegExport({
        outputPath: saveDialog.filePath,
        width: options.width,
        height: options.height,
        fps: options.fps,
        format: options.format,
        videoBitrateKbps: options.videoBitrateKbps,
        audioBitrateKbps: options.audioBitrateKbps,
        totalFrames,
        audioWavBase64,
      })

      const offscreen = document.createElement('canvas')
      offscreen.width = options.width
      offscreen.height = options.height
      const scaledProject: EditorProject = {
        ...project,
        width: options.width,
        height: options.height,
      }

      try {
        for (let frame = 0; frame < totalFrames; frame++) {
          if (abortSignal?.aborted) {
            await window.electronAPI.cancelFfmpegExport(jobId)
            throw new Error('사용자가 내보내기를 중단했습니다.')
          }
          const t = frame / options.fps
          await videoCompositor.seekVideosForExport(scaledProject, t)
          videoCompositor.renderFrame(offscreen, scaledProject, t, { isExport: true })
          const dataUrl = offscreen.toDataURL('image/jpeg', 0.92)
          const base64 = dataUrl.split(',')[1] || ''
          await window.electronAPI.sendExportFrame(jobId, frame, base64)

          if (frame % 3 === 0 || frame === totalFrames - 1) {
            onProgress({
              phase: 'rendering',
              percent: Math.round(10 + ((frame + 1) / totalFrames) * 80),
              currentFrame: frame + 1,
              totalFrames,
              message: `FFmpeg 프레임 렌더링 (${frame + 1} / ${totalFrames})`,
            })
          }
        }

        onProgress({
          phase: 'encoding',
          percent: 94,
          currentFrame: totalFrames,
          totalFrames,
          message: `FFmpeg ${options.format.toUpperCase()} 인코딩 마무리 중...`,
        })

        const result = await window.electronAPI.finishFfmpegExport(jobId)
        onProgress({
          phase: 'done',
          percent: 100,
          currentFrame: totalFrames,
          totalFrames,
          message: `내보내기 완료: ${result.outputPath}`,
        })
        return { outputPath: result.outputPath }
      } catch (err) {
        await window.electronAPI.cancelFfmpegExport(jobId).catch(() => {})
        throw err
      }
    }
  }

  // Path B: Browser / Fallback MediaRecorder export (WebM / MP4 where supported)
  onProgress({
    phase: 'preparing',
    percent: 4,
    currentFrame: 0,
    totalFrames,
    message: '브라우저 인코더(MediaRecorder) 및 오디오 스트림 초기화 중...',
  })

  const canvas = document.createElement('canvas')
  canvas.width = options.width
  canvas.height = options.height
  const scaledProject: EditorProject = {
    ...project,
    width: options.width,
    height: options.height,
  }

  const videoStream = canvas.captureStream(options.fps)
  const audioDest = studioAudioEngine.getMediaStreamDestination()
  const combinedStream = new MediaStream([
    ...videoStream.getVideoTracks(),
    ...audioDest.stream.getAudioTracks(),
  ])

  const preferredMimes =
    options.format === 'mp4'
      ? ['video/mp4;codecs=avc1,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
      : ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']

  const mimeType = preferredMimes.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm'
  const recorder = new MediaRecorder(combinedStream, {
    mimeType,
    videoBitsPerSecond: options.videoBitrateKbps * 1000,
    audioBitsPerSecond: options.audioBitrateKbps * 1000,
  })

  const chunks: BlobPart[] = []
  recorder.ondataavailable = (ev) => {
    if (ev.data.size > 0) chunks.push(ev.data)
  }

  const completion = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }))
    recorder.onerror = () => reject(new Error('MediaRecorder 인코딩 중 오류가 발생했습니다.'))
  })

  recorder.start(200)
  studioAudioEngine.startPlayback(scaledProject, 0)

  const startMs = performance.now()
  let frameIdx = 0

  await new Promise<void>((resolve, reject) => {
    const step = () => {
      if (abortSignal?.aborted) {
        studioAudioEngine.stopAll()
        recorder.stop()
        reject(new Error('내보내기가 취소되었습니다.'))
        return
      }
      const elapsedSec = (performance.now() - startMs) / 1000
      if (elapsedSec >= totalDuration) {
        studioAudioEngine.stopAll()
        recorder.stop()
        resolve()
        return
      }
      videoCompositor.syncVideosPlayback(scaledProject, elapsedSec, true)
      videoCompositor.renderFrame(canvas, scaledProject, elapsedSec, { isExport: true })
      frameIdx = Math.min(totalFrames, Math.floor(elapsedSec * options.fps))

      onProgress({
        phase: 'rendering',
        percent: Math.min(96, Math.round(5 + (elapsedSec / totalDuration) * 90)),
        currentFrame: frameIdx,
        totalFrames,
        message: `실시간 영상 렌더링 (${elapsedSec.toFixed(1)}s / ${totalDuration.toFixed(1)}s)`,
      })
      requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })

  const blob = await completion
  const actualExt = mimeType.includes('mp4') ? 'mp4' : 'webm'
  const fileName = `${options.fileName.replace(/\.(mp4|webm)$/i, '')}.${actualExt}`

  if (isNativeMobile()) {
    onProgress({
      phase: 'encoding',
      percent: 98,
      currentFrame: totalFrames,
      totalFrames,
      message: '안드로이드 기기(Documents/VegaFX)에 영상 저장 중...',
    })
    const saved = await saveAndShareVideoOnMobile(blob, fileName)
    onProgress({
      phase: 'done',
      percent: 100,
      currentFrame: totalFrames,
      totalFrames,
      message: `안드로이드 저장 완료: Documents/VegaFX/${saved.fileName}`,
    })
    return { outputPath: saved.uri, downloadedFileName: saved.fileName }
  }

  const downloadUrl = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = downloadUrl
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => URL.revokeObjectURL(downloadUrl), 4000)

  onProgress({
    phase: 'done',
    percent: 100,
    currentFrame: totalFrames,
    totalFrames,
    message: `다운로드 완료: ${fileName}`,
  })

  return { downloadedFileName: fileName }
}
