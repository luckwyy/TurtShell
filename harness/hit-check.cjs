/**
 * 用「真实鼠标事件」（webContents.sendInputEvent）验证表头列宽热区能否被命中并真的拖动。
 * 之前的用例是直接把 pointerdown 派发到 .col-resizer 元素上，绕过了命中测试，
 * 所以热区被相邻 th 盖住、位置偏了 10px 都测不出来（线上表现就是拖不动）。
 *
 * 每个探测点都重新加载页面，避免上一次拖动把列宽压到最小值影响判断。
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()

const PREP = `
async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  await sleep(200)
  // 等首次 load('/') 的遮罩收起（最多 3 秒）：遮罩是全屏的，
  // 它在的时候 elementFromPoint 一律命中 .block-overlay，测不出真实热区
  for (let i = 0; i < 30 && document.querySelector('.block-overlay'); i++) await sleep(100)
  const table = document.querySelector('table.files')
  const ths = [...table.querySelectorAll('thead th')]
  const r = ths[2].getBoundingClientRect()
  return {
    boundary: Math.round(r.right),
    y: Math.round(r.top + r.height / 2),
    widths: ths.map((t) => Math.round(t.getBoundingClientRect().width)),
    checks: [
      { i: 1, resizers: [...ths[1].querySelectorAll('.col-resizer')].map((e) => { const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.right)] }) },
      { i: 2, resizers: [...ths[2].querySelectorAll('.col-resizer')].map((e) => { const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.right)] }) }
    ]
  }
}
`

const AFTER = `
() => {
  const t = document.querySelector('table.files')
  const w = [...t.querySelectorAll('thead th')].map((e) => Math.round(e.getBoundingClientRect().width))
  const wrap = t.closest('.table-wrap')
  return {
    w,
    tableOverflow: t.scrollWidth - t.clientWidth,
    wrapOverflow: wrap ? wrap.scrollWidth - wrap.clientWidth : null,
    pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }
}
`

const HIT = `
([x, y]) => {
  const el = document.elementFromPoint(x, y)
  if (!el) return null
  return typeof el.className === 'string' ? el.className : el.tagName
}
`

async function main() {
  const win = new BrowserWindow({
    show: true,
    width: 1000,
    height: 800,
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  })
  const url = 'file:///' + path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/') + '?panel=file'
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const send = (type, x, y, extra = {}) => {
    // sendInputEvent 的坐标是 CSS px × 当前 zoomFactor，缩放不是 1 时必须换算
    const z = win.webContents.getZoomFactor()
    return win.webContents.sendInputEvent({ type, x: Math.round(x * z), y: Math.round(y * z), button: 'left', clickCount: 1, ...extra })
  }

  let base = null
  let bad = 0

  for (const dx of [-40, 40]) {
    for (const spot of [-5, -3, -1, 1, 3, 5]) {
      await win.loadURL(url)
      const info = await win.webContents.executeJavaScript(`(${PREP})()`)
      if (!base) base = info.widths
      const x = info.boundary + spot
      const hit = await win.webContents.executeJavaScript(`(${HIT})([${x}, ${info.y}])`)
      send('mouseMove', x, info.y)
      await sleep(30)
      send('mouseDown', x, info.y)
      await sleep(30)
      for (let i = 1; i <= 5; i++) {
        send('mouseMove', x + (dx * i) / 5, info.y, { buttons: 1 })
        await sleep(20)
      }
      send('mouseUp', x + dx, info.y)
      await sleep(120)
      const res = await win.webContents.executeJavaScript(`(${AFTER})()`)
      const moved = res.w[2] !== base[2]
      const ok = moved && res.tableOverflow <= 0 && (res.wrapOverflow ?? 0) <= 0 && res.pageOverflow <= 0
      if (!ok) bad++
      console.log(
        `drag ${dx > 0 ? '+40' : '-40'} spot ${spot > 0 ? '+' : ''}${spot} hit=${hit} ` +
          `大小 ${base[2]}→${res.w[2]} widths=${JSON.stringify(res.w)} ` +
          `overflow=${res.tableOverflow}/${res.wrapOverflow}/${res.pageOverflow} ${ok ? 'OK' : 'FAIL'}`
      )
    }
  }

  // 顺带看一眼文件表 / 侧栏表的默认列宽之和是否与表格宽度一致
  await win.loadURL(url)
  const info = await win.webContents.executeJavaScript(`(${PREP})()`)
  console.log('resizer rects th1=' + JSON.stringify(info.checks[0].resizers) + ' th2=' + JSON.stringify(info.checks[1].resizers))
  console.log('boundary=' + info.boundary + ' defaults=' + JSON.stringify(info.widths))
  console.log(bad === 0 ? 'ALL OK' : bad + ' FAILED')
  app.exit(bad === 0 ? 0 : 1)
}

app.whenReady().then(main)
