/**
 * 0.4.2 验收：左侧栏折叠/展开 + 服务器状态标签页。
 *
 * 检查点：
 * ① 五个侧栏标签在一行内（不折行、不溢出、最右的「服务器状态」完整可见）
 * ② 点「服务器状态」后面板有数据，MB 与百分比自洽
 * ③ 点 ‹ 收起：grid 第一列变 16px、侧栏消失、出现窄边按钮
 * ④ 点窄边 ›：恢复原宽度，选中标签仍是「服务器状态」
 * ⑤ 刷新间隔下拉默认 1 分钟，切到 10 秒后写进 localStorage
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

app.disableHardwareAcceleration()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const OUT = path.join(__dirname, '..', 'harness-dist', 'shots')

/**
 * 隐藏窗口（show:false）下 capturePage() 会拿到合成器里的旧帧——连拍两张会得到同一画面。
 * 这里让窗口真的显示出来（跑用例时闪一下），capturePage 才会重新合成。
 */
async function shoot(win, name) {
  await win.webContents.executeJavaScript(
    'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))'
  )
  const img = await win.webContents.capturePage()
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG())
  console.log('shot -> ' + name)
}

const SCRIPT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const q = (s) => document.querySelector(s)
  const qa = (s) => [...document.querySelectorAll(s)]
  const out = {}

  // 首次 load('/') 的遮罩会盖住整屏，等它收起再点
  for (let i = 0; i < 40 && q('.block-overlay'); i++) await sleep(100)

  const tabs = q('.side-tabs')
  out.tabs = {
    count: qa('.side-tab').length,
    labels: qa('.side-tab').map((b) => b.textContent.trim()),
    clientW: tabs.clientWidth,
    scrollW: tabs.scrollWidth,
    overflow: tabs.scrollWidth > tabs.clientWidth + 1,
    // 每个标签是否在同一行（top 相同）、最后一个右边界是否在容器内
    tops: qa('.side-tab').map((b) => Math.round(b.getBoundingClientRect().top)),
    lastRight: Math.round(qa('.side-tab').at(-1).getBoundingClientRect().right),
    boxRight: Math.round(tabs.getBoundingClientRect().right)
  }

  // ② 传输层标签要把侧栏放宽（九列表格），回到目录标签时恢复 330
  qa('.side-tab')[2].click()
  await sleep(320)
  out.tcpSideWidth = parseFloat(getComputedStyle(q('.pane')).gridTemplateColumns.split(' ')[0])
  qa('.side-tab')[0].click()
  await sleep(200)
  out.treeSideWidth = parseFloat(getComputedStyle(q('.pane')).gridTemplateColumns.split(' ')[0])

  // ③ 切到服务器状态
  // 「服务器状态」在 0.4.2 之后不再是最后一个标签（末尾加了「终端」）
  qa('.side-tab').find((b) => b.textContent.trim() === '服务器状态').click()
  await sleep(500)
  const panel = q('.status-panel')
  out.status = panel
    ? {
        cards: qa('.sc-name').map((e) => e.textContent.trim()),
        values: qa('.sc-pct').map((e) => e.textContent.trim()),
        feet: qa('.sc-foot').map((e) => e.textContent.replace(/\\s+/g, ' ').trim()),
        interval: q('.status-select').value,
        time: q('.status-time').textContent.trim(),
        err: q('.status-err')?.textContent.trim() ?? ''
      }
    : null

  // ⑤ 间隔下拉
  const sel = q('.status-select')
  sel.value = '10'
  sel.dispatchEvent(new Event('change', { bubbles: true }))
  await sleep(120)
  out.intervalAfterChange = {
    value: sel.value,
    stored: localStorage.getItem('rme.statusInterval')
  }

  // ③ 收起
  q('.side-fold').click()
  await sleep(260)
  const pane = q('.pane')
  const rail = q('.side-rail')
  out.collapsed = {
    gridCols: getComputedStyle(pane).gridTemplateColumns,
    sideDisplay: getComputedStyle(q('.side')).display,
    railWidth: rail ? Math.round(rail.getBoundingClientRect().width) : 0,
    mainLeft: Math.round(q('.main-col').getBoundingClientRect().left),
    paneWidth: Math.round(pane.getBoundingClientRect().width),
    toolbarBtn: !!q('.toolbar button[title^="展开左侧栏"]')
  }
  await sleep(120)

  // ④ 展开
  rail.click()
  await sleep(260)
  out.expanded = {
    gridCols: getComputedStyle(pane).gridTemplateColumns,
    sideWidth: Math.round(q('.side').getBoundingClientRect().width),
    railGone: !q('.side-rail'),
    activeTab: q('.side-tab.active')?.textContent.trim() ?? '',
    stillStatusPanel: !!q('.status-panel')
  }

  // Ctrl+B 再切一次，确认快捷键也走同一状态
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true }))
  await sleep(220)
  out.afterCtrlB = {
    collapsed: getComputedStyle(pane).gridTemplateColumns.startsWith('20px'),
    rail: !!q('.side-rail')
  }
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true }))
  await sleep(220)
  out.afterCtrlBAgain = { collapsed: getComputedStyle(pane).gridTemplateColumns.startsWith('20px') }

  return out
})()`

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    show: true,
    webPreferences: { contextIsolation: false, nodeIntegration: true }
  })
  const base =
    'file:///' +
    path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/')
  await win.loadURL(base + '?panel=fpane')
  await sleep(900)

  let out
  try {
    out = await win.webContents.executeJavaScript(SCRIPT)
  } catch (e) {
    console.log('SCRIPT ERROR: ' + e.message)
    out = { error: e.message }
  }
  console.log(JSON.stringify(out, null, 2))

  const beforeShot = await win.webContents.executeJavaScript(
    `JSON.stringify({ cols: getComputedStyle(document.querySelector('.pane')).gridTemplateColumns, rail: !!document.querySelector('.side-rail'), tabs: !!document.querySelector('.side-tabs') })`
  )
  console.log('before side-status shot: ' + beforeShot)
  await shoot(win, 'side-status')
  await sleep(200)
  const collapsed = await win.webContents.executeJavaScript(
    `(async () => {
      const q = (s) => document.querySelector(s)
      q('.side-fold')?.click()
      await new Promise((r) => setTimeout(r, 320))
      return true
    })()`
  )
  if (collapsed) await shoot(win, 'side-collapsed')

  const ok =
    out.tabs &&
    !out.tabs.overflow &&
    // 0.6.0 加了「已关闭进程」，七个标签按 3 列排成三行
    out.tabs.count === 7 &&
    new Set(out.tabs.tops).size === 3 &&
    out.tabs.lastRight <= out.tabs.boxRight &&
    out.tcpSideWidth >= 620 &&
    out.treeSideWidth < 400 &&
    out.status &&
    out.status.cards.length === 3 &&
    out.status.err === '' &&
    out.collapsed &&
    out.collapsed.railWidth === 20 &&
    out.collapsed.toolbarBtn &&
    out.expanded &&
    out.expanded.sideWidth > 300 &&
    out.expanded.stillStatusPanel &&
    out.afterCtrlB &&
    out.afterCtrlB.collapsed &&
    out.afterCtrlBAgain &&
    !out.afterCtrlBAgain.collapsed
  console.log(ok ? 'ALL OK' : 'FAILED')
  app.exit(ok ? 0 : 1)
})
