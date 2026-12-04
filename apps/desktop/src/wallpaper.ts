import { BrowserWindow, screen, session } from 'electron'
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import { createWallpaperController } from './wallpaper-controller.mjs'

const exec = promisify(execFile)
const assets = fileURLToPath(new URL('../wallpaper/', import.meta.url))

/** Windows-only temporary wallpaper; the owner's original wallpaper is untouched. */
export function createVideoWallpaper(onError: (error: unknown) => void): {
  apply: (filename: string) => Promise<void>
  stop: () => void
  close: () => void
} {
  const isolated = session.fromPartition('leon-video-wallpaper')
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  isolated.setPermissionCheckHandler(() => false)
  const controller = createWallpaperController({
    createWindow: () => {
      const target = new BrowserWindow({
        width: 1, height: 1, show: false, frame: false, focusable: false,
        skipTaskbar: true, resizable: false, movable: false,
        webPreferences: { session: isolated, nodeIntegration: false, contextIsolation: true,
          sandbox: true, webSecurity: true, webviewTag: false, backgroundThrottling: false }
      })
      const abort = new AbortController()
      target.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      target.webContents.on('will-navigate', (event) => event.preventDefault())
      target.once('closed', () => abort.abort())
      return {
        target,
        signal: abort.signal,
        isDestroyed: (): boolean => target.isDestroyed(),
        destroy: (): void => { abort.abort(); target.destroy() },
        async loadVideo(filename: string): Promise<void> {
          await target.loadFile(path.join(assets, 'player.html'), { query: { video: pathToFileURL(filename).href } })
          const error = await target.webContents.executeJavaScript('window.wallpaperReady') as string
          if (error) throw new Error(error)
        }
      }
    },
    attach: async ({ target, signal }: { target: BrowserWindow, signal: AbortSignal }): Promise<void> => {
      const buffer = target.getNativeWindowHandle()
      const handle = buffer.length >= 8 ? buffer.readBigUInt64LE() : BigInt(buffer.readUInt32LE())
      if (!handle) throw new Error('The wallpaper window has no native handle.')
      const script = await readFile(path.join(assets, 'workerw.ps1'), 'utf8')
      // Only a numeric HWND is interpolated. The selected file never enters a shell command.
      const command = `${script}\n[DesktopWallpaper]::Attach(${handle.toString()})\n`
      const encoded = Buffer.from(command, 'utf16le').toString('base64')
      const powershell = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      try {
        await exec(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
          { windowsHide: true, timeout: 15_000, maxBuffer: 128 * 1024, signal })
      } catch (error) {
        throw new Error('Could not place the video behind desktop icons. Check that Windows Explorer is running and supports WorkerW.', { cause: error })
      }
    }
  })
  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  const refresh = (): void => {
    clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => void controller.refresh().catch(onError), 500)
  }
  screen.on('display-added', refresh)
  screen.on('display-removed', refresh)
  screen.on('display-metrics-changed', refresh)
  return {
    apply: controller.apply,
    stop: controller.stop,
    close: () => {
      clearTimeout(refreshTimer)
      screen.off('display-added', refresh)
      screen.off('display-removed', refresh)
      screen.off('display-metrics-changed', refresh)
      controller.stop()
    }
  }
}
