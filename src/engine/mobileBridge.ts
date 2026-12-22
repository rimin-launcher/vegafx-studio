import { Capacitor } from '@capacitor/core'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import { StatusBar, Style } from '@capacitor/status-bar'

export function isNativeMobile(): boolean {
  return Capacitor.isNativePlatform()
}

export function getRuntimePlatform(): 'electron' | 'android' | 'ios' | 'web' {
  if (window.electronAPI?.isElectron) return 'electron'
  const capPlatform = Capacitor.getPlatform()
  if (capPlatform === 'android') return 'android'
  if (capPlatform === 'ios') return 'ios'
  return 'web'
}

/**
 * Configures native Android/iOS status bar styling to match VegaFX Studio dark theme.
 */
export async function initMobileSystemUI(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    await StatusBar.setStyle({ style: Style.Dark })
    if (Capacitor.getPlatform() === 'android') {
      await StatusBar.setBackgroundColor({ color: '#0f1115' })
    }
  } catch {
    // Ignore on platforms where StatusBar plugin is unavailable
  }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const idx = result.indexOf(',')
      resolve(idx >= 0 ? result.slice(idx + 1) : result)
    }
    reader.onerror = () => reject(new Error('파일 인코딩 변환에 실패했습니다.'))
    reader.readAsDataURL(blob)
  })
}

/**
 * Saves an exported video Blob into Android Documents/VegaFX and opens the native Share sheet.
 */
export async function saveAndShareVideoOnMobile(
  blob: Blob,
  fileName: string
): Promise<{ uri: string; fileName: string }> {
  const safeName = fileName.replace(/[^\w가-힣.-]+/g, '_')
  const relPath = `VegaFX/${safeName}`
  const base64Data = await blobToBase64(blob)

  const writeRes = await Filesystem.writeFile({
    path: relPath,
    data: base64Data,
    directory: Directory.Documents,
    recursive: true,
  })

  try {
    await Share.share({
      title: safeName,
      text: 'VegaFX Studio에서 렌더링된 영상입니다.',
      url: writeRes.uri,
      dialogTitle: '렌더링 영상 저장 및 공유',
    })
  } catch {
    // User closed share dialog; file is already saved in Documents/VegaFX
  }

  return { uri: writeRes.uri, fileName: safeName }
}

/**
 * Saves a .vegafx JSON project file to Android Documents/VegaFX and offers native sharing.
 */
export async function saveProjectOnMobile(
  fileName: string,
  jsonContent: string
): Promise<{ uri: string; fileName: string }> {
  const safeName = fileName.replace(/[^\w가-힣.-]+/g, '_')
  const relPath = `VegaFX/${safeName}`

  const writeRes = await Filesystem.writeFile({
    path: relPath,
    data: jsonContent,
    directory: Directory.Documents,
    encoding: Encoding.UTF8,
    recursive: true,
  })

  try {
    await Share.share({
      title: safeName,
      text: 'VegaFX Studio 프로젝트 파일',
      url: writeRes.uri,
      dialogTitle: '프로젝트 파일 공유 / 백업',
    })
  } catch {
    // Saved locally regardless of share dismissal
  }

  return { uri: writeRes.uri, fileName: safeName }
}
