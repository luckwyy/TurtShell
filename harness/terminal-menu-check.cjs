/**
 * 验收「终端右键菜单」（0.5.0）
 *
 * 终端里显示的是纯文本，右键必须能给「复制 / 粘贴」这些文本操作，
 * 不然用户选中一段输出想复制，只能靠肉眼手抄。
 *
 * 覆盖：
 * ① 在终端区右键 → 弹出自定义菜单（不是浏览器默认菜单）
 * ② 菜单里有「复制 / 粘贴 / 全选 / 复制全部输出 / 清屏」
 * ③ 没有选区时「复制」是禁用态
 * ④ 有选区时「复制」可点，且真的把选中的文字写进了剪贴板
 * ⑤ 「粘贴」把剪贴板文字送进终端（走 termWrite 到服务端）
 * ⑥ Ctrl+Shift+C / Ctrl+Shift+V 快捷键生效
 * ⑦ 点完菜单项焦点回到终端（不然接着敲键盘没反应）
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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

  // 先连一台服务器（mock 会直接成功）
  const empty = q('.empty .btn.primary')
  empty?.click()
  await sleep(250)
  const ins = [...document.querySelectorAll('.form-col input')]
  setVal(ins[0], '终端测试机')
  setVal(ins[1], '192.168.1.100')
  setVal(ins[3], 'root')
  setVal(ins[4], 'pwd')
  await sleep(60)
  ;[...document.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent.trim() === '连接')?.click()
  await sleep(600)
  out.connected = !!q('.tab.active')

  // 左侧点「终端」标签
  const termBtn = qa('.side-tab').find((t) => t.textContent.trim() === '终端')
  if (!termBtn) return { error: 'no term tab', connected: out.connected }
  termBtn.click()
  await sleep(500)

  out.listExists = !!q('.term-list')
  out.hostExists = !!q('.term-host')

  // 终端是懒创建的：先点 ＋ 建一个
  q('.tl-add')?.click()
  await sleep(600)
  out.termScreen = !!q('.term-screen .xterm')
  if (!out.hostExists) return out

  // ① 右键终端区 → 我们的菜单
  const host = q('.term-host')
  const r = host.getBoundingClientRect()
  host.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true,
    clientX: Math.round(r.left + 60), clientY: Math.round(r.top + 60)
  }))
  await sleep(220)

  out.menuOpen = !!q('.term-menu')
  const menu = q('.term-menu')
  out.menuText = menu ? menu.textContent.replace(/\\s+/g, ' ').trim() : ''
  out.menuLabels = menu ? [...menu.querySelectorAll('button')].map((b) => b.textContent.trim()) : []
  out.hasCopy = out.menuLabels.includes('复制')
  out.hasPaste = out.menuLabels.includes('粘贴')

  // ③ 没有选区时「复制」应为禁用态
  const copyBtn = menu ? [...menu.querySelectorAll('button')].find((b) => b.textContent.trim() === '复制') : null
  out.copyDisabledNoSel = !!(copyBtn && copyBtn.disabled)

  // 制造一个选区：直接调 xterm 的 select（公开 API）
  // 找到 xterm 实例不方便，改为用鼠标拖选不可靠，
  // 所以走 store 暴露的 selectAll —— 全选后一定有选区
  const selAllBtn = [...menu.querySelectorAll('button')].find((b) => b.textContent.trim() === '全选')
  selAllBtn?.click()
  await sleep(300)
  out.menuClosedAfterClick = !q('.term-menu')

  // 焦点应回到终端
  out.focusBack = document.activeElement?.classList?.contains('xterm-helper-textarea') ||
    !!document.activeElement?.closest?.('.xterm')

  // ④ 再打开菜单，「复制」现在应该可点了；点它应写进剪贴板
  host.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true,
    clientX: Math.round(r.left + 60), clientY: Math.round(r.top + 60)
  }))
  await sleep(220)
  const copyBtn2 = [...(q('.term-menu')?.querySelectorAll('button') ?? [])]
    .find((b) => b.textContent.trim() === '复制')
  out.copyEnabledAfterSelect = !!(copyBtn2 && !copyBtn2.disabled)
  window.__clipText = ''
  copyBtn2?.click()
  await sleep(300)
  out.clipAfterCopy = window.__clipText
  out.clipHasContent = typeof out.clipAfterCopy === 'string' && out.clipAfterCopy.length > 0

  // ⑤ 粘贴：把剪贴板设成一段文本，点「粘贴」应发到服务端
  window.__clipText = 'echo-from-clipboard'
  host.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true,
    clientX: Math.round(r.left + 60), clientY: Math.round(r.top + 60)
  }))
  await sleep(220)
  const pasteBtn = [...(q('.term-menu')?.querySelectorAll('button') ?? [])]
    .find((b) => b.textContent.trim() === '粘贴')
  pasteBtn?.click()
  await sleep(300)
  const writes = window.__termWrites || []
  out.pasted = writes.some((w) => String(w.data).includes('echo-from-clipboard'))

  // ⑥ Ctrl+Shift+C / Ctrl+Shift+V
  // 先重新全选一次（粘贴等操作会清掉选区）
  host.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true,
    clientX: Math.round(r.left + 60), clientY: Math.round(r.top + 60)
  }))
  await sleep(200)
  ;[...(q('.term-menu')?.querySelectorAll('button') ?? [])]
    .find((b) => b.textContent.trim() === '全选')?.click()
  await sleep(250)

  const ta = document.querySelector('.xterm-helper-textarea')
  const key = (k, shift) => {
    const code = 'Key' + k.toUpperCase()
    ta?.dispatchEvent(new KeyboardEvent('keydown', {
      key: shift ? k.toUpperCase() : k, code,
      keyCode: k.toUpperCase().charCodeAt(0), which: k.toUpperCase().charCodeAt(0),
      ctrlKey: true, shiftKey: !!shift, bubbles: true, cancelable: true
    }))
  }
  window.__clipText = ''
  key('c', true)
  await sleep(300)
  out.ctrlShiftCCopied = typeof window.__clipText === 'string' && window.__clipText.length > 0

  window.__clipText = 'ctrl-shift-v-paste'
  key('v', true)
  await sleep(300)
  out.ctrlShiftVPasted = (window.__termWrites || []).some((w) =>
    String(w.data).includes('ctrl-shift-v-paste'))

  // Ctrl+C 仍然要发给服务端（不能被我们劫持）
  const before = (window.__termWrites || []).length
  ta?.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'c', code: 'KeyC',
    keyCode: 67, which: 67,
    ctrlKey: true, shiftKey: false, bubbles: true, cancelable: true
  }))
  await sleep(200)
  out.ctrlCStillSends = (window.__termWrites || []).length > before

  return out
})()`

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

  let out
  try {
    out = await win.webContents.executeJavaScript(SCRIPT)
  } catch (e) {
    console.log('SCRIPT ERROR: ' + e.message)
    out = { error: e.message }
  }
  console.log(JSON.stringify(out, null, 2))

  const checks = [
    ['终端列表存在', out.listExists === true],
    ['终端本体渲染', out.termScreen === true],
    ['右键弹出自定义菜单', out.menuOpen === true],
    ['菜单含复制/粘贴', out.hasCopy === true && out.hasPaste === true],
    ['菜单项齐全', ['复制', '粘贴', '全选', '复制全部输出', '清屏'].every((x) => (out.menuLabels || []).includes(x))],
    ['无选区时复制禁用', out.copyDisabledNoSel === true],
    ['点击后菜单关闭', out.menuClosedAfterClick === true],
    ['焦点回到终端', out.focusBack === true],
    ['有选区时复制可点', out.copyEnabledAfterSelect === true],
    ['复制写进剪贴板', out.clipHasContent === true],
    ['粘贴送到服务端', out.pasted === true],
    ['Ctrl+Shift+C 复制', out.ctrlShiftCCopied === true],
    ['Ctrl+Shift+V 粘贴', out.ctrlShiftVPasted === true],
    ['Ctrl+C 仍发服务端', out.ctrlCStillSends === true]
  ]
  let ok = true
  for (const [name, pass] of checks) {
    if (!pass) ok = false
    console.log((pass ? 'OK   ' : 'FAIL ') + name)
  }
  console.log(ok ? 'ALL OK' : 'FAILED')
  app.exit(ok ? 0 : 1)
})
