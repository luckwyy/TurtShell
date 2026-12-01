import type { RemoteShell } from './remote-exec'
import { posixBasename, q } from './util'
import { captureLaunch, isProtectedProc, killProcess, type KillResult } from './procs'
import { addClosed, listClosed, makeRecord, removeClosed, type ClosedProc } from './closed-store'
import { describeOccupiers, evaluateClosed, type ClosedEvaluation } from './closed-state'
import { listPorts } from './net'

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

/**
 * 取「已关闭进程」列表，并顺手清掉已经恢复的那些。
 *
 * 恢复的判据是**端口**（见 closed-state.ts）：用户没用「一键运行」、
 * 而是自己在终端里把手动起了起来，只要那个端口又被同一个文件监听，
 * 这条记录的目标就已经达成，留着只会让人以为服务还停着。
 *
 * 采集放在这里做（而不是渲染层）：判断要的是真实的端口快照，
 * 让界面去猜只会猜错，还得再来回传一次数据。
 */
export async function listClosedEvaluated(
  shell: RemoteShell,
  key: string
): Promise<ClosedEvaluation> {
  const recs = listClosed(key)
  // 一条都没有就不必去跑 ss / ps 了
  if (recs.length === 0) return { records: [], recovered: [] }

  const { rows } = await listPorts(shell)
  const ev = evaluateClosed(recs, rows)
  for (const r of ev.recovered) removeClosed(key, r.id)
  return ev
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

  /*
   * 起之前先看端口。
   *
   * 界面上的按钮虽然会按快照置灰，但快照和点击之间隔着几秒（面板 5 秒刷一次），
   * 足够用户手动把一个服务起起来。这时候如果照旧执行，脚本会 bind 失败退出，
   * 用户看到的是「启动失败 + 一段 Perl 报错」，得自己从日志里读出「端口被占」。
   * 在这里直接说清楚，比让他看日志省事得多。
   */
  if (rec.sockets.length > 0) {
    const { rows } = await listPorts(shell)
    const ev = evaluateClosed([rec], rows)
    const conflicted = ev.records.find((r) => r.state === 'conflict')
    if (conflicted && conflicted.occupiedBy.length > 0) {
      const ports = [...new Set(conflicted.occupiedBy.map((o) => `${o.port}/${o.proto}`))].join('、')
      throw new Error(
        `端口 ${ports} 已被 ${describeOccupiers(conflicted.occupiedBy)} 占用，无法重新启动。` +
          `如果那个进程就是你要恢复的服务，这条记录已经没有用了，可以直接删掉。`
      )
    }
    if (ev.recovered.some((r) => r.id === id)) {
      throw new Error('这个服务已经在运行（原端口已被同一程序重新监听），记录已清理，无需再次启动。')
    }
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
