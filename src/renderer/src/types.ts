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
  status: 'queued' | 'running' | 'done' | 'error'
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
