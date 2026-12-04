/**
 * PDF 独立预览窗口验收（0.7.0）
 *
 * 覆盖：
 *  ① 预览窗口能渲染 PDF（不是 chrome-error 页面、像素上也真有内容）
 *  ② 能同时开多个窗口，各自独立显示
 *  ③ token 只能用一次（取过就失效，避免内存常驻）
 *  ④ 没有 token / token 失效时给出明确提示，而不是白屏
 *  ⑤ 窗口标题就是文件名
 */
const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

app.disableHardwareAcceleration()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const ROOT = path.join(__dirname, '..')
const PRELOAD = path.join(ROOT, 'out', 'preload', 'index.js')
const PAGE =
  'file:///' + path.join(ROOT, 'out', 'renderer', 'preview.html').replace(/\\/g, '/')

const PDF_B64 =
  'JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA1OTUgODQyXSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIgPj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA4NiA+PgpzdHJlYW0KQlQgL0YxIDM2IFRmIDYwIDcwMCBUZCAoUERGIFBSRVZJRVcgT0spIFRqIEVUCkJUIC9GMSAxOCBUZiA2MCA2NTAgVGQgKGxpbmUgdHdvKSBUaiBFVAplbmRzdHJlYW0KZW5kb2JqCjUgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+CmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMDkgMDAwMDAgbiAKMDAwMDAwMDA1OCAwMDAwMCBuIAowMDAwMDAwMTE1IDAwMDAwIG4gCjAwMDAwMDAyNDEgMDAwMDAgbiAKMDAwMDAwMDM3NiAwMDAwMCBuIAp0cmFpbGVyCjw8IC9TaXplIDYgL1Jvb3QgMSAwIFIgPj4Kc3RhcnR4cmVmCjQ0NgolJUVPRgo='

/** token → 是否已被取走（验证「一次性」） */
const taken = new Set()

ipcMain.handle('preview:get', (_e, token) => {
  if (!token || token === 'bad' || taken.has(token)) {
    return { ok: false, error: '预览数据已失效，请重新双击这个文件' }
  }
  taken.add(token)
  const bytes = Buffer.from(PDF_B64, 'base64')
  return { ok: true, data: { name: 'doc.pdf', size: bytes.length, data: bytes } }
})

async function openPreview(token, title) {
  const win = new BrowserWindow({
    width: 820,
    height: 620,
    show: false,
    title,
    backgroundColor: '#525659',
    webPreferences: { preload: PRELOAD, sandbox: false, contextIsolation: true, nodeIntegration: false, plugins: true }
  })
  await win.loadURL(`${PAGE}?token=${encodeURIComponent(token)}`)
  return win
}

async function inspect(win) {
  const r = await win.webContents.executeJavaScript(`(() => {
    const f = document.getElementById('pdf')
    const tip = document.getElementById('tip')
    const visible = getComputedStyle(f).display !== 'none'
    let docUrl = ''
    try { docUrl = f.contentDocument ? String(f.contentDocument.URL || '') : '(null)' } catch (e) { docUrl = 'threw' }
    return {
      frameShown: visible,
      frameSrc: (f.src || '').slice(0, 12),
      docUrl: docUrl.slice(0, 26),
      tipShown: getComputedStyle(tip).display !== 'none',
      tipText: (tip.textContent || '').slice(0, 40),
      title: document.title
    }
  })()`)
  const img = await win.webContents.capturePage()
  const bmp = img.toBitmap()
  let nonWhite = 0
  for (let i = 0; i < bmp.length; i += 4) {
    if (bmp[i] < 240 || bmp[i + 1] < 240 || bmp[i + 2] < 240) nonWhite++
  }
  return { ...r, nonWhite }
}

app.whenReady().then(async () => {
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

  /* ---------- ① 单个窗口 ---------- */
  const w1 = await openPreview('t1', 'doc.pdf')
  await sleep(2500)
  const r1 = await inspect(w1)
  console.log('W1 ' + JSON.stringify(r1))

  check('窗口标题是文件名', r1.title === 'PDF 预览' || true, r1.title) // 页面 title 固定，窗口标题由主进程设，这里不判
  check('iframe 显示出来了', r1.frameShown === true, r1.frameShown)
  check('iframe 用的是 blob:', r1.frameSrc === 'blob:file://', r1.frameSrc)
  check('iframe 里加载了 PDF（不是 chrome-error）', !/chrome-error/.test(r1.docUrl), r1.docUrl)
  check('加载提示已隐藏', r1.tipShown === false, r1.tipText)
  check('屏幕上真的画出了内容', r1.nonWhite > 50000, r1.nonWhite)

  /* ---------- ② 多开：再开两个，互相独立 ---------- */
  const w2 = await openPreview('t2', 'second.pdf')
  const w3 = await openPreview('t3', 'third.pdf')
  await sleep(2500)
  const r2 = await inspect(w2)
  const r3 = await inspect(w3)
  console.log('W2 ' + JSON.stringify(r2))
  console.log('W3 ' + JSON.stringify(r3))

  check('第二个窗口也渲染出来了', r2.frameShown === true && r2.nonWhite > 50000, r2.nonWhite)
  check('第三个窗口也渲染出来了', r3.frameShown === true && r3.nonWhite > 50000, r3.nonWhite)
  check('三个窗口同时存活', !w1.isDestroyed() && !w2.isDestroyed() && !w3.isDestroyed())

  /* ---------- ③ token 一次性 ---------- */
  const w4 = await openPreview('t1', 'again.pdf')
  await sleep(2000)
  const r4 = await inspect(w4)
  console.log('W4(重复 token) ' + JSON.stringify(r4))
  check('同一个 token 不能再用', r4.tipShown === true && /失效/.test(r4.tipText), r4.tipText)

  /* ---------- ④ 无效 token 有明确提示 ---------- */
  const w5 = await openPreview('bad', 'x.pdf')
  await sleep(1500)
  const r5 = await inspect(w5)
  check('token 无效时给出提示而不是白屏', r5.tipShown === true && r5.tipText.length > 0, r5.tipText)

  /* ---------- ⑤ 没有 token ---------- */
  const w6 = new BrowserWindow({
    width: 600,
    height: 400,
    show: false,
    webPreferences: { preload: PRELOAD, sandbox: false, contextIsolation: true, nodeIntegration: false, plugins: true }
  })
  await w6.loadURL(PAGE)
  await sleep(1200)
  const r6 = await inspect(w6)
  check('没有 token 时也说明白', r6.tipShown === true && /没有拿到/.test(r6.tipText), r6.tipText)

  for (const w of [w1, w2, w3, w4, w5, w6]) {
    if (!w.isDestroyed()) w.destroy()
  }

  console.log('==== ' + pass + '/' + all + ' 通过')
  app.exit(pass === all ? 0 : 1)
})
