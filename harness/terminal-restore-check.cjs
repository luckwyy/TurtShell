/**
 * 终端的「断开重连后存续」验收（0.5.0）
 *
 * 核心问题：断开连接再进入，这些终端保不保留？
 *
 * 结论（分两层）：
 * - 活着的会话**不保留**：终端是 SSH 上的 PTY channel，连接断了服务端 shell
 *   就退出了，这是协议决定的。
 * - 列表与历史**保留**：断开时把每个终端的滚动输出抓下来，按「用户名@主机:端口」
 *   存起来；重新连上同一台服务器时恢复成列表项（标记「已断开」），
 *   点一下会在同一位置开新 shell 并回填历史。
 *
 * 用例验证：
 * ① 连上 → 建两个终端 → 断开 → 列表项应被记住
 * ② 重新连上同一台服务器 → 列表里应恢复出这两项，且状态为「已断开」
 * ③ 点其中一项 → 应重新连上并回填历史
 * ④ 换成另一台服务器 → 列表不应有之前那台的终端（历史按服务器分开）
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

  // 只看当前可见的那份文件区：多会话下每个 pane 都常驻 DOM（v-show），
  // 不加这层过滤会读到别的会话的终端项
  const vp = () => q('.pane') && [...document.querySelectorAll('.pane')].find((p) => p.offsetParent !== null)
  const vq = (s) => { const p = vp(); return p ? p.querySelector(s) : null }
  const vqa = (s) => { const p = vp(); return p ? [...p.querySelectorAll(s)] : [] }

  const connect = async (label, host, user) => {
    const empty = q('.empty .btn.primary')
    if (empty) empty.click()
    else q('.tab-new').click()
    await sleep(250)
    const ins = [...document.querySelectorAll('.form-col input')]
    setVal(ins[0], label)
    setVal(ins[1], host)
    setVal(ins[3], user)
    setVal(ins[4], 'pwd')
    await sleep(60)
    ;[...document.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent.trim() === '连接').click()
    await sleep(600)
  }

  const goTerm = async () => {
    ;[...document.querySelectorAll('.side-tab')].find((t) => t.textContent.trim() === '终端').click()
    await sleep(400)
  }

  // ① 连上服务器 A，建两个终端
  await connect('机器A', '10.0.0.1', 'root')
  await goTerm()
  vq('.tl-add').click()
  await sleep(400)
  vq('.tl-add').click()
  await sleep(500)
  out.aItems = vqa('.tl-item').length
  out.aTitles = vqa('.tl-item .tl-name').map((e) => e.textContent.trim())

  // 断开 A（点标签上的 ✕）
  q('.tab.active .tab-x').click()
  await sleep(700)
  out.tabsAfterClose = qa('.tab').length

  // ② 重新连上同一台服务器 A
  await connect('机器A', '10.0.0.1', 'root')
  await goTerm()
  await sleep(300)
  out.restoredItems = vqa('.tl-item').length
  out.restoredTitles = vqa('.tl-item .tl-name').map((e) => e.textContent.trim())
  out.restoredDead = vqa('.tl-item.dead').length

  // ③ 点一个已断开的项 → 应重新连上（状态变 live）
  const dead = vqa('.tl-item.dead')[0]
  if (dead) dead.click()
  await sleep(600)
  out.deadAfterClick = vqa('.tl-item.dead').length
  out.liveAfterClick = vqa('.tl-item:not(.dead)').length

  // ④ 换成服务器 B，不应看到 A 的终端
  q('.tab-new').click()
  await sleep(250)
  await connect('机器B', '10.0.0.2', 'admin')
  await goTerm()
  await sleep(400)
  out.bItems = vqa('.tl-item').length
  out.bTitles = vqa('.tl-item .tl-name').map((e) => e.textContent.trim())
  // 打印每个标签页对应的服务器身份
  out.tabHosts = [...document.querySelectorAll('.tab')].map((t) => t.getAttribute('title'))
  out.stores = window.__termStores
  out.bDead = vqa('.tl-item.dead').length
  out.bLive = vqa('.tl-item:not(.dead)').length
  out.bScreens = qa('.term-screen').length
  out.paneCount = qa('.pane').length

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
  await shoot(win, 'terminal-restore')

  const ok =
    out.aItems === 2 &&
    out.tabsAfterClose === 0 &&
    out.restoredItems === 2 &&
    out.restoredDead === 2 &&
    out.deadAfterClick === 1 &&
    out.liveAfterClick === 1 &&
    out.bItems === 0
  console.log(ok ? 'ALL OK' : 'FAILED')
  app.exit(ok ? 0 : 1)
})
