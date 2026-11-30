/**
 * 视觉核对：把「大小」列拖宽，看表头是否跟着数字一起右对齐（原来表头在左、数字在右，
 * 像两列不一样的东西）。顺带确认拖宽过程中只有一条边界在动。
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

app.disableHardwareAcceleration()

async function main() {
  const win = new BrowserWindow({ show: true, width: 1180, height: 640, webPreferences: { contextIsolation: true } })
  const url = 'file:///' + path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/') + '?panel=file'
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const send = (type, x, y, extra = {}) =>
    win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1, ...extra })
  const dir = path.join(__dirname, '..', 'harness-dist', 'shots')
  fs.mkdirSync(dir, { recursive: true })

  await win.loadURL(url)
  const info = await win.webContents.executeJavaScript(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    await sleep(800)
    const t = document.querySelector('table.files')
    const ths = [...t.querySelectorAll('thead th')]
    const r = ths[1].getBoundingClientRect()
    const r2 = ths[2].getBoundingClientRect()
    return {
      x: Math.round(r.right), y: Math.round(r.top + r.height / 2),
      align: { name: getComputedStyle(ths[1]).textAlign, size: getComputedStyle(ths[2]).textAlign },
      boxes: ths.map((e) => { const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.right)] }),
      size2: [Math.round(r2.left), Math.round(r2.right)]
    }
  })()`)
  console.log('align=' + JSON.stringify(info.align) + ' 大小列=' + JSON.stringify(info.size2))

  const x = info.x - 3
  send('mouseMove', x, info.y)
  await sleep(30)
  send('mouseDown', x, info.y)
  await sleep(30)
  for (let i = 1; i <= 5; i++) {
    send('mouseMove', x - 8 * i, info.y, { buttons: 1 })
    await sleep(25)
  }
  send('mouseUp', x - 40, info.y)
  await sleep(200)
  const after = await win.webContents.executeJavaScript(`(() => {
    const t = document.querySelector('table.files')
    const ths = [...t.querySelectorAll('thead th')]
    return { boxes: ths.map((e) => { const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.right)] }) }
  })()`)
  console.log('before=' + JSON.stringify(info.boxes) + '\nafter =' + JSON.stringify(after.boxes))
  fs.writeFileSync(path.join(dir, 'size-wide-header.png'), (await win.webContents.capturePage()).toPNG())
  app.exit(0)
}

app.whenReady().then(main)
