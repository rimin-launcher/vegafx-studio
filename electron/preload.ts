import { contextBridge, ipcRenderer } from 'electron'

const api = {
  isElectron: true,
  platform: process.platform,
  openMediaDialog: () => ipcRenderer.invoke('dialog:openMedia'),
  saveProjectDialog: (defaultName: string, jsonContent: string) =>
    ipcRenderer.invoke('dialog:saveProject', defaultName, jsonContent),
  openProjectDialog: () => ipcRenderer.invoke('dialog:openProject'),
  chooseExportPath: (defaultName: string, format: 'mp4' | 'webm') =>
    ipcRenderer.invoke('dialog:chooseExportPath', defaultName, format),
  checkFfmpegAvailable: () => ipcRenderer.invoke('export:checkFfmpeg'),
  startFfmpegExport: (config: Record<string, unknown>) =>
    ipcRenderer.invoke('export:start', config),
  sendExportFrame: (jobId: string, frameIndex: number, jpegBase64: string) =>
    ipcRenderer.invoke('export:frame', jobId, frameIndex, jpegBase64),
  finishFfmpegExport: (jobId: string) => ipcRenderer.invoke('export:finish', jobId),
  cancelFfmpegExport: (jobId: string) => ipcRenderer.invoke('export:cancel', jobId),
  onExportProgress: (callback: (progress: unknown) => void) => {
    const listener = (_event: unknown, payload: unknown) => callback(payload)
    ipcRenderer.on('export:progress', listener)
    return () => ipcRenderer.removeListener('export:progress', listener)
  },
}

contextBridge.exposeInMainWorld('electronAPI', api)
