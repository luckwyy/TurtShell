/**
 * 验收「左侧目录树与右侧列表内容同步」：
 *  1) 左侧展开一个目录后，右侧在同一目录新建文件夹，左侧要能立刻看到；
 *  2) 左侧收起再展开，看到的必须是服务器当前的内容（不能是旧缓存）；
 *  3) 右侧切到别的目录再切回来，左侧对应节点仍要正确。
 *
 * 复现方式跟用户报的一样：先展开左侧树 → 收起 → 右边新建文件夹 → 左边再展开。
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: true,
    width: 1240,
    height: 820,
    webPreferences: { contextIsolation: true }
  })
  const url =
    'file:///' +
    path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/') +
    // 默认分支挂一个 FilePane：左侧目录树与右侧列表都在里面
    // dirs=1：在挂载前铺好可变目录（首屏就能拿到 alpha/beta）
    '?panel=file&dirs=1'
  await win.loadURL(url)
  await sleep(900)
  const run = (js) => win.webContents.executeJavaScript(js)

  const results = []
  const check = (name, ok, detail) => {
    results.push({ name, ok })
    console.log((ok ? 'OK   ' : 'FAIL ') + name + (detail ? '  ' + detail : ''))
  }

  /**
   * 目录内容由 harness/main.ts 在挂载前铺好（?dirs=1）：
   *   /          → [alpha(dir), beta(dir)]
   *   /alpha     → [one(dir), two(dir)]
   *   /alpha/one → []
   * 验收脚本在往里加目录时直接改 window.__dirs。
   */

  /** 左侧树里某个节点的子项名字 */
  const treeKids = (label) => `
    (() => {
      const nodes = [...document.querySelectorAll('.tree-node')]
      const idx = nodes.findIndex((n) => n.querySelector('.tree-label')?.textContent.trim() === ${JSON.stringify(label)})
      if (idx < 0) return null
      // 子节点紧跟在该节点之后、取到下一个同级节点为止
      const out = []
      const sibs = [...document.querySelectorAll('.tree-node')]
      const depth = Number(nodes[idx].style.paddingLeft.replace('px',''))
      for (let i = idx + 1; i < sibs.length; i++) {
        const d = Number(sibs[i].style.paddingLeft.replace('px',''))
        if (d <= depth) break
        if (d === depth + 13) out.push(sibs[i].querySelector('.tree-label')?.textContent.trim())
      }
      return out
    })()
  `

  /** 点左侧树某个节点的箭头（展开/收起） */
  const clickCaret = (label) => `
    (() => {
      const nodes = [...document.querySelectorAll('.tree-node')]
      const n = nodes.find((x) => x.querySelector('.tree-label')?.textContent.trim() === ${JSON.stringify(label)})
      if (!n) return false
      n.querySelector('.tree-caret').dispatchEvent(new MouseEvent('click', { bubbles: true }))
      return true
    })()
  `

  /** 右侧列表里某一项的名字（不含图标） */
  const rightNames = `(() => [...document.querySelectorAll('table.files tbody tr .f-name')].map((e) => e.textContent.trim()))()`

  /** 双击右侧列表里的某一项 */
  const dblClickRight = (name) => `
    (() => {
      const rows = [...document.querySelectorAll('table.files tbody tr')]
      const row = rows.find((r) => r.querySelector('.f-name')?.textContent.trim() === ${JSON.stringify(name)})
      if (!row) return false
      row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      return true
    })()
  `

  /* ---------- 展开左侧树 ---------- */
  await run(clickCaret('根目录'))
  await sleep(500)
  const rootKids = await run(treeKids('根目录'))
  check('展开根目录后看到子目录', Array.isArray(rootKids) && rootKids.includes('alpha'), JSON.stringify(rootKids))

  await run(clickCaret('alpha'))
  await sleep(500)
  const alphaKids = await run(treeKids('alpha'))
  check('展开 alpha 后看到它的子目录', Array.isArray(alphaKids) && alphaKids.includes('one'), JSON.stringify(alphaKids))

  /* ---------- 右侧切到 /alpha，新建文件夹 ---------- */
  const dblOk = await run(dblClickRight('alpha'))
  await sleep(600)
  const rightPath = await run(`document.querySelector('.crumb')?.textContent.replace(/\\s+/g,'') || ''`)
  check('右侧已进入 /alpha', dblOk === true && rightPath.includes('/alpha'), JSON.stringify(rightPath))

  // 右侧新建文件夹 three（走真实的新建流程：mkdir 后右侧会重新 load，触发树的同步）
  await run(`(() => {
    const menuBtn = [...document.querySelectorAll('.tool-wrap .btn')][0]
    menuBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })()`)
  await sleep(250)
  await run(`(() => {
    const item = [...document.querySelectorAll('.tool-menu button')].find((b) => b.textContent.includes('新建文件夹'))
    if (!item) return
    item.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })()`)
  await sleep(350)
  // 输入框填名字并确定
  await run(`(() => {
    const input = document.querySelector('.mask input[type=text]')
    if (!input) return
    input.value = 'three'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    const ok = [...document.querySelectorAll('.mask .btn.primary')][0]
    if (ok) ok.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })()`)
  // 右侧 load() 里有个 afterPaint()，等表格真正画完再断言
  await sleep(1200)

  const names = await run(rightNames)
  check('右侧列表出现了新建的 three', names.includes('three'), JSON.stringify(names))

  /* ---------- 关键：左侧树也要看到 three ---------- */
  const alphaKids2 = await run(treeKids('alpha'))
  check(
    '左侧树同步出现了新建的 three',
    Array.isArray(alphaKids2) && alphaKids2.includes('three'),
    JSON.stringify(alphaKids2)
  )

  /* ---------- 收起再展开，不能是旧缓存 ---------- */
  await run(clickCaret('alpha'))
  await sleep(300)
  await run(clickCaret('alpha'))
  await sleep(700)
  const alphaKids3 = await run(treeKids('alpha'))
  check(
    '收起再展开后仍是最新内容（不是旧缓存）',
    Array.isArray(alphaKids3) && alphaKids3.includes('three'),
    JSON.stringify(alphaKids3)
  )

  /* ---------- 右侧离开再回来，左侧仍正确 ---------- */
  await run(dblClickRight('one'))
  await sleep(500)
  await run(`(() => {
    const crumb = [...document.querySelectorAll('.crumb-item')].find((c) => c.textContent.trim() === 'alpha')
    if (crumb) crumb.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })()`)
  await sleep(700)
  const alphaKids4 = await run(treeKids('alpha'))
  check(
    '右侧切走再切回，左侧内容仍正确',
    Array.isArray(alphaKids4) && alphaKids4.includes('three'),
    JSON.stringify(alphaKids4)
  )

  const failed = results.filter((r) => !r.ok).length
  console.log(`\n==== ${results.length - failed}/${results.length} 通过`)
  app.exit(failed === 0 ? 0 : 1)
})
