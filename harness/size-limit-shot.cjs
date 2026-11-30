/** 拖到极限后截图，肉眼确认「大小」列内容没有消失 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

app.disableHardwareAcceleration()

const PREP = `
async (idx) => {
  await new Promise((r) => setTimeout(r, 700))
  const t = document.querySelector('table.files')
  const ths = [...t.querySelectorAll('thead th')]
  const r = ths[idx].getBoundingClientRect()
  return { x: Math.round(r.right), y: Math.round(r.top + r.height / 2) }
}
`

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: true, width: 1240, height: 760, webPreferences: { contextIsolation: true } })
  const url = 'file:///' + path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/') + '?panel=file'
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const send = (type, x, y, extra = {}) => win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1, ...extra })
  const dir = path.join(__dirname, '..', 'harness-dist', 'shots')
  fs.mkdirSync(dir, { recursive: true })

  for (const [idx, dist, name] of [[2, 120, 'wide'], [1, 120, 'narrow']]) {
    await win.loadURL(url)
    const b = await win.webContents.executeJavaScript(`(${PREP})(${idx})`)
    send('mouseMove', b.x, b.y)
    await sleep(30)
    send('mouseDown', b.x, b.y)
    await sleep(30)
    for (let i = 1; i <= 10; i++) {
      send('mouseMove', b.x + (dist * i) / 10, b.y, { buttons: 1 })
      await sleep(25)
    }
    send('mouseUp', b.x + dist, b.y)
    await sleep(200)
    const info = await win.webContents.executeJavaScript(`(() => {
      const t = document.querySelector('table.files')
      const ths = [...t.querySelectorAll('thead th')]
      const td = t.querySelector('tbody td.col-size')
      return { w: ths.map((h) => Math.round(h.getBoundingClientRect().width)), sizeText: td ? td.textContent.trim() : null,
               sizeClip: td ? td.scrollWidth - td.clientWidth : null,
               thSizeClip: (() => { const h = ths[2]; return h.scrollWidth - h.clientWidth })() }
    })()`)
    const shot = await win.webContents.capturePage()
    fs.writeFileSync(path.join(dir, `size-limit-${name}.png`), shot.toPNG())
    console.log(name + ' ' + JSON.stringify(info))
  }
  app.exit(0)
})
