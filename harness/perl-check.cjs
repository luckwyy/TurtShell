const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()

const SCRIPT = `
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  await sleep(700)
  const trs = [...document.querySelectorAll('tbody tr')]
  const out = { rows: trs.length, items: [] }
  for (const tr of trs) {
    const td = tr.querySelector('td.name-cell')
    const base = tr.querySelector('.perl-base')
    const ext = tr.querySelector('.perl-ext')
    const cell = td.getBoundingClientRect()
    const er = ext.getBoundingClientRect()
    out.items.push({
      full: (base.textContent || '') + (ext.textContent || ''),
      base: base.textContent,
      ext: ext.textContent,
      extVisible: er.right <= cell.right + 0.5 && er.width > 0,
      baseTruncated: base.scrollWidth > base.clientWidth + 1,
      cellW: Math.round(cell.width)
    })
  }
  const table = document.querySelector('table.perl-table')
  out.tableOverflow = table ? table.scrollWidth > table.clientWidth + 1 : null
  return out
})()
`

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 700,
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  })
  const file = path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html')
  try {
    await win.loadURL('file:///' + file.replace(/\\/g, '/') + '?panel=perl')
    const res = await win.webContents.executeJavaScript(SCRIPT)
    console.log('PERL_RESULT ' + JSON.stringify(res, null, 1))
  } catch (e) {
    console.log('PERL_ERROR ' + (e && e.message))
  }
  app.exit(0)
})
