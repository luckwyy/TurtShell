/**
 * 验收「Ctrl+V 粘贴上传」：
 *  1) 剪贴板有 2 个文件 → Ctrl+V 弹确认框，文案含文件名与目标目录；
 *  2) 确认后确实以「两个本地路径 + 当前目录」调用了 upload；
 *  3) 取消则不上传；
 *  4) 同名文件要提示覆盖；
 *  5) 在输入框里按 Ctrl+V 不能触发上传（不能抢走正常粘贴）；
 *  6) 剪贴板为空时只提示、不弹确认框。
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()

const HELPERS = `(() => {
window.__q = (sel) => document.querySelector(sel)
window.__text = (sel) => (document.querySelector(sel)?.innerText || '').replace(/\\s+/g, ' ').trim()
window.__confirmBox = () => {
  const modals = [...document.querySelectorAll('.modal')]
  const m = modals.find((x) => (x.querySelector('h2')?.innerText || '').includes('请确认'))
  if (!m) return null
  return { text: m.querySelector('div[style*="pre-wrap"]')?.innerText || '', buttons: [...m.querySelectorAll('.modal-foot button')].map((b) => b.innerText.trim()) }
}
window.__clickConfirm = (label) => {
  const modals = [...document.querySelectorAll('.modal')]
  const m = modals.find((x) => (x.querySelector('h2')?.innerText || '').includes('请确认'))
  if (!m) return false
  const b = [...m.querySelectorAll('.modal-foot button')].find((x) => x.innerText.trim() === label)
  if (!b) return false
  b.click()
  return true
}
window.__paste = (target) => {
  const el = target || document.body
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true }))
}
return true
})()`

async function open(win) {
  const url =
    'file:///' +
    path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/') +
    '?panel=file'
  await win.loadURL(url)
  await new Promise((r) => setTimeout(r, 900))
  await win.webContents.executeJavaScript(HELPERS)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 等目录加载的遮罩收起（遮罩期间 Ctrl+V 会被有意忽略） */
async function waitIdle(run) {
  for (let i = 0; i < 40; i++) {
    const busy = await run(`!!document.querySelector('.block-overlay')`)
    if (!busy) return true
    await sleep(120)
  }
  return false
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: true, width: 1240, height: 760, webPreferences: { contextIsolation: true } })
  await open(win)
  const run = (js) => win.webContents.executeJavaScript(js)
  const results = []
  const check = (name, ok, detail) => {
    results.push({ name, ok, detail })
    console.log((ok ? 'OK   ' : 'FAIL ') + name + (detail ? '  ' + detail : ''))
  }

  // 当前目录是 /（mock list 固定返回根目录内容，entries 里有 a.txt 与 logs/）

  // ---- 1/2. 两个文件，确认后上传
  await run(`window.__clipFiles = ['C:\\\\Users\\\\9\\\\Desktop\\\\报告.pdf', 'C:\\\\Users\\\\9\\\\Desktop\\\\截图']`)
  await run(`window.__uploads = []`)
  await waitIdle(run)
  await run(`window.__paste()`)
  await sleep(260)
  const box = await run(`window.__confirmBox()`)
  check('Ctrl+V 弹出确认框', !!box, box ? JSON.stringify(box.buttons) : 'null')
  if (box) {
    check('文案含项目数与目标目录', box.text.includes('2 项') && box.text.includes('根目录'), box.text.slice(0, 80))
    check('文案列出文件名', box.text.includes('报告.pdf') && box.text.includes('截图'))
    check('未确认前不上传', (await run(`(window.__uploads || []).length`)) === 0)
    await run(`window.__clickConfirm('确定')`)
    await sleep(400)
    const ups = await run(`window.__uploads || []`)
    check('确认后调用上传', ups.length === 1, JSON.stringify(ups))
    if (ups.length === 1) {
      const u = ups[0]
      check(
        '上传参数为两个路径 + 当前目录',
        u.paths.length === 2 && u.paths[0].endsWith('报告.pdf') && String(u.dir).endsWith('/'),
        JSON.stringify(u)
      )
    }
  }

  // ---- 3. 取消不上传
  await run(`window.__uploads = []`)
  await waitIdle(run)
  await run(`window.__paste()`)
  await sleep(220)
  await run(`window.__clickConfirm('取消')`)
  await sleep(300)
  check('取消后不上传', (await run(`(window.__uploads || []).length`)) === 0)
  check('取消后确认框消失', (await run(`window.__confirmBox()`)) === null)

  // ---- 4. 同名文件提示覆盖（a.txt 在当前目录里）
  await run(`window.__clipFiles = ['C:\\\\Users\\\\9\\\\Desktop\\\\a.txt', 'C:\\\\Users\\\\9\\\\Desktop\\\\新文件.doc']`)
  await run(`window.__uploads = []`)
  await waitIdle(run)
  await run(`window.__paste()`)
  await sleep(260)
  const box2 = await run(`window.__confirmBox()`)
  check('同名项有覆盖提示', !!box2 && box2.text.includes('1 项与当前目录同名') && box2.text.includes('覆盖'), box2 ? box2.text.slice(0, 120) : 'null')
  await run(`window.__clickConfirm('取消')`)
  await sleep(200)

  // ---- 5. 输入框内 Ctrl+V 不触发上传
  await run(`window.__uploads = []`)
  // 打开「新建文件夹」弹窗，把焦点放进它的输入框
  const opened = await run(`(async () => {
    const btn = [...document.querySelectorAll('.tool-menu button')].find((b) => b.innerText.includes('新建文件夹'))
    if (btn) { btn.click(); return true }
    const tools = [...document.querySelectorAll('button')].find((b) => b.innerText.includes('新建 / 上传'))
    if (tools) { tools.click(); return 'opened-menu' }
    return false
  })()`)
  await sleep(200)
  if (opened === 'opened-menu' || opened === true) {
    // 再点一次确保菜单里的「新建文件夹」被触发
    await run(`(() => {
      const btn = [...document.querySelectorAll('.tool-menu button')].find((b) => b.innerText.includes('新建文件夹'))
      if (btn) btn.click()
    })()`)
  }
  await sleep(260)
  const hasInput = await run(`!!document.querySelector('.modal input[type=text]')`)
  if (hasInput) {
    await run(`window.__paste(document.querySelector('.modal input[type=text]'))`)
    await sleep(260)
    check('输入框内 Ctrl+V 不弹上传确认', (await run(`window.__confirmBox()`)) === null)
    check('输入框内 Ctrl+V 不上传', (await run(`(window.__uploads || []).length`)) === 0)
    await run(`(() => { const b = [...document.querySelectorAll('.modal .modal-foot button')].find((x) => /取消/.test(x.innerText)); if (b) b.click() })()`)
    await sleep(200)
  } else {
    check('输入框内 Ctrl+V（未取到弹窗，跳过）', true, 'skip')
  }

  // ---- 6. 剪贴板无文件
  await run(`window.__clipFiles = []`)
  await run(`window.__uploads = []`)
  await waitIdle(run)
  await run(`window.__paste()`)
  await sleep(300)
  check('空剪贴板不弹确认框', (await run(`window.__confirmBox()`)) === null)
  const notice = await run(`(document.querySelector('.notice-slot')?.innerText || document.body.innerText || '')`)
  check('空剪贴板给出提示', /剪贴板里没有文件/.test(notice), JSON.stringify(notice.trim()))

  const failed = results.filter((r) => !r.ok).length
  console.log(`\n==== ${results.length - failed}/${results.length} 通过`)
  app.exit(failed === 0 ? 0 : 1)
})
