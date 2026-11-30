/**
 * 复现「拖动大小列会消失」：真实鼠标拖动「名称|大小」和「大小|修改时间」两条边界，
 * 每 10px 记录一次五列的渲染宽度、大小单元格文字位置、表格是否溢出。
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

app.disableHardwareAcceleration()

const PREP = `
async (idx) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  await sleep(700)
  const t = document.querySelector('table.files')
  const ths = [...t.querySelectorAll('thead th')]
  const r = ths[idx].getBoundingClientRect()
  return {
    boundary: Math.round(r.right),
    y: Math.round(r.top + r.height / 2),
    widths: ths.map((x) => Math.round(x.getBoundingClientRect().width)),
    inlineW: ths.map((x) => x.style.width || '-'),
    tableW: Math.round(t.getBoundingClientRect().width)
  }
}
`

const SNAP = `
() => {
  const t = document.querySelector('table.files')
  const ths = [...t.querySelectorAll('thead th')]
  const td = t.querySelector('tbody td.col-size')
  const cell = td ? td.getBoundingClientRect() : null
  const range = document.createRange()
  let text = null
  if (td && td.lastChild && td.lastChild.nodeType === 3) {
    range.selectNode(td.lastChild)
    const b = range.getBoundingClientRect()
    text = [Math.round(b.left), Math.round(b.right)]
  }
  const wrap = t.closest('.table-wrap')
  return {
    w: ths.map((x) => Math.round(x.getBoundingClientRect().width)),
    inlineW: ths.map((x) => x.style.width || '-'),
    tableW: Math.round(t.getBoundingClientRect().width),
    tdW: cell ? Math.round(cell.width) : null,
    tdText: text,
    tdScroll: td ? [td.scrollWidth, td.clientWidth] : null,
    wrapOver: wrap ? wrap.scrollWidth - wrap.clientWidth : null
  }
}
`

async function main() {
  const win = new BrowserWindow({ show: true, width: 1180, height: 700, webPreferences: { contextIsolation: true } })
  const url = 'file:///' + path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/') + '?panel=file'
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const send = (type, x, y, extra = {}) => (() => { const z = win.webContents.getZoomFactor(); return win.webContents.sendInputEvent({ type, x: Math.round(x * z), y: Math.round(y * z), button: 'left', clickCount: 1, ...extra }) })()

  const cases = [
    { label: 'name|size 右移 60', idx: 1, dist: 60 },
    { label: 'name|size 左移 60', idx: 1, dist: -60 },
    { label: 'size|time 右移 60', idx: 2, dist: 60 },
    { label: 'size|time 左移 60', idx: 2, dist: -60 }
  ]

  for (const c of cases) {
    await win.loadURL(url)
    const base = await win.webContents.executeJavaScript(`(${PREP})(${c.idx})`)
    console.log(`\n==== ${c.label}  start widths=${JSON.stringify(base.widths)} tableW=${base.tableW}`)
    const x0 = base.boundary
    const y = base.y
    send('mouseMove', x0, y)
    await sleep(30)
    send('mouseDown', x0, y)
    await sleep(30)
    const steps = Math.abs(c.dist) / 10
    const sign = c.dist > 0 ? 1 : -1
    for (let i = 1; i <= steps; i++) {
      const x = x0 + sign * i * 10
      send('mouseMove', x, y, { buttons: 1 })
      await sleep(40)
      const s = await win.webContents.executeJavaScript(`(${SNAP})()`)
      console.log(`  d=${String(sign * i * 10).padStart(4)}  w=${JSON.stringify(s.w)}  inline=${JSON.stringify(s.inlineW)}`)
      console.log(`        sizeTd w=${s.tdW} text=${JSON.stringify(s.tdText)} scroll=${JSON.stringify(s.tdScroll)} tableW=${s.tableW} wrapOver=${s.wrapOver}`)
    }
    send('mouseUp', x0 + c.dist, y)
    await sleep(120)
    const shot = await win.webContents.capturePage()
    const out = path.join(__dirname, '..', 'harness-dist', 'shots', `size-hide-${c.idx}-${c.dist > 0 ? 'r' : 'l'}.png`)
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, shot.toPNG())
    console.log('  shot -> ' + out)
  }
  app.exit(0)
}

app.whenReady().then(main)
