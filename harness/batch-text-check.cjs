/**
 * 批量操作与文本编辑验收（0.6.0）
 *
 * ① 工具栏上的「删除 / 移动至 / 复制至」要跟勾选联动：勾了几个就显示 (N)，
 *    点下去真的批量处理这几个，而不是只处理光标所在那一行。
 * ② 任意文本文件（不止 .txt）都能双击打开编辑；二进制改为下载。
 * ③ 保存时把打开时探测到的编码与换行原样带回去（UTF-8 就是 UTF-8）。
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const SCRIPT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const q = (s) => document.querySelector(s)
  const qa = (s) => [...document.querySelectorAll(s)]
  const out = {}
  await sleep(600)

  /** 按名字找到「名称」单元格那行的复选框 */
  const rowOf = (name) =>
    qa('table.files tbody tr').find((tr) => tr.querySelector('.f-name')?.textContent.trim() === name)
  const boxOf = (name) => rowOf(name)?.querySelector('.cb')
  const btnByText = (t) => qa('.toolbar .btn').find((b) => b.textContent.includes(t))

  /* ---------- ① 勾选联动 ---------- */
  boxOf('a.txt').click()
  boxOf('b.txt').click()
  boxOf('c.sh').click()
  await sleep(200)
  out.checkedCount = qa('table.files tbody tr .cb.on').length

  const del = btnByText('删除')
  const mv = btnByText('移动至')
  const cp = btnByText('复制至')
  out.hasButtons = !!del && !!mv && !!cp
  out.delDisabled = del?.disabled
  out.delLabel = del?.textContent.replace(/\\s+/g, ' ').trim()
  out.mvLabel = mv?.textContent.replace(/\\s+/g, ' ').trim()
  out.cpLabel = cp?.textContent.replace(/\\s+/g, ' ').trim()

  /* ---------- ② 批量删除 ---------- */
  window.__removes = []
  del.click()
  await sleep(300)
  out.confirmText = q('.mask')?.textContent.replace(/\\s+/g, ' ').slice(0, 160) ?? ''
  ;[...document.querySelectorAll('.mask .btn')].find((b) => b.textContent.trim() === '确定').click()
  await sleep(600)
  out.removes = (window.__removes || []).map((x) => x.path)
  out.noticeAfterDel = q('.ok-line')?.textContent.trim() ?? ''

  /* ---------- ③ 批量移动 ---------- */
  boxOf('a.txt').click()
  boxOf('b.txt').click()
  await sleep(200)
  window.__moves = []
  btnByText('移动至').click()
  await sleep(500)
  out.pickerOpen = !!q('.picker-modal')
  out.pickerTitle = q('.picker-modal h2')?.textContent.trim() ?? ''
  // 目标就选当前目录（不是「它当前所在的目录」才会被判无效），这里选根目录下的 logs
  const targetRow = qa('.picker-body .picker-row').find((r) => r.textContent.includes('logs'))
  targetRow.click()
  await sleep(150)
  out.pickerTarget = q('.picker-target code')?.textContent.trim() ?? ''
  ;[...document.querySelectorAll('.picker-modal .btn')].find((b) => b.textContent.includes('移动到此')).click()
  await sleep(600)
  out.moves = (window.__moves || []).map((x) => x.from)

  /* ---------- ④ 批量复制 ---------- */
  boxOf('a.txt').click()
  boxOf('b.txt').click()
  await sleep(200)
  window.__copies = []
  btnByText('复制至').click()
  await sleep(500)
  const t2 = qa('.picker-body .picker-row').find((r) => r.textContent.includes('archive'))
  t2.click()
  await sleep(150)
  ;[...document.querySelectorAll('.picker-modal .btn')].find((b) => b.textContent.includes('复制到此')).click()
  await sleep(600)
  out.copies = (window.__copies || []).map((x) => x.from)

  /* ---------- ⑤ 文本编辑：.conf 也能打开 ---------- */
  window.__texts = {
    '/app.conf': { content: 'listen 80\\nserver_name a;\\n', encoding: 'utf-8', eol: 'lf' },
    '/app.ini': { content: 'key=值\\r\\n', encoding: 'utf-8', eol: 'crlf', },
    '/firmware.bin': { content: '', binary: true }
  }
  window.__openTexts = []
  window.__writes = []

  // 用双击打开 .conf（mock 目录里没有 .conf，先把它塞进当前目录）
  window.__dirs = {
    '/': [
      { name: 'app.conf', type: '-', size: 22, modifyTime: 0, modifyText: '2026-12-01 10:00', isDir: false, rights: '-rw-r--r--' },
      { name: 'app.ini', type: '-', size: 10, modifyTime: 0, modifyText: '2026-12-01 10:00', isDir: false, rights: '-rw-r--r--' },
      { name: 'firmware.bin', type: '-', size: 64, modifyTime: 0, modifyText: '2026-12-01 10:00', isDir: false, rights: '-rw-r--r--' }
    ]
  }
  // 触发一次刷新，让列表拿到上面这几个文件
  qa('.toolbar .btn').find((b) => b.textContent.trim() === '刷新').click()
  await sleep(700)
  out.reloadNames = qa('table.files tbody tr .f-name').map((e) => e.textContent.trim())

  rowOf('app.conf').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  await sleep(600)
  out.editorOpen = !!q('.editor-modal')
  out.editorTitle = q('.editor-modal h2')?.textContent.trim() ?? ''
  out.editorMeta = q('.editor-meta')?.textContent.replace(/\\s+/g, ' ').trim() ?? ''
  out.editorValue = q('.editor-area')?.value ?? ''
  out.opened = window.__openTexts

  // 改内容后保存，检查带回去的编码
  const ta = q('.editor-area')
  ta.value = 'listen 8080\\nserver_name b;\\n'
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  ;[...document.querySelectorAll('.editor-modal .btn')].find((b) => b.textContent.includes('保存到服务器')).click()
  await sleep(600)
  out.writes = (window.__writes || []).map((w) => ({ path: w.path, encoding: w.meta?.encoding, eol: w.meta?.eol }))

  /* ---------- ⑥ CRLF 文件的编码提示 ---------- */
  rowOf('app.ini').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  await sleep(600)
  out.iniMeta = q('.editor-meta')?.textContent.replace(/\\s+/g, ' ').trim() ?? ''
  out.iniNote = q('.editor-note')?.textContent.replace(/\\s+/g, ' ').trim() ?? ''
  ;[...document.querySelectorAll('.editor-modal .btn')].find((b) => b.textContent.includes('保存到服务器')).click()
  await sleep(500)
  out.iniWrite = (window.__writes || []).filter((w) => w.path === '/app.ini').map((w) => w.meta)

  /* ---------- ⑦ 二进制不打开编辑器 ---------- */
  const before = qa('.mask').length
  rowOf('firmware.bin').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  await sleep(600)
  out.binEditorOpen = !!q('.editor-modal')
  out.binNotice = q('.ok-line')?.textContent.trim() ?? ''
  out.downloadCalled = (window.__downloads || []).length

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
      console.log('OK   ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''))
    } else {
      console.log('FAIL ' + name + '  ' + JSON.stringify(detail))
    }
  }

  check('勾选三项后计数正确', out.checkedCount === 3, out.checkedCount)
  check('工具栏有删除/移动至/复制至', out.hasButtons === true)
  check('删除按钮显示数量', /删除\s*\(3\)/.test(out.delLabel || ''), out.delLabel)
  check('移动至也显示数量', /移动至\s*\(3\)/.test(out.mvLabel || ''), out.mvLabel)
  check('复制至也显示数量', /复制至\s*\(3\)/.test(out.cpLabel || ''), out.cpLabel)
  check('删除确认框说清删几项', /这 3 项/.test(out.confirmText || ''), (out.confirmText || '').slice(0, 60))
  check('批量删除真的删了 3 个', (out.removes || []).length === 3, out.removes)
  check('删除后提示数量', /已删除 3 项/.test(out.noticeAfterDel || ''), out.noticeAfterDel)

  check('打开移动目标选择器', out.pickerOpen === true)
  check('选择器标题显示数量', /2 个项目/.test(out.pickerTitle || ''), out.pickerTitle)
  check('目标目录正确', out.pickerTarget === '/logs', out.pickerTarget)
  check('批量移动调用了 2 次', (out.moves || []).length === 2, out.moves)
  check('批量复制调用了 2 次', (out.copies || []).length === 2, out.copies)

  check('目录刷新后能看到 .conf / .ini / .bin', JSON.stringify(out.reloadNames) ===
    JSON.stringify(['app.conf', 'app.ini', 'firmware.bin']), out.reloadNames)
  check('双击 .conf 打开了编辑器', out.editorOpen === true, out.editorTitle)
  check('编辑器标题是文件名', out.editorTitle === 'app.conf', out.editorTitle)
  check('编辑器显示原编码 UTF-8 · LF', /UTF-8 · LF/.test(out.editorMeta || ''), out.editorMeta)
  check('内容正确读入', (out.editorValue || '').includes('listen 80'), JSON.stringify(out.editorValue))
  check('保存时带回原编码与换行', JSON.stringify(out.writes) ===
    JSON.stringify([{ path: '/app.conf', encoding: 'utf-8', eol: 'lf' }]), out.writes)

  check('CRLF 文件编辑器显示 CRLF', /CRLF/.test(out.iniMeta || ''), out.iniMeta)
  check('CRLF 文件给出「按原样写回」提示', /按原样写回/.test(out.iniNote || ''), out.iniNote)
  check('CRLF 文件保存时 eol=crlf', JSON.stringify(out.iniWrite) ===
    JSON.stringify([{ encoding: 'utf-8', eol: 'crlf' }]), out.iniWrite)

  check('二进制不打开编辑器', out.binEditorOpen === false)
  check('二进制给出改为下载的提示', /改为下载/.test(out.binNotice || ''), out.binNotice)

  console.log('==== ' + pass + '/' + all + ' 通过')
  app.exit(pass === all ? 0 : 1)
})
