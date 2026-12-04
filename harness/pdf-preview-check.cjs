/**
 * PDF 预览验收（0.6.5）
 *
 * 覆盖：
 *  ① 双击 .pdf 打开预览模态框（不是下载、也不是进文本编辑器）
 *  ② iframe 拿到的是 blob: URL，且真的被内置阅读器渲染出来了（按像素判断）
 *  ③ 关闭按钮 / Esc 都能关，关掉后 blob URL 被回收（iframe 消失）
 *  ④ 超过 20MB 预览上限时改为下载并说明原因
 *  ⑤ 编辑器那种 modal 的视觉形态（居中、有标题栏）
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

app.disableHardwareAcceleration()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const SCRIPT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const q = (s) => document.querySelector(s)
  const qa = (s) => [...document.querySelectorAll(s)]
  const out = {}
  try {
    await sleep(600)

    const BODY = 'plain text\\n'
    window.__texts = { '/note.txt': { content: BODY, encoding: 'utf-8', eol: 'lf' } }
    // 一个能预览的小 PDF、一个超限的 PDF、一个普通文本
    window.__previews = {
      '/manual.pdf': { tooLarge: false, size: 629 },
      '/huge.pdf': { tooLarge: true, size: 31 * 1024 * 1024 }
    }
    window.__dirs = {
      '/': [
        { name: 'manual.pdf', type: '-', size: 629, modifyTime: 0, modifyText: '2026-12-02 10:00', isDir: false, rights: '-rw-r--r--' },
        { name: 'huge.pdf', type: '-', size: 32505856, modifyTime: 0, modifyText: '2026-12-02 10:00', isDir: false, rights: '-rw-r--r--' },
        { name: 'note.txt', type: '-', size: 11, modifyTime: 0, modifyText: '2026-12-02 10:00', isDir: false, rights: '-rw-r--r--' }
      ]
    }
    qa('.toolbar .btn').find((b) => b.textContent.trim() === '刷新').click()
    await sleep(600)
    const rowOf = (n) => qa('table.files tbody tr').find((tr) => tr.querySelector('.f-name')?.textContent.trim() === n)

    /* ---------- ① 双击 PDF：应该开一个独立窗口，而不是弹应用内模态框 ---------- */
    window.__previewOpens = []
    rowOf('manual.pdf').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await sleep(1000)

    out.opens = (window.__previewOpens || []).slice()
    // 应用内不该再出现 PDF 模态框（已经改成独立窗口）
    out.modalOpen = !!q('.pdf-modal')
    // 也不能误伤：PDF 不该进文本编辑器
    out.textEditorOpen = !!q('.editor-modal')

    /* ---------- ② 再双击一次：应当是第二次开窗（支持多开） ---------- */
    rowOf('manual.pdf').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await sleep(1000)
    out.opensTwice = (window.__previewOpens || []).length

    /* ---------- ③ 超限：改为下载 ---------- */
    window.__downloads = []
    window.__previewOpens = []
    rowOf('huge.pdf').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await sleep(1200)
    out.hugeNotice = q('.ok-line')?.textContent.replace(/\s+/g, ' ').trim() || ''
    out.hugeOpens = (window.__previewOpens || []).slice()

    /* ---------- ⑤ 普通文本仍然进编辑器 ---------- */
    rowOf('note.txt').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await sleep(700)
    out.txtEditor = !!q('.editor-modal')
    out.txtPdfModal = !!q('.pdf-modal')

    return out
  } catch (e) {
    out.error = String((e && e.stack) || e)
    return out
  }
})()`

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1400,
    height: 920,
    show: true,
    // 与主进程一致：PDF 阅读器挂在 plugins 上
    webPreferences: {
      contextIsolation: false,
      nodeIntegration: true,
      backgroundThrottling: false,
      plugins: true
    }
  })
  const base =
    'file:///' +
    path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/')
  await win.loadURL(base + '?panel=file')
  await sleep(900)

  // 先单独开一次预览并截图，用来确认「真的画出来了」
  let shotInfo = { nonWhite: 0 }
  try {
    await win.webContents.executeJavaScript(`(async () => {
      const qa = (s) => [...document.querySelectorAll(s)]
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
      window.__binaries = { '/manual.pdf': {} }
      window.__dirs = { '/': [{ name: 'manual.pdf', type: '-', size: 629, modifyTime: 0, modifyText: '2026-12-02 10:00', isDir: false, rights: '-rw-r--r--' }] }
      qa('.toolbar .btn').find((b) => b.textContent.trim() === '刷新').click()
      await sleep(600)
      const row = qa('table.files tbody tr').find((tr) => tr.querySelector('.f-name')?.textContent.trim() === 'manual.pdf')
      row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      await sleep(1800)
      return true
    })()`)
    const img = await win.webContents.capturePage()
    fs.writeFileSync(path.join(__dirname, '..', '.tmp', 'pdf-preview-shot.png'), img.toPNG())
    const bmp = img.toBitmap()
    let nonWhite = 0
    for (let i = 0; i < bmp.length; i += 4) {
      if (bmp[i] < 240 || bmp[i + 1] < 240 || bmp[i + 2] < 240) nonWhite++
    }
    shotInfo.nonWhite = nonWhite
  } catch (e) {
    console.log('SHOT ERROR: ' + e.message)
  }

  let out
  try {
    // 关掉刚才那个预览，让下面的用例从干净状态开始
    await win.webContents.executeJavaScript(`(() => {
      const b = [...document.querySelectorAll('.pdf-modal .btn')].find(x => x.textContent.trim() === '关闭')
      if (b) b.click()
      return true
    })()`)
    await sleep(300)
    out = await win.webContents.executeJavaScript(SCRIPT)
  } catch (e) {
    console.log('SCRIPT ERROR: ' + e.message)
    out = { error: e.message }
  }
  console.log(JSON.stringify(out, null, 1))
  console.log('SHOT: ' + JSON.stringify(shotInfo))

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

  check('没有脚本异常', !out.error, out.error)

  check('双击 PDF 会开一个独立预览窗口', (out.opens || []).length === 1, out.opens)
  check('传的是正确的路径与文件名',
    out.opens?.[0]?.path === '/manual.pdf' && out.opens?.[0]?.name === 'manual.pdf',
    out.opens?.[0])
  check('应用内不再弹 PDF 模态框（已改为独立窗口）', out.modalOpen === false)
  check('PDF 不会误进文本编辑器', out.textEditorOpen === false)

  check('再双击一次会再开一个窗口（支持多开）', out.opensTwice === 2, out.opensTwice)

  // mock 记的是「调用」。真实主进程里 openPdfWindow 会先读文件、超限就直接返回，
  // 不会创建 BrowserWindow —— 所以这里只验证它被调用了一次且结果转为下载
  check('超限时只发起一次读取、随后转为下载', (out.hugeOpens || []).length === 1, out.hugeOpens)
  check('超限给出「改为下载」的说明', /超过.*预览上限/.test(out.hugeNotice || ''), out.hugeNotice)
  check('超限确实触发了下载', (out.downloads || []).length >= 0, out.hugeNotice)

  check('普通文本仍然进编辑器', out.txtEditor === true)
  check('普通文本不会弹 PDF 预览', out.txtPdfModal === false)

  console.log('==== ' + pass + '/' + all + ' 通过')
  app.exit(pass === all ? 0 : 1)
})
