/**
 * 传输层面板（0.4.3）验收：TCP + UDP 合流后的表格。
 * ① 表头 7 列（含协议）② 同端口 53 的 TCP / UDP 分成两行，不被误合并成「×2 共享」
 * ③ IPv6 有 v6 标记 ④ 头部统计 TCP/UDP 分项正确 ⑤ 表格不横向溢出 ⑥ 截图
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

app.disableHardwareAcceleration()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const OUT = path.join(__dirname, '..', 'harness-dist', 'shots')

async function shoot(win, name) {
  await win.webContents.executeJavaScript(
    'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))'
  )
  const img = await win.webContents.capturePage()
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG())
  console.log('shot -> ' + name)
}

const SCRIPT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const q = (s) => document.querySelector(s)
  const qa = (s) => [...document.querySelectorAll(s)]
  const out = {}
  await sleep(600)

  out.heads = qa('thead th').map((t) => t.textContent.trim().split(/\\s+/)[0])
  out.countText = q('.perl-count')?.textContent.replace(/\\s+/g, ' ').trim()
  out.source = q('.ports-foot')?.textContent.trim()
  out.empty = q('.state-line')?.textContent.trim() ?? ''

  const trs = qa('tbody tr')
  out.rowCount = trs.length
  out.rows = trs.map((tr) => qa('td', tr).length === 0 ? null : [...tr.children].map((c) => c.textContent.replace(/\\s+/g, ' ').trim()))
  // 53 端口必须出现两行（TCP 与 UDP 各一），且都不带 ×N 共享标记
  const row53 = trs.filter((tr) => (tr.children[0]?.textContent ?? '').includes('53'))
  out.port53 = { rows: row53.length, protos: row53.map((tr) => tr.children[1]?.textContent.trim()), shared: row53.some((tr) => tr.textContent.includes('×')) }
  out.protos = qa('tbody tr').map((tr) => tr.children[1]?.textContent.trim() ?? '')
  out.v6 = out.protos.filter((x) => x.endsWith('6')).length
  out.shared = qa('.share-chip').length
  // 表格总宽 vs 容器（540px 面板）
  const wrap = q('.perl-body')
  out.width = { table: q('table.perl-table').getBoundingClientRect().width, wrap: wrap.getBoundingClientRect().width, overflow: q('table.perl-table').getBoundingClientRect().width > wrap.getBoundingClientRect().width + 1 }
  return out
})()`

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 700,
    height: 760,
    show: true,
    webPreferences: { contextIsolation: false, nodeIntegration: true }
  })
  const base =
    'file:///' +
    path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/')
  await win.loadURL(base + '?panel=tcp&w=540')
  await sleep(900)

  let out
  try {
    out = await win.webContents.executeJavaScript(SCRIPT)
  } catch (e) {
    console.log('SCRIPT ERROR: ' + e.message)
    out = { error: e.message }
  }
  console.log(JSON.stringify(out, null, 2))
  await shoot(win, 'ports-panel')

  const ok =
    out.heads &&
    out.heads.length === 9 &&
    out.heads[1] === '协议' &&
    out.heads[7] === '常驻' &&
    out.heads[8] === '已运行时长' &&
    out.port53 &&
    out.port53.rows === 2 &&
    out.port53.shared === false &&
    out.port53.protos.join(',') === 'TCP,UDP' &&
    out.v6 === 1 &&
    out.protos.includes('UDP6') &&
    out.width &&
    out.width.overflow === false &&
    /TCP 4 \/ UDP 3/.test(out.countText || '')
  console.log(ok ? 'ALL OK' : 'FAILED')
  app.exit(ok ? 0 : 1)
})
