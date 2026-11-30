import { Client } from 'ssh2'
import type { ConnectOptions } from './sftp'
import { openTerminal, type TerminalHandlers, type TerminalHandle, type TerminalSize } from './terminal'

export interface ExecResult {
  stdout: string
  stderr: string
  code: number | null
}

/**
 * 独立的 SSH 会话，只用来执行命令。
 * SFTP 通道（ssh2-sftp-client）不提供 exec 能力，所以另开一条连接；
 * 命令执行和文件传输互不阻塞，代价是多一条 SSH 连接。
 */
export class RemoteShell {
  private client: Client | null = null
  private connecting: Promise<Client> | null = null

  constructor(private opts: ConnectOptions) {}

  private async ensure(): Promise<Client> {
    if (this.client) return this.client
    if (this.connecting) return this.connecting

    this.connecting = new Promise<Client>((resolve, reject) => {
      const c = new Client()
      const timer = setTimeout(() => reject(new Error('连接超时：Shell 会话未能建立')), 25000)
      c.on('ready', () => {
        clearTimeout(timer)
        this.client = c
        resolve(c)
      })
      c.on('error', (err) => {
        clearTimeout(timer)
        this.client = null
        reject(new Error(`Shell 会话失败：${err.message}`))
      })
      c.on('close', () => {
        this.client = null
      })
      c.connect({
        host: this.opts.host,
        port: this.opts.port,
        username: this.opts.username,
        password: this.opts.password,
        readyTimeout: 20000,
        keepaliveInterval: 15000,
        keepaliveCountMax: 3
      })
    }).finally(() => {
      this.connecting = null
    })

    return this.connecting
  }

  async exec(command: string, timeoutMs = 20000): Promise<ExecResult> {
    const c = await this.ensure()
    return new Promise<ExecResult>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        reject(new Error(`命令执行超时（${Math.round(timeoutMs / 1000)} 秒）`))
      }, timeoutMs)

      c.exec(command, (err, stream) => {
        if (err) {
          clearTimeout(timer)
          settled = true
          reject(new Error(err.message))
          return
        }
        let stdout = ''
        let stderr = ''
        stream.on('data', (d: Buffer) => {
          stdout += d.toString('utf8')
        })
        stream.stderr.on('data', (d: Buffer) => {
          stderr += d.toString('utf8')
        })
        stream.on('close', (code: number | null) => {
          clearTimeout(timer)
          if (settled) return
          settled = true
          resolve({ stdout, stderr, code: code ?? null })
        })
      })
    })
  }

  /**
   * 打开一个交互式终端。
   *
   * 复用同一条 SSH 连接（同一个 Client 上可以开多个 channel），
   * 所以开终端不会多占 TCP 连接，只是多一个 session channel。
   */
  async openShell(size: TerminalSize, handlers: TerminalHandlers): Promise<TerminalHandle> {
    const c = await this.ensure()
    return openTerminal(c, size, handlers)
  }

  close(): void {
    const c = this.client
    this.client = null
    try {
      c?.end()
    } catch {
      /* ignore */
    }
  }
}
