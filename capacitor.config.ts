import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.vegafx.studio',
  appName: 'VegaFX Studio',
  webDir: 'dist',
  backgroundColor: '#0f1115',
  server: {
    androidScheme: 'http',
    cleartext: true,
  },
  android: {
    allowMixedContent: true,
    backgroundColor: '#0f1115',
    captureInput: true,
    webContentsDebuggingEnabled: true,
  },
  plugins: {
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#0f1115',
      overlaysWebView: false,
    },
  },
}

export default config
