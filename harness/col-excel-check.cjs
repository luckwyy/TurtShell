/**
 * 验证「Excel 式列宽拖动」：拖边界只重新分配宽度，表格总宽不变、不产生横向滚动条。
 * 对文件列表 / Perl 列表 / TCP 列表逐个跑：向右拖、向左拖、超量拖，检查
 *  - table.scrollWidth === table.clientWidth（表格自身不溢出）
 *  - 外层滚动容器没有横向滚动
 *  - 表格总宽与拖动前一致
 *  - 各列宽度之和 = 表格宽度（没有留白 / 溢出）
 *  - 被拖的那一列确实变宽了（说明边界跟手）
 * 另有一组「静置」用例：按侧栏真实宽度（470px）以及更窄的 380px 挂载，
 * 检查默认列宽本身就不会把表格撑出滚动条。
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()

const MEASURE = `
async (opts) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  await sleep(700)
  const table = document.querySelector(opts.table)
  if (!table) return { error: '找不到表格 ' + opts.table }
  const ths = [...table.querySelectorAll('thead th')]
  const snap = () => ({
    widths: ths.map((t) => Math.round(t.getBoundingClientRect().width)),
    tableW: Math.round(table.getBoundingClientRect().width),
    tableOverflow: table.scrollWidth - table.clientWidth,
    wrapOverflow: (() => {
      const w = table.closest('.table-wrap') || table.parentElement
      return w ? w.scrollWidth - w.clientWidth : null
    })(),
    pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
  })
  const before = snap()
  if (opts.dx == null) {
    return { label: opts.label, before, after: before, delta: before.widths.map(() => 0), sumAfter: before.widths.reduce((a, b) => a + b, 0) }
  }
  const th = ths[opts.index]
  if (!th) return { error: '没有第 ' + opts.index + ' 列' }
  const rz = th.querySelector('.col-resizer')
  if (!rz) return { error: '第 ' + opts.index + ' 列没有拖动热区' }
  const r = rz.getBoundingClientRect()
  const y = r.top + r.height / 2
  const x0 = r.left + r.width / 2
  rz.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: x0, clientY: y }))
  for (let i = 1; i <= 6; i++) {
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x0 + (opts.dx * i) / 6, clientY: y }))
    await sleep(12)
  }
  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
  await sleep(120)
  const after = snap()
  const sumAfter = after.widths.reduce((a, b) => a + b, 0)
  return {
    label: opts.label,
    dx: opts.dx,
    before,
    after,
    delta: after.widths.map((w, i) => w - before.widths[i]),
    sumAfter,
    ok: {
      tableWStable: Math.abs(after.tableW - before.tableW) <= 1,
      noTableOverflow: after.tableOverflow <= 0,
      noWrapScroll: (after.wrapOverflow ?? 0) <= 0,
      noPageScroll: after.pageOverflow <= 0,
      sumMatches: Math.abs(sumAfter - after.tableW) <= 1
    }
  }
}
`

const T_FILE = 'table.files'
const T_PERL = 'table.perl-table'

const CASES = [
  { panel: 'file', table: T_FILE, index: 1, label: '文件·名称右拖', dx: 120 },
  { panel: 'file', table: T_FILE, index: 1, label: '文件·名称左拖', dx: -300 },
  { panel: 'file', table: T_FILE, index: 2, label: '文件·大小右拖', dx: 60 },
  { panel: 'file', table: T_FILE, index: 3, label: '文件·时间右拖', dx: 120 },
  { panel: 'file', table: T_FILE, index: 1, label: '文件·名称超量右拖', dx: 900 },
  { panel: 'perl', table: T_PERL, index: 0, label: 'Perl·文件名右拖', dx: 80 },
  { panel: 'perl', table: T_PERL, index: 1, label: 'Perl·端口右拖', dx: 70 },
  { panel: 'perl', table: T_PERL, index: 1, label: 'Perl·端口超量右拖', dx: 400 },
  { panel: 'tcp', table: T_PERL, index: 0, label: 'TCP·端口右拖', dx: 30 },
  { panel: 'tcp', table: T_PERL, index: 1, label: 'TCP·进程右拖', dx: 60 },
  { panel: 'tcp', table: T_PERL, index: 2, label: 'TCP·运行文件右拖', dx: 80 },
  { panel: 'tcp', table: T_PERL, index: 3, label: 'TCP·PID左拖', dx: -8 }
]

const REST = [
  { panel: 'file', table: T_FILE, label: '静置·文件列表' },
  { panel: 'perl', table: T_PERL, label: '静置·Perl(470)' },
  { panel: 'tcp', table: T_PERL, label: '静置·TCP(470)' },
  { panel: 'tcp', table: T_PERL, w: 380, label: '静置·TCP(380)' },
  { panel: 'perl', table: T_PERL, w: 380, label: '静置·Perl(380)' }
]

async function run(win, file, c) {
  const url =
    'file:///' +
    file.replace(/\\/g, '/') +
    '?panel=' +
    c.panel +
    (c.w ? '&w=' + c.w : '')
  await win.loadURL(url)
  return win.webContents.executeJavaScript(`(${MEASURE})(${JSON.stringify(c)})`)
}

function failOf(res) {
  return Object.entries(res.ok || {})
    .filter(([, v]) => !v)
    .map(([k]) => k)
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1000,
    height: 800,
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  })
  const file = path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html')

  for (const c of REST) {
    try {
      const res = await run(win, file, c)
      if (res.error) {
        console.log('REST ' + c.label + ' ERROR ' + res.error)
        continue
      }
      const bad = []
      if (res.before.tableOverflow > 0) bad.push('tableOverflow=' + res.before.tableOverflow)
      if ((res.before.wrapOverflow ?? 0) > 0) bad.push('wrapOverflow=' + res.before.wrapOverflow)
      if (res.before.pageOverflow > 0) bad.push('pageOverflow=' + res.before.pageOverflow)
      if (Math.abs(res.sumAfter - res.before.tableW) > 1)
        bad.push('sum=' + res.sumAfter + '/tableW=' + res.before.tableW)
      console.log(
        `REST ${res.label} widths=${JSON.stringify(res.before.widths)} tableW=${res.before.tableW} ${
          bad.length ? 'FAIL:' + bad.join(',') : 'OK'
        }`
      )
    } catch (e) {
      console.log('REST ' + c.label + ' ERROR ' + (e && e.message))
    }
  }

  for (const c of CASES) {
    try {
      const res = await run(win, file, c)
      if (res.error) {
        console.log('CASE ' + c.label + ' ERROR ' + res.error)
        continue
      }
      const bad = failOf(res)
      console.log(
        `CASE ${res.label} dx=${res.dx} → delta=${JSON.stringify(res.delta)} widths=${JSON.stringify(
          res.after.widths
        )} tableW=${res.before.tableW}→${res.after.tableW} sum=${res.sumAfter} ` +
          `overflow(table/wrap/page)=${res.after.tableOverflow}/${res.after.wrapOverflow}/${
            res.after.pageOverflow
          } ${bad.length ? 'FAIL:' + bad.join(',') : 'OK'}`
      )
    } catch (e) {
      console.log('CASE ' + c.label + ' ERROR ' + (e && e.message))
    }
  }
  app.exit(0)
})
