import type { Client } from 'ssh2'

/**
 * 交互式终端（PTY）。
 *
 * 与 RemoteShell.exec 的区别：
 * - exec 是「跑一条命令、拿输出、断开」，用的是 exec channel；
 * - 终端是「登录进去、连续敲命令」，用的是 shell channel（带 PTY），
 *   必须申请 pty-req 才能拿到行编辑、Tab 补全、Ctrl+C 等能力。
 *
 * 复用 RemoteShell 已建立的 SSH 连接（同一个 Client 可以在其上开多个 channel），
 * 所以开终端**不会**多占一条 TCP 连接，只是多一个 session channel。
 */

export interface TerminalSize {
  cols: number
  rows: number
}

export interface TerminalHandlers {
  /** 服务端输出（stdout + stderr 合并，按终端语义本来就混在一起） */
  onData: (data: string) => void
  /** 会话结束 */
  onClose: (code: number | null) => void
  /** 出错 */
  onError: (err: Error) => void
}

export interface TerminalHandle {
  /** 写入用户输入（含回车） */
  write: (data: string) => void
  /** 通知服务端窗口尺寸变化（决定换行、列宽） */
  resize: (size: TerminalSize) => void
  close: () => void
}

/** PTY 环境：xterm-256color 是最通用的选择，Linux 服务器都认 */
const DEFAULT_SIZE: TerminalSize = { cols: 80, rows: 24 }

export function openTerminal(
  client: Client,
  size: TerminalSize,
  handlers: TerminalHandlers
): Promise<TerminalHandle> {
  return new Promise<TerminalHandle>((resolve, reject) => {
    const cols = Math.max(20, Math.floor(size.cols) || DEFAULT_SIZE.cols)
    const rows = Math.max(4, Math.floor(size.rows) || DEFAULT_SIZE.rows)

    let settled = false

    // shell() 的第一个参数是窗口属性：term/cols/rows/width/height
    // height/width 是像素尺寸，给 0 表示不关心
    try {
      client.shell(
        {
          term: 'xterm-256color',
          cols,
          rows,
          // 像素尺寸：ssh2 默认 640×480，传 0 反而会让部分服务器算错行宽，
          // 按常见等宽字体 8×16 估算即可，真实值会在界面尺寸变化时再修正
          width: cols * 8,
          height: rows * 16
        },
        (err, stream) => {
          if (err) {
            const e = err instanceof Error ? err : new Error(String(err))
            if (!settled) {
              settled = true
              reject(new Error(`终端打开失败：${e.message}`))
            } else {
              handlers.onError(new Error(`终端打开失败：${e.message}`))
            }
            return
          }

          if (settled) {
            // 回调重复，直接关掉多余的流
            stream.end()
            return
          }
          settled = true

          // 行结束符用 \r（终端语义），LF 会导致服务端多打一个空行
          stream.on('data', (d: Buffer) => {
            handlers.onData(d.toString('utf8'))
          })
          stream.stderr.on('data', (d: Buffer) => {
            handlers.onData(d.toString('utf8'))
          })
          stream.on('close', (code: number | null) => {
            handlers.onClose(code ?? null)
          })
          stream.on('error', (e: Error) => {
            handlers.onError(e)
          })

          const handle: TerminalHandle = {
            write(data: string) {
              try {
                stream.write(data)
              } catch {
                /* 连接已断，忽略 */
              }
            },
            resize(s: TerminalSize) {
              const c = Math.max(20, Math.floor(s.cols) || DEFAULT_SIZE.cols)
              const r = Math.max(4, Math.floor(s.rows) || DEFAULT_SIZE.rows)
              try {
                // ssh2 的 setWindow 参数顺序是 (rows, cols, height, width)
                stream.setWindow(r, c, 0, 0)
              } catch {
                /* 忽略 */
              }
            },
            close() {
              try {
                stream.end()
              } catch {
                /* ignore */
              }
            }
          }

          resolve(handle)
        }
      )
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e))
      if (!settled) {
        settled = true
        reject(new Error(`终端打开失败：${err.message}`))
      }
    }
  })
}
