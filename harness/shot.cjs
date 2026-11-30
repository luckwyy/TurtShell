/** 截图确认表头与列宽视觉正常（拖动后再截一张） */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

app.disableHardwareAcceleration()

const DRAG_ONCE = `
async (idx, dx) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  await sleep(600)
  const table = document.querySelector('table')
  const th = [...table.querySelectorAll('thead th')][idx]
  const rz = th.querySelector('.col-resizer')
  if (!rz) return 'no-resizer'
  const r = rz.getBoundingClientRect()
  const y = r.top + r.height / 2
  const x0 = r.left + r.width / 2
  rz.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: x0, clientY: y }))
  for (let i = 1; i <= 5; i++) {
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x0 + (dx * i) / 5, clientY: y }))
    await sleep(15)
  }
  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
  await sleep(150)
  return 'ok'
}
`

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1100,
    height: 420,
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  })
  const file = path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html')
  const out = path.join(__dirname, '..', 'harness-dist', 'shots')
  fs.mkdirSync(out, { recursive: true })

  const jobs = [
    { name: 'file-before', panel: 'file', drag: null },
    { name: 'file-after', panel: 'file', drag: [1, 90] },
    { name: 'tcp-before', panel: 'tcp', drag: null },
    { name: 'tcp-after', panel: 'tcp', drag: [2, 70] },
    { name: 'perl-after', panel: 'perl', drag: [1, 40] }
  ]
  for (const j of jobs) {
    await win.loadURL('file:///' + file.replace(/\\/g, '/') + '?panel=' + j.panel)
    if (j.drag) await win.webContents.executeJavaScript(`(${DRAG_ONCE})(${j.drag[0]}, ${j.drag[1]})`)
    await new Promise((r) => setTimeout(r, 250))
    const img = await win.capturePage()
    fs.writeFileSync(path.join(out, j.name + '.png'), img.toPNG())
    console.log('SHOT ' + path.join(out, j.name + '.png'))
  }
  app.exit(0)
})
