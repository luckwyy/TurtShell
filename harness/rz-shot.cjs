/**
 * 截图留证：表头列边界悬停（1px 提示线）与拖动后的列宽变化。
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

app.disableHardwareAcceleration()

const PREP = `
async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  await sleep(800)
  const t = document.querySelector('table.files')
  const ths = [...t.querySelectorAll('thead th')]
  const r = ths[3].getBoundingClientRect()
  return { boundary: Math.round(r.right), y: Math.round(r.top + r.height / 2) }
}
`

async function main() {
  const win = new BrowserWindow({ show: true, width: 1180, height: 700, webPreferences: { contextIsolation: true } })
  const file = path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/')
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const send = (type, x, y, extra = {}) =>
    win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1, ...extra })
  const dir = path.join(__dirname, '..', 'harness-dist', 'shots')
  fs.mkdirSync(dir, { recursive: true })

  await win.loadURL('file:///' + file + '?panel=file')
  const info = await win.webContents.executeJavaScript(`(${PREP})()`)

  send('mouseMove', info.boundary - 2, info.y)
  await sleep(300)
  fs.writeFileSync(path.join(dir, 'hover-boundary.png'), (await win.webContents.capturePage()).toPNG())

  // 拖宽「修改时间」列
  send('mouseDown', info.boundary - 2, info.y)
  await sleep(30)
  for (let i = 1; i <= 5; i++) {
    send('mouseMove', info.boundary - 2 + i * 14, info.y, { buttons: 1 })
    await sleep(25)
  }
  send('mouseUp', info.boundary + 68, info.y)
  await sleep(200)
  fs.writeFileSync(path.join(dir, 'dragged.png'), (await win.webContents.capturePage()).toPNG())
  const w = await win.webContents.executeJavaScript(
    `[...document.querySelectorAll('table.files thead th')].map((e) => Math.round(e.getBoundingClientRect().width))`
  )
  console.log('widths after drag: ' + JSON.stringify(w))
  app.exit(0)
}

app.whenReady().then(main)
