/** 量「大小」表头文字与数字的右边缘是否对齐（不是靠眼睛看图） */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
app.disableHardwareAcceleration()

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: true, width: 1180, height: 640, webPreferences: { contextIsolation: true } })
  const url = 'file:///' + path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/') + '?panel=file'
  await win.loadURL(url)
  const res = await win.webContents.executeJavaScript(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    await sleep(800)
    const t = document.querySelector('table.files')
    const th = t.querySelectorAll('thead th')[2]
    const td = t.querySelector('tbody td.col-size')
    const rectOf = (node) => { const r = document.createRange(); r.selectNodeContents(node); return r.getBoundingClientRect() }
    const thText = (() => { const r = document.createRange(); r.selectNode(th.firstChild); return r.getBoundingClientRect() })()
    const tdText = (() => { const r = document.createRange(); r.selectNode(td.lastChild); return r.getBoundingClientRect() })()
    return {
      thBox: (({left,right}) => ({left: Math.round(left), right: Math.round(right)}))(th.getBoundingClientRect()),
      tdBox: (({left,right}) => ({left: Math.round(left), right: Math.round(right)}))(td.getBoundingClientRect()),
      thText: { left: Math.round(thText.left), right: Math.round(thText.right) },
      tdText: { left: Math.round(tdText.left), right: Math.round(tdText.right) },
      thAlign: getComputedStyle(th).textAlign,
      sortInd: (() => { const s = th.querySelector('.sort-ind'); const b = s.getBoundingClientRect(); return { left: Math.round(b.left), right: Math.round(b.right) } })()
    }
  })()`)
  console.log(JSON.stringify(res, null, 1))
  app.exit(0)
})
