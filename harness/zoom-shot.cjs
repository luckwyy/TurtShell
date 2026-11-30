/** 放大截取表头某个边界附近 40x40 像素，确认 1px 提示线没被 th 的 overflow:hidden 裁掉 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: true, width: 1180, height: 640, webPreferences: { contextIsolation: true } })
  const url = 'file:///' + path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/') + '?panel=file'
  await win.loadURL(url)
  const info = await win.webContents.executeJavaScript(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    await sleep(800)
    const ths = [...document.querySelectorAll('table.files thead th')]
    const r = ths[3].getBoundingClientRect()
    return { x: Math.round(r.right), y: Math.round(r.top + r.height / 2) }
  })()`)
  win.webContents.sendInputEvent({ type: 'mouseMove', x: info.x - 2, y: info.y, button: 'left' })
  await new Promise((r) => setTimeout(r, 400))
  const img = await win.webContents.capturePage({ x: info.x - 24, y: info.y - 20, width: 48, height: 40 })
  const out = path.join(__dirname, '..', 'harness-dist', 'shots', 'zoom-boundary.png')
  fs.writeFileSync(out, img.toPNG())
  console.log('boundary=' + info.x + ' -> ' + out)
  app.exit(0)
})
