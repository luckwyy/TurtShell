/**
 * 传输任务「取消」验收（0.6.2）
 *
 * 需求：上传/下载列表每条记录都要能取消。
 *
 * 覆盖：
 *  ① 进行中、排队中的行都有「取消」，已结束的行是「移除」
 *  ② 点取消真的调到了主进程（transfer:cancel），不是只改界面
 *  ③ 主进程推回 cancelled 之后，行显示「已取消」且按钮变成「移除」
 *  ④ 「移除」只摘掉列表项
 *  ⑤ 上传任务同样有取消入口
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
  try {
    // 等首屏挂载完（空状态按钮由 App 渲染，太早点会拿到 null）
    await sleep(700)
    // 连一台服务器（TransferPanel 只在有会话时渲染）
    const emptyBtn = q('.empty .btn.primary')
    out.emptyFound = !!emptyBtn
    if (!emptyBtn) return out
    emptyBtn.click()
    await sleep(250)
    const ins = [...document.querySelectorAll('.form-col input')]
    setVal(ins[0], '传输测试机')
    setVal(ins[1], '192.168.1.100')
    setVal(ins[3], 'root')
    setVal(ins[4], 'pwd')
    await sleep(60)
    ;[...document.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent.trim() === '连接').click()
    await sleep(900)
    out.connected = !!q('.tab.active')
    if (!out.connected) return out

    const t = (o) => ({
      sid: 's1',
      total: 1000,
      transferred: 0,
      startedAt: Date.now(),
      localPath: '/tmp/x',
      ...o
    })

    // 下载：一条进行中、一条排队、一条已完成
    window.api.__emitTransfer(t({ id: 'd1', name: 'big.iso', direction: 'down', status: 'running', transferred: 400 }))
    window.api.__emitTransfer(t({ id: 'd2', name: 'queued.zip', direction: 'down', status: 'queued' }))
    window.api.__emitTransfer(t({ id: 'd3', name: 'done.txt', direction: 'down', status: 'done', transferred: 1000 }))
    // 上传：一条进行中
    window.api.__emitTransfer(t({ id: 'u1', name: 'upload.tar', direction: 'up', status: 'running', transferred: 100 }))
    await sleep(400)

    const rows = () => qa('.transfer-item')
    out.rowCount = rows().length
    out.rows = rows().map((r) => ({
      name: r.querySelector('.transfer-name')?.textContent.trim(),
      dir: r.querySelector('span')?.textContent.trim(),
      status: r.querySelector('.transfer-pct')?.textContent.trim(),
      btn: r.querySelector('.transfer-act')?.textContent.trim()
    }))

    out.runningHasCancel = out.rows.every((r) =>
      r.status === '完成' ? r.btn === '移除' : r.btn === '取消'
    )

    /* ---------- 取消进行中的下载 ---------- */
    window.__cancels = []
    const rowOf = (name) => rows().find((r) => r.querySelector('.transfer-name')?.textContent.trim() === name)
    rowOf('big.iso').querySelector('.transfer-act').click()
    await sleep(300)
    out.cancelsAfterRunning = (window.__cancels || []).map((x) => x.taskId)

    // 主进程确认取消后推回 cancelled
    window.api.__emitTransfer(t({ id: 'd1', name: 'big.iso', direction: 'down', status: 'cancelled', transferred: 400 }))
    await sleep(300)
    const cancelledRow = rowOf('big.iso')
    out.cancelledStatus = cancelledRow?.querySelector('.transfer-pct')?.textContent.trim()
    out.cancelledBtn = cancelledRow?.querySelector('.transfer-act')?.textContent.trim()
    out.cancelledBar = !!cancelledRow?.querySelector('.transfer-bar > i.cancelled')

    /* ---------- 取消排队中的 ---------- */
    rowOf('queued.zip').querySelector('.transfer-act').click()
    await sleep(300)
    out.cancelsAfterQueued = (window.__cancels || []).map((x) => x.taskId)
    window.api.__emitTransfer(t({ id: 'd2', name: 'queued.zip', direction: 'down', status: 'cancelled' }))
    await sleep(300)
    out.queuedStatus = rowOf('queued.zip')?.querySelector('.transfer-pct')?.textContent.trim()

    /* ---------- 上传任务也有取消 ---------- */
    const upRow = rowOf('upload.tar')
    out.uploadBtn = upRow?.querySelector('.transfer-act')?.textContent.trim()
    upRow.querySelector('.transfer-act').click()
    await sleep(300)
    out.cancelsAfterUpload = (window.__cancels || []).map((x) => x.taskId)

    /* ---------- 已完成的行点「移除」 ---------- */
    out.beforeRemove = rows().length
    rowOf('done.txt').querySelector('.transfer-act').click()
    await sleep(300)
    out.afterRemove = rows().length
    out.removedGone = !rowOf('done.txt')

    return out
  } catch (e) {
    out.error = String((e && e.stack) || e)
    return out
  }
})()`

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    show: true,
    webPreferences: {
      contextIsolation: false,
      nodeIntegration: true,
      backgroundThrottling: false
    }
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

  let pass = 0
  let all = 0
  const check = (name, cond, detail) => {
    all++
    if (cond) {
      pass++
      console.log('OK   ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''))
    } else {
      console.log('FAIL ' + name + '  ' + JSON.stringify(detail))
    }
  }

  check('连上服务器', out.connected === true)
  check('四条任务都渲染出来了', out.rowCount === 4, out.rowCount)
  check('进行中/排队中的行是「取消」，已完成是「移除」', out.runningHasCancel === true, out.rows)
  check('点取消调到了主进程（进行中）', JSON.stringify(out.cancelsAfterRunning) === JSON.stringify(['d1']), out.cancelsAfterRunning)
  check('取消后文案变成「已取消」', out.cancelledStatus === '已取消', out.cancelledStatus)
  check('取消后按钮变成「移除」', out.cancelledBtn === '移除', out.cancelledBtn)
  check('取消后进度条用中性灰（不当成失败）', out.cancelledBar === true)
  check('排队中的也能取消', JSON.stringify(out.cancelsAfterQueued) === JSON.stringify(['d1', 'd2']), out.cancelsAfterQueued)
  check('排队中的取消后显示已取消', out.queuedStatus === '已取消', out.queuedStatus)
  check('上传任务同样有取消按钮', out.uploadBtn === '取消', out.uploadBtn)
  check('上传任务点了也会调到主进程', JSON.stringify(out.cancelsAfterUpload) === JSON.stringify(['d1', 'd2', 'u1']), out.cancelsAfterUpload)
  check('「移除」把行摘掉', out.afterRemove === out.beforeRemove - 1 && out.removedGone === true, {
    before: out.beforeRemove,
    after: out.afterRemove
  })

  console.log('==== ' + pass + '/' + all + ' 通过')
  app.exit(pass === all ? 0 : 1)
})
