import type { RemoteShell } from './remote-exec'
import { posixBasename, q } from './util'
import { captureLaunch, isProtectedProc, killProcess, type KillResult } from './procs'
import { addClosed, listClosed, makeRecord, removeClosed, type ClosedProc } from './closed-store'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export interface KillOutcome {
  kill: KillResult
  /** 关成功后记下来的那条（可一键重跑）；没成功则为 null */
  record: ClosedProc | null
}

/** 生成一个短 id：够区分记录，又不会长到影响命令行阅读 */
function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
}

/**
 * 关闭一个进程，并在关闭**之前**把它的启动信息记下来。
 *
 * 顺序很关键：先抓现场再动手。杀完再抓就什么都抓不到了
 * （/proc/<pid> 已经不存在），「一键重新运行」也就无从谈起。
 *
 * sshd 这类进程在抓现场之前就被拦下：它承载着当前这条 SSH 连接，
 * 关掉等于自己把自己踢下线，而且没有别的入口能连回去。
 */
export async function killAndRemember(shell: RemoteShell, key: string, pid: number): Promise<KillOutcome> {
  if (!Number.isInteger(pid) || pid <= 1) throw new Error('进程号不合法')

  const info = await captureLaunch(shell, pid)
  const names = [info.argv[0] ?? '', info.exe ?? '', info.file ?? ''].map((p) => posixBasename(p))
  if (names.some((n) => isProtectedProc(n, pid))) {
    throw new Error(
      `进程 ${pid}（${posixBasename(info.argv[0] || info.file || 'sshd')}）是远程连接服务，` +
        `关闭它会立刻断开当前连接并且无法再连回来，已禁止关闭。`
    )
  }

  const kill = await killProcess(shell, pid)
  if (!kill.ok) return { kill, record: null }

  const record = makeRecord(info, newId())
  addClosed(key, record)
  return { kill, record }
}

export interface RelaunchResult {
  pid: number
  /** 启动后进程是否仍活着 */
  alive: boolean
  /** 启动日志尾部，失败时用于排查 */
  output: string
}

/**
 * 一键重新运行：把记录里的命令原样执行一遍。
 *
 * 成功（进程起来且没有立刻退出）才把记录删掉 —— 起失败还留着，
 * 用户可以改完脚本再点一次，不会因为一次失败就丢了重跑的依据。
 */
export async function relaunch(shell: RemoteShell, key: string, id: string): Promise<RelaunchResult> {
  const rec = listClosed(key).find((r) => r.id === id)
  if (!rec) throw new Error('找不到这条记录（可能已经被删除）')
  if (!rec.relaunchable || !rec.runCommand) {
    throw new Error('这条记录没有可执行的启动命令（关闭时没能读到它的命令行），只能手动启动')
  }

  const r = await shell.exec(rec.runCommand, 20000)
  const pidStr = (r.stdout.match(/__PID__:(\d+)/) || [])[1]
  const pid = pidStr ? Number(pidStr) : 0
  if (!pid) {
    throw new Error(r.stderr.trim() || '启动失败：没有取到进程号，可能该账号无权在它原来的目录里执行')
  }

  // 等一小会儿再确认：语法错误、端口没释放之类会立刻退出
  await sleep(900)
  const chk = await shell.exec(`kill -0 ${pid} 2>/dev/null && echo ALIVE || echo DEAD`, 8000)
  const alive = /ALIVE/.test(chk.stdout)
  const logPath = `/tmp/rfm-restart-${id}.log`
  const tail = await shell.exec(`tail -c 1200 ${q(logPath)} 2>/dev/null`, 8000)
  const output = tail.stdout.trim()

  if (!alive) {
    return { pid, alive, output }
  }
  removeClosed(key, id)
  return { pid, alive, output }
}
