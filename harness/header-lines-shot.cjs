/** 截表头：确认每条列边界默认就有一条可见的竖线 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
app.disableHardwareAcceleration()

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: true, width: 1240, height: 700, webPreferences: { contextIsolation: true } })
  const url = 'file:///' + path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/') + '?panel=file'
  await win.loadURL(url)
  await new Promise((r) => setTimeout(r, 900))
  const geo = await win.webContents.executeJavaScript(`(() => {
    const ths = [...document.querySelectorAll('table.files thead th')]
    const t = document.querySelector('table.files').getBoundingClientRect()
    return {
      bounds: ths.map((h) => Math.round(h.getBoundingClientRect().right)),
      lines: [...document.querySelectorAll('.col-resizer')].map((e) => {
        const b = e.getBoundingClientRect()
        const cs = getComputedStyle(e, '::after')
        return { side: e.className.includes('at-r') ? 'r' : 'l', x: Math.round(b.left), w: Math.round(b.width), color: cs.backgroundColor }
      }),
      box: { x: Math.round(t.left), y: Math.round(t.top), w: Math.round(t.width), h: 60 }
    }
  })()`)
  console.log(JSON.stringify(geo, null, 1))
  const dir = path.join(__dirname, '..', 'harness-dist', 'shots')
  fs.mkdirSync(dir, { recursive: true })
  const img = await win.webContents.capturePage({ x: geo.box.x, y: geo.box.y, width: geo.box.w, height: geo.box.h })
  fs.writeFileSync(path.join(dir, 'header-lines.png'), img.toPNG())
  app.exit(0)
})
