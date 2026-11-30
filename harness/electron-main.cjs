const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.disableHardwareAcceleration()

const SCRIPT = `
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const rows = () => [...document.querySelectorAll('tbody tr')]
  const cbs = () => rows().map((r) => r.querySelector('.cb'))
  const state = () => cbs().map((c) => !!c && c.classList.contains('on'))
  const click = (el, opts = {}) =>
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...opts }))
  const out = { rows: rows().length }
  if (!rows().length) return { error: 'no rows rendered', html: document.body.innerHTML.slice(0, 300) }

  click(cbs()[1]); await sleep(90)
  out.check2 = state()

  click(cbs()[4], { shiftKey: true }); await sleep(90)
  out.shiftTo5 = state()

  click(cbs()[2]); await sleep(90)
  out.uncheck3 = state()

  const cb4 = cbs()[3]
  click(cb4); click(cb4)
  cb4.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
  await sleep(140)
  out.afterDblClick4 = state()
  out.editorOpened = !!document.querySelector('.editor-modal')

  click(document.querySelector('thead .cb')); await sleep(90)
  out.selectAll = state()

  click(document.querySelector('thead .cb')); await sleep(90)
  out.clearAll = state()

  return out
})()
`

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 860,
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  })
  const file = path.join(__dirname, '..', 'harness-dist', 'harness', 'index.html')
  try {
    await win.loadFile(file)
    await new Promise((r) => setTimeout(r, 900))
    const res = await win.webContents.executeJavaScript(SCRIPT)
    console.log('HARNESS_RESULT ' + JSON.stringify(res))
  } catch (e) {
    console.log('HARNESS_ERROR ' + (e && e.message))
  }
  app.exit(0)
})
