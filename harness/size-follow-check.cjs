/** 拖「大小」列的左边界，数字是否跟着一起左移（左对齐才跟手） */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
app.disableHardwareAcceleration()

const MEASURE = `
() => {
  const t = document.querySelector('table.files')
  const ths = [...t.querySelectorAll('thead th')]
  const cells = [...t.querySelectorAll('tbody td.col-size')]
  const pick = cells.map((td) => {
    const b = td.getBoundingClientRect()
    const txt = td.textContent.trim()
    const r = document.createRange()
    let tb = null
    for (const n of td.childNodes) if (n.nodeType === 3 && n.textContent.trim()) { r.selectNode(n); tb = r.getBoundingClientRect(); break }
    return { txt, cell: [Math.round(b.left), Math.round(b.right)], text: tb ? [Math.round(tb.left), Math.round(tb.right)] : null }
  }).find((o) => o.text && o.txt !== '—')
  return { sizeW: Math.round(ths[2].getBoundingClientRect().width), th: [Math.round(ths[2].getBoundingClientRect().left), Math.round(ths[2].getBoundingClientRect().right)], pick,
           align: getComputedStyle(cells[0]).textAlign, thAlign: getComputedStyle(ths[2]).textAlign }
}
`

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: true, width: 1600, height: 800, webPreferences: { contextIsolation: true } })
  const url = 'file:///' + path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/') + '?panel=file'
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const send = (type, x, y, extra = {}) => (() => { const z = win.webContents.getZoomFactor(); return win.webContents.sendInputEvent({ type, x: Math.round(x * z), y: Math.round(y * z), button: 'left', clickCount: 1, ...extra }) })()

  await win.loadURL(url)
  await sleep(900)
  const before = await win.webContents.executeJavaScript(`(${MEASURE})()`)
  const b = await win.webContents.executeJavaScript(`(() => {
    const ths = [...document.querySelectorAll('table.files thead th')]
    const r = ths[2].getBoundingClientRect()
    return { x: Math.round(r.left + 3), y: Math.round(r.top + r.height / 2), dpr: window.devicePixelRatio }
  })()`)
  const hit = await win.webContents.executeJavaScript(`(() => {
    const el = document.elementFromPoint(${b.x}, ${b.y})
    return el ? (typeof el.className === 'string' ? el.className : el.tagName) : null
  })()`)
  console.log('start css=(' + b.x + ',' + b.y + ') hit=' + hit)
  const X = Math.round(b.x)
  const Y = Math.round(b.y)
  send('mouseMove', X, Y)
  await sleep(50)
  send('mouseDown', X, Y)
  await sleep(50)
  for (let i = 1; i <= 6; i++) {
    send('mouseMove', b.x - i * 10, Y, { buttons: 1 })
    await sleep(40)
  }
  send('mouseUp', b.x - 60, Y)
  await sleep(160)
  const after = await win.webContents.executeJavaScript(`(${MEASURE})()`)

  const dW = after.sizeW - before.sizeW
  const dText = after.pick && before.pick ? after.pick.text[0] - before.pick.text[0] : null
  console.log('对齐 th=' + before.thAlign + ' td=' + before.align)
  console.log('拖左边界 -60：大小列 ' + before.sizeW + '→' + after.sizeW + ' (Δ' + dW + ')')
  console.log('数字左边缘 ' + (before.pick && before.pick.text[0]) + '→' + (after.pick && after.pick.text[0]) + ' (Δ' + dText + ')')
  console.log(dW > 0 && dText !== null && Math.abs(dText + 60) <= 2 ? 'OK 内容跟着左边界走' : 'FAIL 内容没跟手')
  app.exit(0)
})
