/**
 * 验收「连接 30 秒倒计时 + 没连上就撤销」：
 *  1) 点「连接」后出现倒计时，秒数在走；
 *  2) 倒计时归零 → 撤销：不建标签页、不保存连接记录，界面给出提示；
 *  3) 手动点「立即取消」→ 同样撤销；
 *  4) 在倒计时结束前连上 → 正常建会话，倒计时消失。
 *
 * 为了不用真等 30 秒，用 window.__timeoutSec 把倒计时缩到 3 秒。
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: true, width: 900, height: 700, webPreferences: {
      contextIsolation: true,
      // 关掉后台节流：倒计时用 setInterval，窗口被挡住时 Chromium 会节流定时器，
      // 秒数走得比真实时间慢，断言会偶发失败
      backgroundThrottling: false
    } })
  const url =
    'file:///' +
    path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/') +
    // timeout=3：把倒计时缩到 3 秒，验收脚本不用真等 30 秒
    '?panel=connect&timeout=3'
  await win.loadURL(url)
  await sleep(800)
  const run = (js) => win.webContents.executeJavaScript(js)

  const results = []
  const check = (name, ok, detail) => {
    results.push({ name, ok })
    console.log((ok ? 'OK   ' : 'FAIL ') + name + (detail ? '  ' + detail : ''))
  }

  /** 填表单并点「连接」 */
  const fillAndSubmit = `
    (() => {
      const inputs = [...document.querySelectorAll('.form-col input')]
      const set = (i, v) => {
        const el = inputs[i]
        if (!el) return
        el.value = v
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }
      // 0 备注 1 IP 2 端口 3 用户名 4 密码 5 记住密码
      set(1, '203.0.113.99')
      set(3, 'root')
      set(4, 'pw')
      const btn = [...document.querySelectorAll('.modal-foot .btn.primary')][0]
      btn.click()
    })()
  `

  /* ---------- 场景一：倒计时出现并递减 ---------- */
  // __connectHang 让 connect 一直挂着不返回，倒计时才有得看
  await run(`window.__connectHang = true; window.__connects = []; window.__cancels = []; window.__saved = []`)
  await run(fillAndSubmit)
  await sleep(500)

  const cdVisible = await run(`!!document.querySelector('.cd-block')`)
  check('点连接后出现倒计时区块', cdVisible === true)

  const sec1 = await run(`document.querySelector('.cd-sec')?.innerText || ''`)
  const n1 = Number(String(sec1).match(/(\d+)/)?.[1] ?? '-1')
  check('倒计时显示剩余秒数', n1 > 0 && n1 <= 3, JSON.stringify(sec1.trim()))

  await sleep(1100)
  const sec2 = await run(`document.querySelector('.cd-sec')?.innerText || ''`)
  const n2 = Number(String(sec2).match(/(\d+)/)?.[1] ?? '-1')
  check('倒计时在往下走', n2 < n1, `${n1} -> ${n2}`)

  /* ---------- 场景二：归零后撤销 ---------- */
  await sleep(2600)
  const errText = await run(`document.querySelector('.error-line')?.innerText || ''`)
  check('归零后给出撤销提示', /撤销/.test(errText), JSON.stringify(errText.trim()))

  const cancels = await run(`window.__cancels || []`)
  check('向主进程发了撤销指令', cancels.length === 1, JSON.stringify(cancels))
  check('撤销原因写明是超时', cancels.length === 1 && /超时/.test(String(cancels[0].reason || '')), JSON.stringify(cancels))

  const saved = await run(`(window.__saved || []).length`)
  check('撤销后不保存连接记录', saved === 0, 'saved=' + saved)

  const cdGone = await run(`!document.querySelector('.cd-block')`)
  check('撤销后倒计时消失', cdGone === true)

  const stillForm = await run(`document.querySelector('.form-col input')?.value !== undefined`)
  check('撤销后界面保留表单可重试', stillForm === true)

  /* ---------- 场景三：手动点「立即取消」 ---------- */
  await run(`window.__connects = []; window.__cancels = []; window.__saved = []`)
  await run(fillAndSubmit)
  await sleep(600)
  await run(`document.querySelector('.cd-cancel')?.click()`)
  await sleep(600)
  const cancels2 = await run(`window.__cancels || []`)
  check('点立即取消会发撤销指令', cancels2.length === 1, JSON.stringify(cancels2))
  check('手动取消的原因与超时区分开', cancels2.length === 1 && /取消/.test(String(cancels2[0].reason || '')) && !/超时/.test(String(cancels2[0].reason || '')), JSON.stringify(cancels2))
  const saved2 = await run(`(window.__saved || []).length`)
  check('手动取消后不保存连接记录', saved2 === 0, 'saved=' + saved2)

  /* ---------- 场景四：倒计时结束前连上 ---------- */
  await run(`window.__connectHang = false; window.__connects = []; window.__cancels = []; window.__saved = []`)
  await run(fillAndSubmit)
  await sleep(900)
  const saved3 = await run(`(window.__saved || []).length`)
  check('连上后照常保存连接记录', saved3 === 1, 'saved=' + saved3)
  const cancels3 = await run(`(window.__cancels || []).length`)
  check('连上后不撤销', cancels3 === 0, 'cancels=' + cancels3)
  const cdGone2 = await run(`!document.querySelector('.cd-block')`)
  check('连上后倒计时消失', cdGone2 === true)

  const failed = results.filter((r) => !r.ok).length
  console.log(`\n==== ${results.length - failed}/${results.length} 通过`)
  app.exit(failed === 0 ? 0 : 1)
})
