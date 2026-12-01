import type { ClosedProc } from './closed-store'

/**
 * 「已关闭运行的进程」里每条记录，现在还成不成立。
 *
 * ---------- 为什么不能只看文件 ----------
 *
 * 同一个脚本本来就允许多实例：用户完全可以手动再起一个 lottery.pl。
 * 所以「这个文件还有进程在跑」**不能**作为「记录已恢复」的依据 ——
 * 那样会把用户想留着的一条记录误删掉。
 *
 * ---------- 为什么端口可以 ----------
 *
 * 端口是排他的：一个 (端口, 协议) 同时只能有一个监听者（除非显式 SO_REUSEPORT）。
 * 所以「记录里的端口又被人监听了」这件事有确定含义：
 *   - 占它的是**同一个文件** → 用户已经把服务起回来了，记录的目标状态达成 → 可以自动清理；
 *   - 占它的是**别的程序** → 记录仍然有效，但现在点「一键运行」必然 bind 失败，
 *     得把冲突摆到用户面前，而不是让他点一下看报错。
 *
 * 没有端口信息的记录（纯后台脚本、不监听）无法用这个方法判断，
 * 一律保留 —— 宁可多留一条，也不能凭「同文件有进程」就误删。
 */

export type ClosedState = 'free' | 'conflict'

/** 端口快照里的一个监听者（与 net.ts 的 PortRow 对齐，只取需要的字段） */
export interface SocketOwner {
  port: number
  proto: string
  addr: string
  pid: number
  proc: string
  file: string
}

export interface Occupier {
  pid: number
  proc: string
  file: string
  port: number
  proto: string
}

export interface EvaluatedRecord extends ClosedProc {
  state: ClosedState
  /**
   * state === 'conflict' 时，是谁占着这些端口。
   * 只列「别人占的」—— 同文件占的已经被判为恢复，不会走到这里。
   */
  occupiedBy: Occupier[]
}

export interface ClosedEvaluation {
  /** 仍然需要展示的记录（含冲突的） */
  records: EvaluatedRecord[]
  /** 端口已被同一文件重新占住 = 已经恢复，调用方应当删除这些记录 */
  recovered: ClosedProc[]
}

/** 路径规范化：合并重复斜杠、去掉结尾斜杠，便于比较「是不是同一个文件」 */
function normPath(p: string): string {
  if (!p) return ''
  const t = p.replace(/\/{2,}/g, '/').replace(/\/+$/, '')
  return t.startsWith('/') ? t : `/${t}`
}

/** 协议族：TCP6 与 TCP 是同族的（一个服务绑 IPv6 还是 IPv4 会变，端口仍是同一个） */
function protoFamily(proto: string): string {
  return proto.slice(0, 3).toUpperCase()
}

/**
 * 判断某个 socket 是不是被同一条记录里的文件重新占住了。
 *
 * 文件路径读不到（非 root 常见）时**不认**：拿不到证据就不能据以删除记录。
 */
function sameFile(recFile: string, ownerFile: string): boolean {
  if (!recFile || !ownerFile) return false
  return normPath(recFile) === normPath(ownerFile)
}

/**
 * 给记录算状态。
 *
 * 优先级：**冲突优先于恢复**。
 * 一条记录挂着多个端口时，只要有一个被别人占了，就必须提示冲突 ——
 * 因为重跑一定会失败，删掉记录反而把「怎么启动」这条线索丢了。
 */
export function evaluateClosed(
  records: ClosedProc[],
  sockets: SocketOwner[]
): ClosedEvaluation {
  const out: EvaluatedRecord[] = []
  const recovered: ClosedProc[] = []

  for (const rec of records) {
    // 没有端口信息：判断不了，保持可运行
    if (rec.sockets.length === 0) {
      out.push({ ...rec, state: 'free', occupiedBy: [] })
      continue
    }

    const occupiedBy: Occupier[] = []
    let hitSameFile = false

    for (const s of rec.sockets) {
      // 只按「端口 + 协议族」匹配：绑 0.0.0.0 还是 [::] 会随脚本配置变化，
      // 但端口和 TCP/UDP 才是排他的那个东西
      const owners = sockets.filter(
        (o) => o.port === s.port && protoFamily(o.proto) === protoFamily(s.proto)
      )
      if (owners.length === 0) continue

      let anySame = false
      for (const o of owners) {
        if (sameFile(rec.file, o.file)) {
          anySame = true
        } else {
          occupiedBy.push({
            pid: o.pid,
            proc: o.proc,
            file: o.file,
            port: s.port,
            proto: s.proto
          })
        }
      }
      if (anySame) hitSameFile = true
    }

    if (occupiedBy.length > 0) {
      out.push({ ...rec, state: 'conflict', occupiedBy })
    } else if (hitSameFile) {
      recovered.push(rec)
    } else {
      out.push({ ...rec, state: 'free', occupiedBy: [] })
    }
  }

  return { records: out, recovered }
}

/** 冲突说明里的占用者摘要：同一个人占多个端口时只列一次 */
export function describeOccupiers(list: Occupier[]): string {
  const seen = new Set<string>()
  const parts: string[] = []
  for (const o of list) {
    const key = `${o.pid}|${o.proc}`
    if (seen.has(key)) continue
    seen.add(key)
    parts.push(`${o.proc}（PID ${o.pid}）`)
  }
  return parts.join('、')
}
