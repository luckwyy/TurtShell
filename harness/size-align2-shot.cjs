/** 截图：大小列左对齐后与其它列一致，拖左边界时数字跟着走 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
app.disableHardwareAcceleration()

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: true, width: 1400, height: 700, webPreferences: { contextIsolation: true } })
  const url = 'file:///' + path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/') + '?panel=file'
  await win.loadURL(url)
  win.webContents.setZoomFactor(1)
  await new Promise((r) => setTimeout(r, 900))
  const shot = await win.webContents.capturePage()
  const dir = path.join(__dirname, '..', 'harness-dist', 'shots')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'size-align-left.png'), shot.toPNG())
  const info = await win.webContents.executeJavaScript(`(() => {
    const ths = [...document.querySelectorAll('table.files thead th')]
    const td = [...document.querySelectorAll('table.files tbody td.col-size')].find((d) => d.textContent.trim() !== '—')
    return { align: getComputedStyle(td).textAlign, thAlign: getComputedStyle(ths[2]).textAlign, sample: td.textContent.trim() }
  })()`)
  console.log(JSON.stringify(info))
  app.exit(0)
})
