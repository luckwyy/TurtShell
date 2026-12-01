/**
 * 真实 SSH 服务器的验证：确认「连接成功」这条路没被改坏。
 *
 * 用 ssh2 的 Server 起一个只支持密码认证的 SSH 服务，
 * 客户端用 SftpService 连它，验证：
 *  1) 能连上（预算没误伤正常连接）；
 *  2) 连上之后倒计时那套钩子不再干扰（abortHook 已清空）；
 *  3) 断开后 socket 正常释放。
 */
// ssh2 是 CommonJS 包，具名导出要从 default 上取
import ssh2 from 'ssh2'
import { SftpService } from '../src/main/sftp.ts'

const { Server, utils } = ssh2 as unknown as {
  Server: typeof import('ssh2').Server
  utils: typeof import('ssh2').utils
}

const results: { name: string; ok: boolean; detail?: string }[] = []
const check = (name: string, ok: boolean, detail?: string): void => {
  results.push({ name, ok })
  console.log((ok ? 'OK   ' : 'FAIL ') + name + (detail ? '  ' + detail : ''))
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** 造一对临时密钥（服务端 hostKeys 用私钥） */
function makeKeyPair(): { privateKey: Buffer; publicKey: Buffer } {
  // ssh2 的 generateKeyPairSync 返回的是 { private, public }
  const keys = utils.generateKeyPairSync('ed25519') as unknown as {
    private: Buffer
    public: Buffer
  }
  return { privateKey: keys.private, publicKey: keys.public }
}

async function main(): Promise<void> {
  const kp = makeKeyPair()

  const srv = new Server({ hostKeys: [kp.privateKey] }, (client) => {
    client.on('authentication', (ctx) => {
      // SftpService 目前只走密码认证，服务端就认密码
      if (ctx.method === 'password' && ctx.username === 'root' && ctx.password === 'secret') {
        ctx.accept()
      } else {
        ctx.reject(['password'])
      }
    })
    client.on('ready', () => {
      client.on('session', (accept) => {
        const sess = accept()
        sess.on('sftp', (acceptSftp) => {
          const sftp = acceptSftp()
          // 只需要握手成功，目录操作不在本用例范围
          void sftp
        })
      })
    })
  })

  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const addr = srv.address() as { port: number }
  const port = addr.port

  const svc = new SftpService(() => {})

  /* ---------- 连得上 ---------- */
  let connected = false
  let msg = ''
  const t0 = Date.now()
  try {
    await svc.connect({
      host: '127.0.0.1',
      port,
      username: 'root',
      password: 'secret'
    })
    connected = true
  } catch (e) {
    msg = e instanceof Error ? e.message : String(e)
  }
  const dt = Date.now() - t0
  check('能连上真实 SSH 服务器', connected, connected ? `耗时 ${dt}ms` : JSON.stringify(msg))

  if (connected) {
    check('连上后 connected 为真', svc.connected)
    // 连上之后再调 abortConnect 不该影响已经建好的连接
    svc.abortConnect('迟到的撤销')
    await sleep(200)
    check('迟到的撤销不打断已建立的连接', svc.connected)
    await svc.disconnect()
    check('断开后 connected 为假', !svc.connected)
  }

  srv.close()
  const failedCount = results.filter((r) => !r.ok).length
  console.log(`\n==== ${results.length - failedCount}/${results.length} 通过`)
  process.exit(failedCount === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
