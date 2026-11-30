/**
 * 量每列「内容完整显示所需的最小宽度」：把该列临时压到 1px，读 scrollWidth
 * （overflow:hidden 的元素 scrollWidth 含自身 padding），表头与单元格取最大值。
 * 拖动下限必须 ≥ 这个值，否则拖窄就是「整列看着消失」。
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()

const PROBE = `
async (sel) => {
  await new Promise((r) => setTimeout(r, 700))
  const table = document.querySelector(sel)
  if (!table) return { err: 'no table ' + sel }
  const ths = [...table.querySelectorAll('thead th')]
  const rows = [...table.querySelectorAll('tbody tr')].slice(0, 40)
  const out = []
  for (let i = 0; i < ths.length; i++) {
    const th = ths[i]
    const keep = [th.style.width, th.style.minWidth]
    th.style.width = '1px'
    th.style.minWidth = '1px'
    const tds = rows.map((tr) => tr.children[i]).filter(Boolean)
    const tdk = tds.map((d) => [d.style.width, d.style.minWidth, d.style.display])
    tds.forEach((d) => { d.style.width = '1px'; d.style.minWidth = '1px' })
    // 强制重排
    void th.offsetWidth
    const headNeed = th.scrollWidth
    const cellNeed = tds.reduce((m, d) => Math.max(m, d.scrollWidth), 0)
    out.push({ i, head: th.textContent.trim().slice(0, 8), headNeed, cellNeed })
    th.style.width = keep[0]
    th.style.minWidth = keep[1]
    tds.forEach((d, k) => { d.style.width = tdk[k][0]; d.style.minWidth = tdk[k][1] })
    void th.offsetWidth
  }
  return { tableW: Math.round(table.getBoundingClientRect().width), out }
}
`

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: true, width: 1180, height: 760, webPreferences: { contextIsolation: true } })
  const file = 'file:///' + path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/')
  const cases = [
    ['file', 'table.files', ''],
    ['tcp', 'table.perl-table', '&w=470'],
    ['perl', 'table.perl-table', '&w=470']
  ]
  for (const [panel, sel, extra] of cases) {
    await win.loadURL(file + '?panel=' + panel + extra)
    const r = await win.webContents.executeJavaScript(`(${PROBE})(${JSON.stringify(sel)})`)
    console.log('=== ' + panel + ' tableW=' + r.tableW)
    if (r.err) { console.log('  ' + r.err); continue }
    for (const c of r.out) {
      console.log(`  [${c.i}] ${c.head.padEnd(8)} 表头需=${String(c.headNeed).padStart(3)} 内容需=${String(c.cellNeed).padStart(3)} → min=${Math.max(c.headNeed, c.cellNeed)}`)
    }
  }
  app.exit(0)
})
