declare module 'ssh2-sftp-client' {
  export interface ConnectOptions {
    host?: string
    port?: number
    username?: string
    password?: string
    privateKey?: string | Buffer
    readyTimeout?: number
    retries?: number
    [key: string]: unknown
  }

  export interface FileInfo {
    type: string
    name: string
    size: number
    modifyTime: number
    accessTime: number
    rights?: { user?: string; group?: string; other?: string }
    owner?: number
    group?: number
    longname?: string
  }

  export interface StatInfo {
    isDirectory: boolean
    isFile: boolean
    size: number
    mode?: number
    [key: string]: unknown
  }

  export interface TransferOptions {
    step?: (totalTransferred: number, chunk: number, total: number) => void
    concurrency?: number
    chunkSize?: number
    [key: string]: unknown
  }

  export default class SftpClient {
    constructor(name?: string)
    /**
     * 底层 ssh2 客户端。
     *
     * 握手进行中要能把它掐掉：ssh2 的 Client.destroy() 会销毁底层 socket，
     * 正在等待握手的 connect promise 随即 reject。
     */
    client: {
      destroy?: () => void
      end?: () => void
    }
    connect(options: ConnectOptions): Promise<void>
    end(): Promise<void>
    list(remotePath: string): Promise<FileInfo[]>
    stat(remotePath: string): Promise<StatInfo>
    mkdir(remotePath: string, recursive?: boolean): Promise<string>
    rmdir(remotePath: string, noErrorOK?: boolean): Promise<void>
    delete(remotePath: string, noErrorOK?: boolean): Promise<void>
    rename(fromPath: string, toPath: string): Promise<void>
    fastPut(localPath: string, remotePath: string, options?: TransferOptions): Promise<string>
    fastGet(remotePath: string, localPath: string, options?: TransferOptions): Promise<string>
    realPath(remotePath: string, addListeners?: boolean): Promise<string>
    get(remotePath: string, options?: Record<string, unknown>): Promise<Buffer | string>
    put(
      input: Buffer | string,
      remotePath: string,
      options?: TransferOptions
    ): Promise<string>
    /**
     * 流式读/写。
     *
     * 库本身提供了（index.js 里的 createReadStream / createWriteStream），
     * 只是自带的类型声明没写全。之所以要用它们而不是 fastGet / fastPut：
     * 只有拿到流句柄才可能在中途 destroy，实现真正的「取消」。
     */
    createReadStream(
      remotePath: string,
      options?: { highWaterMark?: number; start?: number; end?: number; autoClose?: boolean }
    ): import('node:stream').Readable
    createWriteStream(
      remotePath: string,
      options?: { highWaterMark?: number; mode?: number; autoClose?: boolean }
    ): import('node:stream').Writable
  }
}
