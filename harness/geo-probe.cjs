/** 精确几何：每列 th 的设定宽度 vs 渲染宽度，以及 td 里「大小」文字的真实位置 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()

const GEO = `
async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  await sleep(700)
  const tables = [...document.querySelectorAll('table.files')]
  return tables.map((t, ti) => {
    const container = t.closest('.table-wrap') || t.parentElement
    const ths = [...t.querySelectorAll('thead th')]
    const tr = t.querySelector('tbody tr')
    const tds = tr ? [...tr.children] : []
    return {
      tableIndex: ti,
      tableRect: (() => { const r = t.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)] })(),
      wrap: container ? (() => { const r = container.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right), Math.round(r.width)] })() : null,
      ths: ths.map((h) => {
        const r = h.getBoundingClientRect()
        const cs = getComputedStyle(h)
        return {
          cls: h.className,
          text: h.textContent.trim().slice(0, 6),
          rect: [Math.round(r.left), Math.round(r.right), Math.round(r.width)],
          offsetW: h.offsetWidth,
          styleW: h.style.width || '-',
          csW: cs.width,
          minW: cs.minWidth,
          pad: cs.paddingLeft + '/' + cs.paddingRight,
          box: cs.boxSizing
        }
      }),
      tds: tds.map((d) => {
        const r = d.getBoundingClientRect()
        return {
          cls: d.className,
          text: d.textContent.trim().slice(0, 10),
          rect: [Math.round(r.left), Math.round(r.right), Math.round(r.width)],
          styleW: d.style.width || '-',
          align: getComputedStyle(d).textAlign
        }
      })
    }
  })
}
`

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: true, width: 1180, height: 700, webPreferences: { contextIsolation: true } })
  const url = 'file:///' + path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/') + '?panel=file'
  await win.loadURL(url)
  const res = await win.webContents.executeJavaScript(`(${GEO})()`)
  console.log(JSON.stringify(res, null, 1))
  app.exit(0)
})
