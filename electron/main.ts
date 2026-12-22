import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { FfmpegExportManager, type FfmpegStartConfig } from './ffmpegExporter'

const ffmpegManager = new FfmpegExportManager()
let mainWindow: BrowserWindow | null = null

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'vegafx-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true,
    },
  },
])

function createMainWindow(): void {
  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1120,
    minHeight: 700,
    backgroundColor: '#0f1115',
    title: 'VegaFX Studio',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  mainWindow = win

  const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5173'
  const distIndex = path.join(__dirname, '..', 'dist', 'index.html')
  const isDevFlag = process.argv.includes('--dev')

  if (!app.isPackaged && (isDevFlag || !existsSync(distIndex))) {
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(distIndex)
  }

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })
}

function registerIpcHandlers(): void {
  ipcMain.handle('dialog:openMedia', async () => {
    const res = await dialog.showOpenDialog({
      title: '미디어 파일 가져오기 (영상 · 음악 · 이미지)',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: '지원 미디어 파일',
          extensions: [
            'mp4',
            'mov',
            'webm',
            'mkv',
            'avi',
            'm4v',
            'mp3',
            'wav',
            'ogg',
            'flac',
            'aac',
            'm4a',
            'png',
            'jpg',
            'jpeg',
            'webp',
            'gif',
          ],
        },
        { name: '모든 파일', extensions: ['*'] },
      ],
    })
    if (res.canceled) return []

    return res.filePaths.map((filePath) => ({
      filePath,
      name: path.basename(filePath),
      mediaUrl: `vegafx-media://local?path=${encodeURIComponent(filePath)}`,
    }))
  })

  ipcMain.handle(
    'dialog:saveProject',
    async (_ev, defaultName: string, jsonContent: string) => {
      const res = await dialog.showSaveDialog({
        title: 'VegaFX 프로젝트 저장',
        defaultPath: defaultName,
        filters: [{ name: 'VegaFX 프로젝트 (*.vegafx)', extensions: ['vegafx'] }],
      })
      if (res.canceled || !res.filePath) return { canceled: true }
      writeFileSync(res.filePath, jsonContent, 'utf8')
      return { canceled: false, filePath: res.filePath }
    }
  )

  ipcMain.handle('dialog:openProject', async () => {
    const res = await dialog.showOpenDialog({
      title: 'VegaFX 프로젝트 열기',
      properties: ['openFile'],
      filters: [{ name: 'VegaFX 프로젝트 (*.vegafx)', extensions: ['vegafx', 'json'] }],
    })
    if (res.canceled || res.filePaths.length === 0) return { canceled: true }
    const filePath = res.filePaths[0]
    const content = readFileSync(filePath, 'utf8')
    return { canceled: false, filePath, content }
  })

  ipcMain.handle(
    'dialog:chooseExportPath',
    async (_ev, defaultName: string, format: 'mp4' | 'webm') => {
      const safeName = defaultName.replace(/\.(mp4|webm)$/i, '')
      const res = await dialog.showSaveDialog({
        title: '렌더링 영상 저장 위치 선택',
        defaultPath: `${safeName}.${format}`,
        filters: [
          format === 'mp4'
            ? { name: 'MP4 Video (*.mp4)', extensions: ['mp4'] }
            : { name: 'WebM Video (*.webm)', extensions: ['webm'] },
        ],
      })
      if (res.canceled || !res.filePath) return { canceled: true }
      return { canceled: false, filePath: res.filePath }
    }
  )

  ipcMain.handle('export:checkFfmpeg', () => ffmpegManager.checkAvailable())
  ipcMain.handle('export:start', (_ev, config: FfmpegStartConfig) => ffmpegManager.startJob(config))
  ipcMain.handle('export:frame', (_ev, jobId: string, _frameIdx: number, jpegBase64: string) =>
    ffmpegManager.writeFrame(jobId, jpegBase64)
  )
  ipcMain.handle('export:finish', (_ev, jobId: string) => ffmpegManager.finishJob(jobId))
  ipcMain.handle('export:cancel', (_ev, jobId: string) => ffmpegManager.cancelJob(jobId))
}

app.whenReady().then(() => {
  // Custom media streaming protocol supporting HTTP byte ranges for large local video playback
  protocol.handle('vegafx-media', (request) => {
    const reqUrl = new URL(request.url)
    const localPath = reqUrl.searchParams.get('path')
    if (!localPath || !existsSync(localPath)) {
      return new Response('Media file not found', { status: 404 })
    }
    return net.fetch(pathToFileURL(localPath).toString(), {
      headers: request.headers,
    })
  })

  Menu.setApplicationMenu(null)
  registerIpcHandlers()
  createMainWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
