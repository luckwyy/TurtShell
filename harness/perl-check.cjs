const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()

const SCRIPT = `
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  await sleep(700)
  const ths = [...document.querySelectorAll('.perl-table thead th')]
  const table = document.querySelector('table.perl-table')
  const rows = [...document.querySelectorAll('.perl-table tbody tr')]
  // 每列的表头是否被裁掉（0.6.0 起是九列，列宽比以前紧，表头必须完整可见）
  const heads = ths.map((th) => {
    const r = th.getBoundingClientRect()
    return {
      text: th.textContent.trim(),
      width: Math.round(r.width),
      // scrollWidth 比 clientWidth 大 = 文字被裁
      clipped: th.scrollWidth > th.clientWidth + 1
    }
  })
  return {
    headCount: ths.length,
    heads,
    anyHeadClipped: heads.some((h) => h.clipped),
    rowCount: rows.length,
    tableOverflow: table ? table.scrollWidth > table.clientWidth + 1 : null,
    // 运行文件列（弹性列）至少要放得下短路径，不能被挤成 0
    fileColWidth: Math.round(
      (document.querySelector('.perl-table tbody td.col-tfile') || { getBoundingClientRect: () => ({ width: 0 }) })
        .getBoundingClientRect().width
    )
  }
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
    await win.loadURL('file:///' + file.replace(/\\/g, '/') + '?panel=perl&w=620')
    const res = await win.webContents.executeJavaScript(SCRIPT)
    console.log('PERL_RESULT ' + JSON.stringify(res, null, 1))
    const ok =
      res.headCount === 9 &&
      !res.anyHeadClipped &&
      res.tableOverflow === false &&
      res.fileColWidth >= 60
    console.log(ok ? 'ALL OK' : 'FAILED')
    app.exit(ok ? 0 : 1)
    return
  } catch (e) {
    console.log('PERL_ERROR ' + (e && e.message))
  }
})
