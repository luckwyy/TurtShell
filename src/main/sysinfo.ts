import type { RemoteShell } from './remote-exec'

/**
 * 服务器状态快照。所有容量都是 MB（用户要求统一按 MB 显示）。
 * cpuPercent 为 -1 表示这一次没采到（例如非 Linux、/proc/stat 不可读），
 * 界面上显示为「—」而不是 0%，免得把「读不到」误当成「完全空闲」。
 */
export interface SysStatus {
  memTotalMB: number
  memUsedMB: number
  cpuPercent: number
  diskTotalMB: number
  diskUsedMB: number
  /** 存储统计的口径，固定为根分区，回显给界面 */
  diskMount: string
  /** 采集时间戳 */
  at: number
}

/** 容量列可能非常大（几百 GB），统一取整到 MB 即可 */
const toMB = (kb: number): number => Math.round(kb / 1024)

/**
 * 一次 exec 取全三项，避免每条指标一次往返。
 *
 * - 内存读 /proc/meminfo 而不是 free：free 的单位与列名在各发行版/busybox 上不一致，
 *   meminfo 的 kB 是稳定的。
 * - 存储用 POSIX 的 `df -Pk`（1K 块），输出列固定，不受长设备名折行影响。
 * - CPU 必须两次采样求差：/proc/stat 给的是开机以来的累计值，单次读取只能算平均负载。
 *   两次采样之间 sleep 0.3 秒，轮询周期最短 10 秒，这点开销可以忽略。
 */
const CMD = [
  "echo '@@MEM'",
  "grep -E '^(MemTotal|MemAvailable|MemFree|Buffers|Cached):' /proc/meminfo 2>/dev/null",
  "echo '@@DISK'",
  'LC_ALL=C df -Pk / 2>/dev/null | tail -n 1',
  "echo '@@CPU'",
  'head -n 1 /proc/stat 2>/dev/null',
  'sleep 0.3',
  'head -n 1 /proc/stat 2>/dev/null'
].join('; ')

interface CpuTimes {
  /** 非空闲累计时间（user + nice + system + irq + softirq + steal） */
  busy: number
  /** 空闲累计时间（idle + iowait） */
  idle: number
}

/**
 * `cpu  100 20 30 4000 50 0 5 0 0 0`
 * 前 8 个字段依次是 user nice system idle iowait irq softirq steal；
 * 后面的 guest / guest_nice 已经算进 user 里，再加会重复计数。
 */
function parseCpuLine(line: string): CpuTimes | null {
  const parts = line.trim().split(/\s+/)
  if (parts[0] !== 'cpu' || parts.length < 9) return null
  const n = parts.slice(1, 9).map((v) => Number(v))
  if (n.some((v) => !Number.isFinite(v))) return null
  const [user, nice, system, idle, iowait, irq, softirq, steal] = n
  return {
    busy: user + nice + system + irq + softirq + steal,
    idle: idle + iowait
  }
}

function cpuPercentBetween(a: CpuTimes | null, b: CpuTimes | null): number {
  if (!a || !b) return -1
  const busy = b.busy - a.busy
  const idle = b.idle - a.idle
  const total = busy + idle
  if (total <= 0) return -1
  // 两次采样之间机器几乎没活动时 total 可能极小，钳到合理区间
  return Math.min(100, Math.max(0, (busy / total) * 100))
}

export async function readSysStatus(shell: RemoteShell): Promise<SysStatus> {
  const res = await shell.exec(CMD, 15000)
  // 每台服务器的 locale 可能不同，但这里的输出全是 ASCII 数字，直接按标记切段即可
  try {
    return parseSysStatus(res.stdout)
  } catch (err) {
    const detail = (res.stderr || '').trim().slice(0, 200)
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(detail ? `${msg}（${detail}）` : msg)
  }
}

/**
 * 解析采集命令的输出。单独拎出来是为了能脱离 SSH 跑样本测试：
 * 字段顺序、KB→MB、两行 /proc/stat 求差这几处最容易出错，靠真机试很慢。
 */
export function parseSysStatus(stdout: string, now = Date.now()): SysStatus {
  const text = stdout

  const section = (name: string, next: string): string => {
    const start = text.indexOf(`@@${name}`)
    if (start < 0) return ''
    const from = start + name.length + 2
    const end = next ? text.indexOf(`@@${next}`, from) : -1
    return text.slice(from, end < 0 ? text.length : end)
  }

  /* ---------- 内存 ---------- */
  const memText = section('MEM', 'DISK')
  let memTotalKB = 0
  let memAvailKB = 0
  let memFreeKB = 0
  let buffersKB = 0
  let cachedKB = 0
  for (const line of memText.split('\n')) {
    const m = /^(\w+):\s+(\d+)\s*kB/.exec(line.trim())
    if (!m) continue
    const v = Number(m[2])
    if (m[1] === 'MemTotal') memTotalKB = v
    else if (m[1] === 'MemAvailable') memAvailKB = v
    else if (m[1] === 'MemFree') memFreeKB = v
    else if (m[1] === 'Buffers') buffersKB = v
    else if (m[1] === 'Cached') cachedKB = v
  }
  // 3.14 之前的内核没有 MemAvailable，用 Free + Buffers + Cached 近似
  const availKB = memAvailKB > 0 ? memAvailKB : memFreeKB + buffersKB + cachedKB
  const memUsedKB = memTotalKB > 0 ? Math.max(0, memTotalKB - availKB) : 0

  /* ---------- 存储 ---------- */
  const diskText = section('DISK', 'CPU').trim()
  let diskTotalKB = 0
  let diskUsedKB = 0
  if (diskText) {
    const cols = diskText.split(/\s+/)
    // Filesystem 1K-blocks Used Available Capacity Mounted
    if (cols.length >= 3) {
      diskTotalKB = Number(cols[1]) || 0
      diskUsedKB = Number(cols[2]) || 0
    }
  }

  /* ---------- CPU ---------- */
  const cpuText = section('CPU', '')
  const cpuLines = cpuText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('cpu '))
  const cpuPercent = cpuPercentBetween(
    parseCpuLine(cpuLines[0] ?? ''),
    parseCpuLine(cpuLines[1] ?? '')
  )

  if (memTotalKB <= 0 && diskTotalKB <= 0 && cpuPercent < 0) {
    throw new Error('未能读取服务器状态（系统信息不可用）')
  }

  return {
    memTotalMB: toMB(memTotalKB),
    memUsedMB: toMB(memUsedKB),
    cpuPercent: Math.round(cpuPercent * 10) / 10,
    diskTotalMB: toMB(diskTotalKB),
    diskUsedMB: toMB(diskUsedKB),
    diskMount: '/',
    at: now
  }
}
