/** 125% / 150% 系统缩放下，鼠标位移与列宽变化是否仍 1:1（防止拖 10px 只走 2px 或反向） */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: true, width: 1240, height: 760, webPreferences: { contextIsolation: true } })
  const url = 'file:///' + path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/') + '?panel=file'
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const send = (type, x, y, extra = {}) => win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1, ...extra })

  for (const zoom of [1, 1.25, 1.5]) {
    win.webContents.setZoomFactor(zoom)
    await win.loadURL(url)
    await sleep(700)
    const b = await win.webContents.executeJavaScript(`(() => {
      const t = document.querySelector('table.files')
      const ths = [...t.querySelectorAll('thead th')]
      const r = ths[2].getBoundingClientRect()
      return { x: Math.round(r.right), y: Math.round(r.top + r.height / 2), w: ths.map((h) => Math.round(h.getBoundingClientRect().width)) }
    })()`)
    const px = Math.round(b.x * zoom)
    const py = Math.round(b.y * zoom)
    send('mouseMove', px, py)
    await sleep(40)
    send('mouseDown', px, py)
    await sleep(40)
    const marks = []
    for (let i = 1; i <= 4; i++) {
      send('mouseMove', px + Math.round(i * 10 * zoom), py, { buttons: 1 })
      await sleep(50)
      const w = await win.webContents.executeJavaScript(`(() => {
        const ths = [...document.querySelectorAll('table.files thead th')]
        return Math.round(ths[2].getBoundingClientRect().width)
      })()`)
      marks.push({ mouse: i * 10, sizeW: w })
    }
    send('mouseUp', px + Math.round(40 * zoom), py)
    await sleep(100)
    console.log(`zoom=${zoom} start=${b.w[2]} → ` + marks.map((m) => `mouse+${m.mouse}:${m.sizeW}`).join(' ') + ` (Δ=${marks[marks.length - 1].sizeW - b.w[2]})`)
  }
  app.exit(0)
})
