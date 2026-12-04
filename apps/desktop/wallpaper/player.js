const video = document.querySelector('video')
const source = new URLSearchParams(location.search).get('video')

// The host awaits this before replacing an existing wallpaper. No Node bridge is
// exposed to this page, and it can load only the local file chosen by the owner.
window.wallpaperReady = new Promise((resolve) => {
  let settled = false
  const finish = (message) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    resolve(message)
  }
  const timer = setTimeout(() => finish('The video took too long to load.'), 15000)
  video.addEventListener('error', () => finish('This video could not be decoded. Try another MP4, WebM or OGV file.'))
  video.addEventListener('playing', () => finish(''))
  try {
    if (!source || new URL(source).protocol !== 'file:') throw new Error('Invalid video')
    video.src = source
    video.play().catch(() => finish('This video could not be played. Try a supported video file.'))
  } catch {
    finish('This video could not be opened.')
  }
})
