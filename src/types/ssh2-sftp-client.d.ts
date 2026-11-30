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
  }

  export default class SftpClient {
    constructor(name?: string)
    connect(options: ConnectOptions): Promise<void>
    end(): Promise<void>
    list(remotePath: string): Promise<FileInfo[]>
    stat(remotePath: string): Promise<StatInfo>
    mkdir(remotePath: string, recursive?: boolean): Promise<string>
    rmdir(remotePath: string, recursive?: boolean): Promise<void>
    delete(remotePath: string, noErrorOK?: boolean): Promise<void>
    rename(fromPath: string, toPath: string): Promise<void>
    fastPut(localPath: string, remotePath: string, options?: TransferOptions): Promise<string>
    fastGet(remotePath: string, localPath: string, options?: TransferOptions): Promise<string>
    get(remotePath: string, options?: Record<string, unknown>): Promise<Buffer | string>
    put(
      input: Buffer | string,
      remotePath: string,
      options?: Record<string, unknown>
    ): Promise<string>
  }
}
