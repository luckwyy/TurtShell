/**
 * 主进程连接服务的真实验证（不经过 Electron）。
 *
 * 用一个本地 TCP 服务器当靶子：它接受连接但不回应 SSH 握手，
 * 模拟「服务器不可达 / 防火墙丢包」这种最常见的连不上场景。
 *
 * 验四件事：
 *  1) 主动撤销要立刻收场，不用等满 30 秒预算，原因原样透出；
 *  2) 撤销指令早于连接时也要立刻拒绝；
 *  3) 连不上时不会提前失败——一直等到 30 秒总预算耗尽；
 *  4) 预算耗尽后自己掐断，报的是「已撤销」，且 socket 没有残留。
 *
 * 跑法：
 *   node --experimental-strip-types --import ./harness/ts-resolve.mjs harness/sftp-timeout-check.mts
 */
import net from 'node:net'
import { SftpService } from '../src/main/sftp.ts'

const results: { name: string; ok: boolean; detail?: string }[] = []
const check = (name: string, ok: boolean, detail?: string): void => {
  results.push({ name, ok })
  console.log((ok ? 'OK   ' : 'FAIL ') + name + (detail ? '  ' + detail : ''))
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * 客户端侧的 socket 是否已销毁。
 *
 * 只能查客户端：服务端 accept 出去的那个 socket 在同一进程里也算活跃句柄，
 * 但它归靶子所有。握手期间缓冲区里有 SSH 版本字符串，destroy() 发的是 RST
 * 而不是 FIN，靶子不主动读就感知不到 —— 这是 TCP 的正常行为，不是残留。
 */
function clientSocketDestroyed(svc: SftpService): boolean {
  const c = (svc as unknown as { client?: { client?: { _sock?: { destroyed?: boolean } } } }).client
  const sock = c?.client?._sock
  return sock ? sock.destroyed === true : true
}

/** 起一个「只 accept 不说话」的服务器 */
async function startBlackHole(): Promise<{
  port: number
  close: () => void
}> {
  const srv = net.createServer((sock) => {
    sock.on('error', () => {})
    // 故意什么都不回：让 SSH 握手一直等下去
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const addr = srv.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  return { port, close: () => srv.close() }
}

const opts = (port: number) => ({
  host: '127.0.0.1',
  port,
  username: 'root',
  password: 'whatever'
})

async function main(): Promise<void> {
  /* ---------- 场景一：主动撤销要立刻收场 ---------- */
  {
    const hole = await startBlackHole()
    const svc = new SftpService(() => {})
    const t0 = Date.now()
    const p = svc.connect(opts(hole.port))
    // 连上黑洞服务器，等它卡在握手上，再喊停
    await sleep(300)
    svc.abortConnect('已取消本次连接')
    let msg = ''
    let failed = false
    try {
      await p
    } catch (e) {
      failed = true
      msg = e instanceof Error ? e.message : String(e)
    }
    const dt = Date.now() - t0
    check('撤销后 connect 以失败告终', failed, `耗时 ${dt}ms`)
    check('撤销原因原样透出', msg === '已取消本次连接', JSON.stringify(msg))
    check('撤销不必等满 30 秒预算', dt < 5000, `耗时 ${dt}ms`)

    await sleep(300)
    check('撤销后客户端 socket 已销毁', clientSocketDestroyed(svc))
    hole.close()
  }

  /* ---------- 场景二：撤销早于 connect 调用 ---------- */
  {
    const hole = await startBlackHole()
    const svc = new SftpService(() => {})
    // 先撤销再连：connect 必须立刻拒绝，不能真的去握手
    svc.abortConnect('已取消本次连接')
    let msg = ''
    let failed = false
    const t0 = Date.now()
    try {
      await svc.connect(opts(hole.port))
    } catch (e) {
      failed = true
      msg = e instanceof Error ? e.message : String(e)
    }
    const dt = Date.now() - t0
    check('撤销早于连接时也立即拒绝', failed && dt < 1000, `耗时 ${dt}ms`)
    check('早撤销的原因也透出', msg === '已取消本次连接', JSON.stringify(msg))
    hole.close()
  }

  /* ---------- 场景三：连不上时不提前失败 ---------- */
  {
    const hole = await startBlackHole()
    const svc = new SftpService(() => {})
    const p = svc.connect(opts(hole.port))
    let settled = false
    p.then(
      () => (settled = true),
      () => (settled = true)
    )
    await sleep(2000)
    check('连不上时不会提前失败（会一直等到预算耗尽）', settled === false)
    svc.abortConnect('收尾')
    await p.catch(() => {})
    hole.close()
  }

  /* ---------- 场景四：预算耗尽后自己掐断 ---------- */
  {
    const hole = await startBlackHole()
    const svc = new SftpService(() => {})
    const t0 = Date.now()
    let msg = ''
    let failed = false
    try {
      await svc.connect(opts(hole.port))
    } catch (e) {
      failed = true
      msg = e instanceof Error ? e.message : String(e)
    }
    const dt = Date.now() - t0
    check('预算耗尽后以失败告终', failed, `耗时 ${dt}ms`)
    check('耗时在 30 秒预算附近', dt >= 29000 && dt <= 33000, `耗时 ${dt}ms`)
    check('报的是「已撤销」而不是笼统的连接失败', /已撤销/.test(msg), JSON.stringify(msg))

    await sleep(300)
    check('预算耗尽后客户端 socket 已销毁', clientSocketDestroyed(svc))
    hole.close()
  }

  const failedCount = results.filter((r) => !r.ok).length
  console.log(`\n==== ${results.length - failedCount}/${results.length} 通过`)
  process.exit(failedCount === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
