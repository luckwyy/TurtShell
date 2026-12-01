/**
 * 终端功能验收（0.5.0）
 *
 * 走真实连接流程（App 模式），覆盖：
 * ① 左侧标签页有「终端」这一项，七个标签按 3 列排布（3 行）且不横向溢出
 * ② 点「终端」后左侧出现终端列表（带 ＋），右侧主区出现终端本体
 * ③ 点 ＋ 多次，列表多个终端；点不同项，右侧切换到对应终端（实例不销毁）
 * ④ 右键列表项弹出菜单，可关闭该终端
 * ⑤ 终端里服务端 shell 退出 → 列表项同步删除
 * ⑥ 终端区占满主区高度（不留大片空白）
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

app.disableHardwareAcceleration()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const OUT = path.join(__dirname, '..', 'harness-dist', 'shots')

async function shoot(win, name) {
  // 截图只是留证据，不该影响判定：窗口被遮挡时 capturePage 会抛
  // 「Render frame was disposed」，以前这个异常会中断整个异步流程，
  // 结果连 ALL OK / FAILED 都打印不出来，看着像用例挂了
  try {
    await win.webContents.executeJavaScript(
      'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))'
    )
    const img = await win.webContents.capturePage()
    fs.mkdirSync(OUT, { recursive: true })
    fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG())
    console.log('shot -> ' + name)
  } catch (e) {
    console.log('shot skipped: ' + e.message)
  }
}

const SCRIPT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const q = (s) => document.querySelector(s)
  const qa = (s) => [...document.querySelectorAll(s)]
  const setVal = (el, v) => {
    const d = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value')
    d.set.call(el, v)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const out = {}

  // 连一台服务器
  const empty = q('.empty .btn.primary')
  empty.click()
  await sleep(250)
  const ins = [...document.querySelectorAll('.form-col input')]
  setVal(ins[0], '终端测试机')
  setVal(ins[1], '192.168.1.100')
  setVal(ins[3], 'root')
  setVal(ins[4], 'pwd')
  await sleep(60)
  ;[...document.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent.trim() === '连接').click()
  await sleep(600)
  out.connected = !!q('.tab.active')

  // ① 标签页
  const tabs = qa('.side-tab')
  out.tabLabels = tabs.map((t) => t.textContent.trim())
  out.tabCount = tabs.length
  out.tabRows = new Set(tabs.map((t) => Math.round(t.getBoundingClientRect().top))).size
  const sideTabs = q('.side-tabs')
  out.tabOverflow = sideTabs.scrollWidth > sideTabs.clientWidth + 1

  // ② 点「终端」
  const termBtn = tabs.find((t) => t.textContent.trim() === '终端')
  out.hasTermTab = !!termBtn
  if (!termBtn) return out
  termBtn.click()
  await sleep(500)

  out.listExists = !!q('.term-list')
  out.addBtn = !!q('.tl-add')
  out.viewExists = !!q('.term-view')
  out.hostExists = !!q('.term-host')

  // ⑥ 终端区高度：应占满主区
  const view = q('.term-view')
  const pane = q('.pane')
  out.termHeight = view ? Math.round(view.getBoundingClientRect().height) : 0
  out.paneHeight = pane ? Math.round(pane.getBoundingClientRect().height) : 0
  out.termFills = out.paneHeight > 0 && out.termHeight > out.paneHeight * 0.8

  // ③ 点 ＋ 新建两个
  q('.tl-add').click()
  await sleep(400)
  q('.tl-add').click()
  await sleep(400)
  out.items = qa('.tl-item').map((i) => i.querySelector('.tl-name')?.textContent.trim())
  out.itemCount = out.items.length
  out.screensAfterAdd = qa('.term-screen').length
  out.visibleScreens = qa('.term-screen').filter((s) => s.style.display !== 'none').length

  // 切到第一个终端
  qa('.tl-item')[0].click()
  await sleep(300)
  out.activeAfterSwitch = qa('.tl-item').findIndex((i) => i.classList.contains('on'))
  out.visibleAfterSwitch = qa('.term-screen').filter((s) => s.style.display !== 'none').length
  out.screensStillAlive = qa('.term-screen').length
  out.titleAfterSwitch = q('.tv-title')?.textContent.trim()

  // ④ 右键菜单
  qa('.tl-item')[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 60, clientY: 220 }))
  await sleep(220)
  out.menuOpen = !!q('.tl-menu')
  out.menuText = q('.tl-menu')?.textContent.trim() ?? ''
  q('.tl-menu button')?.click()
  await sleep(300)
  out.itemsAfterClose = qa('.tl-item').length

  // ⑤ 模拟服务端 shell 退出（用户敲 exit）
  out.itemsBeforeExit = qa('.tl-item').length
  window.api.__emitTermExit?.()
  await sleep(300)
  out.itemsAfterExit = qa('.tl-item').length

  return out
})()`

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    show: true,
    // 关掉后台节流：窗口被挡住时 Chromium 会降帧甚至不产帧，
    // 截图与 xterm 绘制都靠帧驱动，不产帧会偶发「Render frame was disposed」
    webPreferences: { contextIsolation: false, nodeIntegration: true, backgroundThrottling: false }
  })
  const base =
    'file:///' +
    path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/')
  await win.loadURL(base + '?panel=app')
  await sleep(900)

  let out
  try {
    out = await win.webContents.executeJavaScript(SCRIPT)
  } catch (e) {
    console.log('SCRIPT ERROR: ' + e.message)
    out = { error: e.message }
  }
  console.log(JSON.stringify(out, null, 2))
  await shoot(win, 'terminal')

  const ok =
    out.connected &&
    out.tabCount === 7 &&
    out.tabLabels.includes('终端') &&
    out.tabRows === 3 &&
    out.tabOverflow === false &&
    out.hasTermTab &&
    out.listExists &&
    out.addBtn &&
    out.viewExists &&
    out.hostExists &&
    out.termFills &&
    out.itemCount === 2 &&
    out.screensAfterAdd === 2 &&
    out.visibleScreens === 1 &&
    out.activeAfterSwitch === 0 &&
    out.visibleAfterSwitch === 1 &&
    out.screensStillAlive === 2 &&
    out.menuOpen &&
    out.menuText.includes('关闭') &&
    out.itemsAfterClose === 1 &&
    out.itemsAfterExit === 0
  console.log(ok ? 'ALL OK' : 'FAILED')
  app.exit(ok ? 0 : 1)
})
