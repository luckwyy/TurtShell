import SftpClient from 'ssh2-sftp-client'
import { pipeline } from 'node:stream/promises'
import type { Readable, Writable } from 'node:stream'
import fs from 'node:fs'
import os from 'node:os'
import nodePath from 'node:path'
import { CONNECT_CANCEL_MSG, CONNECT_TIMEOUT_MS, CONNECT_TIMEOUT_MSG } from '../shared/connect'
import { decodeText, encodeText, sniffText, type Eol, type TextEncoding, type TextMeta } from './textprobe'

/** 读原始字节的结果：超限是正常分支，用 tooLarge 表达而不是抛错 */
export interface ReadBinaryResult {
  tooLarge: boolean
  size: number
  /** 当前上限，界面提示里要用 */
  limit: number
  data: Buffer | null
}

/**
 * 打开文件准备编辑的结果。
 * text 为 false 时 content 一定是空串，reason 说明为什么不能编辑（二进制 / 太大）。
 */
export interface OpenTextResult {
  text: boolean
  reason?: string
  size: number
  encoding: TextEncoding
  eol: Eol
  content: string
}

/**
 * 流式传输的分块大小。
 *
 * 原来用的是 fastGet / fastPut，它们会并发发多个读请求来掩盖 RTT，吞吐略高，
 * 但**没有任何取消入口**。换成单流之后，靠把 highWaterMark 调大
 * （一次多带点数据、少几次往返）把这部分差距补回来。
 * 512KB 在局域网/普通公网上都合适，再大反而会因为单块等待而让进度条一顿一顿的。
 */
const CHUNK = 512 * 1024

/**
 * 传输被用户取消。
 *
 * 单独一个类型而不是普通 Error，是因为上层要区别对待：
 * 取消是**用户的正常动作**，不该按失败处理（不弹错误提示、不清空已传字节、
 * 也不该把半截文件留在本地/远端）。
 */
export class TransferAborted extends Error {
  constructor() {
    super('已取消')
    this.name = 'TransferAborted'
  }
}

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
  /** 修改时间，毫秒时间戳（已统一换算，0 表示服务器没给） */
  modifyTime: number
  /** 已格式化的本地时间文本，界面直接显示 */
  modifyText: string
  isDir: boolean
  rights: string
}

export interface TransferProgress {
  id: string
  name: string
  direction: 'up' | 'down'
  total: number
  transferred: number
  /** queued：已在队列中等待（批量下载超过并发上限时）；cancelled：用户主动取消 */
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled'
  error?: string
  startedAt: number
  /** 本地落点：下载完成后用于「打开所在位置」 */
  localPath?: string
  /** 目录传输：文件总数 / 已完成文件数 */
  filesTotal?: number
  filesDone?: number
  /** 目录传输：正在传输的相对路径 */
  current?: string
}

/** 目录下载结果：needConfirm 为 true 表示目标已存在，需调用方确认后带 overwrite 重试 */
export interface DownloadDirResult {
  needConfirm: boolean
  target: string
  files: number
  bytes: number
}

/** 远程路径拼接，统一使用 POSIX 分隔符 */
export function joinRemote(dir: string, name: string): string {
  if (!dir || dir === '/') return '/' + name
  return dir.replace(/\/+$/, '') + '/' + name
}

/**
 * 排序器复用：字符串比较时每次都调 localeCompare(name, 'zh-CN') 会反复构建 collator，
 * 几千个条目的排序会因此白耗几百毫秒。numeric 让 file2 排在 file10 前面。
 */
const nameCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

/**
 * ssh2-sftp-client 的 list() 已经把 SFTP 的 mtime（秒）乘了 1000，回来的是毫秒。
 * 这里再乘一次会得到 5 位数的年份（57210-07-11），所以统一按毫秒处理，
 * 同时保留秒值兜底（小于 1e11 视为秒），避免上游换成别的实现时又错一次。
 */
function toMs(t: number): number {
  if (!t || !Number.isFinite(t)) return 0
  return t < 1e11 ? t * 1000 : t
}

function formatTime(t: number): string {
  const ms = toMs(t)
  if (!ms) return '-'
  const d = new Date(ms)
  const y = d.getFullYear()
  // 时间戳明显不合理时宁可不显示，也不要给出 57210 年这种假数据
  if (y < 1970 || y > 2200) return '-'
  const p = (n: number) => String(n).padStart(2, '0')
  return `${y}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function rightsText(rights?: { user?: string; group?: string; other?: string }): string {
  const conv = (r?: string) =>
    r ? r.replace(/r/g, 'r').replace(/w/g, 'w').replace(/x/g, 'x') : '---'
  if (!rights) return '---------'
  return conv(rights.user) + conv(rights.group) + conv(rights.other)
}

/** 把 ssh2 的原始报错翻译成能看懂的话 */
function translateError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err)
  if (/ETIMEDOUT|Timed out while waiting for handshake/i.test(msg))
    return '连接超时：请检查 IP / 端口是否可达、服务器是否放行该端口'
  if (/ECONNREFUSED/i.test(msg)) return '端口拒绝连接：该端口上没有 SSH 服务在监听'
  if (/EHOSTUNREACH|ENETUNREACH/i.test(msg)) return '网络不可达：IP 地址是否正确、是否在同一网络'
  if (/All configured authentication methods failed/i.test(msg))
    return '认证失败：用户名或密码不正确'
  if (/ENOTFOUND|getaddrinfo/i.test(msg)) return '域名解析失败：请确认 IP 地址填写正确'
  if (/No such file|ENOENT/i.test(msg)) return '文件或目录不存在'
  if (/Permission denied/i.test(msg)) return '权限不足：当前账号对该路径无操作权限'
  if (/Failure/i.test(msg)) return '服务器拒绝了该操作（可能同名文件已存在或无权限）'
  if (/No response from server/i.test(msg))
    return '服务器长时间无响应，连接很可能已断开，请重新连接后再操作'
  if (/Not connected/i.test(msg)) return '连接已断开，请重新连接服务器'
  if (/ECONNRESET|EPIPE|socket hang up/i.test(msg))
    return '网络连接被中断，请重新连接服务器后再操作'
  return msg
}

export class SftpService {
  private client: SftpClient | null = null
  /**
   * 撤销原因：外部（渲染层倒计时归零、用户点取消）要求放弃这次连接。
   * 记下来是为了报错时能说清是「我们主动撤销的」，而不是笼统的连接失败。
   */
  private abortReason: string | null = null
  /** connect() 等待期间用来立即掐断的回调 */
  private abortHook: (() => void) | null = null
  private emit: (p: TransferProgress) => void
  private seq = 0
  /**
   * 进行中的传输任务 → 中断函数。
   *
   * 为什么需要这个表：`fastGet` / `fastPut` 是阻塞到底的调用，库本身没有取消入口，
   * 一旦开始就只能等它传完。而用户点「取消」期待的是**立刻停**（尤其是传一个几 GB 的包），
   * 所以改成自己接读写流，把 destroy 交给这里存着的函数。
   */
  private aborts = new Map<string, () => void>()

  constructor(emit: (p: TransferProgress) => void) {
    this.emit = emit
  }

  get connected(): boolean {
    return this.client !== null
  }

  private need(): SftpClient {
    if (!this.client) throw new Error('尚未连接服务器')
    return this.client
  }

  /**
   * 撤销一次正在进行的连接。
   *
   * 倒计时归零或用户点「取消连接」时由主进程调用。
   * 掐掉底层 socket，让等待中的 connect() 立刻以 reason 收场。
   */
  abortConnect(reason: string): void {
    if (this.abortReason) return
    this.abortReason = reason
    this.abortHook?.()
  }

  async connect(opts: ConnectOptions): Promise<void> {
    await this.disconnect()
    // 撤销指令可能比 connect() 早到一步（比如渲染层秒数先归零）
    if (this.abortReason) throw new Error(this.abortReason)

    const c = new SftpClient('remote-file-manager')
    /** 「是我们主动掐的」——有它才报撤销类的话，而不是翻译后的连接错误 */
    let reason: string | null = null

    const kill = (why: string): void => {
      reason = why
      try {
        // 握手没完成时 ssh2 还没有可用的 end()，只能 destroy 掉底层 socket
        c.client?.destroy?.()
      } catch {
        /* ignore */
      }
    }

    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false
        let timer: ReturnType<typeof setTimeout> | undefined
        const finish = (ok: boolean, err?: unknown): void => {
          if (settled) return
          settled = true
          if (timer) clearTimeout(timer)
          if (ok) resolve()
          else reject(err instanceof Error ? err : new Error(String(err)))
        }

        // 总预算 30 秒。ssh2 的 readyTimeout 只管 TCP 建连 + 握手，
        // SFTP 子系统协商那一步它管不着，得在外面再兜一层底。
        timer = setTimeout(() => {
          kill(CONNECT_TIMEOUT_MSG)
          finish(false, new Error(CONNECT_TIMEOUT_MSG))
        }, CONNECT_TIMEOUT_MS)

        // 外部撤销（倒计时归零、用户点取消）走这里
        this.abortHook = (): void => {
          kill(this.abortReason ?? CONNECT_CANCEL_MSG)
          finish(false, new Error(reason ?? CONNECT_CANCEL_MSG))
        }

        c.connect({
          host: opts.host,
          port: opts.port,
          username: opts.username,
          password: opts.password,
          // 比外层预算大 5 秒：让 30 秒这道总闸统一接管超时报错，
          // 免得握手超时先触发，倒计时还没走完就跳出另一套说法
          readyTimeout: CONNECT_TIMEOUT_MS + 5000,
          retries: 0,
          // 每 15 秒发一次 SSH keepalive，连续 3 次无响应（约 45 秒）判定链路已死。
          // 既能防止路由器/NAT 因长时间无流量回收会话，也能及时发现自己掉线。
          keepaliveInterval: 15000,
          keepaliveCountMax: 3
        }).then(
          () => finish(true),
          (e) => finish(false, e)
        )
      })
    } catch (err) {
      try {
        await c.end()
      } catch {
        /* ignore */
      }
      this.abortHook = null
      throw new Error(reason ?? translateError(err))
    }
    this.abortHook = null
    this.client = c
  }

  async disconnect(): Promise<void> {
    // 连接都要断了，还挂着的传输不可能完成，先把它们的流放开
    for (const fn of [...this.aborts.values()]) {
      try {
        fn()
      } catch {
        /* ignore */
      }
    }
    this.aborts.clear()
    if (this.client) {
      try {
        await this.client.end()
      } catch {
        /* ignore */
      }
      this.client = null
    }
  }

  async list(dir: string): Promise<RemoteEntry[]> {
    const c = this.need()
    const items = await c.list(dir)
    return items
      .filter((i) => i.name !== '.' && i.name !== '..')
      .map((i) => ({
        name: i.name,
        type: i.type,
        size: typeof i.size === 'number' ? i.size : 0,
        modifyTime: toMs(i.modifyTime ?? 0),
        modifyText: formatTime(i.modifyTime ?? 0),
        isDir: i.type === 'd',
        rights: rightsText(i.rights)
      }))
      .sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
        return nameCollator.compare(a.name, b.name)
      })
  }

  async mkdir(remotePath: string): Promise<void> {
    await this.need().mkdir(remotePath, true)
  }

  async rename(from: string, to: string): Promise<void> {
    await this.need().rename(from, to)
  }

  async exists(remotePath: string): Promise<boolean> {
    try {
      await this.need().stat(remotePath)
      return true
    } catch {
      return false
    }
  }

  async isDirectory(remotePath: string): Promise<boolean> {
    const st = await this.need().stat(remotePath)
    return !!st.isDirectory
  }

  /**
   * 远程「复制」的兜底实现：SFTP 逐文件搬运。
   * 正常情况下复制走服务端 `cp -a`（见 fileops.ts），只有服务器没有 shell
   * 或 cp 不可用时才落到这里。为了不吃内存，用「下载到临时文件再上传」的方式。
   */
  async copyDeep(from: string, target: string): Promise<void> {
    const c = this.need()
    const st = await c.stat(from)
    if (st.isDirectory) {
      await this.ensureRemoteDir(c, target)
      const items = await c.list(from)
      for (const item of items) {
        if (item.name === '.' || item.name === '..') continue
        await this.copyDeep(joinRemote(from, item.name), joinRemote(target, item.name))
      }
      return
    }
    const tmpDir = await fs.promises.mkdtemp(nodePath.join(os.tmpdir(), 'rfm-copy-'))
    const local = nodePath.join(tmpDir, 'blob')
    try {
      await c.fastGet(from, local)
      await c.fastPut(local, target)
    } finally {
      await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  /** 在线编辑允许的最大文件尺寸 */
  static readonly MAX_EDIT_BYTES = 2 * 1024 * 1024

  /**
   * 预览允许的最大文件尺寸。
   *
   * 比编辑上限放宽很多（PDF 几 MB 很常见），但也不能无限：
   * 字节要经 IPC 从主进程送到渲染层（结构化克隆），几十 MB 会明显卡顿，
   * 而且整份文件都躺在内存里。超过就走「下载到本地再看」。
   */
  static readonly MAX_PREVIEW_BYTES = 20 * 1024 * 1024

  /**
   * 读取原始字节（预览用）。
   *
   * 与 openText 分开：那条路会做二进制探测、还有 2MB 上限，
   * 拿它读 PDF 只会得到「这不是文本」。
   *
   * 超过上限不抛错，而是返回 tooLarge —— 调用方要据此**改为下载**，
   * 这是正常分支，不该当异常处理。
   */
  async readBinary(
    remotePath: string,
    maxBytes: number = SftpService.MAX_PREVIEW_BYTES
  ): Promise<ReadBinaryResult> {
    const c = this.need()
    const st = await c.stat(remotePath)
    const size = typeof st.size === 'number' ? st.size : 0
    if (size > maxBytes) {
      return { tooLarge: true, size, limit: maxBytes, data: null }
    }
    const raw = await c.get(remotePath)
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw))
    return { tooLarge: false, size: buf.length, limit: maxBytes, data: buf }
  }

  /**
   * 打开文件准备编辑。
   *
   * 不靠扩展名判断「是不是文本」——.conf / .ini / .env / .sh 都是文本，
   * 反过来 .bin / .dat 也可能是。这里读出来按字节判断，判不出来就明确告诉调用方
   * 「这是二进制，去下载吧」，而不是硬塞进编辑器让用户看到一屏乱码再存坏它。
   *
   * 同时把编码与换行风格一并带回去，保存时按原样写回（见 writeText）。
   */
  async openText(remotePath: string): Promise<OpenTextResult> {
    const c = this.need()
    const st = await c.stat(remotePath)
    const size = typeof st.size === 'number' ? st.size : 0
    // 太大就不读了：读进来也编辑不动，还占内存
    if (size > SftpService.MAX_EDIT_BYTES) {
      return {
        text: false,
        reason: `文件 ${(size / 1024 / 1024).toFixed(2)} MB，超过 2 MB 在线编辑上限`,
        size,
        encoding: 'utf-8',
        eol: 'lf',
        content: ''
      }
    }
    if (size === 0) {
      return { text: true, size, encoding: 'utf-8', eol: 'lf', content: '' }
    }

    const raw = await c.get(remotePath)
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw))
    const meta = sniffText(buf)
    if (!meta.text) {
      return {
        text: false,
        reason: meta.reason ?? '不是文本文件',
        size,
        encoding: meta.encoding,
        eol: meta.eol,
        content: ''
      }
    }
    return {
      text: true,
      size,
      encoding: meta.encoding,
      eol: meta.eol,
      content: decodeText(buf, meta)
    }
  }

  /**
   * 按打开时的编码与换行风格写回。
   *
   * 少了这一步就会出现「只是想改一行配置，结果整个文件的编码/换行被换掉」：
   * GBK 的配置文件存成 UTF-8 之后服务读不了，CRLF 存成 LF 之后
   * 某些脚本（尤其是 Windows 传上去的 .sh）会直接跑不起来。
   */
  async writeText(remotePath: string, content: string, meta: TextMeta): Promise<void> {
    await this.need().put(encodeText(content, meta), remotePath)
  }

  async createEmptyFile(remotePath: string): Promise<void> {
    await this.need().put(Buffer.from('', 'utf8'), remotePath)
  }

  async remove(remotePath: string, isDir: boolean): Promise<void> {
    const c = this.need()
    if (isDir) await c.rmdir(remotePath, true)
    else await c.delete(remotePath)
  }

  /** 递归统计一个本地路径的总字节数 */
  private async measure(localPath: string): Promise<number> {
    const st = await fs.promises.lstat(localPath)
    if (st.isFile()) return st.size
    if (!st.isDirectory()) return 0
    let sum = 0
    const entries = await fs.promises.readdir(localPath)
    for (const e of entries) sum += await this.measure(nodePath.join(localPath, e))
    return sum
  }

  private async ensureRemoteDir(c: SftpClient, dir: string): Promise<void> {
    try {
      const st = await c.stat(dir)
      if (st.isDirectory) return
    } catch {
      /* not exist, create below */
    }
    await c.mkdir(dir, true)
  }

  /* ---------------- 可取消的传输 ---------------- */

  /**
   * 取消一条进行中的传输。
   *
   * 只处理「正在跑」的；还在排队的那种由 DownloadQueue 直接从队列里摘掉，
   * 根本轮不到这里（也不会占用任何流）。
   */
  cancelTransfer(taskId: string): boolean {
    const fn = this.aborts.get(taskId)
    if (!fn) return false
    // 先摘掉再触发：中断函数里如果又回调到这里不会死循环
    this.aborts.delete(taskId)
    try {
      fn()
    } catch {
      /* ignore */
    }
    return true
  }

  /** 是否还有可取消的传输（界面轮询用不到，诊断用） */
  get activeTransfers(): number {
    return this.aborts.size
  }

  /**
   * 把一个流搬到另一个流，过程中可被 cancelTransfer 打断。
   *
   * 用流而不是 fastGet / fastPut，就是为了拿到可 destroy 的句柄：
   * 取消时两端一起 destroy，读不会继续，写不会残留半个文件句柄。
   *
   * 结束条件用 `ws` 的 finish / close：源读完时 pipe 会 end 目标流，
   * 目标流落盘完成才算这条传输真的成功。
   */
  private copyStream(
    taskId: string,
    rs: NodeJS.ReadableStream & { destroy: (err?: Error) => void },
    ws: NodeJS.WritableStream & { destroy: (err?: Error) => void },
    onBytes: (n: number) => void
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false
      const settle = (err?: Error): void => {
        if (settled) return
        settled = true
        this.aborts.delete(taskId)
        rs.removeListener('data', onData)
        if (err) reject(err)
        else resolve()
      }
      const onData = (chunk: Buffer): void => onBytes(chunk.length)
      rs.on('data', onData)

      const onAbort = (): void => {
        // 先置位再 destroy：destroy 会以 ERR_STREAM_PREMATURE_CLOSE 结束 pipeline，
        // 那个错误没有意义，这里已经按「用户取消」定性了
        settle(new TransferAborted())
        for (const st of [rs, ws]) {
          try {
            st.destroy()
          } catch {
            /* ignore */
          }
        }
      }
      this.aborts.set(taskId, onAbort)

      /*
       * 用 pipeline 而不是手写 pipe + 'close'：
       * - 手写时「传完」的判据得自己挑，挑 close 在 autoClose:false 时会永远等不到，
       *   挑 finish 又不保证远端文件句柄已经关掉；
       * - pipeline 负责「成功时两端都收尾、失败时把所有流销毁」，
       *   远端写失败（比如磁盘满）也会走到 catch 里，不会静默丢数据。
       */
      void pipeline(rs as unknown as Readable, ws as unknown as Writable).then(
        () => settle(),
        (err: Error) => settle(err)
      )
    })
  }

  /** 上传：支持文件与文件夹（文件夹递归，保留目录结构与空目录） */
  async upload(localPaths: string[], remoteDir: string): Promise<void> {
    const c = this.need()
    for (const localPath of localPaths) {
      const id = `t${++this.seq}`
      const name = nodePath.basename(localPath)
      const total = await this.measure(localPath).catch(() => 0)
      const task: TransferProgress = {
        id,
        name,
        direction: 'up',
        total,
        transferred: 0,
        status: 'running',
        startedAt: Date.now()
      }
      this.emit({ ...task })
      let base = 0
      try {
        base = await this.uploadEntry(c, localPath, remoteDir, task, base)
        task.status = 'done'
        task.transferred = task.total
        this.emit({ ...task })
      } catch (err) {
        if (err instanceof TransferAborted) {
          task.status = 'cancelled'
          task.error = ''
          this.emit({ ...task })
          // 用户取消了这一项，就不再继续传它后面的同级项
          break
        }
        task.status = 'error'
        task.error = translateError(err)
        this.emit({ ...task })
      }
    }
  }

  private async uploadEntry(
    c: SftpClient,
    localPath: string,
    remoteDir: string,
    task: TransferProgress,
    base: number
  ): Promise<number> {
    const st = await fs.promises.lstat(localPath)
    if (st.isDirectory()) {
      const remoteTarget = joinRemote(remoteDir, nodePath.basename(localPath))
      await this.ensureRemoteDir(c, remoteTarget)
      const entries = await fs.promises.readdir(localPath)
      let acc = base
      for (const e of entries) {
        acc = await this.uploadEntry(c, nodePath.join(localPath, e), remoteTarget, task, acc)
      }
      return acc
    }
    if (!st.isFile()) return base

    const remoteFile = joinRemote(remoteDir, nodePath.basename(localPath))
    let last = 0
    const rs = fs.createReadStream(localPath, { highWaterMark: CHUNK })
    const ws = c.createWriteStream(remoteFile)
    try {
      await this.copyStream(task.id, rs, ws, (n) => {
        task.transferred = base + n
        const now = Date.now()
        if (now - last < 150) return
        last = now
        this.emit({ ...task })
      })
    } catch (err) {
      // 上传取消/失败：远端留着的半个文件要删掉，否则下次覆盖前它是个残缺文件
      if (err instanceof TransferAborted) {
        await c.delete(remoteFile).catch(() => undefined)
      }
      throw err
    }
    const next = base + st.size
    task.transferred = next
    this.emit({ ...task })
    return next
  }

  /** 下载单个文件到本地（taskId 由下载队列传入，用于先占位再更新同一条任务） */
  async downloadFile(remotePath: string, localPath: string, taskId?: string): Promise<void> {
    const c = this.need()
    const st = await c.stat(remotePath)
    const size = typeof st.size === 'number' ? st.size : 0
    const task: TransferProgress = {
      id: taskId ?? `t${++this.seq}`,
      name: nodePath.basename(remotePath),
      direction: 'down',
      total: size,
      transferred: 0,
      status: 'running',
      startedAt: Date.now(),
      localPath
    }
    this.emit({ ...task })

    let last = 0
    try {
      const rs = c.createReadStream(remotePath, { highWaterMark: CHUNK })
      const ws = fs.createWriteStream(localPath)
      await this.copyStream(task.id, rs, ws, (n) => {
        task.transferred += n
        const now = Date.now()
        if (now - last < 150) return
        last = now
        this.emit({ ...task })
      })
      task.status = 'done'
      task.transferred = task.total
      this.emit({ ...task })
    } catch (err) {
      await this.failOrCancel(task, err, () => fs.promises.rm(localPath, { force: true }))
      throw new Error(task.error ?? '下载失败')
    }
  }

  /**
   * 传输出错时的收尾：区分「用户取消」与「真的失败」。
   *
   * 取消要做的额外动作是**清掉半截产物**——一个传了一半的文件留在那里，
   * 用户下次看到会以为是完整的，比没有更糟。
   */
  private async failOrCancel(
    task: TransferProgress,
    err: unknown,
    cleanup: () => Promise<unknown> | void
  ): Promise<void> {
    if (err instanceof TransferAborted) {
      await Promise.resolve(cleanup()).catch(() => undefined)
      task.status = 'cancelled'
      task.error = ''
      task.current = ''
      this.emit({ ...task })
      return
    }
    task.status = 'error'
    task.error = translateError(err)
    this.emit({ ...task })
  }

  /**
   * 下载整个目录到本地（递归）。
   * 与旧的「传完一个文件才动一次进度」不同：先扫一遍目录拿到文件清单与总字节，
   * 再逐个文件传、按字节上报，大文件也有实时进度的。
   * 目标目录已存在且 overwrite=false 时不动任何文件，直接把冲突回给调用方确认。
   */
  async downloadDir(
    remotePath: string,
    localDir: string,
    overwrite = false,
    taskId?: string
  ): Promise<DownloadDirResult> {
    const c = this.need()
    const baseName = nodePath.basename(remotePath) || 'root'
    const target = nodePath.join(localDir, baseName)

    if (!overwrite && fs.existsSync(target)) {
      return { needConfirm: true, target, files: 0, bytes: 0 }
    }

    const task: TransferProgress = {
      id: taskId ?? `t${++this.seq}`,
      name: baseName,
      direction: 'down',
      total: 0,
      transferred: 0,
      status: 'running',
      startedAt: Date.now(),
      localPath: target,
      filesTotal: 0,
      filesDone: 0,
      current: '正在统计文件…'
    }
    this.emit({ ...task })

    /*
     * 目标目录是不是本次新建的：取消时要清理，但**只能删自己建的**。
     * 覆盖下载一个已存在的目录、中途取消，如果无脑 rm -r，
     * 会把用户原本就在那儿的文件一起删掉 —— 那比留下半截文件严重得多。
     */
    let createdByUs = false
    try {
      const dirs: string[] = []
      const files: { rel: string; size: number }[] = []
      await this.scanTree(c, remotePath, '', dirs, files)

      task.total = files.reduce((s, f) => s + f.size, 0)
      task.filesTotal = files.length
      task.current = files.length ? files[0].rel : ''
      this.emit({ ...task })

      createdByUs = !fs.existsSync(target)
      await fs.promises.mkdir(target, { recursive: true })
      for (const d of dirs) {
        await fs.promises.mkdir(nodePath.join(target, ...d.split('/')), { recursive: true })
      }

      let done = 0
      let last = 0
      for (const f of files) {
        const remote = joinRemote(remotePath, f.rel)
        const local = nodePath.join(target, ...f.rel.split('/'))
        task.current = f.rel
        const base = done
        const rs = c.createReadStream(remote, { highWaterMark: CHUNK })
        const ws = fs.createWriteStream(local)
        await this.copyStream(task.id, rs, ws, (n) => {
          task.transferred = base + n
          const now = Date.now()
          if (now - last < 150) return
          last = now
          this.emit({ ...task })
        })
        done += f.size
        task.transferred = done
        task.filesDone = (task.filesDone ?? 0) + 1
        this.emit({ ...task })
      }

      task.status = 'done'
      task.total = done
      task.transferred = done
      task.current = ''
      this.emit({ ...task })
      return { needConfirm: false, target, files: files.length, bytes: done }
    } catch (err) {
      // 取消时清掉本次新建的半个目录树；原有的目录一律不碰
      await this.failOrCancel(task, err, () =>
        createdByUs ? fs.promises.rm(target, { recursive: true, force: true }) : undefined
      )
      throw new Error(task.error ?? '下载失败')
    }
  }

  /** 递归收集相对路径：目录结构（含空目录）与文件清单 */
  private async scanTree(
    c: SftpClient,
    remoteDir: string,
    rel: string,
    dirs: string[],
    files: { rel: string; size: number }[]
  ): Promise<void> {
    const items = await c.list(remoteDir)
    for (const item of items) {
      if (item.name === '.' || item.name === '..') continue
      const childRel = rel ? `${rel}/${item.name}` : item.name
      const childRemote = joinRemote(remoteDir, item.name)
      if (item.type === 'd') {
        dirs.push(childRel)
        await this.scanTree(c, childRemote, childRel, dirs, files)
      } else {
        files.push({ rel: childRel, size: typeof item.size === 'number' ? item.size : 0 })
      }
    }
  }
}
