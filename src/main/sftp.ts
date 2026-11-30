import SftpClient from 'ssh2-sftp-client'
import fs from 'node:fs'
import os from 'node:os'
import nodePath from 'node:path'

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
  /** queued：已在队列中等待（批量下载超过并发上限时） */
  status: 'queued' | 'running' | 'done' | 'error'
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
  private emit: (p: TransferProgress) => void
  private seq = 0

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

  async connect(opts: ConnectOptions): Promise<void> {
    await this.disconnect()
    const c = new SftpClient('remote-file-manager')
    try {
      await c.connect({
        host: opts.host,
        port: opts.port,
        username: opts.username,
        password: opts.password,
        readyTimeout: 20000,
        retries: 0,
        // 每 15 秒发一次 SSH keepalive，连续 3 次无响应（约 45 秒）判定链路已死。
        // 既能防止路由器/NAT 因长时间无流量回收会话，也能及时发现自己掉线。
        keepaliveInterval: 15000,
        keepaliveCountMax: 3
      })
    } catch (err) {
      try {
        await c.end()
      } catch {
        /* ignore */
      }
      throw new Error(translateError(err))
    }
    this.client = c
  }

  async disconnect(): Promise<void> {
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

  async readText(
    remotePath: string
  ): Promise<{ content: string; size: number; utf8: boolean }> {
    const c = this.need()
    const st = await c.stat(remotePath)
    const size = typeof st.size === 'number' ? st.size : 0
    if (size > SftpService.MAX_EDIT_BYTES) {
      throw new Error(
        `文件大小 ${(size / 1024 / 1024).toFixed(2)} MB，超过 2 MB 在线编辑上限，请先下载到本地修改`
      )
    }
    const raw = await c.get(remotePath)
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw))
    let utf8 = true
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(buf)
    } catch {
      utf8 = false
    }
    return { content: buf.toString('utf8').replace(/^\uFEFF/, ''), size, utf8 }
  }

  async writeText(remotePath: string, content: string): Promise<void> {
    await this.need().put(Buffer.from(content, 'utf8'), remotePath)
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
    await c.fastPut(localPath, remoteFile, {
      step: (transferred: number) => {
        const now = Date.now()
        if (now - last < 150) return
        last = now
        task.transferred = base + transferred
        this.emit({ ...task })
      }
    })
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
      await c.fastGet(remotePath, localPath, {
        step: (transferred: number) => {
          const now = Date.now()
          if (now - last < 150) return
          last = now
          task.transferred = transferred
          this.emit({ ...task })
        }
      })
      task.status = 'done'
      task.transferred = task.total
      this.emit({ ...task })
    } catch (err) {
      task.status = 'error'
      task.error = translateError(err)
      this.emit({ ...task })
      throw new Error(task.error)
    }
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

    try {
      const dirs: string[] = []
      const files: { rel: string; size: number }[] = []
      await this.scanTree(c, remotePath, '', dirs, files)

      task.total = files.reduce((s, f) => s + f.size, 0)
      task.filesTotal = files.length
      task.current = files.length ? files[0].rel : ''
      this.emit({ ...task })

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
        await c.fastGet(remote, local, {
          step: (transferred: number) => {
            const now = Date.now()
            if (now - last < 150) return
            last = now
            task.transferred = base + transferred
            this.emit({ ...task })
          }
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
      task.status = 'error'
      task.error = translateError(err)
      this.emit({ ...task })
      throw new Error(task.error)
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
