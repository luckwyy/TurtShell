declare module 'ssh2' {
  import { EventEmitter } from 'node:events'

  export interface ConnectConfig {
    host?: string
    port?: number
    username?: string
    password?: string
    readyTimeout?: number
    keepaliveInterval?: number
    keepaliveCountMax?: number
  }

  /** PTY 窗口属性：term/cols/rows 是 pty-req 的参数 */
  export interface WindowOptions {
    term?: string
    cols?: number
    rows?: number
    width?: number
    height?: number
  }

  export interface ClientChannel extends EventEmitter {
    stderr: EventEmitter
    close(): void
    /** 写入服务端 stdin */
    write(data: string): boolean
    /** 通知服务端窗口尺寸变化（ssh2 的参数顺序是 rows, cols, height, width） */
    setWindow(rows: number, cols: number, height: number, width: number): void
    end(): void
  }

  export class Client extends EventEmitter {
    connect(config: ConnectConfig): void
    exec(
      command: string,
      callback: (err: Error | undefined, channel: ClientChannel) => void
    ): void
    /**
     * 申请一个交互式 shell（带 PTY）。
     * 终端功能靠它：没有 pty-req 就没有行编辑、Tab 补全、Ctrl+C。
     */
    shell(
      window: WindowOptions,
      callback: (err: Error | undefined, channel: ClientChannel) => void
    ): void
    end(): void
  }
}
