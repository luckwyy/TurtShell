/**
 * 「已关闭进程」状态判定单测（0.6.1）
 *
 * 这段逻辑决定一条记录是「还能用」「已经恢复该删了」还是「端口被别人占了」。
 * 判错的两种后果都很糟：
 *   - 该删没删 → 用户手动把服务起回来了，列表里还挂着一条，看着像服务停着（用户报的就是这个）
 *   - 不该删删了 → 记录里那条启动命令是唯一线索，删了就再也找不回来
 *
 * 所以这里把几种容易搞混的组合都摆出来跑一遍。
 */
import { evaluateClosed, type SocketOwner } from '../src/main/closed-state.ts'
import type { ClosedProc } from '../src/main/closed-store.ts'

let pass = 0
let all = 0
const check = (name: string, cond: boolean, detail?: unknown): void => {
  all++
  if (cond) {
    pass++
    console.log('OK   ' + name)
  } else {
    console.log('FAIL ' + name + '  ' + JSON.stringify(detail))
  }
}

/** 造一条记录 */
function rec(o: {
  id: string
  file: string
  sockets?: { port: number; proto: string; addr?: string }[]
}): ClosedProc {
  return {
    id: o.id,
    at: Date.now(),
    pid: 1000,
    sockets: (o.sockets ?? []).map((s) => ({ port: s.port, proto: s.proto, addr: s.addr ?? '0.0.0.0' })),
    file: o.file,
    cmd: '',
    cwd: '/',
    runCommand: '',
    relaunchable: true
  }
}

/** 造一个监听者 */
function own(o: {
  port: number
  proto?: string
  file?: string
  pid?: number
  proc?: string
}): SocketOwner {
  return {
    port: o.port,
    proto: o.proto ?? 'TCP',
    addr: '0.0.0.0',
    pid: o.pid ?? 2000,
    proc: o.proc ?? 'x',
    file: o.file ?? ''
  }
}

/* ---------- 1. 端口空着：保留，可运行 ---------- */
{
  const r = rec({ id: 'a', file: '/opt/a/server.pl', sockets: [{ port: 8080, proto: 'TCP' }] })
  const ev = evaluateClosed([r], [])
  check('端口空着 → 保留', ev.records.length === 1 && ev.recovered.length === 0, ev)
  check('端口空着 → 状态 free', ev.records[0]?.state === 'free', ev.records[0])
}

/* ---------- 2. 端口被同一文件占回：恢复，删记录 ---------- */
{
  const r = rec({ id: 'b', file: '/opt/a/server.pl', sockets: [{ port: 8080, proto: 'TCP' }] })
  const ev = evaluateClosed([r], [own({ port: 8080, file: '/opt/a/server.pl', pid: 3333, proc: 'server.pl' })])
  check('同文件占回原端口 → 判为已恢复', ev.recovered.length === 1 && ev.records.length === 0, ev)
  check('恢复的那条就是它', ev.recovered[0]?.id === 'b', ev.recovered.map((x) => x.id))
}

/* ---------- 3. 端口被别的程序占：冲突，保留 ---------- */
{
  const r = rec({ id: 'c', file: '/opt/a/server.pl', sockets: [{ port: 8080, proto: 'TCP' }] })
  const ev = evaluateClosed([r], [own({ port: 8080, file: '/usr/sbin/nginx', pid: 777, proc: 'nginx' })])
  check('别人占了原端口 → 保留', ev.records.length === 1 && ev.recovered.length === 0, ev)
  check('状态为 conflict', ev.records[0]?.state === 'conflict', ev.records[0])
  check(
    '给出占用者',
    ev.records[0]?.occupiedBy?.[0]?.proc === 'nginx' && ev.records[0]?.occupiedBy?.[0]?.pid === 777,
    ev.records[0]?.occupiedBy
  )
}

/* ---------- 4. 同文件但端口不同：不能算恢复（多实例合法） ---------- */
{
  const r = rec({ id: 'd', file: '/opt/a/server.pl', sockets: [{ port: 8080, proto: 'TCP' }] })
  // 用户手动又起了一个实例，监听的是 9090，原端口 8080 仍然空着
  const ev = evaluateClosed([r], [own({ port: 9090, file: '/opt/a/server.pl', pid: 4444 })])
  check(
    '同一文件起了别的端口，不算恢复（记录要留着）',
    ev.records.length === 1 && ev.recovered.length === 0,
    ev
  )
  check('这种情况下是可运行状态', ev.records[0]?.state === 'free', ev.records[0])
}

/* ---------- 5. 没有端口信息：判断不了，一律保留 ---------- */
{
  const r = rec({ id: 'e', file: '/opt/a/task.pl', sockets: [] })
  // 同文件确实还有进程在跑，但没有端口可作依据
  const ev = evaluateClosed([r], [own({ port: 1234, file: '/opt/a/task.pl' })])
  check(
    '无端口的记录不会因为「同文件有进程」被误删',
    ev.records.length === 1 && ev.recovered.length === 0,
    ev
  )
}

/* ---------- 6. 协议不同：TCP 与 UDP 是两个 socket ---------- */
{
  const r = rec({ id: 'f', file: '/opt/dns/server.pl', sockets: [{ port: 53, proto: 'TCP' }] })
  const ev = evaluateClosed([r], [own({ port: 53, proto: 'UDP', file: '/usr/sbin/dnsmasq' })])
  check('同端口的 UDP 占用不影响 TCP 记录', ev.records[0]?.state === 'free', ev.records[0])
}

/* ---------- 7. IPv6 与 IPv4 同族：仍然算同一个端口 ---------- */
{
  const r = rec({ id: 'g', file: '/opt/a/server.pl', sockets: [{ port: 8080, proto: 'TCP' }] })
  const ev = evaluateClosed([r], [own({ port: 8080, proto: 'TCP6', file: '/opt/a/server.pl' })])
  check('绑到 IPv6 也算端口恢复', ev.recovered.length === 1, ev)
}

/* ---------- 8. 路径写法不同但指向同一文件 ---------- */
{
  const r = rec({ id: 'h', file: '/opt/a//server.pl', sockets: [{ port: 8080, proto: 'TCP' }] })
  const ev = evaluateClosed([r], [own({ port: 8080, file: '/opt/a/server.pl/' })])
  check('多余斜杠 / 结尾斜杠不影响判定', ev.recovered.length === 1, ev)
}

/* ---------- 9. 读不到占用者文件：保守判冲突，不删 ---------- */
{
  const r = rec({ id: 'i', file: '/opt/a/server.pl', sockets: [{ port: 8080, proto: 'TCP' }] })
  const ev = evaluateClosed([r], [own({ port: 8080, file: '', pid: 555, proc: '?' })])
  check('占用者文件读不到时不误判为恢复', ev.recovered.length === 0, ev)
  check('而是标记为冲突', ev.records[0]?.state === 'conflict', ev.records[0])
}

/* ---------- 10. 多端口：任一同文件占回即恢复 ---------- */
{
  const r = rec({
    id: 'j',
    file: '/opt/a/server.pl',
    sockets: [
      { port: 8080, proto: 'TCP' },
      { port: 8081, proto: 'TCP' }
    ]
  })
  const ev = evaluateClosed([r], [own({ port: 8080, file: '/opt/a/server.pl' })])
  check('多端口里有一个被同文件占回 → 恢复', ev.recovered.length === 1, ev)
}

/* ---------- 11. 多端口里有别人占的：冲突优先，不删记录 ---------- */
{
  const r = rec({
    id: 'k',
    file: '/opt/a/server.pl',
    sockets: [
      { port: 8080, proto: 'TCP' },
      { port: 8081, proto: 'TCP' }
    ]
  })
  const ev = evaluateClosed([r], [
    own({ port: 8080, file: '/opt/a/server.pl' }),
    own({ port: 8081, file: '/usr/sbin/nginx', pid: 888, proc: 'nginx' })
  ])
  check('有别人占着端口时判冲突而不是恢复', ev.records[0]?.state === 'conflict', ev.records[0])
  check('冲突时保留记录（不删）', ev.recovered.length === 0, ev)
}

/* ---------- 12. 混合批次：各归各的 ---------- */
{
  const list = [
    rec({ id: 'r1', file: '/opt/a/a.pl', sockets: [{ port: 8001, proto: 'TCP' }] }),
    rec({ id: 'r2', file: '/opt/b/b.pl', sockets: [{ port: 8002, proto: 'TCP' }] }),
    rec({ id: 'r3', file: '/opt/c/c.pl', sockets: [{ port: 8003, proto: 'TCP' }] })
  ]
  const ev = evaluateClosed(list, [
    own({ port: 8001, file: '/opt/a/a.pl' }), // 已恢复
    own({ port: 8002, file: '/usr/sbin/nginx', pid: 999, proc: 'nginx' }) // 冲突
    // 8003 空着
  ])
  check('混合批次：恢复一条', ev.recovered.length === 1 && ev.recovered[0].id === 'r1', ev.recovered.map((x) => x.id))
  check('混合批次：保留两条', ev.records.length === 2, ev.records.map((x) => x.id))
  check(
    '混合批次：冲突与可运行的区分正确',
    ev.records.find((x) => x.id === 'r2')?.state === 'conflict' &&
      ev.records.find((x) => x.id === 'r3')?.state === 'free',
    ev.records.map((x) => ({ id: x.id, s: x.state }))
  )
}

console.log('==== ' + pass + '/' + all + ' 通过')
process.exit(pass === all ? 0 : 1)
