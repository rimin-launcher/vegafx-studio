import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface FfmpegStartConfig {
  outputPath: string
  width: number
  height: number
  fps: number
  format: 'mp4' | 'webm'
  videoBitrateKbps: number
  audioBitrateKbps: number
  totalFrames: number
  audioWavBase64?: string
}

interface ActiveExportJob {
  id: string
  outputPath: string
  process: ChildProcessWithoutNullStreams
  tempAudioPath?: string
  stderrLogs: string[]
  exitPromise: Promise<void>
}

export function resolveFfmpegBinary(): string | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const staticPath: unknown = require('ffmpeg-static')
    if (typeof staticPath === 'string' && staticPath.length > 0) {
      // Handle electron-builder asarUnpack path rewrite
      const unpacked = staticPath.replace('app.asar', 'app.asar.unpacked')
      if (existsSync(unpacked)) return unpacked
      if (existsSync(staticPath)) return staticPath
    }
  } catch {
    // Fall back to system PATH ffmpeg
  }

  const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['ffmpeg'], {
    encoding: 'utf8',
  })
  if (probe.status === 0 && probe.stdout.trim()) {
    return probe.stdout.trim().split(/\r?\n/)[0]
  }
  return null
}

export class FfmpegExportManager {
  private jobs = new Map<string, ActiveExportJob>()

  checkAvailable(): { available: boolean; path?: string } {
    const bin = resolveFfmpegBinary()
    return bin ? { available: true, path: bin } : { available: false }
  }

  startJob(config: FfmpegStartConfig): { jobId: string } {
    const ffmpegBin = resolveFfmpegBinary()
    if (!ffmpegBin) {
      throw new Error('FFmpeg 바이너리를 찾을 수 없습니다. ffmpeg-static 또는 시스템 FFmpeg를 설치해 주세요.')
    }

    const jobId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
    let tempAudioPath: string | undefined

    if (config.audioWavBase64) {
      tempAudioPath = path.join(os.tmpdir(), `vegafx_audio_${jobId}.wav`)
      writeFileSync(tempAudioPath, Buffer.from(config.audioWavBase64, 'base64'))
    }

    const args: string[] = [
      '-y',
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      '-framerate',
      String(config.fps),
      '-i',
      '-',
    ]

    if (tempAudioPath) {
      args.push('-i', tempAudioPath)
    }

    if (config.format === 'mp4') {
      args.push(
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-preset',
        'medium',
        '-b:v',
        `${config.videoBitrateKbps}k`,
        '-movflags',
        '+faststart'
      )
      if (tempAudioPath) {
        args.push('-c:a', 'aac', '-b:a', `${config.audioBitrateKbps}k`, '-shortest')
      }
    } else {
      args.push(
        '-c:v',
        'libvpx-vp9',
        '-pix_fmt',
        'yuv420p',
        '-deadline',
        'good',
        '-cpu-used',
        '2',
        '-b:v',
        `${config.videoBitrateKbps}k`
      )
      if (tempAudioPath) {
        args.push('-c:a', 'libopus', '-b:a', `${config.audioBitrateKbps}k`, '-shortest')
      }
    }

    args.push(config.outputPath)

    const proc = spawn(ffmpegBin, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    const stderrLogs: string[] = []
    proc.stderr.on('data', (chunk: Buffer) => {
      stderrLogs.push(chunk.toString('utf8'))
      if (stderrLogs.length > 40) stderrLogs.shift()
    })

    const exitPromise = new Promise<void>((resolve, reject) => {
      proc.on('error', (err) => reject(err))
      proc.on('close', (code) => {
        if (tempAudioPath && existsSync(tempAudioPath)) {
          try {
            unlinkSync(tempAudioPath)
          } catch {
            // Ignore temp cleanup failure
          }
        }
        if (code === 0) resolve()
        else reject(new Error(`FFmpeg 종료 코드 ${code}: ${stderrLogs.slice(-4).join(' ')}`))
      })
    })

    this.jobs.set(jobId, {
      id: jobId,
      outputPath: config.outputPath,
      process: proc,
      tempAudioPath,
      stderrLogs,
      exitPromise,
    })

    return { jobId }
  }

  async writeFrame(jobId: string, jpegBase64: string): Promise<void> {
    const job = this.jobs.get(jobId)
    if (!job) throw new Error('진행 중인 내보내기 작업을 찾을 수 없습니다.')
    const buf = Buffer.from(jpegBase64, 'base64')
    const canContinue = job.process.stdin.write(buf)
    if (!canContinue) {
      await new Promise<void>((resolve) => job.process.stdin.once('drain', resolve))
    }
  }

  async finishJob(jobId: string): Promise<{ outputPath: string }> {
    const job = this.jobs.get(jobId)
    if (!job) throw new Error('진행 중인 내보내기 작업을 찾을 수 없습니다.')
    job.process.stdin.end()
    try {
      await job.exitPromise
      return { outputPath: job.outputPath }
    } finally {
      this.jobs.delete(jobId)
    }
  }

  async cancelJob(jobId: string): Promise<void> {
    const job = this.jobs.get(jobId)
    if (!job) return
    try {
      job.process.kill('SIGKILL')
    } catch {
      // Ignore already exited
    }
    if (job.tempAudioPath && existsSync(job.tempAudioPath)) {
      try {
        unlinkSync(job.tempAudioPath)
      } catch {
        // Ignore cleanup failure
      }
    }
    this.jobs.delete(jobId)
  }
}
