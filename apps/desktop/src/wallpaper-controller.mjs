import { stat } from 'node:fs/promises'
import path from 'node:path'

const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.ogv'])

/** Owns a single temporary wallpaper. A failed replacement leaves the old one running. */
export function createWallpaperController({ createWindow, attach }) {
  let current
  let currentFilename
  let generation = 0
  let applying = false
  const pending = new Set()

  function dispose(target) {
    if (target && !target.isDestroyed()) target.destroy()
  }

  return {
    async apply(filename) {
      const operation = ++generation
      applying = true
      for (const target of pending) dispose(target)
      let candidate
      try {
        if (!path.isAbsolute(filename) || !VIDEO_EXTENSIONS.has(path.extname(filename).toLowerCase())) {
          throw new Error('Choose a local MP4, WebM or OGV video.')
        }
        const info = await stat(filename)
        if (!info.isFile() || !info.size) throw new Error('Choose a nonempty video file.')
        if (operation !== generation) return
        candidate = createWindow()
        pending.add(candidate)
        await candidate.loadVideo(filename)
        if (operation !== generation) return
        await attach(candidate)
        if (operation !== generation) return
        const previous = current
        current = candidate
        currentFilename = filename
        dispose(previous)
      } catch (error) {
        if (operation === generation) throw error
      } finally {
        if (operation === generation) applying = false
        if (candidate) pending.delete(candidate)
        if (candidate !== current) dispose(candidate)
      }
    },
    async refresh() {
      if (current && currentFilename && !applying) await this.apply(currentFilename)
    },
    stop() {
      generation++
      applying = false
      for (const target of pending) dispose(target)
      dispose(current)
      current = undefined
      currentFilename = undefined
    }
  }
}
