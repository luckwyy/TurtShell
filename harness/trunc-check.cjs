const { app, BrowserWindow } = require('electron')
const path = require('node:path')
app.disableHardwareAcceleration()
const PROBE = `
async (sel) => {
  await new Promise(r => setTimeout(r, 700))
  const table = document.querySelector(sel)
  const ths = [...table.querySelectorAll('thead th')].map(t => (t.textContent||'').trim())
  const rows = [...table.querySelectorAll('tbody tr')].slice(0, 6)
  const cols = ths.map((h, i) => ({
    head: h,
    w: Math.round(table.querySelectorAll('thead th')[i].getBoundingClientRect().width),
    truncated: rows.filter(tr => {
      const td = tr.children[i]
      if (!td) return false
      if (td.scrollWidth > td.clientWidth + 1) return true
      return [...td.querySelectorAll('*')].some(el => el.scrollWidth > el.clientWidth + 1)
    }).length,
    sample: rows.map(tr => (tr.children[i]?.textContent||'').trim().slice(0, 28)).filter(Boolean).slice(0, 2)
  }))
  return { tableW: Math.round(table.getBoundingClientRect().width), cols }
}
`
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1100, height: 800 })
  const file = path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html')
  for (const [panel, sel, w] of [['file', 'table.files', null], ['tcp', 'table.perl-table', 470], ['perl', 'table.perl-table', 470]]) {
    await win.loadURL('file:///' + file.replace(/\\/g, '/') + '?panel=' + panel + (w ? '&w=' + w : ''))
    const r = await win.webContents.executeJavaScript(`(${PROBE})(${JSON.stringify(sel)})`)
    console.log('=== ' + panel + ' tableW=' + r.tableW)
    for (const c of r.cols) console.log(`  ${c.head.padEnd(6)} w=${String(c.w).padStart(3)} 截断=${c.truncated} 例=${JSON.stringify(c.sample)}`)
  }
  app.exit(0)
})
