/**
 * 列宽拖动验收：
 * 1. 拖到极限（±120px）后，文件表的「大小/修改时间/权限」内容与表头都不被裁（不消失）
 * 2. 一次拖动只改变被拖边界两侧的两列，其余列宽度完全不变
 * 3. 任何时刻表格不溢出面板、不出现横向滚动条
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()

const PREP = `
async (idx) => {
  await new Promise((r) => setTimeout(r, 700))
  const t = document.querySelector('table.files')
  const ths = [...t.querySelectorAll('thead th')]
  const r = ths[idx].getBoundingClientRect()
  return { x: Math.round(r.right), y: Math.round(r.top + r.height / 2), widths: ths.map((h) => Math.round(h.getBoundingClientRect().width)) }
}
`

const CHECK = `
() => {
  const t = document.querySelector('table.files')
  const ths = [...t.querySelectorAll('thead th')]
  const tr = t.querySelector('tbody tr')
  const tds = tr ? [...tr.children] : []
  const clip = (el) => (el ? el.scrollWidth - el.clientWidth : 0)
  const wrap = t.closest('.table-wrap')
  const cols = ths.map((h, i) => ({
    w: Math.round(h.getBoundingClientRect().width),
    thClip: clip(h),
    tdClip: clip(tds[i]),
    text: (tds[i] ? tds[i].textContent : '').trim().slice(0, 12)
  }))
  return {
    cols,
    tableOver: t.scrollWidth - t.clientWidth,
    wrapOver: wrap ? wrap.scrollWidth - wrap.clientWidth : 0,
    pageOver: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }
}
`

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: true, width: 1180, height: 720, webPreferences: { contextIsolation: true } })
  const url = 'file:///' + path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/') + '?panel=file'
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const send = (type, x, y, extra = {}) => (() => { const z = win.webContents.getZoomFactor(); return win.webContents.sendInputEvent({ type, x: Math.round(x * z), y: Math.round(y * z), button: 'left', clickCount: 1, ...extra }) })()

  let bad = 0
  const cases = [
    { idx: 1, dist: 120, label: '名称|大小 右拖到底', pair: [1, 2] },
    { idx: 1, dist: -120, label: '名称|大小 左拖到底', pair: [1, 2] },
    { idx: 2, dist: 120, label: '大小|时间 右拖到底', pair: [2, 3] },
    { idx: 2, dist: -120, label: '大小|时间 左拖到底', pair: [2, 3] },
    { idx: 3, dist: 120, label: '时间|权限 右拖到底', pair: [3, 4] },
    { idx: 3, dist: -120, label: '时间|权限 左拖到底', pair: [3, 4] }
  ]

  for (const c of cases) {
    await win.loadURL(url)
    const base = await win.webContents.executeJavaScript(`(${PREP})(${c.idx})`)
    send('mouseMove', base.x, base.y)
    await sleep(30)
    send('mouseDown', base.x, base.y)
    await sleep(30)
    for (let i = 1; i <= 12; i++) {
      send('mouseMove', base.x + (c.dist * i) / 12, base.y, { buttons: 1 })
      await sleep(20)
    }
    send('mouseUp', base.x + c.dist, base.y)
    await sleep(140)
    const res = await win.webContents.executeJavaScript(`(${CHECK})()`)

    // 只有被拖边界两侧的两列允许变化
    const moved = res.cols.map((col, i) => ({ i, d: col.w - base.widths[i] })).filter((o) => o.d !== 0)
    const onlyPair = moved.every((o) => c.pair.includes(o.i))
    const clipped = res.cols.filter((col, i) => i > 1 && i < 5 && (col.thClip > 1 || col.tdClip > 1))
    const overflow = res.tableOver > 0 || res.wrapOver > 0 || res.pageOver > 0
    const ok = onlyPair && clipped.length === 0 && !overflow
    if (!ok) bad++
    console.log(
      `${ok ? 'OK  ' : 'FAIL'} ${c.label.padEnd(18)} w=${JSON.stringify(res.cols.map((x) => x.w))} ` +
        `moved=${JSON.stringify(moved)} clip=${JSON.stringify(clipped.map((x) => [x.text, x.thClip, x.tdClip]))} ` +
        `over=${res.tableOver}/${res.wrapOver}/${res.pageOver}`
    )
  }
  console.log(bad === 0 ? 'ALL OK' : bad + ' FAILED')
  app.exit(bad === 0 ? 0 : 1)
})
