/**
 * 0.4.4 验收：
 * ① 操作日志新增「文件路径」列（显示 …/文件名，title 为完整路径，带复制按钮）
 * ② 工具栏「新建 / 上传」菜单里新增「显示隐藏文件（. 开头）」开关
 * ③ 默认隐藏 . 开头的项，工具栏显示「隐藏 N 项」；勾选后显示出来并记住选择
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
  for (let i = 0; i < 40 && q('.block-overlay'); i++) await sleep(100)

  const names = () => qa('table.files tbody tr td.name-cell').map((td) => td.textContent.trim())

  // ① 隐藏文件默认不显示
  out.namesDefault = names()
  out.hiddenVisible = out.namesDefault.some((n) => n.includes('.bashrc'))
  out.toolbarHint = q('.tool-hidden')?.textContent.trim() ?? ''

  // ② 打开「新建 / 上传」菜单，勾选「显示隐藏文件」
  q('.tool-wrap > button').click()
  await sleep(200)
  out.menuOpen = !!q('.tool-menu')
  const toggle = q('.tool-menu .menu-toggle')
  out.toggleText = toggle?.textContent.replace(/\\s+/g, ' ').trim() ?? ''
  toggle.click()
  await sleep(250)
  out.menuStillOpen = !!q('.tool-menu')
  out.namesAfter = names()
  out.hiddenNowVisible = out.namesAfter.some((n) => n.includes('.bashrc'))
  out.stored = localStorage.getItem('rme.showHidden')
  out.hintAfter = q('.tool-hidden')?.textContent.trim() ?? '(无提示)'

  // ③ 关掉菜单，去日志面板看路径列
  document.body.click()
  await sleep(150)
  qa('.side-tab')[3].click()
  await sleep(500)
  out.logHeads = qa('.log-table thead th').map((t) => t.textContent.trim())
  const pathCell = q('.log-table tbody td.col-lpath')
  out.pathText = pathCell?.querySelector('.lpath-text')?.textContent.trim() ?? ''
  out.pathTitle = pathCell?.getAttribute('title') ?? ''
  out.copyBtn = !!pathCell?.querySelector('.lpath-copy')

  return out
})()`

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1400,
    height: 860,
    show: true,
    webPreferences: { contextIsolation: false, nodeIntegration: true }
  })
  const base =
    'file:///' +
    path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/')
  await win.loadURL(base + '?panel=fpane')
  await sleep(600)
  // 这个开关存在 localStorage 里，上一轮跑过的值会污染结果——先清掉再重载
  await win.webContents.executeJavaScript("localStorage.removeItem('rme.showHidden'); true")
  await win.reload()
  await sleep(900)

  let out
  try {
    out = await win.webContents.executeJavaScript(SCRIPT)
  } catch (e) {
    console.log('SCRIPT ERROR: ' + e.message)
    out = { error: e.message }
  }
  console.log(JSON.stringify(out, null, 2))
  await shoot(win, 'hidden-log')

  const ok =
    out.namesDefault &&
    out.hiddenVisible === false &&
    /隐藏 3 项/.test(out.toolbarHint || '') &&
    out.toggleText.includes('显示隐藏文件') &&
    out.hiddenNowVisible === true &&
    out.stored === '1' &&
    out.logHeads &&
    out.logHeads.includes('文件路径') &&
    out.pathText.includes('.txt') &&
    out.pathTitle.startsWith('/var/log/remote-file-manager/') &&
    out.copyBtn === true
  console.log(ok ? 'ALL OK' : 'FAILED')
  app.exit(ok ? 0 : 1)
})
