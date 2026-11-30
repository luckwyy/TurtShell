/**
 * 校验 Perl / TCP 两个面板的列宽拖动（含 rowspan 的端口列、百分比改 px 后的自适应列）
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()

const SCRIPT = (label) => `
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  await sleep(700)
  const out = { panel: ${JSON.stringify(label)}, steps: [] }
  const ths = [...document.querySelectorAll('table.perl-table thead th')]
  out.headers = ths.map((t) => ({
    text: (t.textContent || '').trim(),
    w: Math.round(t.getBoundingClientRect().width),
    resizer: !!t.querySelector('.col-resizer')
  }))
  const th = ths.find((t) => (t.textContent || '').includes(${JSON.stringify(label)}))
  if (!th) return { ...out, error: '找不到列 ' + ${JSON.stringify(label)} }
  const rz = th.querySelector('.col-resizer')
  const before = Math.round(th.getBoundingClientRect().width)
  const r = rz.getBoundingClientRect()
  const y = r.top + r.height / 2
  rz.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: r.left + 4, clientY: y }))
  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + 74, clientY: y }))
  await sleep(40)
  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
  await sleep(120)
  const after = Math.round(th.getBoundingClientRect().width)
  const table = th.closest('table')
  out.drag = {
    before,
    after,
    grew: after - before,
    tableOverflow: table ? table.scrollWidth - table.clientWidth : null,
    tableWidth: Math.round(table.getBoundingClientRect().width)
  }
  return out
})()
`

async function run(win, file, panel, label) {
  await win.loadURL('file:///' + file.replace(/\\/g, '/') + '?panel=' + panel)
  return win.webContents.executeJavaScript(SCRIPT(label))
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1000,
    height: 800,
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  })
  const file = path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html')
  try {
    const perl = await run(win, file, 'perl', '端口')
    console.log('PERL_COL ' + JSON.stringify(perl, null, 1))
    const tcp = await run(win, file, 'tcp', 'PID')
    console.log('TCP_COL ' + JSON.stringify(tcp, null, 1))
  } catch (e) {
    console.log('COL_ERROR ' + (e && e.message))
  }
  app.exit(0)
})
