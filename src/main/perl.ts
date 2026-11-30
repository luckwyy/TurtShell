import type { RemoteShell } from './remote-exec'
import { fmtEtime, posixBasename, posixDirname, q } from './util'

export interface PerlProcess {
  pid: number
  /** 父进程号；读不到为 0。父子进程共享同一监听 socket 时用于标明来源 */
  ppid: number
  /** 脚本文件名（不是脚本时显示命令首段） */
  file: string
  /** 完整命令行，行内提示用 */
  cmd: string
  /** 监听端口，多个用逗号分隔；读不到权限时为 '-' */
  ports: string
  /** 无控制终端（TTY 为 ?）= 后台常驻 */
  daemon: boolean
  /** 已运行时长，中文短格式 */
  uptime: string
  tty: string
}

export interface RunOptions {
  /** 指定监听端口；不传则按脚本自身默认端口启动 */
  port?: number | null
  /**
   * 端口如何传给脚本：
   *   true  = Mojolicious 写法 `daemon -l http://*:PORT`（本服务器上的脚本都是 Mojo::Lite）
   *   false = 裸端口号，脚本自己读 @ARGV
   */
  mojo?: boolean
  /** 追加在末尾的自定义参数 */
  extra?: string
}

export interface RunResult {
  pid: number
  log: string
  alive: boolean
  output: string
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** perl 脚本常见的扩展名 */
const SCRIPT_EXT = /\.(pl|pm|cgi|psgi)$/i

/**
 * 判断进程是不是 perl 脚本，返回脚本路径（可能为空串）；null 表示不是。
 *
 * Perl 解释器启动后会把进程的 argv[0] 改写成脚本路径，所以 ps 里只有两种形态：
 *   1) `perl chat_server.pl`     —— 解释器在前（显式用 perl 启动，或 nohup perl x.pl）
 *   2) `lottery.pl` / `./x.pl`   —— 脚本在前（直接执行靠 shebang，argv[0] 已被改写）
 *
 * 旧实现只认形态 1，导致服务器上 4 个直接执行的 .pl 全部识别不到；
 * TCP 面板之所以能看到，是因为它读的是内核 comm（脚本名），来源本就不同。
 *
 * 只认「首个 token」是解释器或脚本，避免把 `vim a.pl`、`grep a.pl` 之类误判进来。
 */
function perlScriptOf(args: string): string | null {
  const tokens = args.trim().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return null
  const bin = posixBasename(tokens[0]).toLowerCase()

  if (/^perl[\d.]*$/.test(bin)) {
    for (const t of tokens.slice(1)) {
      if (t.startsWith('-')) continue
      return t
    }
    return ''
  }

  if (SCRIPT_EXT.test(bin)) return tokens[0]
  return null
}

/**
 * 进程表采集：优先用 procps 的固定列序格式（自带 etime，直接给出已运行时长），
 * 不支持时回退到 ps aux / ps -ef。
 *
 * 这里按「格式 → 列位置」解析，而不是在整行里找 perl 关键字：
 * 脚本直接执行时 ps 里根本没有 perl 字样（argv[0] 已被解释器改写），
 * 靠关键字匹配会把这类进程整批漏掉。
 */
const PS_ATTEMPTS = [
  'ps -eo pid=,ppid=,tty=,etime=,user=,args=',
  'ps aux',
  'ps -ef'
]

interface ScanRow {
  pid: number
  ppid: number
  tty: string
  etime: string
  user: string
  args: string
}

function parsePsRows(cmd: string, out: string): ScanRow[] {
  const rows: ScanRow[] = []
  for (const raw of out.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    if (/^(USER|UID|PID)\s/.test(line)) continue

    const t = line.split(/\s+/)
    let pid = 0
    let ppid = 0
    let tty = '?'
    let etime = ''
    let user = '?'
    let args = ''

    if (cmd === 'ps aux') {
      // USER PID %CPU %MEM VSZ RSS TTY STAT START TIME COMMAND（无 ppid 列）
      if (t.length < 11) continue
      user = t[0] ?? '?'
      pid = Number(t[1])
      tty = t[6] ?? '?'
      args = t.slice(10).join(' ')
    } else if (cmd === 'ps -ef') {
      // UID PID PPID C STIME TTY TIME CMD
      if (t.length < 8) continue
      user = t[0] ?? '?'
      pid = Number(t[1])
      ppid = Number(t[2])
      tty = t[5] ?? '?'
      args = t.slice(7).join(' ')
    } else {
      // PID PPID TTY ETIME USER ARGS...  （etime 形如 354-05:47:31）
      if (t.length < 5) continue
      pid = Number(t[0])
      ppid = Number(t[1])
      tty = t[2] ?? '?'
      etime = t[3] ?? ''
      user = t[4] ?? '?'
      args = t.slice(5).join(' ')
    }

    if (!Number.isInteger(pid) || pid <= 0) continue
    rows.push({ pid, ppid: Number.isInteger(ppid) ? ppid : 0, tty, etime, user, args })
  }
  return rows
}

/** 秒数 → ps 的 etime 形态（3-02:11:05 / 02:11:05 / 11:05），给回退格式补运行时长 */
function secToEtime(total: number): string {
  if (!Number.isFinite(total) || total < 0) return ''
  const s = Math.floor(total)
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = s % 60
  const p = (n: number): string => String(n).padStart(2, '0')
  if (d > 0) return `${d}-${p(h)}:${p(m)}:${p(ss)}`
  if (h > 0) return `${p(h)}:${p(m)}:${p(ss)}`
  return `${p(m)}:${p(ss)}`
}

/** ps aux / ps -ef 没有 etime，用 ps -eo pid=,etimes= 补一次；失败就留空（显示为 -） */
async function fillEtime(shell: RemoteShell, rows: ScanRow[]): Promise<void> {
  if (rows.length === 0 || rows.every((r) => r.etime)) return
  const r = await shell.exec('ps -eo pid=,etimes=').catch(() => null)
  if (!r) return
  const map = new Map<number, string>()
  for (const raw of r.stdout.split('\n')) {
    const t = raw.trim().split(/\s+/)
    if (t.length < 2) continue
    const pid = Number(t[0])
    const sec = Number(t[1])
    if (Number.isInteger(pid) && Number.isFinite(sec)) map.set(pid, secToEtime(sec))
  }
  for (const row of rows) {
    const v = map.get(row.pid)
    if (v) row.etime = v
  }
}

/** 依次尝试多种 ps 命令，取第一份能解析出行数据的输出 */
async function readProcesses(shell: RemoteShell): Promise<{ rows: ScanRow[]; cmd: string }> {
  for (const cmd of PS_ATTEMPTS) {
    const r = await shell.exec(cmd).catch(() => null)
    if (!r || !r.stdout.trim()) continue
    const rows = parsePsRows(cmd, r.stdout)
    if (rows.length === 0) continue
    await fillEtime(shell, rows)
    return { rows, cmd }
  }
  return { rows: [], cmd: '' }
}

/**
 * 兜底：/proc/<pid>/exe 才是「这进程到底在跑什么」的权威答案。
 * 只有 ps 里一个 perl 都没认出来时才调用（脚本名不带 .pl、argv 被改得看不出解释器时救场），
 * 结果缓存 60 秒，避免 3 秒一次的自动刷新反复 readlink。
 */
let exeCache: { at: number; pids: Set<number> } = { at: 0, pids: new Set() }

async function readPerlPidsByExe(shell: RemoteShell): Promise<Set<number>> {
  if (Date.now() - exeCache.at < 60_000) return exeCache.pids
  const cmd = `ls -l /proc/*/exe 2>/dev/null | grep -E ' -> .*perl[0-9.]*$'`
  const r = await shell.exec(cmd).catch(() => null)
  const pids = new Set<number>()
  if (r) {
    for (const line of r.stdout.split('\n')) {
      const m = line.match(/\/proc\/(\d+)\/exe/)
      if (m) pids.add(Number(m[1]))
    }
  }
  exeCache = { at: Date.now(), pids }
  return pids
}

/** 从 ss / netstat 输出里建 pid → 端口 映射 */
function parsePortOutput(out: string): Map<number, string[]> {
  const map = new Map<number, string[]>()
  const push = (pid: number, port: string): void => {
    if (!pid || port === '0') return
    const arr = map.get(pid) ?? []
    if (!arr.includes(port)) arr.push(port)
    map.set(pid, arr)
  }

  for (const raw of out.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const t = line.split(/\s+/)
    // LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=901,fd=3))
    // tcp 0 0 0.0.0.0:8080 0.0.0.0:* LISTEN 1234/perl
    const addrIdx = t.findIndex((x, i) => i >= 2 && /:\d+$/.test(x))
    if (addrIdx < 0) continue
    const port = (t[addrIdx].match(/:(\d+)$/) || [])[1]
    if (!port) continue

    const pids = Array.from(line.matchAll(/pid=(\d+)/g)).map((m) => Number(m[1]))
    if (pids.length > 0) {
      for (const p of pids) push(p, port)
      continue
    }
    // netstat 形态：最后一列是 1234/perl
    const last = t[t.length - 1] || ''
    const nm = last.match(/^(\d+)\//)
    if (nm) push(Number(nm[1]), port)
  }
  return map
}

async function readPorts(shell: RemoteShell): Promise<Map<number, string[]>> {
  const r = await shell.exec('ss -tlnp 2>/dev/null || netstat -tlnp 2>/dev/null')
  const map = parsePortOutput(r.stdout)
  if (map.size > 0) return map

  // ss 拿不到进程归属（非 root 常见）时用 lsof 再试一次
  const l = await shell.exec('lsof -Pan -iTCP -sTCP:LISTEN 2>/dev/null')
  const map2 = new Map<number, string[]>()
  for (const raw of l.stdout.split('\n')) {
    const t = raw.trim().split(/\s+/)
    if (t.length < 9 || t[0] === 'COMMAND') continue
    const pid = Number(t[1])
    const name = t[8] || ''
    const port = (name.match(/:(\d+)$/) || [])[1]
    if (!Number.isInteger(pid) || !port) continue
    const arr = map2.get(pid) ?? []
    if (!arr.includes(port)) arr.push(port)
    map2.set(pid, arr)
  }
  return map2
}

/** 列出当前所有 perl 进程，附带端口、常驻状态、运行时长 */
export async function listPerl(shell: RemoteShell): Promise<PerlProcess[]> {
  const { rows } = await readProcesses(shell)
  const targets: { raw: ScanRow; script: string }[] = []
  for (const p of rows) {
    const script = perlScriptOf(p.args)
    if (script !== null) targets.push({ raw: p, script })
  }

  // 一个都没认出来时再用 /proc/<pid>/exe 兜底：脚本名不带 .pl、argv 被改得看不出解释器的情况
  if (targets.length === 0 && rows.length > 0) {
    const pids = await readPerlPidsByExe(shell)
    for (const p of rows) {
      if (!pids.has(p.pid)) continue
      targets.push({ raw: p, script: p.args.trim().split(/\s+/)[0] ?? '' })
    }
  }

  if (targets.length === 0) return []

  const ports = await readPorts(shell)

  return targets
    .map(({ raw, script }) => {
      const file = script ? posixBasename(script) : '(无脚本参数)'
      const list = ports.get(raw.pid) ?? []
      return {
        pid: raw.pid,
        ppid: raw.ppid,
        file,
        cmd: raw.args,
        ports: list.length > 0 ? list.join(', ') : '-',
        daemon: raw.tty === '?' || raw.tty === '??',
        uptime: fmtEtime(raw.etime),
        tty: raw.tty
      }
    })
    .sort((a, b) => a.pid - b.pid)
}

/**
 * 在脚本所在目录后台启动：nohup 保证 SSH 通道关闭后不被 SIGHUP 杀掉。
 *
 * 不是每个 .pl 都自带默认端口，所以允许显式指定：
 *   - Mojolicious 脚本（mojo=true）：`perl x.pl daemon -l http://*:9527`
 *   - 自读 @ARGV 的脚本（mojo=false）：`perl x.pl 9527`
 * 端口被占用时直接拒绝启动，避免起两个实例抢同一个端口却都以为成功了。
 */
export async function runPerl(
  shell: RemoteShell,
  remotePath: string,
  opts: RunOptions = {}
): Promise<RunResult> {
  const dir = posixDirname(remotePath)
  const file = posixBasename(remotePath)
  const safe = file.replace(/[^\w.-]/g, '_')

  const port = Number.isInteger(opts.port) && (opts.port as number) > 0 ? (opts.port as number) : null
  if (port !== null) {
    const probe = await shell.exec(
      `ss -tlnp 2>/dev/null | awk '{print $4}' | grep -E ':${port}$' | head -3`,
      8000
    )
    if (probe.stdout.trim()) {
      const who = await shell
        .exec(`ss -tlnp 2>/dev/null | grep -E ':${port}\\s' | head -3`, 8000)
        .catch(() => null)
      const detail = who?.stdout.trim() || probe.stdout.trim()
      throw new Error(`端口 ${port} 已被占用，无法在该端口启动：\n${detail}`)
    }
  }

  const argv: string[] = []
  if (port !== null) {
    // 引号包住，避免 bash 把 http://*:9527 里的 * 当通配符展开
    if (opts.mojo === false) argv.push(String(port))
    else argv.push('daemon', '-l', q(`http://*:${port}`))
  }
  const extra = (opts.extra ?? '').trim()
  if (extra) argv.push(extra)

  const log = `/tmp/${safe}${port !== null ? `.${port}` : ''}.${Date.now()}.log`

  // nohup 会 exec 目标程序，所以 $! 就是 perl 的真实 pid
  const argText = argv.length > 0 ? ' ' + argv.join(' ') : ''
  const cmd = `cd ${q(dir)} && { nohup perl ${q(file)}${argText} > ${q(log)} 2>&1 < /dev/null & echo "__PID__:$!"; }`
  const r = await shell.exec(cmd, 15000)
  const pidStr = (r.stdout.match(/__PID__:(\d+)/) || [])[1]
  const pid = pidStr ? Number(pidStr) : 0
  if (!pid) {
    throw new Error(r.stderr.trim() || '启动失败：没有取到进程号，可能是该账号无权在该目录执行')
  }

  // 等一小会儿再确认存活：脚本语法错误之类会立刻退出，顺便把日志尾部带回来
  await sleep(800)
  const chk = await shell.exec(`kill -0 ${pid} 2>/dev/null && echo ALIVE || echo DEAD`, 8000)
  const alive = /ALIVE/.test(chk.stdout)
  const tail = await shell.exec(`tail -c 1500 ${q(log)} 2>/dev/null`, 8000)

  return { pid, log, alive, output: tail.stdout.trim() }
}

/* ---------------- 结束进程 ---------------- */

export interface KillResult {
  /** 根进程是否已结束 */
  ok: boolean
  /** 实际结束的进程号（含子孙进程） */
  killed: number[]
  /** 其中的子孙进程号（不含根进程） */
  children: number[]
  /** 仍然存活的进程号 */
  survivors: number[]
}

/** 读取全量 pid → 子进程列表，用来还原一棵进程树 */
async function readChildMap(shell: RemoteShell): Promise<Map<number, number[]>> {
  const map = new Map<number, number[]>()
  const r = await shell.exec('ps -eo pid=,ppid= 2>/dev/null', 15000).catch(() => null)
  if (!r || !r.stdout.trim()) return map
  for (const raw of r.stdout.split('\n')) {
    const t = raw.trim().split(/\s+/)
    if (t.length < 2) continue
    const pid = Number(t[0])
    const ppid = Number(t[1])
    if (!Number.isInteger(pid) || !Number.isInteger(ppid) || pid <= 0) continue
    const list = map.get(ppid)
    if (list) list.push(pid)
    else map.set(ppid, [pid])
  }
  return map
}

/** 后序遍历：子孙先入列、根最后，保证先处理子进程再处理父进程 */
function subtreeOf(map: Map<number, number[]>, root: number): number[] {
  const out: number[] = []
  const seen = new Set<number>()
  const walk = (p: number): void => {
    if (seen.has(p)) return
    seen.add(p)
    for (const c of map.get(p) ?? []) walk(c)
    out.push(p)
  }
  walk(root)
  return out
}

/** 过滤出真正还活着的 pid（kill -0 只探测存在性，不发信号） */
async function alivePids(shell: RemoteShell, pids: number[]): Promise<number[]> {
  const out: number[] = []
  // 进程树很大时分批，避免拼出超长命令行
  for (let i = 0; i < pids.length; i += 100) {
    const chunk = pids.slice(i, i + 100)
    const r = await shell
      .exec(`for p in ${chunk.join(' ')}; do kill -0 "$p" 2>/dev/null && echo "$p"; done`, 15000)
      .catch(() => null)
    if (!r) {
      out.push(...chunk)
      continue
    }
    for (const s of r.stdout.split('\n')) {
      const n = Number(s.trim())
      if (Number.isInteger(n) && n > 0) out.push(n)
    }
  }
  return out
}

/**
 * 结束进程，连同它 fork 出来的子孙进程一起。
 *
 * 只杀根进程会留下子进程继续持有父进程传下来的监听 socket，
 * 表现为「进程列表里没了、端口却还被占着」，再启动就报端口冲突。
 * 所以先按 pid→ppid 还原整棵树，从叶子往上一起处理：
 * 先 TERM 给一次优雅退出的机会，仍未退出的再 KILL。
 */
export async function killPerl(shell: RemoteShell, pid: number): Promise<KillResult> {
  if (!Number.isInteger(pid) || pid <= 1) throw new Error('进程号不合法')

  // 累积「曾经属于这棵树」的进程：父进程一死，子进程会被 init 收养（ppid 变成 1），
  // 只看当前树会漏掉它们，所以按轮次不断并入已知集合
  const known = new Set<number>([pid])
  const touched = new Set<number>()

  for (const sig of ['-TERM', '-KILL']) {
    // 每一轮都重新读进程树：被 TERM 的父进程可能刚又派生了新的子进程
    const map = await readChildMap(shell)
    for (const p of [...known]) {
      for (const c of subtreeOf(map, p)) known.add(c)
    }

    const targets = await alivePids(shell, [...known])
    if (targets.length === 0) break
    for (const p of targets) touched.add(p)
    await shell.exec(`kill ${sig} ${targets.join(' ')} 2>/dev/null; sleep 0.8; echo ok`, 20000)
  }

  const survivors = (await alivePids(shell, [...known])).sort((a, b) => a - b)
  const killed = [...touched].filter((p) => !survivors.includes(p)).sort((a, b) => a - b)
  return {
    ok: !survivors.includes(pid),
    killed,
    children: killed.filter((p) => p !== pid),
    survivors
  }
}

/* ---------------- 诊断 ---------------- */

export interface PerlDiag {
  system: string
  ps: { cmd: string; code: number | null; out: string; err: string; matched: number }[]
  ports: { cmd: string; out: string }[]
  rows: PerlProcess[]
}

const clip = (s: string, n = 4000): string =>
  s.length > n ? `${s.slice(0, n)}\n…（已截断，共 ${s.length} 字符）` : s

/**
 * 诊断用：把各种 ps / ss / lsof 的原始返回原样带回来，
 * 便于定位“服务器上明明有 perl 进程、列表却是空的”这类问题。
 */
export async function diagnosePerl(shell: RemoteShell): Promise<PerlDiag> {
  const sys = await shell
    .exec(
      'uname -a; echo "---"; ps --version 2>&1 | head -2; echo "---"; command -v perl; echo "---"; ' +
        `ls /proc | grep -c "^[0-9]*$"; echo "--- /proc/*/exe 指向 perl 的进程 ---"; ` +
        `ls -l /proc/*/exe 2>/dev/null | grep -E ' -> .*perl[0-9.]*$' | head -20`
    )
    .catch(() => ({ stdout: '', stderr: '', code: null }))

  const ps: PerlDiag['ps'] = []
  for (const cmd of PS_ATTEMPTS) {
    const r = await shell
      .exec(cmd)
      .catch((e: unknown) => ({ stdout: '', stderr: String(e), code: null }))
    ps.push({
      cmd,
      code: r.code,
      out: clip(r.stdout),
      err: clip(r.stderr, 800),
      matched: parsePsRows(cmd, r.stdout).filter((x) => perlScriptOf(x.args) !== null).length
    })
  }

  const ports: PerlDiag['ports'] = []
  for (const cmd of ['ss -tlnp', 'netstat -tlnp', 'lsof -Pan -iTCP -sTCP:LISTEN']) {
    const r = await shell
      .exec(`${cmd} 2>&1`)
      .catch(() => ({ stdout: '', stderr: '', code: null }))
    ports.push({ cmd, out: clip(r.stdout, 3000) })
  }

  const rows = await listPerl(shell).catch(() => [] as PerlProcess[])
  return { system: clip(sys.stdout, 1200), ps, ports, rows }
}
