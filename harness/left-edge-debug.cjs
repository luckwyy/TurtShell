/** 调试：size 列左边界（name 的 at-r / size 的 at-l）按下后到底发生了什么 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
app.disableHardwareAcceleration()

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: true, width: 1600, height: 800, webPreferences: { contextIsolation: true } })
  const url = 'file:///' + path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/') + '?panel=file'
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const send = (type, x, y, extra = {}) => win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1, ...extra })

  await win.loadURL(url)
  win.webContents.setZoomFactor(1)
  await sleep(900)
  const info = await win.webContents.executeJavaScript(`(() => {
    window.__log = []
    document.addEventListener('pointerdown', (e) => window.__log.push('pointerdown target=' + (e.target.className || e.target.tagName) + ' x=' + Math.round(e.clientX)), true)
    document.addEventListener('mousedown', (e) => window.__log.push('mousedown target=' + (e.target.className || e.target.tagName)), true)
    const ths = [...document.querySelectorAll('table.files thead th')]
    const r = ths[2].getBoundingClientRect()
    const rl = ths[1].getBoundingClientRect()
    return {
      sizeLeft: Math.round(r.left), sizeRight: Math.round(r.right), nameW: Math.round(rl.width),
      resizers: [...document.querySelectorAll('table.files thead th')].map((h, i) => [...h.querySelectorAll('.col-resizer')].map((e) => {
        const b = e.getBoundingClientRect(); return { i, cls: e.className, l: Math.round(b.left), r: Math.round(b.right) }
      })).flat()
    }
  })()`)
  console.log(JSON.stringify(info, null, 1))

  const geo = await win.webContents.executeJavaScript(`(() => {
    const t = document.querySelectorAll('table.files thead th')[2].getBoundingClientRect()
    return { left: Math.round(t.left), y: Math.round(t.top + t.height / 2), zoom: window.outerWidth ? 0 : 0 }
  })()`)
  const zf = win.webContents.getZoomFactor()
  const dpr = await win.webContents.executeJavaScript('window.devicePixelRatio')
  console.log('zoomFactor=' + zf + ' dpr=' + dpr + ' sizeLeft=' + geo.left)
  const x = Math.round(geo.left + 3)
  const y = Math.round(geo.y)
  console.log('send css=(' + (geo.left + 3) + ',' + geo.y + ') -> raw(' + x + ',' + y + ')')
  send('mouseMove', x, y)
  await sleep(50)
  send('mouseDown', x, y)
  await sleep(50)
  for (let i = 1; i <= 6; i++) {
    send('mouseMove', geo.left + 3 - i * 10, y, { buttons: 1 })
    await sleep(30)
  }
  send('mouseUp', geo.left + 3 - 60, y)
  await sleep(150)
  const out = await win.webContents.executeJavaScript(`(() => {
    const ths = [...document.querySelectorAll('table.files thead th')]
    return { log: window.__log, widths: ths.map((h) => Math.round(h.getBoundingClientRect().width)), inline: ths.map((h) => h.style.width || '-') }
  })()`)
  console.log(JSON.stringify(out, null, 1))
  app.exit(0)
})
