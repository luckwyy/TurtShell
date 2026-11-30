/**
 * 安装完成后自检：Electron 的二进制到底有没有下载下来。
 *
 * ---------- 为什么要这个脚本 ----------
 *
 * `npm install` 时，electron 包自己的 postinstall 会去下载一份 ~160MB 的
 * 运行时压缩包。这一步**经常因为网络抖动中断**（连接被重置、超时）。
 *
 * 麻烦的是 npm 会把 postinstall 的失败**吞掉**：
 *   `added 383 packages in 45s` —— 退出码 0，一切看起来很成功，
 *   但 `node_modules/electron/dist/` 根本不存在，`path.txt` 是空的。
 *
 * 症状是等到 `npm run dev` 才炸：
 *   Error: Electron uninstall
 *   TypeError: terminated
 *     at Fetch.onAborted (node:internal/deps/undici/undici:11350:53)
 *     at getElectronPath (.../node_modules/electron/index.js:43:13)
 *
 * 这个脚本在依赖装完之后跑一遍：缺文件就自动重下（带重试），
 * 免得用户对着 "Electron uninstall" 一头雾水。
 *
 * ---------- 手动修复 ----------
 *
 *   npm run fix:electron
 *
 * 等价于删掉 electron 包重装它的 postinstall：
 *   node node_modules/electron/install.js
 */

const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const electronDir = path.join(root, 'node_modules', 'electron')
const distDir = path.join(electronDir, 'dist')

/** 重试次数与每次之间的等待秒数（网络抖动通常重试一次就好） */
const MAX_ATTEMPTS = 3
const RETRY_DELAY_MS = 3000

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 判断 Electron 运行时是否就位 */
function isInstalled() {
  // 1) path.txt 要存在且非空（内容是 exe 文件名，如 electron.exe）
  let exeName = ''
  try {
    exeName = fs.readFileSync(path.join(electronDir, 'path.txt'), 'utf-8').trim()
  } catch {
    return false
  }
  if (!exeName) return false

  // 2) 对应的可执行文件必须真的在
  return fs.existsSync(path.join(distDir, exeName))
}

function runInstall() {
  const script = path.join(electronDir, 'install.js')
  if (!fs.existsSync(script)) {
    console.error('[ensure-electron] 找不到 node_modules/electron/install.js')
    console.error('[ensure-electron] 请先删除 node_modules 目录，再重新执行 npm install')
    return false
  }
  const r = spawnSync(process.execPath, [script], {
    cwd: electronDir,
    stdio: 'inherit',
    env: process.env
  })
  return r.status === 0
}

async function main() {
  // electron 包都没装进来（可能是 npm ci --ignore-scripts），交给用户自己处理
  if (!fs.existsSync(electronDir)) {
    console.warn('[ensure-electron] node_modules/electron 不存在，跳过检查')
    return
  }

  if (isInstalled()) {
    console.log('[ensure-electron] Electron 运行时已就绪')
    return
  }

  console.warn('[ensure-electron] 未找到 Electron 运行时，开始下载（约 160MB，请耐心等待）…')

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (attempt > 1) {
      console.warn(`[ensure-electron] 第 ${attempt} 次尝试（上次下载中断）…`)
      await sleep(RETRY_DELAY_MS)
    }
    if (runInstall() && isInstalled()) {
      console.log('[ensure-electron] Electron 运行时安装完成')
      return
    }
  }

  console.error('')
  console.error('[ensure-electron] ============================================================')
  console.error('[ensure-electron] Electron 运行时下载失败（网络原因，与本项目代码无关）')
  console.error('[ensure-electron] 请在网络稳定时手动重试：')
  console.error('[ensure-electron]     npm run fix:electron')
  console.error('[ensure-electron] 或直接手动执行：')
  console.error('[ensure-electron]     node node_modules/electron/install.js')
  console.error('[ensure-electron] 国内网络建议确认 .npmrc 里的 electron_mirror 生效')
  console.error('[ensure-electron] ============================================================')
  console.error('')
  // 让 npm install 以非零码退出，别再「假装成功」
  process.exitCode = 1
}

main().catch((err) => {
  console.error('[ensure-electron] 检查脚本异常：', err)
  process.exitCode = 1
})
