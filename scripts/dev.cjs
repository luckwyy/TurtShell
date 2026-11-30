/**
 * 开发模式启动器。
 *
 * ---------- 为什么需要它 ----------
 *
 * 某些环境（CI 工具、部分 Node 版本管理器、某些 IDE 的终端）会在
 * 全局环境里注入 `ELECTRON_RUN_AS_NODE=1`。这个变量会让
 * `electron.exe` **以纯 Node 的方式启动**（当成 node.exe 用），
 * 于是主进程里 `require('electron')` 返回的是 undefined，
 * 一启动就炸：
 *
 *   TypeError: Cannot read properties of undefined (reading 'setPath')
 *
 * 这个变量对「我们想跑 Electron 应用」的场景毫无意义，只有害处。
 * 所以这里在启动前把它清掉。
 *
 * 顺带做两件事：
 * 1. 检查 Electron 运行时在不在（不在就提示怎么修）；
 * 2. 把 dev 的输出保留在终端里，出错时能直接看到堆栈。
 */

const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const electronDir = path.join(root, 'node_modules', 'electron')

/** Electron 运行时是否就位 */
function electronReady() {
  try {
    const exeName = fs.readFileSync(path.join(electronDir, 'path.txt'), 'utf-8').trim()
    return !!exeName && fs.existsSync(path.join(electronDir, 'dist', exeName))
  } catch {
    return false
  }
}

if (!fs.existsSync(electronDir)) {
  console.error('[dev] 还没安装依赖，请先执行：npm install')
  process.exit(1)
}

if (!electronReady()) {
  console.error('')
  console.error('[dev] ============================================================')
  console.error('[dev] Electron 运行时缺失（node_modules/electron/dist 不存在）')
  console.error('[dev] 这是下载中断造成的，不是代码问题。请执行：')
  console.error('[dev]     npm run fix:electron')
  console.error('[dev] ============================================================')
  console.error('')
  process.exit(1)
}

// 清掉会让 electron.exe 退化成纯 node 的环境变量
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

// Windows 下 electron 是 .cmd 包装脚本，得用 shell 才能正确解析
const isWin = process.platform === 'win32'
const child = spawn('npm', ['run', 'dev:raw'], {
  cwd: root,
  env,
  stdio: 'inherit',
  shell: isWin
})

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal)
  else process.exit(code ?? 0)
})
