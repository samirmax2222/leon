import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createWallpaperController } from '../src/wallpaper-controller.mjs'

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'leon-wallpaper-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const first = path.join(directory, 'first.mp4')
  const second = path.join(directory, 'second.webm')
  await writeFile(first, 'video')
  await writeFile(second, 'video')
  return { directory, first, second }
}

function harness() {
  const windows = []
  const attached = []
  const controller = createWallpaperController({
    createWindow() {
      const target = { destroyed: false, filename: null,
        isDestroyed() { return this.destroyed },
        destroy() { this.destroyed = true },
        async loadVideo(filename) { this.filename = filename } }
      windows.push(target)
      return target
    },
    async attach(target) { attached.push(target) }
  })
  return { controller, windows, attached }
}

test('apply replaces only after attachment; stop restores the previous desktop', async (t) => {
  const { first, second } = await fixture(t)
  const { controller, windows, attached } = harness()
  await controller.apply(first)
  assert.equal(windows[0].filename, first)
  assert.equal(windows[0].destroyed, false)
  await controller.apply(second)
  assert.equal(windows[0].destroyed, true)
  assert.equal(windows[1].destroyed, false)
  assert.deepEqual(attached, windows)
  controller.stop()
  assert.equal(windows[1].destroyed, true)
  controller.stop()
})

test('invalid files and failed attachment keep the previous wallpaper', async (t) => {
  const { first, second, directory } = await fixture(t)
  const windows = []
  let fail = false
  const controller = createWallpaperController({
    createWindow() {
      const target = { destroyed: false, isDestroyed() { return this.destroyed },
        destroy() { this.destroyed = true }, async loadVideo() {} }
      windows.push(target)
      return target
    },
    async attach() { if (fail) throw new Error('WorkerW unavailable') }
  })
  await controller.apply(first)
  await assert.rejects(controller.apply('relative.mp4'), /local/)
  await assert.rejects(controller.apply(path.join(directory, 'no.txt')), /local/)
  await writeFile(path.join(directory, 'empty.mp4'), '')
  await assert.rejects(controller.apply(path.join(directory, 'empty.mp4')), /nonempty/)
  await assert.rejects(controller.apply(directory), /local/)
  fail = true
  await assert.rejects(controller.apply(second), /WorkerW unavailable/)
  assert.equal(windows[0].destroyed, false)
  assert.equal(windows[1].destroyed, true)
  controller.stop()
})

test('a video decoding failure removes the candidate without replacing the desktop', async (t) => {
  const { first, second } = await fixture(t)
  const windows = []
  const controller = createWallpaperController({
    createWindow() {
      const target = { destroyed: false, isDestroyed() { return this.destroyed }, destroy() { this.destroyed = true },
        async loadVideo(filename) { if (filename === second) throw new Error('Decode failed') } }
      windows.push(target)
      return target
    },
    async attach() {}
  })
  await controller.apply(first)
  await assert.rejects(controller.apply(second), /Decode failed/)
  assert.equal(windows[0].destroyed, false)
  assert.equal(windows[1].destroyed, true)
  controller.stop()
})

test('stop cancels an in-flight load and does not attach it later', async (t) => {
  const { first } = await fixture(t)
  let finish
  let attached = false
  let target
  const controller = createWallpaperController({
    createWindow() {
      target = { destroyed: false, isDestroyed() { return this.destroyed }, destroy() { this.destroyed = true },
        loadVideo() { return new Promise((resolve) => { finish = resolve }) } }
      return target
    },
    async attach() { attached = true }
  })
  const applying = controller.apply(first)
  while (!finish) await new Promise((resolve) => setImmediate(resolve))
  controller.stop()
  assert.equal(target.destroyed, true)
  finish()
  await applying
  assert.equal(attached, false)
})

test('a newer selection supersedes an in-flight attachment', async (t) => {
  const { first, second } = await fixture(t)
  let finish
  const windows = []
  const controller = createWallpaperController({
    createWindow() {
      const target = { destroyed: false, isDestroyed() { return this.destroyed }, destroy() { this.destroyed = true },
        async loadVideo(filename) { this.filename = filename } }
      windows.push(target)
      return target
    },
    async attach(target) {
      if (target.filename === first) await new Promise((resolve) => { finish = resolve })
    }
  })
  const applying = controller.apply(first)
  while (!finish) await new Promise((resolve) => setImmediate(resolve))
  await controller.apply(second)
  assert.equal(windows[0].destroyed, true)
  assert.equal(windows[1].destroyed, false)
  finish()
  await applying
  controller.stop()
  assert.equal(windows[1].destroyed, true)
})

test('stop cancels an in-flight attachment and retains no window', async (t) => {
  const { first } = await fixture(t)
  let finish
  let target
  const controller = createWallpaperController({
    createWindow() {
      target = { destroyed: false, isDestroyed() { return this.destroyed }, destroy() { this.destroyed = true },
        async loadVideo() {} }
      return target
    },
    async attach() { await new Promise((resolve) => { finish = resolve }) }
  })
  const applying = controller.apply(first)
  while (!finish) await new Promise((resolve) => setImmediate(resolve))
  controller.stop()
  assert.equal(target.destroyed, true)
  finish()
  await applying
  await controller.refresh()
  assert.equal(target.destroyed, true)
})

test('refresh rebuilds for display changes and stop prevents future refreshes', async (t) => {
  const { first } = await fixture(t)
  const { controller, windows } = harness()
  await controller.apply(first)
  await controller.refresh()
  assert.equal(windows.length, 2)
  assert.equal(windows[0].destroyed, true)
  assert.equal(windows[1].filename, first)
  controller.stop()
  await controller.refresh()
  assert.equal(windows.length, 2)
})

test('the isolated player reports playback, decode errors and timeouts', async () => {
  const script = await readFile(new URL('../wallpaper/player.js', import.meta.url), 'utf8')
  for (const scenario of ['playing', 'error', 'timeout', 'remote']) {
    const events = {}
    let timeout
    const video = { addEventListener(name, callback) { events[name] = callback },
      play: async () => {} }
    const window = {}
    const source = scenario === 'remote' ? 'https://example.com/video.mp4' : 'file:///C:/video.mp4'
    runInNewContext(script, { window, document: { querySelector: () => video },
      location: { search: `?video=${encodeURIComponent(source)}` }, URL, URLSearchParams,
      setTimeout(callback) { timeout = callback; return 1 }, clearTimeout() {} })
    if (scenario === 'playing' || scenario === 'error') events[scenario]()
    if (scenario === 'timeout') timeout()
    const result = await window.wallpaperReady
    if (scenario === 'playing') {
      assert.equal(result, '')
      assert.equal(video.src, source)
    } else {
      assert.notEqual(result, '')
    }
  }
})
