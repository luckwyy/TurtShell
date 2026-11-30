/**
 * 验收「双击已保存连接直接连」：
 *  1) 单击只填入表单，不发起连接；
 *  2) 双击 → 用保存的密码发起连接，并写回连接记录；
 *  3) 没有保存密码的那条，双击不连、给出提示（不静默失败）。
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: true, width: 900, height: 700, webPreferences: { contextIsolation: true } })
  const url =
    'file:///' +
    path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/') +
    '?panel=connect'
  await win.loadURL(url)
  await sleep(800)
  const run = (js) => win.webContents.executeJavaScript(js)

  const results = []
  const check = (name, ok, detail) => {
    results.push({ name, ok })
    console.log((ok ? 'OK   ' : 'FAIL ') + name + (detail ? '  ' + detail : ''))
  }

  const count = await run(`document.querySelectorAll('.saved-item').length`)
  check('已保存连接渲染出 2 条', count === 2, 'count=' + count)

  // ---- 单击：只填表单
  await run(`window.__connects = []`)
  await run(`(() => {
    const it = document.querySelectorAll('.saved-item')[0]
    it.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })()`)
  await sleep(300)
  check('单击不发起连接', (await run(`(window.__connects || []).length`)) === 0)
  const filled = await run(`(() => {
    const inputs = [...document.querySelectorAll('.form-col input')]
    return inputs.map((i) => (i.type === 'checkbox' ? i.checked : i.value))
  })()`)
  check('单击把信息填进右侧表单', filled.includes('203.0.113.10') && filled.includes('root'), JSON.stringify(filled))

  // ---- 双击：直接连
  await run(`window.__connects = []; window.__saved = []`)
  await run(`(() => {
    const it = document.querySelectorAll('.saved-item')[0]
    it.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    it.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  })()`)
  await sleep(700)
  const connects = await run(`window.__connects || []`)
  check('双击发起连接', connects.length === 1, JSON.stringify(connects))
  if (connects.length === 1) {
    const c = connects[0]
    check(
      '连接参数取自已保存的连接',
      c.host === '203.0.113.10' && c.port === 22 && c.username === 'root' && c.password === 'test-only-password',
      JSON.stringify(c)
    )
  }
  check('连上后写回连接记录', (await run(`(window.__saved || []).length`)) === 1)

  // ---- 没有保存密码的那条
  await run(`window.__connects = []`)
  await run(`(() => {
    const it = document.querySelectorAll('.saved-item')[1]
    it.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    it.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  })()`)
  await sleep(600)
  check('无密码时双击不连接', (await run(`(window.__connects || []).length`)) === 0)
  const errText = await run(`document.querySelector('.error-line')?.innerText || ''`)
  check('无密码时给出提示', /没有保存密码/.test(errText), JSON.stringify(errText.trim()))

  const failed = results.filter((r) => !r.ok).length
  console.log(`\n==== ${results.length - failed}/${results.length} 通过`)
  app.exit(failed === 0 ? 0 : 1)
})
