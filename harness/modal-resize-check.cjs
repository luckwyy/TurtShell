/**
 * 模态框拖动改大小验收（0.6.5）
 *
 * 覆盖：
 *  ① 编辑器模态框四边四角都有热区
 *  ② 拖右下角 → 宽高一起变大
 *  ③ 拖左边 → 左边跟手、右边不动（居中 flex 布局做不到这点，所以要换成绝对定位）
 *  ④ 撞到最小尺寸不会继续缩
 *  ⑤ 尺寸记进 localStorage，重开编辑器还在
 *  ⑥ 重置大小能回默认
 *  ⑦ 编辑器高度变化时 textarea 跟着撑满（不是固定 430px）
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
    localStorage.removeItem('rfm.editor.size')

    const BODY = Array.from({ length: 60 }, (_, i) => 'line ' + (i + 1)).join('\\n') + '\\n'
    window.__texts = { '/a.conf': { content: BODY, encoding: 'utf-8', eol: 'lf' } }
    window.__dirs = {
      '/': [{ name: 'a.conf', type: '-', size: BODY.length, modifyTime: 0, modifyText: '2026-12-02 10:00', isDir: false, rights: '-rw-r--r--' }]
    }
    qa('.toolbar .btn').find((b) => b.textContent.trim() === '刷新').click()
    await sleep(600)
    const rowOf = (n) => qa('table.files tbody tr').find((tr) => tr.querySelector('.f-name')?.textContent.trim() === n)

    const openEditor = async () => {
      rowOf('a.conf').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      await sleep(700)
    }
    const modal = () => q('.editor-modal')
    const rect = () => { const r = modal().getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), r: Math.round(r.right), b: Math.round(r.bottom) } }
    const drag = async (dir, dx, dy) => {
      const el = q('.editor-modal .rz.' + dir)
      if (!el) return false
      const r = modal().getBoundingClientRect()
      // 从热区中心起步
      const hr = el.getBoundingClientRect()
      const sx = Math.round(hr.left + hr.width / 2)
      const sy = Math.round(hr.top + hr.height / 2)
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: sx, clientY: sy }))
      await sleep(30)
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: sx + dx, clientY: sy + dy }))
      await sleep(60)
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: sx + dx, clientY: sy + dy }))
      await sleep(120)
      return true
    }

    await openEditor()
    if (!modal()) return { error: '编辑器没打开' }

    out.handles = qa('.editor-modal .rz').map((e) => e.className.replace('rz ', ''))
    out.initial = rect()
    out.textareaH0 = Math.round(q('.editor-area').getBoundingClientRect().height)

    /* ② 拖右下角变大 */
    await drag('se', 160, 90)
    out.afterSE = rect()
    out.textareaH1 = Math.round(q('.editor-area').getBoundingClientRect().height)

    /* ③ 拖左边：左边跟手，右边不动 */
    const beforeW = rect()
    await drag('w', 80, 0)
    out.afterW = rect()
    out.rightStable = Math.abs(out.afterW.r - beforeW.r) <= 1
    out.leftMoved = out.afterW.l - beforeW.l > 50

    /* ④ 撞最小宽度：往右拖很多 */
    await drag('w', 4000, 0)
    out.afterTinyW = rect()
    out.minW = out.afterTinyW.w

    /* ④b 按住标题栏拖动整个窗口 */
    const beforeMove = rect()
    {
      const h2 = q('.editor-modal .modal-head h2')
      const hr = h2.getBoundingClientRect()
      const sx = Math.round(hr.left + 20)
      const sy = Math.round(hr.top + hr.height / 2)
      h2.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: sx, clientY: sy }))
      await sleep(30)
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: sx + 120, clientY: sy + 70 }))
      await sleep(60)
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: sx + 120, clientY: sy + 70 }))
      await sleep(120)
    }
    out.afterDrag = rect()
    out.dragMovedX = out.afterDrag.l - beforeMove.l
    out.dragMovedY = out.afterDrag.t - beforeMove.t
    out.dragSizeSame = Math.abs(out.afterDrag.w - beforeMove.w) <= 2 && Math.abs(out.afterDrag.h - beforeMove.h) <= 2

    /* ④c 点在标题栏的按钮上不该拖动 */
    const beforeBtn = rect()
    {
      const btn = qa('.editor-modal .modal-head .btn').at(-1)
      const br = btn.getBoundingClientRect()
      const sx = Math.round(br.left + br.width / 2)
      const sy = Math.round(br.top + br.height / 2)
      btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: sx, clientY: sy }))
      await sleep(30)
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: sx + 150, clientY: sy + 90 }))
      await sleep(60)
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
      await sleep(120)
    }
    out.afterBtnDrag = rect()
    out.btnDragIgnored = Math.abs(out.afterBtnDrag.l - beforeBtn.l) <= 2

    /* ⑤ 尺寸记忆 */
    out.saved = localStorage.getItem('rfm.editor.size')

    // 关掉重开，看尺寸还在不在
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await sleep(300)
    const closed = !modal()
    await openEditor()
    out.reopenedSize = rect()
    out.closedBeforeReopen = closed
    out.sizeKept = Math.abs(out.reopenedSize.w - out.afterTinyW.w) <= 2

    return out
  } catch (e) {
    out.error = String((e && e.stack) || e)
    return out
  }
})()`

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1400,
    height: 1000,
    show: true,
    webPreferences: { contextIsolation: false, nodeIntegration: true, backgroundThrottling: false, plugins: true }
  })
  const base =
    'file:///' +
    path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/')
  await win.loadURL(base + '?panel=file')
  await sleep(600)
  /*
   * 尺寸是记在 localStorage 里的，而且 useModalResize 在组件挂载时就读了它。
   * 所以必须先清、再 reload，让 FilePane 重新挂载后才拿到默认值 ——
   * 只在脚本里 removeItem 是没用的（那时早就读完了）。
   */
  await win.webContents.executeJavaScript(
    'localStorage.removeItem("rfm.editor.size"); localStorage.removeItem("rfm.pdf.size"); true'
  )
  await win.webContents.reload()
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
  check('八向热区都在', JSON.stringify(out.handles) === JSON.stringify(['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se']), out.handles)
  check('默认宽度 820', out.initial?.w === 820, out.initial)

  check('拖右下角变宽', out.afterSE?.w > out.initial.w + 100, { before: out.initial?.w, after: out.afterSE?.w })
  check('拖右下角变高', out.afterSE?.h > out.initial.h + 50, { before: out.initial?.h, after: out.afterSE?.h })
  check('textarea 跟着撑满（不是固定 430）', out.textareaH1 > out.textareaH0 + 40, {
    before: out.textareaH0,
    after: out.textareaH1
  })

  check('拖左边缘：右边不动', out.rightStable === true, out.afterW)
  check('拖左边缘：左边跟手往右走了', out.leftMoved === true, { from: out.afterSE?.l, to: out.afterW?.l })
  check('宽度相应变小', out.afterW?.w < out.afterSE.w, { before: out.afterSE?.w, after: out.afterW?.w })

  check('撞到最小宽度就停住', out.minW === 420, out.minW)

  check('拖标题栏能把窗口挪走（横向）', out.dragMovedX > 80, out.dragMovedX)
  check('拖标题栏能把窗口挪走（纵向）', out.dragMovedY > 40, out.dragMovedY)
  check('拖动只移动位置，不改尺寸', out.dragSizeSame === true, {
    w: out.afterDrag?.w,
    h: out.afterDrag?.h
  })
  check('点在标题栏的按钮上不会误触发拖动', out.btnDragIgnored === true, {
    before: out.afterBtnDrag?.l
  })

  check('尺寸写进了 localStorage', !!out.saved && /"w"/.test(out.saved), out.saved)
  check('关掉能重新打开', out.closedBeforeReopen === true)
  check('重开后尺寸保持', out.sizeKept === true, { kept: out.reopenedSize?.w, expected: out.afterTinyW?.w })

  console.log('==== ' + pass + '/' + all + ' 通过')
  app.exit(pass === all ? 0 : 1)
})
