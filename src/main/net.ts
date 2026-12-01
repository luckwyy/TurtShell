import type { RemoteShell } from './remote-exec'
import { fmtEtime, posixBasename } from './util'

export interface PortRow {
  /** 监听端口 */
  port: number
  /** 监听地址，IPv6 形如 [::] */
  addr: string
  /** TCP / TCP6 / UDP / UDP6 */
  proto: string
  /** 进程号；无权限读取归属时为 0 */
  pid: number
  /** 父进程号；读不到为 0。父子进程共享同一监听 socket 时用于标明来源 */
  ppid: number
  /** 进程名 */
  proc: string
  /** 正在运行的文件：脚本补全成绝对路径，普通程序取可执行文件路径；读不到为 '' */
  file: string
  /** 运行账号；读不到为 '-' */
  user: string
  /** 已运行时长 */
  uptime: string
  /** 无控制终端（TTY 为 ?）= 后台常驻，与 Perl 面板同义 */
  daemon: boolean
  /** 完整命令行，行内提示用 */
  cmd: string
}

export interface PortResult {
  rows: PortRow[]
  /** 实际生效的采集命令，界面上仅用于排错 */
  source: string
  /** 有端口读不到进程归属（一般是非 root 账号） */
  restricted: boolean
}

interface RawListen {
  port: number
  addr: string
  proto: string
  pid: number
  proc: string
}

/** 传输层协议族：TCP 看 LISTEN，UDP 看 UNCONN（无连接） */
type Family = 'TCP' | 'UDP'

interface PsInfo {
  ppid: number
  user: string
  /** 控制终端；`?` 表示没有（后台常驻） */
  tty: string
  etime: string
  args: string
}

/** 把 `0.0.0.0:22` / `[::]:8080` / `*:21` 拆成地址与端口 */
function splitLocal(local: string): { addr: string; port: number } | null {
  const i = local.lastIndexOf(':')
  if (i < 0) return null
  const port = Number(local.slice(i + 1))
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
  const addr = local.slice(0, i) || '*'
  return { addr, port }
}

/**
 * ss -tlnp（TCP）/ ss -ulnp（UDP）
 * LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=901,fd=3))
 * LISTEN 0 511      [::]:80      [::]:* users:(("nginx",pid=1234,fd=6),("nginx",pid=1200,fd=6))
 * UNCONN 0 0      0.0.0.0:68    0.0.0.0:* users:(("dhclient",pid=702,fd=6))
 * 非 root 时末尾没有 users:(...) 段
 *
 * UDP 的输出列与 TCP 一致（State 列是 UNCONN），所以同一套解析；
 * 只有协议名靠入参区分，不能靠状态猜。
 */
function parseSs(out: string, family: Family): RawListen[] {
  const rows: RawListen[] = []
  for (const raw of out.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    if (/^(State|Netid)\s/.test(line)) continue
    const t = line.split(/\s+/)
    if (t.length < 5) continue
    const lp = splitLocal(t[3])
    if (!lp) continue
    const proto = `${family}${t[3].startsWith('[') ? '6' : ''}`
    // users:(("nginx",pid=1234,fd=6),("nginx",pid=1200,fd=6))
    // 注意第二个 pid 前面只有单个括号，所以不能用 \(\(" 开头的严格模式，否则同端口的多进程只识别第一个
    const procs = Array.from(line.matchAll(/"([^",]+)",pid=(\d+)/g)).map((m) => ({
      name: m[1],
      pid: Number(m[2])
    }))
    if (procs.length === 0) {
      rows.push({ ...lp, proto, pid: 0, proc: '' })
      continue
    }
    for (const p of procs) {
      if (rows.some((r) => r.port === lp.port && r.addr === lp.addr && r.pid === p.pid)) continue
      rows.push({ ...lp, proto, pid: p.pid, proc: p.name })
    }
  }
  return rows
}

/**
 * netstat -tlnp / netstat -ulnp
 * tcp   0 0 0.0.0.0:22 0.0.0.0:* LISTEN 901/sshd
 * tcp6  0 0 :::22      :::*      LISTEN 901/sshd
 * udp   0 0 0.0.0.0:68 0.0.0.0:*        702/dhclient
 *
 * UDP 行没有 LISTEN 状态列（第 6 列直接是 pid/program），所以状态判断只对 TCP 做。
 */
function parseNetstat(out: string, family: Family): RawListen[] {
  const rows: RawListen[] = []
  const head = family === 'UDP' ? /^udp/i : /^tcp/i
  for (const raw of out.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const t = line.split(/\s+/)
    if (!head.test(t[0] ?? '')) continue
    const lp = splitLocal(t[3] ?? '')
    if (!lp) continue
    if (family === 'TCP' && t.length >= 6 && !/^LISTEN/i.test(t[5])) continue
    const proto = `${family}${/6$/i.test(t[0]) ? '6' : ''}`
    const last = t[t.length - 1] ?? ''
    const m = last.match(/^(\d+)\/(.+)$/)
    rows.push({
      ...lp,
      proto,
      pid: m ? Number(m[1]) : 0,
      proc: m ? m[2] : ''
    })
  }
  return rows
}

/**
 * lsof -Pan -iTCP -sTCP:LISTEN
 * sshd 901 root 3u IPv4 12345 0t0 TCP *:22 (LISTEN)
 */
function parseLsof(out: string): RawListen[] {
  const rows: RawListen[] = []
  for (const raw of out.split('\n')) {
    const line = raw.trim()
    if (!line || /^COMMAND\s/.test(line)) continue
    if (!/\(LISTEN\)/.test(line)) continue
    const t = line.split(/\s+/)
    if (t.length < 9) continue
    const lp = splitLocal(t[8] ?? '')
    if (!lp) continue
    const pid = Number(t[1])
    rows.push({
      ...lp,
      proto: /IPv6/i.test(line) ? 'TCP6' : 'TCP',
      pid: Number.isInteger(pid) ? pid : 0,
      proc: t[0] ?? ''
    })
  }
  return rows
}

const PS_CMDS = ['ps -eo pid=,ppid=,tty=,user=,etime=,args=', 'ps aux', 'ps -ef']

/** pid → 父进程 / 运行账号 / 运行时长 / 完整命令行 */
async function readPs(shell: RemoteShell): Promise<Map<number, PsInfo>> {
  const map = new Map<number, PsInfo>()

  const r1 = await shell.exec(PS_CMDS[0]).catch(() => null)
  if (r1 && r1.stdout.trim()) {
    for (const raw of r1.stdout.split('\n')) {
      // PID PPID TTY USER ETIME ARGS...
      const t = raw.trim().split(/\s+/)
      if (t.length < 6) continue
      const pid = Number(t[0])
      if (!Number.isInteger(pid) || pid <= 0) continue
      const ppid = Number(t[1])
      map.set(pid, {
        ppid: Number.isInteger(ppid) ? ppid : 0,
        tty: t[2] ?? '?',
        user: t[3] ?? '?',
        etime: t[4] ?? '',
        args: t.slice(5).join(' ')
      })
    }
    if (map.size > 0) return map
  }

  // ps aux: USER PID %CPU %MEM VSZ RSS TTY STAT START TIME COMMAND（没有 ppid / etime）
  const r2 = await shell.exec(PS_CMDS[1]).catch(() => null)
  if (r2 && r2.stdout.trim()) {
    for (const raw of r2.stdout.split('\n')) {
      const line = raw.trim()
      if (!line || /^USER\s+PID/.test(line)) continue
      const t = line.split(/\s+/)
      if (t.length < 11) continue
      const pid = Number(t[1])
      if (!Number.isInteger(pid) || pid <= 0) continue
      // USER PID %CPU %MEM VSZ RSS TTY STAT START TIME COMMAND
      map.set(pid, {
        ppid: 0,
        tty: t[6] ?? '?',
        user: t[0] ?? '?',
        etime: '',
        args: t.slice(10).join(' ')
      })
    }
    if (map.size > 0) return map
  }

  // ps -ef: UID PID PPID C STIME TTY TIME CMD
  const r3 = await shell.exec(PS_CMDS[2]).catch(() => null)
  if (r3 && r3.stdout.trim()) {
    for (const raw of r3.stdout.split('\n')) {
      const line = raw.trim()
      if (!line || /^UID\s+PID/.test(line)) continue
      const t = line.split(/\s+/)
      if (t.length < 8) continue
      const pid = Number(t[1])
      if (!Number.isInteger(pid) || pid <= 0) continue
      const ppid = Number(t[2])
      map.set(pid, {
        ppid: Number.isInteger(ppid) ? ppid : 0,
        tty: t[5] ?? '?',
        user: t[0] ?? '?',
        etime: '',
        args: t.slice(7).join(' ')
      })
    }
  }
  return map
}

/**
 * 采集器按协议族分组：每组挑第一条能用且有输出的命令。
 * UDP 没有 lsof 版本——`lsof -iUDP` 没有 LISTEN 概念，行格式也不同，不值得为它单写一套解析。
 */
const PROBERS: { family: Family; candidates: [string, (out: string) => RawListen[]][] }[] = [
  {
    family: 'TCP',
    candidates: [
      ['ss -tlnp', (o) => parseSs(o, 'TCP')],
      ['netstat -tlnp', (o) => parseNetstat(o, 'TCP')],
      ['lsof -Pan -iTCP -sTCP:LISTEN', parseLsof]
    ]
  },
  {
    family: 'UDP',
    candidates: [
      ['ss -ulnp', (o) => parseSs(o, 'UDP')],
      ['netstat -ulnp', (o) => parseNetstat(o, 'UDP')]
    ]
  }
]

/* ---------------- 「到底跑的是哪个文件」 ---------------- */

/** 首 token 是这些解释器时，脚本要往后找 */
const INTERPRETERS = /^(?:perl|python[\d.]*|node|nodejs|ruby|php[\d.]*|java|lua|tclsh)$/

/**
 * 从完整命令行里找出真正在运行的文件。
 *
 * Perl 启动后会把 argv[0] 改写成脚本名，所以 `ps` 里看到的是 `lottery.pl`
 * 而不是 `perl lottery.pl`——首 token 本身就是脚本。
 * `sh -c "..."`、`python -m xxx` 这类没有对应文件，返回空串交给 exe 兜底。
 */
function scriptOf(args: string): string {
  const t = args.trim().split(/\s+/).filter(Boolean)
  const first = t[0] ?? ''
  if (!first) return ''
  const base = posixBasename(first)
  if (/^(?:ba|da|z|k)?sh$/.test(base) && t[1] === '-c') return ''
  if (!INTERPRETERS.test(base)) return first
  for (let i = 1; i < t.length; i++) {
    const s = t[i] ?? ''
    if (s === '-m' || s === '-c' || s === '-e') return ''
    if (!s || s.startsWith('-')) continue
    return s
  }
  return ''
}

interface ProcFiles {
  cwd: string
  exe: string
}

/** 批量读 /proc/<pid>/cwd 与 /proc/<pid>/exe；无权限时为空串 */
async function readProcFiles(
  shell: RemoteShell,
  pids: number[]
): Promise<Map<number, ProcFiles>> {
  const map = new Map<number, ProcFiles>()
  const list = [...new Set(pids.filter((p) => p > 0))]
  // 分批，避免 pid 多时拼出超长命令行
  for (let i = 0; i < list.length; i += 60) {
    const chunk = list.slice(i, i + 60)
    const cmd =
      `for p in ${chunk.join(' ')}; do ` +
      `printf '%s\\t%s\\t%s\\n' "$p" "$(readlink /proc/$p/cwd 2>/dev/null)" ` +
      `"$(readlink /proc/$p/exe 2>/dev/null)"; done`
    const r = await shell.exec(cmd, 15000).catch(() => null)
    if (!r) continue
    for (const raw of r.stdout.split('\n')) {
      const line = raw.replace(/\r$/, '')
      if (!line) continue
      const parts = line.split('\t')
      if (parts.length < 3) continue
      const pid = Number(parts[0])
      if (!Number.isInteger(pid) || pid <= 0) continue
      map.set(pid, {
        cwd: parts[1] ?? '',
        // 可执行文件被替换/删除后 readlink 会带 " (deleted)" 后缀
        exe: (parts[2] ?? '').replace(/ \(deleted\)$/, '')
      })
    }
  }
  return map
}

/** 相对路径用进程的 cwd 补全成绝对路径 */
function fileOf(args: string, pf: ProcFiles | undefined, proc: string): string {
  const script = scriptOf(args)
  if (script) {
    if (script.startsWith('/')) return script
    if (pf?.cwd) return `${pf.cwd.replace(/\/$/, '')}/${script}`
  }
  if (pf?.exe) return pf.exe
  return script || (proc && proc !== '?' ? proc : '')
}

/**
 * 只采集「有哪些 socket、归谁」，不补进程详情。
 *
 * 抽出来是为了让 Perl 面板复用同一份端口数据：两个面板的字段要完全一致，
 * 各采一次容易采出差异（状态栏显示 TCP、列表里却是空），也白白多跑一遍 ss。
 * 需要用户/运行时长/运行文件的地方再各自用 ps 补。
 */
export async function collectSockets(
  shell: RemoteShell
): Promise<{ raw: RawListen[]; source: string }> {
  const raw: RawListen[] = []
  const used: string[] = []

  for (const prober of PROBERS) {
    for (const [cmd, parse] of prober.candidates) {
      const r = await shell.exec(`${cmd} 2>/dev/null`).catch(() => null)
      if (!r) continue
      const rows = parse(r.stdout)
      // 退出码 0 就算这条源可用，即使没有结果：一台机器没有 UDP 端口是正常的，
      // 不该因为「空输出」就去试下一条命令（那样采集命令的显示会跳来跳去）
      if (rows.length > 0 || r.code === 0) {
        raw.push(...rows)
        used.push(cmd)
        break
      }
    }
  }
  return { raw, source: used.join(' + ') }
}

/** 列出所有处于监听/无连接状态的传输层端口（TCP + UDP）及其所属进程 */
export async function listPorts(shell: RemoteShell): Promise<PortResult> {
  const { raw, source } = await collectSockets(shell)

  const needPs = raw.some((r) => r.pid > 0)
  const ps = needPs ? await readPs(shell).catch(() => new Map<number, PsInfo>()) : new Map<number, PsInfo>()
  const files = needPs
    ? await readProcFiles(
        shell,
        raw.map((r) => r.pid)
      ).catch(() => new Map<number, ProcFiles>())
    : new Map<number, ProcFiles>()

  const rows: PortRow[] = raw.map((r) => {
    const info = r.pid ? ps.get(r.pid) : undefined
    const first = info?.args.trim().split(/\s+/)[0] ?? ''
    const proc = r.proc || (first ? posixBasename(first) : '') || '?'
    return {
      port: r.port,
      addr: r.addr,
      proto: r.proto,
      pid: r.pid,
      ppid: info?.ppid ?? 0,
      proc,
      file: fileOf(info?.args ?? '', r.pid ? files.get(r.pid) : undefined, proc),
      user: info?.user ?? '-',
      uptime: info?.etime ? fmtEtime(info.etime) : '-',
      daemon: info ? info.tty === '?' || info.tty === '??' : false,
      cmd: info?.args ?? ''
    }
  })

  // 按「端口 → 协议 → 监听地址 → pid」排序：同端口上 TCP 与 UDP 并存时相邻，
  // 同一 socket 的多个持有进程（父 pid 必定更小）也落在相邻行
  rows.sort(
    (a, b) =>
      a.port - b.port ||
      a.proto.localeCompare(b.proto) ||
      a.addr.localeCompare(b.addr) ||
      a.pid - b.pid
  )
  return { rows, source, restricted: rows.some((r) => r.pid === 0) }
}
