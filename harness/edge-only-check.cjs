/**
 * 「一次拖动只动一条边界」的验收：拖每个列边界，比较拖动前后**所有列边界**的绝对位置，
 * 除被拖的那条以外，位移必须为 0（Excel 规则）。
 * 顺带记录被拖边界的实际位移 —— 相邻列让到最小宽度时会小于手势位移，这是预期行为。
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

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
  return {
    boundary: Math.round(r.right),
    y: Math.round(r.top + r.height / 2),
    edges: ths.map((x) => Math.round(x.getBoundingClientRect().right)),
    thAlign: tk.textAlign,
    sizeTdAlign: td ? getComputedStyle(td).textAlign : null
  }
}
`

const AFTER = `
() => {
  const t = document.querySelector('table.files')
  return [...t.querySelectorAll('thead th')].map((e) => Math.round(e.getBoundingClientRect().right))
}
`

async function main() {
  const win = new BrowserWindow({ show: true, width: 1180, height: 700, webPreferences: { contextIsolation: true } })
  const url = 'file:///' + path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/') + '?panel=file'
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const send = (type, x, y, extra = {}) =>
    (() => { const z = win.webContents.getZoomFactor(); return win.webContents.sendInputEvent({ type, x: Math.round(x * z), y: Math.round(y * z), button: 'left', clickCount: 1, ...extra }) })()

  const names = ['名称|大小', '大小|时间', '时间|权限']
  let bad = 0
  await win.loadURL(url)
  const probe = await win.webContents.executeJavaScript(`(${PREP})(1)`)
  console.log(`表头对齐：大小 th=${probe.thAlign} td=${probe.sizeTdAlign}（应当一致）`)

  for (const [idx, label] of [[1, names[0]], [2, names[1]], [3, names[2]]]) {
    for (const dx of [-60, 60]) {
      for (const spot of [-3, 3]) {
        await win.loadURL(url)
        const info = await win.webContents.executeJavaScript(`(${PREP})(${idx})`)
        const x = info.boundary + spot
        send('mouseMove', x, info.y)
        await sleep(25)
        send('mouseDown', x, info.y)
        await sleep(25)
        for (let k = 1; k <= 5; k++) {
          send('mouseMove', x + (dx * k) / 5, info.y, { buttons: 1 })
          await sleep(20)
        }
        send('mouseUp', x + dx, info.y)
        await sleep(140)
        const edges = await win.webContents.executeJavaScript(`(${AFTER})()`)
        const moved = edges.map((v, i) => v - info.edges[i])
        const others = moved.filter((v, i) => i !== idx)
        const onlyOne = others.every((v) => v === 0)
        if (!onlyOne) bad++
        console.log(
          `拖 ${label} ${dx > 0 ? '→' : '←'}60 spot${spot > 0 ? '+' : ''}${spot}: 各边界位移=${JSON.stringify(moved)} ` +
            `（被拖边界 ${moved[idx]}px）${onlyOne ? 'OK' : 'FAIL 有其他边界跟着动'}`
        )
      }
    }
  }
  console.log(bad === 0 ? 'ALL OK' : bad + ' FAILED')
  app.exit(bad === 0 ? 0 : 1)
}

app.whenReady().then(main)
