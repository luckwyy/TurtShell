/**
 * 校验：①按修改时间 / 大小排序时目录是否一起参与、是否严格有序
 *      ②表头列宽拖动是否生效、双击是否恢复默认
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()

const SCRIPT = `
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  await sleep(800)
  const out = {}

  const ths = () => [...document.querySelectorAll('table.files thead th')]
  const thBy = (label) => ths().find((t) => (t.textContent || '').includes(label))
  const read = () =>
    [...document.querySelectorAll('table.files tbody tr')].map((tr) => ({
      name: (tr.querySelector('.f-name') || {}).textContent || '',
      size: (tr.querySelector('.col-size') || {}).textContent.trim(),
      time: (tr.querySelector('.col-time') || {}).textContent.trim(),
      dir: ((tr.querySelector('.col-size') || {}).textContent || '').trim() === '—'
    }))

  // ---- 排序：第一次点「修改时间」= 升序 ----
  thBy('修改时间').click()
  await sleep(120)
  const asc = read()
  out.ascTimes = asc.map((r) => r.time)
  out.ascSorted = asc.every((r, i) => i === 0 || asc[i - 1].time <= r.time)
  out.ascDirs = asc.filter((r) => r.dir).length

  // ---- 第二次点 = 降序 ----
  thBy('修改时间').click()
  await sleep(120)
  const desc = read()
  out.descTimes = desc.map((r) => r.time)
  out.descSorted = desc.every((r, i) => i === 0 || desc[i - 1].time >= r.time)

  // ---- 按大小排序（降序）----
  thBy('大小').click()
  thBy('大小').click()
  await sleep(120)
  out.sizeOrder = read().map((r) => ({ name: r.name, size: r.size }))

  // ---- 列宽拖动：把「修改时间」列加宽 80px ----
  thBy('修改时间').click() // 回到时间排序，避免影响后续判断
  const timeTh = thBy('修改时间')
  const rz = timeTh.querySelector('.col-resizer')
  const before = Math.round(timeTh.getBoundingClientRect().width)
  const r = rz.getBoundingClientRect()
  const y = r.top + r.height / 2
  rz.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: r.left + 4, clientY: y }))
  await sleep(30)
  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + 84, clientY: y }))
  await sleep(30)
  const during = Math.round(timeTh.getBoundingClientRect().width)
  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
  await sleep(120)
  const after = Math.round(timeTh.getBoundingClientRect().width)
  const firstTd = document.querySelector('table.files tbody tr td.col-time')
  out.resize = {
    before,
    during,
    after,
    grew: after - before,
    tdWidth: firstTd ? Math.round(firstTd.getBoundingClientRect().width) : null,
    bodyClassCleared: !document.body.classList.contains('col-resizing')
  }

  // ---- 名称列（自适应列）拖动后也应该固定下来 ----
  const nameTh = thBy('名称')
  const nameBefore = Math.round(nameTh.getBoundingClientRect().width)
  const nrz = nameTh.querySelector('.col-resizer')
  const nr = nrz.getBoundingClientRect()
  nrz.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: nr.left + 4, clientY: nr.top + 8 }))
  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: nr.left + 4 - 60, clientY: nr.top + 8 }))
  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
  await sleep(120)
  out.nameResize = {
    before: nameBefore,
    after: Math.round(nameTh.getBoundingClientRect().width)
  }

  // ---- 双击恢复默认 ----
  nrz.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
  timeTh.querySelector('.col-resizer').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
  await sleep(120)
  out.reset = {
    time: Math.round(thBy('修改时间').getBoundingClientRect().width),
    name: Math.round(thBy('名称').getBoundingClientRect().width)
  }
  return out
})()
`

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1180,
    height: 760,
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  })
  const file = path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html')
  try {
    await win.loadURL('file:///' + file.replace(/\\/g, '/'))
    const res = await win.webContents.executeJavaScript(SCRIPT)
    console.log('SORT_COL_RESULT ' + JSON.stringify(res, null, 1))
  } catch (e) {
    console.log('SORT_COL_ERROR ' + (e && e.message))
  }
  app.exit(0)
})
