/**
 * 复现「文件大小列两边拖动」的问题：分别拖它左右两个边界，记录列宽、单元格里文字的实际位置，
 * 并截图。大小列是右对齐的，表头却是左对齐（`table.files thead th` 的 text-align:left
 * 权重高于 `.col-size`），要看清楚拖动时到底哪里在动。
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

app.disableHardwareAcceleration()

const PREP = `
async (idx) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  await sleep(800)
  const t = document.querySelector('table.files')
  const ths = [...t.querySelectorAll('thead th')]
  const r = ths[idx].getBoundingClientRect()
  const tk = getComputedStyle(ths[idx])
  const td = t.querySelector('tbody td.col-size')
  const tr = td ? td.getBoundingClientRect() : null
  const range = document.createRange()
  if (td && td.firstChild) { range.selectNodeContents(td); }
  const textRect = td && td.lastChild && td.lastChild.nodeType === 3 ? (() => { range.selectNode(td.lastChild); return range.getBoundingClientRect() })() : null
  return {
    boundary: Math.round(r.right),
    y: Math.round(r.top + r.height / 2),
    widths: ths.map((x) => Math.round(x.getBoundingClientRect().width)),
    thAlign: tk.textAlign,
    thBox: [Math.round(r.left), Math.round(r.right)],
    thText: ths[idx].textContent.trim(),
    tdBox: tr ? [Math.round(tr.left), Math.round(tr.right)] : null,
    tdAlign: td ? getComputedStyle(td).textAlign : null,
    tdText: textRect ? [Math.round(textRect.left), Math.round(textRect.right)] : null
  }
}
`

const AFTER = `
() => {
  const t = document.querySelector('table.files')
  const ths = [...t.querySelectorAll('thead th')]
  const td = t.querySelector('tbody td.col-size')
  const range = document.createRange()
  const textRect = td && td.lastChild && td.lastChild.nodeType === 3 ? (() => { range.selectNode(td.lastChild); return range.getBoundingClientRect() })() : null
  return {
    widths: ths.map((x) => Math.round(x.getBoundingClientRect().width)),
    thBox: (() => { const r = ths[2].getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)] })(),
    tdText: textRect ? [Math.round(textRect.left), Math.round(textRect.right)] : null,
    clipped: td ? td.scrollWidth > td.clientWidth : null
  }
}
`

async function main() {
  const win = new BrowserWindow({ show: true, width: 1180, height: 700, webPreferences: { contextIsolation: true } })
  const file = path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/')
  const url = 'file:///' + file + '?panel=file'
  const dir = path.join(__dirname, '..', 'harness-dist', 'shots')
  fs.mkdirSync(dir, { recursive: true })
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const send = (type, x, y, extra = {}) =>
    win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1, ...extra })

  console.log(JSON.stringify(await (async () => {
    await win.loadURL(url)
    return win.webContents.executeJavaScript(`(${PREP})(2)`)
  })(), null, 1))

  const cases = [
    { label: '大小左边界右拖(变大)', idx: 1, dx: 40 },
    { label: '大小左边界左拖(变小)', idx: 1, dx: -40 },
    { label: '大小右边界右拖(变大)', idx: 2, dx: 40 },
    { label: '大小右边界左拖(变小)', idx: 2, dx: -40 }
  ]
  for (const c of cases) {
    await win.loadURL(url)
    const info = await win.webContents.executeJavaScript(`(${PREP})(${c.idx})`)
    const x = info.boundary - 3
    send('mouseMove', x, info.y)
    await sleep(30)
    send('mouseDown', x, info.y)
    await sleep(30)
    for (let i = 1; i <= 5; i++) {
      send('mouseMove', x + (c.dx * i) / 5, info.y, { buttons: 1 })
      await sleep(25)
    }
    send('mouseUp', x + c.dx, info.y)
    await sleep(200)
    const res = await win.webContents.executeJavaScript(`(${AFTER})()`)
    console.log(`${c.label}: ${JSON.stringify(info.widths)} → ${JSON.stringify(res.widths)} th2=${JSON.stringify(info.thBox)}→${JSON.stringify(res.thBox)} 文字=${JSON.stringify(info.tdText)}→${JSON.stringify(res.tdText)} clipped=${res.clipped}`)
    const name = 'size-' + (c.dx > 0 ? 'grow' : 'shrink') + '-' + c.idx + '.png'
    fs.writeFileSync(path.join(dir, name), (await win.webContents.capturePage()).toPNG())
  }
  app.exit(0)
}

app.whenReady().then(main)
