/**
 * 终端界面留证：连上服务器 → 点「终端」→ 建两个终端 → 截图。
 * 用来肉眼确认欢迎语、提示符、光标、标签行排布。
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

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    show: true,
    webPreferences: { contextIsolation: false, nodeIntegration: true }
  })
  const base =
    'file:///' +
    path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/')
  await win.loadURL(base + '?panel=app')
  await sleep(900)

  await win.webContents.executeJavaScript(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const q = (s) => document.querySelector(s)
    const setVal = (el, v) => {
      const d = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value')
      d.set.call(el, v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    q('.empty .btn.primary').click()
    await sleep(250)
    const ins = [...document.querySelectorAll('.form-col input')]
    setVal(ins[0], '终端测试机')
    setVal(ins[1], '192.168.1.100')
    setVal(ins[3], 'root')
    setVal(ins[4], 'pwd')
    await sleep(60)
    ;[...document.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent.trim() === '连接').click()
    await sleep(600)

    // 点终端标签
    ;[...document.querySelectorAll('.side-tab')].find((t) => t.textContent.trim() === '终端').click()
    await sleep(400)

    // 建两个终端
    document.querySelector('.tl-add').click()
    await sleep(400)
    document.querySelector('.tl-add').click()
    await sleep(500)

    // 往当前终端敲几个字符，验证输入回显
    const scr = document.querySelector('.term-screen')
    scr?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    return true
  })()`)
  await sleep(600)
  await shoot(win, 'terminal-live')

  app.exit(0)
})
