/**
 * 编辑器查找的「视图跟着跳」（0.6.4）
 *
 * 用户报的 bug：点「下一个」时选中位置变了，但视图没动。
 * 根因是 `focus()` 与 `setSelectionRange()` 的滚动互相竞争 ——
 * textarea 未聚焦时光标位置默认在文末，focus 会先把视图滚到末尾。
 *
 * 这个用例专门盯 scrollTop。之前的查找用例只核对 selectionStart，
 * 所以「选中对了、视图没动」这类问题一条都测不出来。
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

    /*
     * 两个文件分工：
     *  - plain.conf：纯普通行，用来精确验证「跳到的行是否真的在可视区里」
     *    （用 行号×行距 就能算出真实纵坐标，是独立于实现的计算）
     *  - wrap.conf：中间夹一整行 4000 字符，会在编辑区里折成几十行，
     *    用来验证滚动位置是把折行算进去的，而不是按行号硬乘
     */
    const plainLines = []
    for (let i = 1; i <= 300; i++) {
      plainLines.push(i === 20 || i === 120 || i === 260 ? 'TARGET ' + i : 'line ' + i + ' padding padding')
    }
    const PLAIN = plainLines.join('\\n') + '\\n'

    const wrapLines = []
    for (let i = 1; i <= 80; i++) {
      if (i === 30) wrapLines.push('TARGET wrap')
      else if (i === 10) wrapLines.push('y'.repeat(4000))
      else wrapLines.push('w' + i)
    }
    const WRAP = wrapLines.join('\\n') + '\\n'

    window.__texts = {
      '/plain.conf': { content: PLAIN, encoding: 'utf-8', eol: 'lf' },
      '/wrap.conf': { content: WRAP, encoding: 'utf-8', eol: 'lf' }
    }
    window.__dirs = {
      '/': [
        { name: 'plain.conf', type: '-', size: PLAIN.length, modifyTime: 0, modifyText: '2026-12-02 10:00', isDir: false, rights: '-rw-r--r--' },
        { name: 'wrap.conf', type: '-', size: WRAP.length, modifyTime: 0, modifyText: '2026-12-02 10:00', isDir: false, rights: '-rw-r--r--' }
      ]
    }
    qa('.toolbar .btn').find((b) => b.textContent.trim() === '刷新').click()
    await sleep(600)
    const rowOf = (n) => qa('table.files tbody tr').find((tr) => tr.querySelector('.f-name')?.textContent.trim() === n)
    const ta = () => q('.editor-area')
    const openFile = async (name) => {
      rowOf(name).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      await sleep(700)
    }
    const lineOf = (start) => ta().value.slice(0, start).split('\\n').length
    const lh = () => parseFloat(getComputedStyle(ta()).lineHeight) || 22
    /** 选中行是否真的落在可视区（只在无折行的文件上成立） */
    const visible = () => {
      const t = ta()
      const line = lineOf(t.selectionStart)
      const y = (line - 1) * lh()
      return { line, y: Math.round(y), scrolled: y >= t.scrollTop && y <= t.scrollTop + t.clientHeight - lh() }
    }
    const search = async (word) => {
      ta().dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }))
      await sleep(200)
      const inp = q('.editor-find-input')
      inp.focus()
      inp.value = word
      inp.dispatchEvent(new Event('input', { bubbles: true }))
      await sleep(150)
    }

    /* ---------- A. 纯普通行：验证跳转与可见性 ---------- */
    await openFile('plain.conf')
    if (!q('.editor-modal')) return { error: '编辑器没打开' }
    out.lineHeight = lh()
    out.scrollHeight = ta().scrollHeight
    out.clientHeight = ta().clientHeight
    out.maxScroll = ta().scrollHeight - ta().clientHeight

    await search('TARGET')
    out.count = q('.editor-find-count')?.textContent.trim()
    const down = qa('.editor-find .btn')[1]
    const up = qa('.editor-find .btn')[0]

    down.click()
    await sleep(350)
    out.first = { label: q('.editor-find-count')?.textContent.trim(), top: Math.round(ta().scrollTop), ...visible() }

    const prevTop = ta().scrollTop
    down.click()
    await sleep(350)
    out.second = { label: q('.editor-find-count')?.textContent.trim(), top: Math.round(ta().scrollTop), prevTop: Math.round(prevTop), ...visible() }

    down.click()
    await sleep(350)
    out.third = { label: q('.editor-find-count')?.textContent.trim(), top: Math.round(ta().scrollTop), ...visible() }

    down.click()
    await sleep(350)
    out.wrapped = { label: q('.editor-find-count')?.textContent.trim(), top: Math.round(ta().scrollTop), ...visible() }

    up.click()
    await sleep(350)
    out.up = { label: q('.editor-find-count')?.textContent.trim(), top: Math.round(ta().scrollTop), ...visible() }

    /* ---------- B. 有超长折行：验证折行被算进滚动位置 ---------- */
    // 关掉编辑器再开另一个文件
    for (let i = 0; i < 2; i++) {
      ta().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await sleep(250)
    }
    await openFile('wrap.conf')
    out.wrapOpened = q('.editor-modal h2')?.textContent.trim()
    await search('TARGET')
    out.wrapCount = q('.editor-find-count')?.textContent.trim()
    qa('.editor-find .btn')[1].click()
    await sleep(400)
    out.wrap = {
      line: lineOf(ta().selectionStart),
      top: Math.round(ta().scrollTop),
      naive: Math.round((lineOf(ta().selectionStart) - 1) * lh())
    }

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
    webPreferences: { contextIsolation: false, nodeIntegration: true, backgroundThrottling: false }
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
  console.log(JSON.stringify(out, null, 1))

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
  check('计数为 3 处', out.count === '1 / 3', out.count)

  check('第 1 次：跳到第 20 行', out.first?.line === 20, out.first)
  check('第 1 次：视图跟着滚过去了', out.first?.scrolled === true, out.first)
  check('第 1 次：没有停在文件末尾（这就是原来的 bug）', out.first?.top < out.maxScroll - out.clientHeight, {
    top: out.first?.top,
    maxScroll: out.maxScroll
  })

  check('第 2 次：跳到第 120 行', out.second?.line === 120, out.second)
  check('第 2 次：视图继续往下走（用户报的正是这一步不动）', out.second?.top > out.second?.prevTop, {
    prev: out.second?.prevTop,
    now: out.second?.top
  })
  check('第 2 次：跳到的行落在可视区内', out.second?.scrolled === true, out.second)

  check('第 3 次：跳到第 260 行', out.third?.line === 260, out.third)
  check('第 3 次：跳到的行落在可视区内', out.third?.scrolled === true, out.third)

  check('绕回第 1 处时视图也跟着回到上面', out.wrapped?.line === 20 && out.wrapped?.top < out.third?.top, out.wrapped)
  check('上一个：回到第 260 行且可见', out.up?.line === 260 && out.up?.scrolled === true, out.up)

  check('能切换到另一个文件验证折行', out.wrapOpened === 'wrap.conf', out.wrapOpened)
  check('折行文件里也能找到', out.wrapCount === '1 / 1', out.wrapCount)
  check(
    '软换行被计入滚动位置（不是按 行号×行距 硬算）',
    out.wrap?.line === 30 && out.wrap?.top > out.wrap?.naive,
    out.wrap
  )

  console.log('==== ' + pass + '/' + all + ' 通过')
  app.exit(pass === all ? 0 : 1)
})
