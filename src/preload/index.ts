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
  /** 脚本文件名 */
  file: string
  /** 运行文件的绝对路径 */
  path: string
  /** 进程名（脚本名优先） */
  proc: string
  cmd: string
  /** 监听端口，多个用逗号分隔 */
  ports: string
  /** 监听协议，与 ports 同序 */
  proto: string
  /** 监听地址，与 ports 同序 */
  addr: string
  /** 运行账号 */
  user: string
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

/** 文本编码：保存时按原样写回 */
export type TextEncoding = 'utf-8' | 'utf-8-bom' | 'gb18030' | 'latin1'
/** 换行风格 */
export type TextEol = 'lf' | 'crlf'

export interface TextMeta {
  encoding: TextEncoding
  eol: TextEol
}

/**
 * 打开文件准备编辑的结果。
 * text 为 false 表示这不是文本（或者大到编辑不了），调用方应该改为下载。
 */
export interface OpenTextResult extends TextMeta {
  text: boolean
  reason?: string
  size: number
  content: string
}

/** 一个监听 socket 的三元组 */
export interface ProcSocket {
  port: number
  proto: string
  addr: string
}

/** 端口快照里的一个监听者 */
export interface SocketOwner {
  port: number
  proto: string
  addr: string
  pid: number
  proc: string
  file: string
}

/** 记录当前的状态：free = 端口空着可运行；conflict = 端口被别人占了 */
export type ClosedState = 'free' | 'conflict'

export interface Occupier {
  pid: number
  proc: string
  file: string
  port: number
  proto: string
}

/** 「已关闭运行的进程」里的一条记录 */
export interface ClosedProc {
  id: string
  at: number
  pid: number
  sockets: ProcSocket[]
  file: string
  cmd: string
  cwd: string
  /** 一键运行命令：展示的与实际执行的完全同一条 */
  runCommand: string
  /** 连命令行都没读到就没法重跑 */
  relaunchable: boolean
  /** 当前状态（由主进程按实时端口快照算出来） */
  state?: ClosedState
  /** conflict 时：占着原端口的是谁 */
  occupiedBy?: Occupier[]
}

/** 已关闭进程列表：records 是仍需展示的，recovered 是已自动清理的 */
export interface ClosedListResult {
  records: ClosedProc[]
  recovered: ClosedProc[]
}

/** 关闭进程的结果：kill 是过程，record 是记下来的重跑依据 */
export interface ProcKillResult extends PerlKillResult {
  record: ClosedProc | null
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
  /** 无控制终端 = 后台常驻 */
  daemon: boolean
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

/**
 * 连接策略：倒计时总秒数 + 两条提示文案。
 *
 * 从主进程取，渲染层不自己抄一份数字，避免两边对不上。
 */
export interface ConnectPolicy {
  /** 倒计时总秒数 */
  timeoutSec: number
  /** 倒计时归零时的提示 */
  timeoutMsg: string
  /** 用户主动取消时的提示 */
  cancelMsg: string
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
  /** 撤销一次正在进行的连接（倒计时归零 / 用户点取消） */
  cancelConnect: (sid: string, reason: string) =>
    ipcRenderer.invoke('sftp:cancelConnect', sid, reason) as Promise<Envelope<void>>,
  /** 连接策略：倒计时秒数与提示文案 */
  connectPolicy: () =>
    ipcRenderer.invoke('app:connectPolicy') as Promise<Envelope<ConnectPolicy>>,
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
  /** 打开一个独立的 PDF 预览窗口（可多开）。tooLarge 为 true 时应改为下载 */
  openPdfWindow: (sid: string, p: string, name: string) =>
    ipcRenderer.invoke('preview:openPdf', sid, p, name) as Promise<
      Envelope<{ tooLarge: boolean; size: number; limit: number }>
    >,
  /** 预览窗口凭 token 取一次文件字节 */
  previewGet: (token: string) =>
    ipcRenderer.invoke('preview:get', token) as Promise<
      Envelope<{ name: string; size: number; data: Uint8Array }>
    >,
  /** 读取原始字节（PDF 预览用）。tooLarge 为 true 时应改为下载 */
  readBinary: (sid: string, p: string) =>
    ipcRenderer.invoke('sftp:readBinary', sid, p) as Promise<
      Envelope<{ tooLarge: boolean; size: number; limit: number; data: Uint8Array | null }>
    >,
  openText: (sid: string, p: string) =>
    ipcRenderer.invoke('sftp:openText', sid, p) as Promise<Envelope<OpenTextResult>>,
  writeText: (sid: string, p: string, content: string, meta: TextMeta) =>
    ipcRenderer.invoke('sftp:writeText', sid, p, content, meta) as Promise<Envelope<void>>,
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
  /** 取消一条传输任务（排队中或进行中都可以） */
  cancelTransfer: (sid: string, taskId: string) =>
    ipcRenderer.invoke('transfer:cancel', sid, taskId) as Promise<
      Envelope<{ cancelled: boolean; wasQueued: boolean }>
    >,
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
    ipcRenderer.invoke('perl:kill', sid, pid) as Promise<Envelope<ProcKillResult>>,
  perlDiag: (sid: string) => ipcRenderer.invoke('perl:diag', sid) as Promise<Envelope<PerlDiag>>,
  /* ---------- 传输层端口 ---------- */
  netList: (sid: string) => ipcRenderer.invoke('net:list', sid) as Promise<Envelope<PortResult>>,
  netKill: (sid: string, pid: number) =>
    ipcRenderer.invoke('net:kill', sid, pid) as Promise<Envelope<ProcKillResult>>,
  /* ---------- 已关闭运行的进程 ---------- */
  closedList: (sid: string) =>
    ipcRenderer.invoke('closed:list', sid) as Promise<Envelope<ClosedListResult>>,
  closedRun: (sid: string, id: string) =>
    ipcRenderer.invoke('closed:run', sid, id) as Promise<
      Envelope<{ pid: number; alive: boolean; output: string }>
    >,
  closedRemove: (sid: string, id: string) =>
    ipcRenderer.invoke('closed:remove', sid, id) as Promise<Envelope<{ removed: boolean }>>,
  closedClear: (sid: string) =>
    ipcRenderer.invoke('closed:clear', sid) as Promise<Envelope<{ removed: number }>>,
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
