/**
 * 终端「切到别的标签再切回来就空白」验收（0.5.4）
 *
 * 用户报的场景：在终端里敲过命令，切到左侧别的功能标签（服务器目录等），
 * 再切回「终端」，右侧整块变空 —— 什么都不显示。
 *
 * 根因是 TerminalView 用 v-if 挂在 sideTab 上：切走时那个 .term-host 容器
 * 连同里面的 xterm DOM 一起被销毁，切回来是**新**容器；而 store 里已经建好的
 * xterm 实例还挂在旧容器上（已脱离文档），mount() 只换了个 host 引用，没搬家，
 * 于是新容器是空的。
 *
 * 断言不看「有没有 .term-view」（它一直都在），要看 xterm 的 DOM
 * 是否真的在新容器里、内容还在、实例还是原来那个。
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

  // 连一台服务器
  q('.empty .btn.primary').click()
  await sleep(250)
  const ins = [...document.querySelectorAll('.form-col input')]
  setVal(ins[0], '切标签测试机')
  setVal(ins[1], '192.168.1.100')
  setVal(ins[3], 'root')
  setVal(ins[4], 'pwd')
  await sleep(60)
  ;[...document.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent.trim() === '连接').click()
  await sleep(700)
  out.connected = !!q('.tab.active')
  if (!out.connected) return out

  const tabOf = (name) => qa('.side-tab').find((t) => t.textContent.trim() === name)

  // 进终端标签，新建一个终端
  tabOf('终端').click()
  await sleep(400)
  q('.tl-add').click()
  await sleep(600)

  const host1 = q('.term-host')
  const screens1 = qa('.term-host .term-screen').length
  // 给 xterm 的根节点打个记号：切回来如果还在，说明实例被复用了（没被重建）
  const xt1 = q('.term-host .xterm')
  if (xt1) xt1.dataset.probe = 'p1'
  out.beforeScreens = screens1
  out.beforeHasXterm = !!xt1
  out.beforeText = (q('.term-host .xterm-rows')?.textContent || '').trim().slice(0, 40)

  /* ---------- 关键：切到别的标签，再切回来 ---------- */
  tabOf('服务器目录').click()
  await sleep(350)
  out.hostGoneWhileAway = !q('.term-host')

  tabOf('终端').click()
  await sleep(600)

  const host2 = q('.term-host')
  out.hostRecreated = !!host2 && host2 !== host1
  out.afterScreens = qa('.term-host .term-screen').length
  out.afterHasXterm = !!q('.term-host .xterm')
  out.afterText = (q('.term-host .xterm-rows')?.textContent || '').trim().slice(0, 40)
  out.instanceKept = q('.term-host .xterm')?.dataset.probe === 'p1'
  // 屏幕上要真的有东西：宽高不为 0 且能取到行文本
  const box = q('.term-host .term-screen')?.getBoundingClientRect()
  out.screenBox = box ? { w: Math.round(box.width), h: Math.round(box.height) } : null
  out.screenVisible = !!box && box.width > 100 && box.height > 100

  /* ---------- 切标签后再新建 / 切换终端，仍然正常 ---------- */
  q('.tl-add').click()
  await sleep(600)
  out.itemsAfterAdd = qa('.tl-item').length
  out.screensAfterAdd = qa('.term-host .term-screen').length
  qa('.tl-item')[0].click()
  await sleep(400)
  out.visibleAfterSwitch = qa('.term-host .term-screen').filter((s) => s.style.display !== 'none').length
  out.titleAfterSwitch = q('.tv-title')?.textContent.trim()

  /* ---------- 来回切两次，确认稳定（第二次不该再出问题） ---------- */
  tabOf('操作日志').click()
  await sleep(300)
  tabOf('终端').click()
  await sleep(500)
  out.screensThird = qa('.term-host .term-screen').length

  return out
})()`

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    show: true,
    webPreferences: {
      contextIsolation: false,
      nodeIntegration: true,
      // 关掉后台节流：窗口被别的窗口挡住时 Chromium 会降帧甚至不产帧，
      // xterm 的绘制是靠帧驱动的，不产帧就一直是空的 —— 会让断言偶发失败，
      // 看起来像产品 bug，实际是测试环境的问题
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

  let pass = 0
  let all = 0
  const check = (name, cond, detail) => {
    all++
    if (cond) {
      pass++
      console.log('OK   ' + name + (detail ? '  ' + detail : ''))
    } else {
      console.log('FAIL ' + name + '  ' + JSON.stringify(detail))
    }
  }

  check('连上服务器', out.connected === true)
  check('切换前终端有内容', out.beforeScreens === 1 && out.beforeHasXterm === true, {
    screens: out.beforeScreens,
    text: out.beforeText
  })
  check('切走时容器确实被销毁（v-if 行为）', out.hostGoneWhileAway === true)
  check('切回来是新容器', out.hostRecreated === true)
  check('切回来后终端实例仍在容器里', out.afterScreens === 1 && out.afterHasXterm === true, {
    screens: out.afterScreens,
    hasXterm: out.afterHasXterm
  })
  check('切回来后文字还在', /\S/.test(out.afterText || ''), { text: out.afterText })
  check('切回来后还是原来那个实例（没被重建）', out.instanceKept === true)
  check('切回来后终端占满可视区', out.screenVisible === true, out.screenBox)
  check('切标签后还能新建终端', out.itemsAfterAdd === 2 && out.screensAfterAdd === 2, {
    items: out.itemsAfterAdd,
    screens: out.screensAfterAdd
  })
  check('切标签后还能切换终端', out.visibleAfterSwitch === 1 && out.titleAfterSwitch === '终端 1', {
    visible: out.visibleAfterSwitch,
    title: out.titleAfterSwitch
  })
  check('再次来回切换仍正常', out.screensThird === 2, { screens: out.screensThird })

  console.log('==== ' + pass + '/' + all + ' 通过')
  app.exit(pass === all ? 0 : 1)
})
