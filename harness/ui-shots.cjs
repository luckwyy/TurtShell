/** 截图：① 连接弹窗（新增「单击填入/双击直连」提示）② Ctrl+V 粘贴上传的确认框 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

app.disableHardwareAcceleration()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const OUT = path.join(__dirname, '..', 'harness-dist', 'shots')

async function shoot(win, name) {
  const img = await win.webContents.capturePage()
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG())
  console.log('shot -> ' + name)
}

app.whenReady().then(async () => {
  const base = 'file:///' + path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html').replace(/\\/g, '/')

  // ① 连接弹窗
  const win = new BrowserWindow({ show: true, width: 900, height: 720, webPreferences: { contextIsolation: true } })
  await win.loadURL(base + '?panel=connect')
  await sleep(900)
  await shoot(win, 'connect-tip')

  // ② 粘贴上传确认框（同一个窗口换个面板重新加载）
  win.setContentSize(1240, 760)
  await win.loadURL(base + '?panel=file')
  await sleep(900)
  await win.webContents.executeJavaScript(`
    window.__clipFiles = ['C:\\\\Users\\\\9\\\\Desktop\\\\实验报告.docx', 'C:\\\\Users\\\\9\\\\Desktop\\\\数据\\\\']
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true }))
    true
  `)
  await sleep(500)
  await shoot(win, 'paste-confirm')

  app.exit(0)
})
