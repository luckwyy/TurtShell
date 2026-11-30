/**
 * 侧栏两张表（Perl / TCP）的列宽拖动：同样用真实鼠标事件，逐个边界左右各试一次。
 * 侧栏实际宽度 470px，另外用 380px 复测「默认列宽本身就不溢出」。
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()

const PREP = `
async ([sel, i]) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  await sleep(700)
  const table = document.querySelector(sel)
  if (!table) return { error: 'no table ' + sel }
  const ths = [...table.querySelectorAll('thead th')]
  const r = ths[i].getBoundingClientRect()
  return {
    n: ths.length,
    boundary: Math.round(r.right),
    y: Math.round(r.top + r.height / 2),
    widths: ths.map((t) => Math.round(t.getBoundingClientRect().width)),
    tableW: Math.round(table.getBoundingClientRect().width)
  }
}
`

const AFTER = `
([sel]) => {
  const t = document.querySelector(sel)
  const w = [...t.querySelectorAll('thead th')].map((e) => Math.round(e.getBoundingClientRect().width))
  let node = t.parentElement, ov = null
  while (node && ov == null) {
    if (node.scrollWidth - node.clientWidth > 0) ov = node.className + ':' + (node.scrollWidth - node.clientWidth)
    node = node.parentElement
  }
  return { w, tableW: Math.round(t.getBoundingClientRect().width), overflow: ov, page: document.documentElement.scrollWidth - document.documentElement.clientWidth }
}
`

async function main() {
  const win = new BrowserWindow({
    show: true,
    width: 1000,
    height: 800,
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  })
  const file = path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/')
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const send = (type, x, y, extra = {}) => {
    // sendInputEvent 的坐标是 CSS px × 当前 zoomFactor，缩放不是 1 时必须换算
    const z = win.webContents.getZoomFactor()
    return win.webContents.sendInputEvent({ type, x: Math.round(x * z), y: Math.round(y * z), button: 'left', clickCount: 1, ...extra })
  }

  let bad = 0
  for (const panel of ['perl', 'tcp']) {
    const url = 'file:///' + file + '?panel=' + panel
    await win.loadURL(url)
    const probe = await win.webContents.executeJavaScript(`(${PREP})(['table.perl-table', 0])`)
    console.log(`== ${panel} cols=${probe.n} defaults=${JSON.stringify(probe.widths)} tableW=${probe.tableW}`)

    for (let i = 0; i < probe.n - 1; i++) {
      for (const spot of [-3, 3]) {
        for (const dx of [-25, 25]) {
          await win.loadURL(url)
          const info = await win.webContents.executeJavaScript(`(${PREP})(['table.perl-table', ${i}])`)
          const x = info.boundary + spot
          send('mouseMove', x, info.y)
          await sleep(25)
          send('mouseDown', x, info.y)
          await sleep(25)
          for (let k = 1; k <= 4; k++) {
            send('mouseMove', x + (dx * k) / 4, info.y, { buttons: 1 })
            await sleep(18)
          }
          send('mouseUp', x + dx, info.y)
          await sleep(110)
          const res = await win.webContents.executeJavaScript(`(${AFTER})(['table.perl-table'])`)
          const moved = res.w[i] !== info.widths[i]
          const ok = moved && !res.overflow && res.page <= 0 && Math.abs(res.tableW - info.tableW) <= 1
          if (!ok) bad++
          console.log(
            `  col${i} ${dx > 0 ? '→' : '←'}25 spot${spot > 0 ? '+' : ''}${spot} ` +
              `w=${JSON.stringify(info.widths)}→${JSON.stringify(res.w)} overflow=${res.overflow} ` +
              `${ok ? 'OK' : 'FAIL'}`
          )
        }
      }
    }
  }

  // 380px 窄侧栏下默认列宽不应溢出
  for (const panel of ['perl', 'tcp']) {
    await win.loadURL('file:///' + file + '?panel=' + panel + '&w=380')
    const res = await win.webContents.executeJavaScript(`(${AFTER})(['table.perl-table'])`)
    const ok = !res.overflow && res.page <= 0
    if (!ok) bad++
    console.log(`== ${panel}@380 w=${JSON.stringify(res.w)} overflow=${res.overflow} page=${res.page} ${ok ? 'OK' : 'FAIL'}`)
  }

  console.log(bad === 0 ? 'ALL OK' : bad + ' FAILED')
  app.exit(bad === 0 ? 0 : 1)
}

app.whenReady().then(main)
