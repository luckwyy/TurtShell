import { contextBridge, ipcRenderer, webUtils } from 'electron'

export interface ConnectOptions {
  host: string
  port: number
  username: string
  password: string
}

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
  /** 会话的可读名称，面板上直接显示，免得再去查一次 */
  label?: string
  name: string
  direction: 'up' | 'down'
  total: number
  transferred: number
  /** queued：已在队列中等待（批量下载超过并发上限时） */
  status: 'queued' | 'running' | 'done' | 'error'
  error?: string
  startedAt: number
  localPath?: string
  filesTotal?: number
  filesDone?: number
  current?: string
}

/** 目录下载：needConfirm=true 表示本地已有同名目录，需确认后再带 overwrite 重试 */
export interface DownloadDirResult {
  needConfirm: boolean
  target: string
  files: number
  bytes: number
}

/** 批量下载：needConfirm=true 时 conflicts 列出本地已存在的同名项 */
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
  passwordEnc?: string
  passwordPlain?: string
}

export interface PerlProcess {
  pid: number
  ppid: number
  file: string
  cmd: string
  ports: string
  daemon: boolean
  uptime: string
  tty: string
}

export interface PerlRunOptions {
  /** 指定监听端口；不填则按脚本默认端口启动 */
  port?: number | null
  /** true = `daemon -l http://*:PORT`（Mojolicious）；false = 裸端口号 */
  mojo?: boolean
  /** 追加的自定义参数 */
  extra?: string
}

export interface PerlRunResult {
  pid: number
  log: string
  alive: boolean
  output: string
}

export interface PerlKillResult {
  /** 根进程是否已结束 */
  ok: boolean
  /** 实际结束的进程号（含子孙进程） */
  killed: number[]
  /** 其中的子孙进程号（不含根进程） */
  children: number[]
  /** 仍然存活的进程号 */
  survivors: number[]
}

export interface PerlDiag {
  system: string
  ps: { cmd: string; code: number | null; out: string; err: string; matched: number }[]
  ports: { cmd: string; out: string }[]
  rows: PerlProcess[]
}

export interface PortRow {
  port: number
  addr: string
  proto: string
  pid: number
  ppid: number
  proc: string
  /** 正在运行的文件：脚本取绝对路径，普通程序取可执行文件路径；读不到为 '' */
  file: string
  user: string
  uptime: string
  cmd: string
}

export interface PortResult {
  rows: PortRow[]
  source: string
  restricted: boolean
}

export interface OpLogFile {
  name: string
  /** 服务器上的完整绝对路径 */
  path: string
  uuid: string
  startedAt: string
  host: string
  user: string
  size: number
  mtime: number
  lines: number
}

/** 服务器状态快照：容量单位统一 MB，cpuPercent 为 -1 表示没采到 */
export interface SysStatus {
  memTotalMB: number
  memUsedMB: number
  cpuPercent: number
  diskTotalMB: number
  diskUsedMB: number
  diskMount: string
  at: number
}

/** 终端窗口尺寸（列数 / 行数），对应 PTY 的 pty-req 参数 */
export interface TerminalSize {
  cols: number
  rows: number
}

export interface OpLogList {
  dir: string
  degraded: boolean
  current: string
  files: OpLogFile[]
  error: string
}

export type Envelope<T> = { ok: true; data: T } | { ok: false; error: string }

/**
 * 所有与某台服务器相关的调用，第一个参数都是会话 id（sid）。
 * 标签页关闭后主进程里那条会话就被销毁了，再用旧 sid 调会得到「该连接已关闭」。
 */
const api = {
  connect: (sid: string, opts: ConnectOptions & { label?: string }) =>
    ipcRenderer.invoke('sftp:connect', sid, opts) as Promise<Envelope<{ label: string }>>,
  disconnect: (sid: string) =>
    ipcRenderer.invoke('sftp:disconnect', sid) as Promise<Envelope<void>>,
  list: (sid: string, dir: string) =>
    ipcRenderer.invoke('sftp:list', sid, dir) as Promise<Envelope<RemoteEntry[]>>,
  mkdir: (sid: string, p: string) =>
    ipcRenderer.invoke('sftp:mkdir', sid, p) as Promise<Envelope<void>>,
  rename: (sid: string, from: string, to: string) =>
    ipcRenderer.invoke('sftp:rename', sid, from, to) as Promise<Envelope<void>>,
  remove: (sid: string, p: string, isDir: boolean) =>
    ipcRenderer.invoke('sftp:remove', sid, p, isDir) as Promise<Envelope<void>>,
  moveEntry: (sid: string, from: string, destDir: string) =>
    ipcRenderer.invoke('fs:move', sid, from, destDir) as Promise<Envelope<string>>,
  copyEntry: (sid: string, from: string, destDir: string) =>
    ipcRenderer.invoke('fs:copy', sid, from, destDir) as Promise<Envelope<string>>,
  readText: (sid: string, p: string) =>
    ipcRenderer.invoke('sftp:readText', sid, p) as Promise<
      Envelope<{ content: string; size: number; utf8: boolean }>
    >,
  writeText: (sid: string, p: string, content: string) =>
    ipcRenderer.invoke('sftp:writeText', sid, p, content) as Promise<Envelope<void>>,
  createFile: (sid: string, p: string) =>
    ipcRenderer.invoke('sftp:createFile', sid, p) as Promise<Envelope<void>>,
  upload: (sid: string, paths: string[], remoteDir: string) =>
    ipcRenderer.invoke('sftp:upload', sid, paths, remoteDir) as Promise<Envelope<void>>,
  downloadFile: (sid: string, remotePath: string) =>
    ipcRenderer.invoke('sftp:downloadFile', sid, remotePath) as Promise<
      Envelope<{ localPath: string } | null>
    >,
  downloadDir: (
    sid: string,
    remotePath: string,
    opts?: { localDir?: string; overwrite?: boolean }
  ) =>
    ipcRenderer.invoke('sftp:downloadDir', sid, remotePath, opts) as Promise<
      Envelope<DownloadDirResult | null>
    >,
  /** 在本机文件管理器里显示下载结果 */
  revealPath: (p: string) => ipcRenderer.invoke('app:revealPath', p) as Promise<Envelope<boolean>>,
  /* ---------- 批量下载（每会话最多 5 个并行，其余排队） ---------- */
  pickDownloadFolder: () =>
    ipcRenderer.invoke('download:pickFolder') as Promise<Envelope<string | null>>,
  downloadBatch: (
    sid: string,
    items: { path: string; isDir: boolean }[],
    localDir: string,
    overwrite = false
  ) =>
    ipcRenderer.invoke('download:batch', sid, items, localDir, overwrite) as Promise<
      Envelope<BatchDownloadResult>
    >,
  pickFiles: () => ipcRenderer.invoke('dialog:pickFiles') as Promise<Envelope<string[]>>,
  pickFolders: () => ipcRenderer.invoke('dialog:pickFolders') as Promise<Envelope<string[]>>,
  /** 系统剪贴板里复制的文件 / 文件夹的本地绝对路径（没有文件时为空数组） */
  clipboardFiles: () => ipcRenderer.invoke('clipboard:files') as Promise<Envelope<string[]>>,
  /** 读剪贴板里的纯文本（终端右键「粘贴」用） */
  clipboardText: () => ipcRenderer.invoke('clipboard:text') as Promise<Envelope<string>>,
  /** 把文本写进剪贴板（终端右键「复制」用） */
  clipboardWriteText: (text: string) =>
    ipcRenderer.invoke('clipboard:text:write', text) as Promise<Envelope<void>>,
  listConnections: () => ipcRenderer.invoke('conn:list') as Promise<Envelope<SavedConnection[]>>,
  saveConnection: (conn: SavedConnection & { password?: string; remember?: boolean }) =>
    ipcRenderer.invoke('conn:save', conn) as Promise<Envelope<string>>,
  deleteConnection: (id: string) => ipcRenderer.invoke('conn:delete', id) as Promise<Envelope<boolean>>,
  getPassword: (id: string) => ipcRenderer.invoke('conn:password', id) as Promise<Envelope<string>>,
  /* ---------- 应用信息 ---------- */
  appVersion: () =>
    ipcRenderer.invoke('app:version') as Promise<
      Envelope<{ version: string; electron: string }>
    >,
  /* ---------- Perl 后台进程 ---------- */
  perlList: (sid: string) =>
    ipcRenderer.invoke('perl:list', sid) as Promise<Envelope<PerlProcess[]>>,
  perlRun: (sid: string, remotePath: string, opts?: PerlRunOptions) =>
    ipcRenderer.invoke('perl:run', sid, remotePath, opts) as Promise<Envelope<PerlRunResult>>,
  perlKill: (sid: string, pid: number) =>
    ipcRenderer.invoke('perl:kill', sid, pid) as Promise<Envelope<PerlKillResult>>,
  perlDiag: (sid: string) => ipcRenderer.invoke('perl:diag', sid) as Promise<Envelope<PerlDiag>>,
  /* ---------- TCP 监听端口 ---------- */
  netList: (sid: string) => ipcRenderer.invoke('net:list', sid) as Promise<Envelope<PortResult>>,
  /* ---------- 服务器状态（内存 / CPU / 存储） ---------- */
  sysStatus: (sid: string) => ipcRenderer.invoke('sys:status', sid) as Promise<Envelope<SysStatus>>,
  /* ---------- 交互式终端（PTY） ---------- */
  termOpen: (sid: string, termId: string, size: TerminalSize) =>
    ipcRenderer.invoke('term:open', sid, termId, size) as Promise<
      Envelope<{ reused: boolean }>
    >,
  termWrite: (sid: string, termId: string, data: string) =>
    ipcRenderer.invoke('term:write', sid, termId, data) as Promise<Envelope<void>>,
  termResize: (sid: string, termId: string, size: TerminalSize) =>
    ipcRenderer.invoke('term:resize', sid, termId, size) as Promise<Envelope<void>>,
  termClose: (sid: string, termId: string) =>
    ipcRenderer.invoke('term:close', sid, termId) as Promise<Envelope<void>>,
  /* ---------- 服务器端操作日志 ---------- */
  logList: (sid: string) => ipcRenderer.invoke('log:list', sid) as Promise<Envelope<OpLogList>>,
  logRead: (sid: string, name: string) =>
    ipcRenderer.invoke('log:read', sid, name) as Promise<
      Envelope<{ content: string; size: number; truncated: boolean }>
    >,
  /** 拖拽进来的 File 对象 → 本地绝对路径（Electron 32+ 必须用这个） */
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
  onTransfer: (cb: (p: TransferProgress) => void) => {
    const handler = (_e: unknown, p: TransferProgress): void => cb(p)
    ipcRenderer.on('transfer:progress', handler)
    return () => ipcRenderer.removeListener('transfer:progress', handler)
  },
  /** 终端输出：带 sid 与 termId，多终端并存时各自只收自己的 */
  onTermData: (cb: (p: { sid: string; termId: string; data: string }) => void) => {
    const handler = (_e: unknown, p: { sid: string; termId: string; data: string }): void =>
      cb(p)
    ipcRenderer.on('term:data', handler)
    return () => ipcRenderer.removeListener('term:data', handler)
  },
  /** 终端会话结束（用户 exit 或连接断开） */
  onTermExit: (
    cb: (p: { sid: string; termId: string; code: number | null; reason: string }) => void
  ) => {
    const handler = (
      _e: unknown,
      p: { sid: string; termId: string; code: number | null; reason: string }
    ): void => cb(p)
    ipcRenderer.on('term:exit', handler)
    return () => ipcRenderer.removeListener('term:exit', handler)
  },
  /** 终端出错 */
  onTermError: (cb: (p: { sid: string; termId: string; error: string }) => void) => {
    const handler = (_e: unknown, p: { sid: string; termId: string; error: string }): void => cb(p)
    ipcRenderer.on('term:error', handler)
    return () => ipcRenderer.removeListener('term:error', handler)
  }
}

contextBridge.exposeInMainWorld('api', api)

export type Api = typeof api
