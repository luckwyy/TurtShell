/**
 * 复现并验证「操作日志查看器」与文件区工具栏的重叠问题。
 * 打开操作日志标签 → 点一份日志 → 检查工具栏是否已让位、两层文字有没有叠在一起，
 * 并截图存到 harness-dist/shots/log-overlay.png。
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

app.disableHardwareAcceleration()

const OPEN = `
async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  await sleep(900)
  const tabs = [...document.querySelectorAll('.side-tab')]
  const logTab = tabs.find((t) => t.textContent.includes('操作日志'))
  if (!logTab) return { error: 'no log tab' }
  logTab.click()
  await sleep(600)
  const row = document.querySelector('.log-table tbody tr')
  if (!row) return { error: 'no log row' }
  row.click()
  await sleep(800)
  return { ok: true }
}
`

const CHECK = `
() => {
  const box = (sel) => {
    const el = document.querySelector(sel)
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) }
  }
  const bar = box('.log-bar')
  const toolbar = box('.toolbar')
  const overlay = box('.log-overlay')
  // 日志标题栏顶部 30px 内（原来被工具栏压住的那条带）逐点采样，看命中的是谁
  const samples = []
  if (bar) {
    for (const x of [120, 240, 360, 480, 600, 700]) {
      const el = document.elementFromPoint(x, bar.top + 10)
      samples.push({ x, hit: el ? (typeof el.className === 'string' ? el.className.split(' ')[0] : el.tagName) : null })
    }
  }
  return { bar, toolbar, overlay, samples, bodyText: document.querySelector('.log-bar')?.textContent.trim().slice(0, 40) }
}
`

async function main() {
  const win = new BrowserWindow({ show: true, width: 1180, height: 760, webPreferences: { contextIsolation: true } })
  const file = path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/')
  await win.loadURL('file:///' + file + '?panel=file')
  const open = await win.webContents.executeJavaScript(`(${OPEN})()`)
  console.log('open: ' + JSON.stringify(open))
  const res = await win.webContents.executeJavaScript(`(${CHECK})()`)
  console.log(JSON.stringify(res, null, 1))
  const shot = await win.webContents.capturePage()
  const out = path.join(__dirname, '..', 'harness-dist', 'shots', 'log-overlay.png')
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, shot.toPNG())
  console.log('shot -> ' + out)

  // 返回文件列表后，工具栏应当原样回来
  const back = await win.webContents.executeJavaScript(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const btn = [...document.querySelectorAll('.log-bar .btn')].find((b) => b.textContent.includes('返回文件列表'))
    if (!btn) return { error: 'no back btn' }
    btn.click()
    await sleep(500)
    return {
      toolbar: !!document.querySelector('.toolbar'),
      overlay: !!document.querySelector('.log-overlay'),
      buttons: [...document.querySelectorAll('.toolbar .btn')].map((b) => b.textContent.trim().slice(0, 6)),
      rows: document.querySelectorAll('table.files tbody tr').length
    }
  })()`)
  console.log('back: ' + JSON.stringify(back))
  const shot2 = await win.webContents.capturePage()
  fs.writeFileSync(path.join(__dirname, '..', 'harness-dist', 'shots', 'after-back.png'), shot2.toPNG())
  app.exit(0)
}

app.whenReady().then(main)
