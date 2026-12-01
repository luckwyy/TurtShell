import type { RemoteShell } from './remote-exec'
import { posixBasename, q } from './util'
import { collectSockets } from './net'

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

/**
 * 不允许关闭的进程。
 *
 * sshd 是**当前这条远程连接本身**：杀掉它，用户立刻掉线，而且很可能再也连不回来
 * （服务器上没别的入口），属于「一键把自己锁在门外」。
 * 所以不管界面怎么点，主进程这一层直接拦住 —— 不能只靠前端隐藏菜单项。
 *
 * pid 1 同理：init/systemd 一死整台机器就完了。
 */
/**
 * 用词边界而不是纯前缀：`sshd\b` 能覆盖 `sshd`、`sshd: user@pts/0`（sshd 会改写 argv[0]）、
 * `sshd-session` 这些真实名字，又不会误伤 `mysshd` 这种只是包含 sshd 的自定义程序。
 */
const PROTECTED_NAME = /^(?:sshd\b|systemd-ssh\b|dropbear\b)/i

export function isProtectedProc(name: string, pid: number): boolean {
  if (pid <= 1) return true
  return PROTECTED_NAME.test(name.trim())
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
export async function killProcess(shell: RemoteShell, pid: number): Promise<KillResult> {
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

/* ---------------- 关掉之前先把「它是怎么起来的」记下来 ---------------- */

/** 一个监听 socket 的三元组：重跑时要靠它判断端口有没有被占 */
export interface ProcSocket {
  port: number
  proto: string
  addr: string
}

/** 动进程之前抓下来的启动信息 */
export interface LaunchInfo {
  pid: number
  /** 原始 argv（来自 /proc/<pid>/cmdline，比 ps 解析准） */
  argv: string[]
  /** 命令行文本，展示用 */
  cmd: string
  /** 进程工作目录；重跑必须回到这个目录，相对路径的脚本才找得到 */
  cwd: string
  /** 可执行文件 */
  exe: string
  /** 真正在运行的文件（脚本优先，其次可执行文件） */
  file: string
  /** 它当时监听的 socket */
  sockets: ProcSocket[]
}

/**
 * 抓取一个进程的启动信息。
 *
 * 用 `/proc/<pid>/cmdline` 而不是 ps 的 args：cmdline 是**精确的 argv**，
 * 参数里带空格、引号都原样保留；ps 打印出来是一整行，再按空格切就散了，
 * 还受列宽截断。有了 argv + cwd，重跑就能原样复现。
 *
 * 分隔符用换行而不是空格：`tr '\0' '\n'` 后每个参数独占一行，
 * 参数内部有空格也不会被切开（脚本路径带空格是很常见的）。
 */
export async function captureLaunch(shell: RemoteShell, pid: number): Promise<LaunchInfo> {
  const cmd =
    `tr '\\0' '\\n' < /proc/${pid}/cmdline 2>/dev/null; echo '__RFM_END__'; ` +
    `printf 'CWD:%s\\n' "$(readlink /proc/${pid}/cwd 2>/dev/null)"; ` +
    `printf 'EXE:%s\\n' "$(readlink /proc/${pid}/exe 2>/dev/null)"`

  const r = await shell.exec(cmd, 12000).catch(() => null)
  const lines = (r?.stdout ?? '').split('\n')
  const end = lines.indexOf('__RFM_END__')
  const argv = (end >= 0 ? lines.slice(0, end) : []).filter((s) => s.length > 0)
  const cwd = (lines.find((l) => l.startsWith('CWD:')) ?? '').slice(4).trim()
  const exe = (lines.find((l) => l.startsWith('EXE:')) ?? '')
    .slice(4)
    .trim()
    .replace(/ \(deleted\)$/, '')

  // 拿不到 cmdline（权限不足/进程已消失）就退回 exe，至少还能起个一样的程序
  const useArgv = argv.length > 0 ? argv : exe ? [exe] : []
  await fixRelativeArgv0(shell, useArgv, cwd)
  const sockets = await socketsOf(shell, pid).catch(() => [] as ProcSocket[])

  return {
    pid,
    argv: useArgv,
    cmd: useArgv.join(' '),
    cwd,
    exe,
    file: guessRunningFile(useArgv, cwd, exe),
    sockets
  }
}

/**
 * Perl 会把 `argv[0]` 改写成脚本路径，改写后往往**丢了 `./` 前缀**：
 * `/proc/<pid>/cmdline` 里看到的是 `lottery.pl`，而当初启动的命令是 `./lottery.pl`。
 * 直接拿 `nohup lottery.pl` 去重跑会报 command not found（它不在 PATH 里）。
 *
 * 所以这里实探一下「cwd 下有没有这个文件、能不能执行」，有就补回 `./`。
 * 在抓现场时做（而不是重跑时），是为了让界面显示的命令与实际执行的命令**完全一致** ——
 * 用户看到的「一键运行命令」就是他点下去会执行的那一条。
 */
async function fixRelativeArgv0(shell: RemoteShell, argv: string[], cwd: string): Promise<void> {
  const first = argv[0] ?? ''
  if (!first || first.startsWith('/') || first.startsWith('./')) return
  // 解释器本身走 PATH，补了 ./ 反而找不到
  if (INTERPRETER.test(posixBasename(first))) return
  // 本来就是带目录的相对路径（bin/app）不用管
  if (first.includes('/')) return
  if (!cwd) return
  const target = `${cwd.replace(/\/$/, '')}/${first}`
  const r = await shell.exec(`[ -x ${q(target)} ] && echo RFM_LOCAL`, 8000).catch(() => null)
  if (r && /RFM_LOCAL/.test(r.stdout)) argv[0] = `./${first}`
}

/** 解释器名字（`perl` / `python3` / `node` …）：这类进程真正跑的是后面的脚本 */
const INTERPRETER = /^(?:perl[\d.]*|python[\d.]*|node|nodejs|ruby|php[\d.]*|java|lua|tclsh)$/

/**
 * 「到底在跑哪个文件」。
 *
 * - argv[0] 是绝对路径 → 就是它（Perl 会把 argv[0] 改写成脚本路径）；
 * - argv[0] 是解释器 → 往后取第一个不以 - 开头的参数，按 cwd 补成绝对路径；
 * - 都不像 → 用 /proc/<pid>/exe（二进制程序最准）。
 */
function guessRunningFile(argv: string[], cwd: string, exe: string): string {
  const first = argv[0] ?? ''
  // 必须先判解释器：`/usr/bin/perl x.pl` 的 argv[0] 也是绝对路径，
  // 先按绝对路径返回的话，界面会把「运行文件」显示成解释器，重跑时也看不出跑的是哪个脚本
  if (INTERPRETER.test(posixBasename(first))) {
    for (let i = 1; i < argv.length; i++) {
      const a = argv[i] ?? ''
      if (!a || a.startsWith('-')) continue
      if (a.startsWith('/')) return a
      return cwd ? `${cwd.replace(/\/$/, '')}/${a}` : a
    }
  }
  if (first.startsWith('/')) return first
  if (exe) return exe
  if (!first) return '(未知)'
  return cwd ? `${cwd.replace(/\/$/, '')}/${first}` : first
}

/** 这个 pid 当前监听在哪些 socket 上 */
async function socketsOf(shell: RemoteShell, pid: number): Promise<ProcSocket[]> {
  const { raw } = await collectSockets(shell)
  const out: ProcSocket[] = []
  for (const s of raw) {
    if (s.pid !== pid) continue
    if (out.some((x) => x.port === s.port && x.proto === s.proto && x.addr === s.addr)) continue
    out.push({ port: s.port, proto: s.proto, addr: s.addr })
  }
  return out
}

/**
 * 把启动信息还原成一条可直接执行的命令。
 *
 * 三件事缺一不可：
 * 1. `cd <cwd>` —— 脚本里的相对路径（读配置、写日志）都相对它，换目录就起不来；
 * 2. 原样 argv —— 端口、"daemon -l http://*:x" 这些参数一个都不能改；
 * 3. `nohup ... &` —— 脱离 SSH 会话，否则连接一断进程就被 SIGHUP 带走。
 */
export function buildRunCommand(info: LaunchInfo, logPath: string): string {
  if (info.argv.length === 0) return ''
  const argv = info.argv.map((a) => q(a)).join(' ')
  const dir = info.cwd || '/'
  return `cd ${q(dir)} && { nohup ${argv} > ${q(logPath)} 2>&1 < /dev/null & echo "__PID__:$!"; }`
}

/** 这条命令能不能直接把进程拉起来（没有可执行内容就没法重跑） */
export function canRelaunch(info: LaunchInfo): boolean {
  return info.argv.length > 0 && info.argv[0] !== ''
}

/** 显示用的「运行文件」：优先绝对路径 */
export function fileOfLaunch(info: LaunchInfo): string {
  return info.file || info.exe || info.argv[0] || '(未知)'
}
