/** 侧栏 Perl / TCP 表头边界线是否可见、是否挤 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
app.disableHardwareAcceleration()

app.whenReady().then(async () => {
  const dir = path.join(__dirname, '..', 'harness-dist', 'shots')
  fs.mkdirSync(dir, { recursive: true })
  for (const [panel, name] of [['perl', 'perl'], ['tcp', 'tcp']]) {
    const win = new BrowserWindow({ show: true, width: 1000, height: 700, webPreferences: { contextIsolation: true } })
    const url = 'file:///' + path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/') + '?panel=' + panel + '&w=470'
    await win.loadURL(url)
    await new Promise((r) => setTimeout(r, 900))
    const box = await win.webContents.executeJavaScript(`(() => {
      const t = document.querySelector('table.perl-table')
      const b = t.getBoundingClientRect()
      const head = t.querySelector('thead tr').getBoundingClientRect()
      return { x: Math.round(b.left), y: Math.round(head.top) - 2, w: Math.round(b.width), h: 40,
               lines: [...t.querySelectorAll('.col-resizer')].length }
    })()`)
    console.log(panel + ' lines=' + box.lines + ' box=' + JSON.stringify(box))
    const img = await win.webContents.capturePage({ x: box.x, y: box.y, width: box.w, height: box.h })
    fs.writeFileSync(path.join(dir, 'header-lines-' + name + '.png'), img.toPNG())
    win.destroy()
  }
  app.exit(0)
})
