/**
 * 单例排查：Perl 面板「文件名 | 端口」边界，在左半边按下（at-r 热区）时结果反了。
 * 把 pointerdown 的 clientX、命中的元素、每一步 pointermove 的坐标都记下来。
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()

async function main() {
  const win = new BrowserWindow({ show: true, width: 1000, height: 800, webPreferences: { contextIsolation: true } })
  const file = path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/')
  const url = 'file:///' + file + '?panel=perl'
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const send = (type, mx, my, extra = {}) =>
    win.webContents.sendInputEvent({ type, x: mx, y: my, button: 'left', clickCount: 1, ...extra })

  for (const spot of [-3, 3]) {
    await win.loadURL(url)
    const info = await win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
      await sleep(700)
      const t = document.querySelector('table.perl-table')
      const ths = [...t.querySelectorAll('thead th')]
      const r = ths[0].getBoundingClientRect()
      window.__log = []
      window.addEventListener('pointerdown', (e) => {
        const el = document.elementFromPoint(e.clientX, e.clientY)
        window.__log.push({ ev: 'down', x: e.clientX, target: typeof el.className === 'string' ? el.className : el.tagName })
      }, true)
      window.addEventListener('pointermove', (e) => window.__log.push({ ev: 'move', x: e.clientX }), true)
      window.addEventListener('pointerup', (e) => window.__log.push({ ev: 'up', x: e.clientX }), true)
      return {
        boundary: Math.round(r.right),
        y: Math.round(r.top + r.height / 2),
        w: ths.map((x) => Math.round(x.getBoundingClientRect().width))
      }
    })()`)
    const x = info.boundary + spot
    send('mouseMove', x, info.y)
    await sleep(30)
    send('mouseDown', x, info.y)
    await sleep(40)
    for (let k = 1; k <= 4; k++) {
      send('mouseMove', x + 6 * k, info.y, { buttons: 1 })
      await sleep(30)
    }
    send('mouseUp', x + 24, info.y)
    await sleep(150)
    const res = await win.webContents.executeJavaScript(`(() => {
      const t = document.querySelector('table.perl-table')
      return { log: window.__log, w: [...t.querySelectorAll('thead th')].map((x) => Math.round(x.getBoundingClientRect().width)) }
    })()`)
    console.log(`spot ${spot}: before=${JSON.stringify(info.w)} after=${JSON.stringify(res.w)} boundaryX=${info.boundary}`)
    console.log('  events: ' + JSON.stringify(res.log))
  }
  app.exit(0)
}

app.whenReady().then(main)
