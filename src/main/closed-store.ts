import { app } from 'electron'
import fs from 'node:fs'
import nodePath from 'node:path'
import type { LaunchInfo, ProcSocket } from './procs'
import { buildRunCommand, canRelaunch, fileOfLaunch } from './procs'

/**
 * 「已关闭运行的进程」的记录。
 *
 * 为什么必须在这里存下来：用户关掉一个进程之后，往往过一会儿又想把它起回来。
 * 这时候 ps 里已经没有它了，`/proc/<pid>/cmdline` 也没了 —— **信息只可能来自关闭前的那一瞬间**。
 * 所以关进程之前先把 argv、cwd、监听端口抓下来，连同一条可直接执行的命令一起存好，
 * 「一键重新运行」才有东西可执行，而不是让用户自己回忆当初怎么起的。
 *
 * 存在磁盘上（按服务器身份分组）：断开重连、甚至重开应用之后这些记录还在，
 * 否则「关错了想恢复」这个场景根本救不回来。
 */
export interface ClosedProc {
  id: string
  /** 关闭时间戳 */
  at: number
  /** 原进程号，仅供辨认（pid 会被系统复用，不能靠它重连） */
  pid: number
  /** 原端口 / 协议 / 监听地址；关闭时它占着的 socket */
  sockets: ProcSocket[]
  /** 运行文件的绝对路径 */
  file: string
  /** 原始命令行 */
  cmd: string
  /** 工作目录 */
  cwd: string
  /** 可直接执行的一键运行命令（展示的与实际执行的完全同一条） */
  runCommand: string
  /** 能否重跑：连 argv 都拿不到的记录只能看不能点 */
  relaunchable: boolean
}

interface StoreFile {
  /** 服务器身份（用户名@主机:端口）→ 记录列表 */
  [server: string]: ClosedProc[]
}

/** 每个服务器最多留这么多条，防止文件无限长 */
const MAX_PER_SERVER = 100

function filePath(): string {
  return nodePath.join(app.getPath('userData'), 'closed-procs.json')
}

function readAll(): StoreFile {
  try {
    const raw = fs.readFileSync(filePath(), 'utf-8')
    const data = JSON.parse(raw)
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {}
    return data as StoreFile
  } catch {
    return {}
  }
}

function writeAll(data: StoreFile): void {
  try {
    fs.writeFileSync(filePath(), JSON.stringify(data, null, 2), 'utf-8')
  } catch {
    /* 写不进去不影响关进程本身，界面下次刷新看不到而已 */
  }
}

/** 服务器身份：与终端历史使用同一套写法，同一台机器能对上 */
export function serverKey(username: string, host: string, port: number): string {
  return `${username}@${host}:${port}`
}

/** 把关闭前的现场信息转成一条记录 */
export function makeRecord(info: LaunchInfo, id: string): ClosedProc {
  // 日志落在 /tmp 下、文件名带 id：不同记录互不覆盖，出问题还能去看它启动时报了什么
  const logPath = `/tmp/rfm-restart-${id}.log`
  return {
    id,
    at: Date.now(),
    pid: info.pid,
    sockets: info.sockets,
    file: fileOfLaunch(info),
    cmd: info.cmd,
    cwd: info.cwd || '/',
    runCommand: buildRunCommand(info, logPath),
    relaunchable: canRelaunch(info)
  }
}

export function listClosed(key: string): ClosedProc[] {
  return readAll()[key] ?? []
}

export function addClosed(key: string, rec: ClosedProc): void {
  const all = readAll()
  const list = [rec, ...(all[key] ?? [])]
  all[key] = list.slice(0, MAX_PER_SERVER)
  writeAll(all)
}

/** 重跑成功后把这条记录删掉（同一端口不该留两条一样的） */
export function removeClosed(key: string, id: string): boolean {
  const all = readAll()
  const list = all[key] ?? []
  const next = list.filter((r) => r.id !== id)
  if (next.length === list.length) return false
  if (next.length > 0) all[key] = next
  else delete all[key]
  writeAll(all)
  return true
}

export function clearClosed(key: string): number {
  const all = readAll()
  const n = (all[key] ?? []).length
  delete all[key]
  writeAll(all)
  return n
}
