import crypto from 'node:crypto'
import type { RemoteShell } from './remote-exec'
import { q } from './util'

/**
 * 服务器端操作日志。
 *
 * 设计要点：
 * 1. 一个「会话」= 一个日志文件，文件名是随机 UUID（形如 3f2a...-....txt），
 *    避免可猜测、可冲突、可被同名覆盖；同一会话内所有操作按时间追加。
 * 2. 文件首行写固定标记 `#RFM-LOG`，并带上 uuid / 开始时间 / host / user。
 *    这是「服务器重启、客户端重启后还能认出哪些是我的日志」的关键：
 *    只靠目录不够（可能混入别人的文件），只靠文件名不够（UUID 无规律），
 *    所以列表时逐个读首行做标记校验，凡带标记的才是本程序的日志。
 * 3. 目录优先用系统日志目录 /var/log/remote-file-manager；
 *    非 root 账号通常没有写权限，此时回退到用户主目录下的 .remote-file-manager/logs，
 *    保证「一定能记下来」，并在界面上把实际目录显示出来。
 * 4. 所有写操作串行排队，避免并发 exec 导致行序错乱；
 *    日志失败一律静默（不能因为记不了日志就让用户的文件操作失败）。
 */

export const LOG_MARK = '#RFM-LOG'
const PRIMARY_DIR = '/var/log/remote-file-manager'
const FALLBACK_REL = '.remote-file-manager/logs'
const READ_LIMIT = 2 * 1024 * 1024

export interface OpLogFile {
  /** 文件名（uuid.txt） */
  name: string
  /** 服务器上的完整绝对路径（实际目录 + 文件名），界面上可复制 */
  path: string
  /** 去掉扩展名后的 uuid */
  uuid: string
  /** 首行记录的会话开始时间（服务器本地时间） */
  startedAt: string
  host: string
  user: string
  size: number
  /** 最后写入时间（秒级时间戳） */
  mtime: number
  /** 总行数 */
  lines: number
}

export interface OpLogList {
  /** 实际使用的日志目录 */
  dir: string
  /** true = 因权限不足回退到了用户主目录 */
  degraded: boolean
  /** 当前会话的日志文件名，界面用来标注「本次」 */
  current: string
  files: OpLogFile[]
  /** 无法写日志时的原因，空串表示正常 */
  error: string
}

const clean = (v: string): string =>
  String(v ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\|/g, '¦')
    .slice(0, 300)

export class OpLogger {
  private dir = ''
  private file = ''
  private uuid = ''
  private degraded = false
  private error = ''
  /** 写操作串行队列 */
  private queue: Promise<void> = Promise.resolve()
  /** 会话建立（探目录 + 建文件）的完成信号，写操作排在它之后 */
  private ready: Promise<void> = Promise.resolve()

  constructor(
    private shell: RemoteShell,
    private host: string,
    private user: string
  ) {}

  get sessionFile(): string {
    return this.file ? this.file.split('/').pop() || '' : ''
  }

  /** 决定日志目录：优先系统日志目录，不可写则回退主目录 */
  private async resolveDir(): Promise<string> {
    const probe =
      `d=${q(PRIMARY_DIR)}; ` +
      `if mkdir -p "$d" 2>/dev/null && [ -w "$d" ]; then echo "P|$d"; exit 0; fi; ` +
      `f="$HOME/${FALLBACK_REL}"; ` +
      `if mkdir -p "$f" 2>/dev/null && [ -w "$f" ]; then echo "F|$f"; exit 0; fi; ` +
      `echo "N|"`
    const r = await this.shell.exec(probe, 15000)
    const line = r.stdout.trim().split('\n').pop() || ''
    const [flag, path] = line.split('|')
    if (flag === 'P' && path) {
      this.degraded = false
      return path
    }
    if (flag === 'F' && path) {
      this.degraded = true
      return path
    }
    throw new Error('服务器上找不到可写的日志目录（既不能写系统日志目录，也不能写用户主目录）')
  }

  /**
   * 建立本次会话的日志文件。失败不抛出，记录原因后由界面提示。
   * 调用方无需 await：后续 write() 会自动排队等它完成，
   * 这样建日志（要另开一条 Shell 会话）不会拖慢用户感知的连接速度。
   */
  async begin(): Promise<void> {
    this.ready = this.doBegin()
    return this.ready
  }

  private async doBegin(): Promise<void> {
    try {
      this.dir = await this.resolveDir()
      this.uuid = crypto.randomUUID()
      const name = `${this.uuid}.txt`
      const full = `${this.dir}/${name}`
      const header = `printf '%s | %s | %s | %s | %s\\n' ${q(`${LOG_MARK} v1`)} ${q(this.uuid)} "$(date '+%Y-%m-%d %H:%M:%S')" ${q(`host=${this.host}`)} ${q(`user=${this.user}`)} > ${q(full)}`
      const r = await this.shell.exec(header, 15000)
      if (r.code !== 0) throw new Error(r.stderr.trim() || '日志文件创建失败')
      // 日志里有服务器路径与账号信息，收紧权限（失败不影响使用）
      await this.shell
        .exec(`chmod 600 ${q(full)} 2>/dev/null || true`, 8000)
        .catch(() => undefined)
      this.file = full
      this.error = ''
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err)
    }
  }

  /** 追加一条操作记录。永不抛出 */
  write(op: string, target: string, result: string, ms: number, note = ''): void {
    const run = async (): Promise<void> => {
      // 会话还没建好就等它；建失败（file 为空）则直接丢弃
      await this.ready
      if (!this.file) return
      const args = [clean(op), clean(target), clean(result), `${ms}ms`, clean(note)]
        .map(q)
        .join(' ')
      const cmd = `printf '%s | %s | %s | %s | %s | %s\\n' "$(date '+%Y-%m-%d %H:%M:%S')" ${args} >> ${q(this.file)} 2>/dev/null || true`
      await this.shell.exec(cmd, 8000).catch(() => undefined)
    }
    // 排队执行，保证行序与操作顺序一致；单条失败不影响后续
    this.queue = this.queue.then(run, run)
  }

  /** 等队列里的日志都写完（断开连接前调用） */
  async flush(): Promise<void> {
    try {
      await this.ready
      await this.queue
    } catch {
      /* ignore */
    }
  }

  /** 列出日志目录下所有属于本程序的日志文件，按时间倒序 */
  async list(): Promise<OpLogList> {
    await this.ready
    if (!this.dir) {
      try {
        this.dir = await this.resolveDir()
      } catch (err) {
        return {
          dir: '',
          degraded: false,
          current: '',
          files: [],
          error: err instanceof Error ? err.message : String(err)
        }
      }
    }

    // 首行标记校验：只有带 #RFM-LOG 的才认定为本程序的日志
    const script =
      `cd ${q(this.dir)} 2>/dev/null || exit 0; ` +
      `for f in *.txt; do ` +
      `[ -f "$f" ] || continue; ` +
      `h=$(head -n 1 "$f" 2>/dev/null) || continue; ` +
      `case "$h" in '${LOG_MARK}'*) ;; *) continue ;; esac; ` +
      `printf '%s\\t%s\\t%s\\t%s\\t%s\\n' "$f" ` +
      `"$(stat -c %Y "$f" 2>/dev/null || echo 0)" ` +
      `"$(stat -c %s "$f" 2>/dev/null || echo 0)" ` +
      `"$(wc -l < "$f" 2>/dev/null || echo 0)" "$h"; ` +
      `done`

    const r = await this.shell.exec(script, 25000)
    const files: OpLogFile[] = []
    for (const line of r.stdout.split('\n')) {
      if (!line.trim()) continue
      const [name, mtime, size, lines, header] = line.split('\t')
      if (!name || !header) continue
      const parts = header.split('|').map((s) => s.trim())
      // parts: [#RFM-LOG v1, uuid, start, host=.., user=..]
      files.push({
        name,
        // 完整路径：实际目录 + 文件名。目录可能因权限回退到用户主目录，所以不能用固定前缀拼
        path: `${this.dir.replace(/\/+$/, '')}/${name}`,
        uuid: (parts[1] || name.replace(/\.txt$/i, '')).trim(),
        startedAt: parts[2] || '',
        host: (parts[3] || '').replace(/^host=/, ''),
        user: (parts[4] || '').replace(/^user=/, ''),
        size: Number(size) || 0,
        mtime: Number(mtime) || 0,
        lines: Number(lines) || 0
      })
    }
    // 时间倒序；mtime 缺失时退回文件名排序，保证顺序稳定
    files.sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name))

    return {
      dir: this.dir,
      degraded: this.degraded,
      current: this.sessionFile,
      files,
      error: this.error
    }
  }

  /** 读取某个日志文件的内容（只读，按上限截断） */
  async read(name: string): Promise<{ content: string; size: number; truncated: boolean }> {
    await this.ready
    if (!this.dir) throw new Error('日志目录尚未初始化')
    // 只接受 uuid.txt 形态，避免路径穿越
    if (!/^[0-9a-fA-F-]{8,64}\.txt$/.test(name)) throw new Error('日志文件名不合法')
    const full = `${this.dir}/${name}`

    const st = await this.shell.exec(`stat -c %s ${q(full)} 2>/dev/null || echo 0`, 8000)
    const size = Number(st.stdout.trim()) || 0
    const truncated = size > READ_LIMIT
    const cmd = truncated ? `head -c ${READ_LIMIT} ${q(full)}` : `cat ${q(full)}`
    const out = await this.shell.exec(cmd, 25000)
    if (out.code !== 0 && !out.stdout) {
      throw new Error(out.stderr.trim() || '读取日志失败')
    }
    return { content: out.stdout.replace(/\r\n/g, '\n'), size, truncated }
  }
}
