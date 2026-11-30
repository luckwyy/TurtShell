/**
 * 多会话（0.4.0）验收：
 * ① 连两台服务器 → 两个标签 ② 标签切换时只有当前那份文件区可见，另一份仍在 DOM 里（状态不丢）
 * ③ 右上角切换器能列出「已打开的连接」与「已保存的连接」④ 截图留证
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

app.disableHardwareAcceleration()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const OUT = path.join(__dirname, '..', 'harness-dist', 'shots')

async function shoot(win, name) {
  const img = await win.webContents.capturePage()
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG())
  console.log('shot -> ' + name)
}

const SCRIPT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const q = (s) => document.querySelector(s)
  const setVal = (el, v) => {
    const d = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value')
    d.set.call(el, v)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const out = { steps: [] }
  out.initialEmpty = !!q('.empty')

  const fill = async (label, host, user) => {
    const empty = q('.empty .btn.primary')
    if (empty) empty.click()
    else q('.tab-new').click()
    await sleep(220)
    const ins = [...document.querySelectorAll('.form-col input')]
    setVal(ins[0], label)
    setVal(ins[1], host)
    setVal(ins[3], user)
    setVal(ins[4], 'pwd')
    await sleep(60)
    const btn = [...document.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent.trim() === '连接')
    btn.click()
    await sleep(500)
  }

  await fill('教学服务器', '192.168.1.100', 'root')
  out.tabsAfter1 = document.querySelectorAll('.tab').length
  out.labelAfter1 = q('.tab.active .tab-label')?.textContent

  await fill('测试机', '203.0.113.22', 'admin')
  out.tabsAfter2 = document.querySelectorAll('.tab').length
  out.labelAfter2 = q('.tab.active .tab-label')?.textContent
  out.panesInDom = document.querySelectorAll('.pane').length
  out.panesVisible = [...document.querySelectorAll('.pane')].filter((p) => p.offsetParent !== null).length

  document.querySelectorAll('.tab')[0].click()
  await sleep(250)
  out.activeAfterSwitch = q('.tab.active .tab-label')?.textContent
  out.visibleAfterSwitch = [...document.querySelectorAll('.pane')].filter((p) => p.offsetParent !== null).length
  out.statusText = q('.status-left')?.textContent?.trim().replace(/\\s+/g, ' ')

  q('.switch-btn').click()
  await sleep(250)
  out.menuOpen = !!q('.switch-menu')
  out.menuGroups = [...document.querySelectorAll('.switch-group')].map((g) => g.textContent)
  out.openedItems = document.querySelectorAll('.switch-item.current, .switch-item .si-tag').length
  out.menuItems = document.querySelectorAll('.switch-item').length
  return out
})()`

app.whenReady().then(async () => {
  const base =
    'file:///' + path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/')
  const win = new BrowserWindow({
    show: true,
    width: 1240,
    height: 820,
    webPreferences: { contextIsolation: true }
  })
  await win.loadURL(base + '?panel=app')
  await sleep(900)

  try {
    const res = await win.webContents.executeJavaScript(SCRIPT)
    console.log(JSON.stringify(res, null, 2))
    await shoot(win, 'tabs-switcher')
    await win.webContents.executeJavaScript(`document.querySelector('.switch-btn').click(); true`)
    await sleep(250)
    await shoot(win, 'tabs-overview')
  } catch (err) {
    console.error('FAILED:', err.message)
  }
  app.exit(0)
})
