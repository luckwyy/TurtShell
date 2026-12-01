/**
 * 传输取消的核心机制（0.6.2）
 *
 * 界面上的按钮只是入口，真正要证明的是**传输真的停下来了**：
 * 原来用的 fastGet / fastPut 没有任何取消入口，一旦开始就只能等它传完，
 * 用户点「取消」等于骗人。所以改成自己接读写流，用 destroy 中断。
 *
 * 这个用例不连服务器，直接用 PassThrough 冒充读写流，验证：
 *  ① 正常搬运的数据完整
 *  ② 取消时 promise 以 TransferAborted 结束（不是普通错误）
 *  ③ 取消后读端真的被 destroy，不会再有数据流过来
 *  ④ 传完之后中断表是干净的（不留悬挂回调）
 */
import { PassThrough } from 'node:stream'
import { SftpService, TransferAborted } from '../src/main/sftp.ts'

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

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** 造一个只提供 copyStream 的服务实例（不需要真连接） */
function makeSvc(): {
  svc: SftpService
  copy: (
    id: string,
    rs: PassThrough,
    ws: PassThrough,
    onBytes: (n: number) => void
  ) => Promise<void>
} {
  const svc = new SftpService(() => {})
  // copyStream 是 private，这里只为验证它的行为，直接取出来用
  const copy = (
    svc as unknown as {
      copyStream: (
        id: string,
        rs: PassThrough,
        ws: PassThrough,
        onBytes: (n: number) => void
      ) => Promise<void>
    }
  ).copyStream.bind(svc)
  return { svc, copy }
}

const main = async (): Promise<void> => {
  /* ---------- 1. 正常搬运 ---------- */
  {
    const { svc, copy } = makeSvc()
    const rs = new PassThrough()
    const ws = new PassThrough()
    let bytes = 0
    const done = copy('t1', rs, ws, (n) => {
      bytes += n
    })
    const chunks: Buffer[] = []
    ws.on('data', (c: Buffer) => chunks.push(c))

    rs.write(Buffer.from('hello '))
    rs.write(Buffer.from('world'))
    rs.end()

    await done
    check('正常传输不报错', true)
    check('字节统计正确', bytes === 11, bytes)
    check('数据确实搬到了写端', Buffer.concat(chunks).toString() === 'hello world', Buffer.concat(chunks).toString())
    check('传完后中断表已清空', svc.activeTransfers === 0, svc.activeTransfers)
  }

  /* ---------- 2. 中途取消 ---------- */
  {
    const { svc, copy } = makeSvc()
    const rs = new PassThrough()
    const ws = new PassThrough()
    const chunks: Buffer[] = []
    ws.on('data', (c: Buffer) => chunks.push(c))

    const done = copy('t2', rs, ws, () => undefined)
    rs.write(Buffer.from('partial-data'))

    await sleep(30)
    const ok = svc.cancelTransfer('t2')
    check('cancelTransfer 返回 true（找到并打断了）', ok === true)

    let err: unknown = null
    try {
      await done
    } catch (e) {
      err = e
    }
    check('取消后 promise 以 TransferAborted 结束', err instanceof TransferAborted, String(err))
    check('不是被当成普通失败', !(err instanceof Error) || err.name === 'TransferAborted', (err as Error)?.name)

    // 取消之后再写，读端已 destroy，不应该再有新数据被搬过去
    const before = Buffer.concat(chunks).length
    try {
      rs.write(Buffer.from('after-cancel'))
      rs.end()
    } catch {
      /* destroy 后写入可能直接抛，属于预期 */
    }
    await sleep(50)
    check('取消后不再搬运新数据', Buffer.concat(chunks).length === before, {
      before,
      after: Buffer.concat(chunks).length
    })
    check('取消后读端已销毁', rs.destroyed === true, rs.destroyed)
    check('取消后中断表里没有它', svc.cancelTransfer('t2') === false)
  }

  /* ---------- 3. 不存在 / 已完成的任务 ---------- */
  {
    const { svc } = makeSvc()
    check('取消一个不存在的任务返回 false', svc.cancelTransfer('nope') === false)
  }

  /* ---------- 4. 两条并行传输互不干扰 ---------- */
  {
    const { svc, copy } = makeSvc()
    const rsA = new PassThrough()
    const wsA = new PassThrough()
    const rsB = new PassThrough()
    const wsB = new PassThrough()
    const gotB: Buffer[] = []
    wsB.on('data', (c: Buffer) => gotB.push(c))

    const a = copy('ta', rsA, wsA, () => undefined)
    const b = copy('tb', rsB, wsB, () => undefined)
    a.catch(() => undefined) // 下面会主动取消 A，先挂个兜底避免 unhandled

    rsB.write(Buffer.from('B-data'))
    svc.cancelTransfer('ta')
    await sleep(30)
    rsB.end()
    await b

    check('取消 A 不影响 B 正常完成', Buffer.concat(gotB).toString() === 'B-data', Buffer.concat(gotB).toString())
    check('并行场景下中断表也清空了', svc.activeTransfers === 0, svc.activeTransfers)
  }

  console.log('==== ' + pass + '/' + all + ' 通过')
  process.exit(pass === all ? 0 : 1)
}

void main()
