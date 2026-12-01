export interface RemoteEntry {
  name: string
  type: string
  size: number
  modifyTime: number
  modifyText: string
  isDir: boolean
  rights: string
}

export interface TransferProgress {
  id: string
  /** 所属会话（标签页）；多台服务器并存时靠它区分进度条归属 */
  sid?: string
  /** 会话的可读名称 */
  label?: string
  name: string
  direction: 'up' | 'down'
  total: number
  transferred: number
  /** queued：已在队列中等待（批量下载超过并发上限时） */
  /** cancelled：用户主动取消（不是失败） */
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled'
  error?: string
  startedAt: number
  /** 本地落点（下载完成后可定位） */
  localPath?: string
  /** 目录下载：文件总数 / 已完成数 / 当前文件 */
  filesTotal?: number
  filesDone?: number
  current?: string
}

export interface DownloadDirResult {
  needConfirm: boolean
  target: string
  files: number
  bytes: number
}

export interface BatchDownloadResult {
  needConfirm: boolean
  conflicts: string[]
  queued: number
  total: number
}

export interface SavedConnection {
  id: string
  label: string
  host: string
  port: number
  username: string
}

/** 服务器端操作日志文件（一个会话一个 UUID.txt） */
export interface OpLogFile {
  name: string
  /** 服务器上的完整绝对路径（实际日志目录 + 文件名） */
  path: string
  uuid: string
  startedAt: string
  host: string
  user: string
  size: number
  mtime: number
  lines: number
}

/**
 * 一个打开着的连接（一个标签页）。
 * sid 是主进程会话池的键：关掉标签页后这条会话就销毁了，旧 sid 再调会报「该连接已关闭」。
 */
export interface SessionInfo {
  sid: string
  /** 显示在标签上的名字：优先用连接备注，其次 用户名@主机 */
  label: string
  host: string
  port: number
  username: string
  /** 对应的已保存连接 id（没保存过为空串） */
  connId: string
}

/**
 * 服务器状态快照。
 *
 * 容量统一是 MB（用户要求的展示单位，主进程侧就已换算好，渲染层不再二次换算）；
 * cpuPercent 为 -1 表示本次没采到（非 Linux 或 /proc/stat 不可读），界面显示「—」。
 */
export interface SysStatus {
  memTotalMB: number
  memUsedMB: number
  cpuPercent: number
  diskTotalMB: number
  diskUsedMB: number
  diskMount: string
  at: number
}


/* ---------- 文本编辑 ---------- */

/**
 * 文本编码。渲染层单独定义一份，不走 `import type` 去引 preload：
 * 渲染进程的 vite root 是 src/renderer，跨目录引用在开发模式下会被 fs.allow 拦下。
 * 这几个名字与 preload 里的一一对应，改的时候两边一起改。
 */
export type TextEncoding = 'utf-8' | 'utf-8-bom' | 'gb18030' | 'latin1'

/** 换行风格：保存时要还原成文件原本的写法 */
export type TextEol = 'lf' | 'crlf'

/* ---------- 进程 ---------- */

/** 一个监听 socket 的三元组 */
export interface ProcSocket {
  port: number
  proto: string
  addr: string
}

/** 端口快照里的一个监听者（主进程按它判断记录是否已恢复 / 冲突） */
export interface SocketOwner {
  port: number
  proto: string
  addr: string
  pid: number
  proc: string
  file: string
}

/** 记录状态：free = 原端口空着，可运行；conflict = 原端口被别人占着 */
export type ClosedState = 'free' | 'conflict'

/** conflict 时占着原端口的进程 */
export interface Occupier {
  pid: number
  proc: string
  file: string
  port: number
  proto: string
}

/**
 * 「已关闭运行的进程」里的一条记录。
 *
 * 关键在 runCommand：它是关闭前从 /proc/<pid>/cmdline + cwd 还原出来的完整命令，
 * 点「一键运行」执行的就是这一条。没有它就没法重跑——进程一死，它的启动参数就没了。
 */
export interface ClosedProc {
  id: string
  at: number
  pid: number
  sockets: ProcSocket[]
  file: string
  cmd: string
  cwd: string
  runCommand: string
  relaunchable: boolean
  /** 主进程按实时端口快照算出来的状态 */
  state?: ClosedState
  /** conflict 时：谁占着原端口 */
  occupiedBy?: Occupier[]
}

/** 已关闭进程列表：records 仍需展示；recovered 是已被自动清理的（服务已在运行） */
export interface ClosedListResult {
  records: ClosedProc[]
  recovered: ClosedProc[]
}

/** 关闭进程的结果：kill 是过程，record 是记下来的重跑依据 */
export interface ProcKillResult {
  ok: boolean
  killed: number[]
  children: number[]
  survivors: number[]
  record: ClosedProc | null
}

/** 终端窗口尺寸（列数 / 行数） */
export interface TerminalSize {
  cols: number
  rows: number
}

export function humanSize(bytes: number): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let v = bytes
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}
