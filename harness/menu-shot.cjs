/** 截图：新建/上传下拉菜单（新增「粘贴上传（Ctrl+V）」一项） */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: true, width: 1240, height: 760, webPreferences: { contextIsolation: true } })
  const base = 'file:///' + path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/')
  await win.loadURL(base + '?panel=file')
  await new Promise((r) => setTimeout(r, 900))
  await win.webContents.executeJavaScript(`(() => {
    const b = [...document.querySelectorAll('.toolbar button')].find((x) => x.innerText.includes('新建 / 上传'))
    b.click()
    return true
  })()`)
  await new Promise((r) => setTimeout(r, 350))
  const box = await win.webContents.executeJavaScript(`(() => {
    const m = document.querySelector('.tool-menu')
    if (!m) return null
    const r = m.getBoundingClientRect()
    return { x: Math.round(r.left) - 8, y: Math.round(r.top) - 40, w: Math.round(r.width) + 24, h: Math.round(r.height) + 56,
             items: [...m.querySelectorAll('button')].map((b) => b.innerText.trim()) }
  })()`)
  console.log(JSON.stringify(box))
  const shot = await win.webContents.capturePage({ x: box.x, y: box.y, width: box.w, height: box.h })
  const out = path.join(__dirname, '..', 'harness-dist', 'shots', 'tool-menu.png')
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, shot.toPNG())
  console.log('shot -> tool-menu')
  app.exit(0)
})
