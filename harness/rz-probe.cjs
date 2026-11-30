/**
 * 测量 .col-resizer 的绝对定位基准：
 * 表头 th 是 position: sticky 的表格单元，absolute 子元素的包含块到底取哪个盒的边？
 * 逐个改 right / left 值，读回真实的 getBoundingClientRect，反推偏移量，
 * 同时用 elementFromPoint 判断这一步是否被相邻列盖住。
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()

const JS = `
async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  await sleep(700)
  const table = document.querySelector('table.files')
  if (!table) return { error: 'no table' }
  const ths = [...table.querySelectorAll('thead th')]
  const out = []
  const th = ths[2]
  const rz = th.querySelector('.col-resizer')
  const base = th.getBoundingClientRect()
  const cs = getComputedStyle(th)
  const info = {
    th: { left: Math.round(base.left), right: Math.round(base.right), w: Math.round(base.width) },
    thPad: cs.padding,
    thBorder: cs.borderWidth,
    table: (() => { const r = table.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width) } })()
  }

  const styles = [
    ['right -4px', { right: '-4px', left: 'auto', transform: 'none', width: '9px' }],
    ['right -2px', { right: '-2px', left: 'auto', transform: 'none', width: '9px' }],
    ['right 0', { right: '0px', left: 'auto', transform: 'none', width: '9px' }],
    ['right 4px', { right: '4px', left: 'auto', transform: 'none', width: '9px' }],
    ['left 100%', { left: '100%', right: 'auto', transform: 'none', width: '9px' }],
    ['left 100% tx-50%', { left: '100%', right: 'auto', transform: 'translateX(-50%)', width: '12px' }]
  ]
  for (const [label, s] of styles) {
    Object.assign(rz.style, s)
    await sleep(30)
    const r = rz.getBoundingClientRect()
    const y = Math.round(base.top + base.height / 2)
    const hits = []
    for (let dx = -6; dx <= 6; dx += 2) {
      const el = document.elementFromPoint(Math.round(r.left) + 6 + dx, y)
      const cls = el && typeof el.className === 'string' ? el.className : el ? el.tagName : null
      hits.push({ dx, hit: cls === 'col-resizer' ? 'RESIZER' : cls })
    }
    out.push({
      label,
      rect: { left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width) },
      lineAt: Math.round(r.left) + 6,
      hits
    })
  }
  return { info, out }
}
`

async function main() {
  const win = new BrowserWindow({
    show: true,
    width: 1000,
    height: 800,
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  })
  const file = path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html')
  for (const panel of ['file', 'perl', 'tcp']) {
    await win.loadURL('file:///' + file.replace(/\\/g, '/') + '?panel=' + panel)
    const res = await win.webContents.executeJavaScript(`(${JS})()`)
    console.log('==== ' + panel)
    console.log(JSON.stringify(res, null, 1))
  }
  app.exit(0)
}

app.whenReady().then(main)
