/**
 * 进程面板验收（0.6.0）
 *
 * 覆盖三件事：
 * ① 传输层能右键关闭进程，但 sshd 没有这个入口（它是当前连接本身）
 * ② Perl 后台与传输层的显示字段完全一致（九列同名同序）
 * ③ 「已关闭进程」标签：列出被关掉的东西、点一键运行、成功后该行消失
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

  // panel=file 直接挂 FilePane（= 一个已连接的会话），不需要走连接弹窗
  await sleep(600)
  out.connected = !!q('.side-tab')
  if (!out.connected) return out

  const tabOf = (name) => qa('.side-tab').find((t) => t.textContent.trim() === name)
  out.tabLabels = qa('.side-tab').map((t) => t.textContent.trim())

  /* ---------- ① 传输层 ---------- */
  tabOf('传输层').click()
  await sleep(700)

  const heads = () => qa('.perl-table thead th').map((th) => th.textContent.trim())
  out.tcpHeads = heads()

  const rowOf = (name) =>
    qa('.perl-table tbody tr').find((tr) => tr.textContent.includes(name) && !tr.classList.contains('closed-cmd-row'))

  // sshd 那一行：右键只给一句说明，没有「关闭运行」
  const sshdRow = rowOf('sshd')
  out.hasSshdRow = !!sshdRow
  sshdRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 120, clientY: 200 }))
  await sleep(200)
  out.sshdMenuText = q('.context-menu')?.textContent.trim() ?? ''
  out.sshdMenuHasKill = !!qa('.context-menu button').find((b) => b.textContent.trim() === '关闭运行')
  out.sshdKillDisabled = qa('.context-menu button').every((b) => b.disabled)
  q('body').click()
  await sleep(150)

  // dnsmasq（非 sshd）：有关闭入口
  const dnsRow = rowOf('dnsmasq')
  out.hasDnsRow = !!dnsRow
  window.__netKills = []
  dnsRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 120, clientY: 260 }))
  await sleep(200)
  const killBtn = qa('.context-menu button').find((b) => b.textContent.trim() === '关闭运行')
  out.dnsMenuHasKill = !!killBtn && !killBtn.disabled
  killBtn.click()
  await sleep(250)
  out.confirmOpen = !!q('.mask .modal-head h2')?.textContent.includes('确认关闭进程')
  out.confirmText = q('.mask')?.textContent.replace(/\\s+/g, ' ').slice(0, 200) ?? ''
  ;[...document.querySelectorAll('.mask .btn')].find((b) => b.textContent.trim() === '确认关闭').click()
  await sleep(700)
  out.netKills = (window.__netKills || []).map((x) => x.pid)
  out.okLine = q('.ok-line')?.textContent.trim() ?? ''

  /* ---------- ② Perl 面板字段一致 ---------- */
  tabOf('Perl 后台').click()
  await sleep(700)
  out.perlHeads = heads()
  out.headersMatch = JSON.stringify(out.perlHeads) === JSON.stringify(out.tcpHeads)
  // 九列都得有值，不能整列空着
  const firstRow = qa('.perl-table tbody tr')[0]
  out.perlCells = firstRow ? [...firstRow.querySelectorAll('td')].map((td) => td.textContent.trim()) : []

  /* ---------- ③ 已关闭进程 ---------- */
  window.__closed = [
    {
      id: 'r1',
      at: Date.now() - 60000,
      pid: 1201,
      sockets: [{ port: 53, proto: 'TCP', addr: '0.0.0.0' }],
      file: '/usr/sbin/dnsmasq',
      cmd: 'dnsmasq -k',
      cwd: '/',
      runCommand: "cd '/' && { nohup 'dnsmasq' '-k' > '/tmp/rfm-restart-r1.log' 2>&1 < /dev/null & echo \\"__PID__:$!\\"; }",
      relaunchable: true
    }
  ]
  tabOf('已关闭进程').click()
  await sleep(700)
  out.closedHeads = heads()
  out.closedRows = qa('.perl-table tbody tr.closed-row').length
  out.closedText = q('.perl-table tbody')?.textContent.replace(/\\s+/g, ' ').trim() ?? ''
  out.closedCmdShown = (q('.closed-cmd code')?.textContent ?? '').includes('nohup')

  window.__closedRuns = []
  const runBtn = qa('.closed-row button').find((b) => b.textContent.includes('一键运行'))
  out.hasRunBtn = !!runBtn
  runBtn.click()
  await sleep(600)
  out.closedRuns = (window.__closedRuns || []).map((x) => x.id)
  out.closedRowsAfter = qa('.perl-table tbody tr.closed-row').length
  out.closedOk = q('.ok-line')?.textContent.trim() ?? ''

  return out
})()`

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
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
  await win.loadURL(base + '?panel=file')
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
      console.log('OK   ' + name + (detail ? '  ' + JSON.stringify(detail) : ''))
    } else {
      console.log('FAIL ' + name + '  ' + JSON.stringify(detail))
    }
  }

  const NINE = ['端口', '协议', '进程', '运行文件', 'PID', '用户', '监听地址', '常驻', '已运行时长']

  check('连上服务器', out.connected === true)
  check('左侧有「已关闭进程」标签', (out.tabLabels || []).includes('已关闭进程'), out.tabLabels)

  check('传输层是九列', JSON.stringify(out.tcpHeads) === JSON.stringify(NINE), out.tcpHeads)
  check('sshd 行存在', out.hasSshdRow === true)
  check('sshd 右键没有「关闭运行」', out.sshdMenuHasKill === false, out.sshdMenuText)
  check('sshd 右键给出不可关闭的原因', /远程连接服务/.test(out.sshdMenuText || ''), out.sshdMenuText)
  check('普通进程右键有「关闭运行」', out.dnsMenuHasKill === true)
  check('点关闭弹二次确认', out.confirmOpen === true)
  check('确认框说明会记下启动命令', /已关闭运行的进程/.test(out.confirmText || ''), out.confirmText.slice(0, 80))
  check('确认后调用了关闭接口', JSON.stringify(out.netKills) === JSON.stringify([1201]), out.netKills)
  check('关闭后提示已记入列表', /已关闭运行的进程/.test(out.okLine || ''), out.okLine)

  check('Perl 面板也是同一套九列', out.headersMatch === true, out.perlHeads)
  check('Perl 行长这样：端口/协议/进程/文件/PID/用户/地址/常驻/时长 都有值',
    Array.isArray(out.perlCells) && out.perlCells.length === 9 && out.perlCells.every((c) => c && c !== '—'),
    out.perlCells)

  check('已关闭进程面板有五个字段列', JSON.stringify(out.closedHeads) ===
    JSON.stringify(['原端口', '原协议', '原监听地址', '文件', '操作']), out.closedHeads)
  check('记录正常显示', out.closedRows === 1, out.closedRows)
  check('记录里有原端口/协议/地址/文件', /53/.test(out.closedText) && /TCP/.test(out.closedText) && /dnsmasq/.test(out.closedText), out.closedText.slice(0, 120))
  check('一键运行命令原样展示', out.closedCmdShown === true)
  check('有「一键运行」按钮', out.hasRunBtn === true)
  check('点一键运行调用了重跑接口', JSON.stringify(out.closedRuns) === JSON.stringify(['r1']), out.closedRuns)
  check('重跑成功后该行消失', out.closedRowsAfter === 0, out.closedRowsAfter)

  console.log('==== ' + pass + '/' + all + ' 通过')
  app.exit(pass === all ? 0 : 1)
})
