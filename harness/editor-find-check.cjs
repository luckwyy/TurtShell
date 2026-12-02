/**
 * 编辑器查找功能验收（0.6.3）
 *
 * 需求：文本编辑界面加搜索，并适配 Ctrl+F。
 *
 * 覆盖：
 *  ① Ctrl+F 打开查找栏，Esc 只收起查找栏（不关编辑器 —— 关了可能丢未保存的改动）
 *  ② 输入后实时显示 n / N
 *  ③ Enter / Shift+Enter 逐个跳，选中的正是匹配位置（用 selectionStart 核对）
 *  ④ 大小写开关生效，匹配数跟着变
 *  ⑤ 无匹配时显示「无匹配」并标红
 *  ⑥ 选中一段文字再按 Ctrl+F，自动带进搜索框
 *  ⑦ 关掉编辑器再打开另一个文件，搜索状态不会残留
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
  try {
    await sleep(600)

    // 内容固定，索引好算：'listen' 出现在 0 / 27 / 39 ，第 4 处是大写
    const BODY = 'listen 80;\\nserver_name a;\\n# listen 443;\\nLISTEN 999;\\n'
    window.__texts = {
      '/app.conf': { content: BODY, encoding: 'utf-8', eol: 'lf' },
      '/other.conf': { content: 'nothing here\\n', encoding: 'utf-8', eol: 'lf' }
    }
    window.__dirs = {
      '/': [
        { name: 'app.conf', type: '-', size: BODY.length, modifyTime: 0, modifyText: '2026-12-02 10:00', isDir: false, rights: '-rw-r--r--' },
        { name: 'other.conf', type: '-', size: 13, modifyTime: 0, modifyText: '2026-12-02 10:00', isDir: false, rights: '-rw-r--r--' }
      ]
    }
    qa('.toolbar .btn').find((b) => b.textContent.trim() === '刷新').click()
    await sleep(600)

    const rowOf = (name) => qa('table.files tbody tr').find((tr) => tr.querySelector('.f-name')?.textContent.trim() === name)
    const ta = () => q('.editor-area')
    const finp = () => q('.editor-find-input')
    const count = () => q('.editor-find-count')?.textContent.trim()
    const key = (el, k, extra = {}) =>
      el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }))
    const type = async (v) => {
      const inp = finp()
      inp.focus()
      inp.value = v
      inp.dispatchEvent(new Event('input', { bubbles: true }))
      await sleep(120)
    }

    // 打开编辑器
    rowOf('app.conf').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await sleep(600)
    out.editorOpen = !!q('.editor-modal')
    if (!out.editorOpen) return out
    out.beforeFindBar = !!q('.editor-find')

    /* ---------- ① Ctrl+F 打开 ---------- */
    key(ta(), 'f', { ctrlKey: true })
    await sleep(200)
    out.findBarAfterCtrlF = !!q('.editor-find')
    out.inputFocused = document.activeElement === finp()

    /* ---------- ② 实时计数（不区分大小写） ---------- */
    await type('listen')
    out.countCaseOff = count()
    out.taStillHasFocus = document.activeElement === ta() // 输入时不该被抢焦点

    /* ---------- ③ Enter 逐个跳 ---------- */
    key(finp(), 'Enter')
    await sleep(120)
    out.firstStart = ta().selectionStart
    out.firstEnd = ta().selectionEnd
    key(finp(), 'Enter')
    await sleep(120)
    out.secondStart = ta().selectionStart
    key(finp(), 'Enter')
    await sleep(120)
    out.thirdStart = ta().selectionStart
    key(finp(), 'Enter')
    await sleep(120)
    out.wrappedStart = ta().selectionStart // 绕回第一个
    key(finp(), 'Enter', { shiftKey: true })
    await sleep(120)
    out.prevStart = ta().selectionStart

    /* ---------- ③b 停在匹配上按 Enter 不能改文件内容 ---------- */
    // 此时焦点在编辑区、选区正好是当前匹配。若 Enter 走默认行为会插入换行，
    // 用户只是想继续找下一个，内容却被改了 —— 这条就是防这个。
    out.beforeEnterLen = ta().value.length
    key(ta(), 'Enter')
    await sleep(150)
    out.afterEnterLen = ta().value.length
    out.afterEnterStart = ta().selectionStart

    /* ---------- ④ 大小写开关 ---------- */
    qa('.editor-find .btn').find((b) => b.textContent.trim() === 'Aa').click()
    await sleep(250)
    out.countCaseOn = count()
    out.caseBtnOn = !!q('.editor-find .btn.is-on')
    key(finp(), 'Enter')
    await sleep(120)
    out.caseFirstStart = ta().selectionStart
    key(finp(), 'Enter')
    await sleep(120)
    out.caseSecondStart = ta().selectionStart
    // 关掉大小写，回到 3 处
    qa('.editor-find .btn').find((b) => b.textContent.trim() === 'Aa').click()
    await sleep(250)

    /* ---------- ⑤ 无匹配 ---------- */
    await type('zzz-not-exist')
    out.noMatchLabel = count()
    out.noMatchRed = !!q('.editor-find-count.is-none')
    out.prevBtnDisabled = qa('.editor-find .btn')[0].disabled

    /* ---------- ⑥ Esc 只收起查找栏 ---------- */
    key(finp(), 'Escape')
    await sleep(200)
    out.findBarAfterEsc = !!q('.editor-find')
    out.editorStillOpen = !!q('.editor-modal')

    /* ---------- ⑦ 选中文字后 Ctrl+F 自动带入 ---------- */
    const t = ta()
    t.focus()
    const at = t.value.indexOf('server_name')
    t.setSelectionRange(at, at + 'server_name'.length)
    key(t, 'f', { ctrlKey: true })
    await sleep(250)
    out.pickedIntoInput = finp()?.value
    out.pickedCount = count()

    // 关掉编辑器，开另一个文件看看有没有残留
    key(document.body, 'Escape')
    await sleep(200)
    key(document.body, 'Escape')
    await sleep(400)
    rowOf('other.conf').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await sleep(600)
    out.reopenEditor = q('.editor-modal h2')?.textContent.trim()
    out.findBarOnReopen = !!q('.editor-find')
    key(ta(), 'f', { ctrlKey: true })
    await sleep(200)
    out.staleQuery = finp()?.value

    /* ---------- ⑧ 顺带确认 Ctrl+S 没被查找改动弄坏 ---------- */
    window.__writes = []
    key(ta(), 's', { ctrlKey: true })
    await sleep(600)
    out.savedByShortcut = (window.__writes || []).length
    out.editorClosedAfterSave = !q('.editor-modal')

    return out
  } catch (e) {
    out.error = String((e && e.stack) || e)
    return out
  }
})()`

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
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

  check('编辑器打开', out.editorOpen === true)
  check('打开时没有查找栏', out.beforeFindBar === false)
  check('Ctrl+F 唤出查找栏', out.findBarAfterCtrlF === true)
  check('查找框自动获得焦点', out.inputFocused === true)
  check('不区分大小写计数为 3/3', out.countCaseOff === '1 / 3', out.countCaseOff)
  check('在查找框输入时焦点不被编辑区抢走', out.taStillHasFocus === false, out.taStillHasFocus)

  check('Enter 选中第 1 处（索引 0）', out.firstStart === 0 && out.firstEnd === 6, {
    start: out.firstStart,
    end: out.firstEnd
  })
  check('再 Enter 跳到第 2 处（索引 28）', out.secondStart === 28, out.secondStart)
  check('再 Enter 跳到第 3 处（索引 40，大写那处）', out.thirdStart === 40, out.thirdStart)
  check('到底再 Enter 绕回第 1 处', out.wrappedStart === 0, out.wrappedStart)
  check('Shift+Enter 回到最后一处', out.prevStart === 40, out.prevStart)

  check('停在匹配上按 Enter 不会插入换行（文件内容不变）',
    out.afterEnterLen === out.beforeEnterLen,
    { before: out.beforeEnterLen, after: out.afterEnterLen })
  check('停在匹配上按 Enter 等于「下一个」（绕回到第 1 处）', out.afterEnterStart === 0, out.afterEnterStart)
  check('开「Aa」后只剩 2 处（大写 LISTEN 不匹配）', out.countCaseOn === '1 / 2', out.countCaseOn)
  check('Aa 按钮显示按下态', out.caseBtnOn === true)
  check('区分大小写时第 1 处仍是索引 0', out.caseFirstStart === 0, out.caseFirstStart)
  check('区分大小写时第 2 处是索引 28（不是 40 那处大写）', out.caseSecondStart === 28, out.caseSecondStart)

  check('无匹配时显示「无匹配」', out.noMatchLabel === '无匹配', out.noMatchLabel)
  check('无匹配时计数标红', out.noMatchRed === true)
  check('无匹配时上下按钮置灰', out.prevBtnDisabled === true)

  check('Esc 收起查找栏', out.findBarAfterEsc === false)
  check('Esc 不关掉编辑器', out.editorStillOpen === true)

  check('选中文字后 Ctrl+F 自动带入搜索词', out.pickedIntoInput === 'server_name', out.pickedIntoInput)
  check('带入后立刻给出计数', out.pickedCount === '1 / 1', out.pickedCount)

  check('关掉后能打开另一个文件', out.reopenEditor === 'other.conf', out.reopenEditor)
  check('新文件不会自动弹查找栏', out.findBarOnReopen === false)
  check('上次的搜索词没有残留', !out.staleQuery, out.staleQuery)
  check('Ctrl+S 仍然能保存（查找改动没弄坏快捷键）', out.savedByShortcut === 1, out.savedByShortcut)
  check('保存后编辑器关闭', out.editorClosedAfterSave === true)

  console.log('==== ' + pass + '/' + all + ' 通过')
  app.exit(pass === all ? 0 : 1)
})
