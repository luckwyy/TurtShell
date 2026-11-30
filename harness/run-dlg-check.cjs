/**
 * 校验「在后台运行」弹窗里的退格键：输入框内按 Backspace 不能被全局快捷键拦掉。
 * 判定依据是事件的 defaultPrevented——被 preventDefault 就意味着按键被吞、字符删不掉。
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()

const SCRIPT = `
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  await sleep(800)
  const out = { steps: [] }

  // 记录目录读取，用来判断是否误触发了「返回上级」
  const calls = []
  const rawList = window.api.list
  window.api.list = (p) => { calls.push(p); return rawList(p) }

  const rows = [...document.querySelectorAll('tbody tr')]
  const row = rows.find((tr) => (tr.textContent || '').includes('e.pl'))
  if (!row) return { error: '找不到 e.pl 行', rows: rows.length }

  row.querySelector('.name-cell').dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, clientX: 120, clientY: 160 })
  )
  await sleep(200)
  const btn = [...document.querySelectorAll('.context-menu button')]
    .find((b) => (b.textContent || '').includes('在后台运行'))
  if (!btn) return { error: '菜单里没有「在后台运行」' }
  btn.click()
  await sleep(250)

  const input = document.querySelector('.run-input')
  if (!input) return { error: '运行弹窗没有出现' }

  input.focus()
  input.value = '9527'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await sleep(60)
  out.steps.push({ name: 'focus', activeTag: document.activeElement && document.activeElement.tagName })

  // ① 输入框内按 Backspace：不应被拦截
  const ev1 = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })
  input.dispatchEvent(ev1)
  out.inInput = { prevented: ev1.defaultPrevented, value: input.value }

  // ② 输入框内按 Escape：应关闭弹窗
  const evEsc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  input.dispatchEvent(evEsc)
  await sleep(200)
  out.escClosed = !document.querySelector('.run-input')

  // ③ 关掉弹窗后在列表上按 Backspace：仍要接管（返回上级）
  const before = calls.length
  const ev2 = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })
  document.body.dispatchEvent(ev2)
  await sleep(200)
  out.onList = {
    prevented: ev2.defaultPrevented,
    listCalls: calls.length - before,
    lastPath: calls[calls.length - 1] || null
  }
  return out
})()
`

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1100,
    height: 720,
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  })
  const file = path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html')
  try {
    await win.loadURL('file:///' + file.replace(/\\/g, '/'))
    const res = await win.webContents.executeJavaScript(SCRIPT)
    console.log('RUNDLG_RESULT ' + JSON.stringify(res, null, 1))
  } catch (e) {
    console.log('RUNDLG_ERROR ' + (e && e.message))
  }
  app.exit(0)
})
