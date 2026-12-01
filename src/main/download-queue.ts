import nodePath from 'node:path'
import { SftpService, type TransferProgress } from './sftp'

export interface BatchItem {
  /** 远程绝对路径 */
  path: string
  isDir: boolean
}

/** 同时进行的下载任务上限 */
export const DOWNLOAD_LIMIT = 5

interface Job {
  item: BatchItem
  dir: string
  overwrite: boolean
  task: TransferProgress
}

/**
 * 批量下载队列。
 * 需求是「最多 5 个同时下载，其余等待」——所以这里不是简单地并发 5 个，
 * 而是先把全部条目以 queued 状态推给界面（用户立刻看到队列长度），
 * 再按空位逐个交给 SftpService 执行。id 先在入队时生成并透传给 service，
 * 这样同一条任务在面板里只会原地从「等待中」变成「进行中」，不会出现两条记录。
 */
export class DownloadQueue {
  private queue: Job[] = []
  private running = 0
  private seq = 0

  constructor(
    private svc: SftpService,
    private emit: (p: TransferProgress) => void
  ) {}

  get pending(): number {
    return this.queue.length
  }

  get active(): number {
    return this.running
  }

  addAll(items: BatchItem[], localDir: string, overwrite: boolean): TransferProgress[] {
    const created: TransferProgress[] = []
    for (const item of items) {
      const name = nodePath.basename(item.path) || item.path
      const task: TransferProgress = {
        id: `q${Date.now().toString(36)}_${++this.seq}`,
        name,
        direction: 'down',
        total: 0,
        transferred: 0,
        status: 'queued',
        startedAt: Date.now(),
        localPath: nodePath.join(localDir, name),
        current: '等待中…'
      }
      this.queue.push({ item, dir: localDir, overwrite, task })
      this.emit({ ...task })
      created.push(task)
    }
    this.pump()
    return created
  }

  /**
   * 取消一条任务。
   *
   * 两种情况分开处理，语义完全不同：
   *  - 还在排队 → 直接从队列里摘掉，它根本没开始，不会占用任何东西；
   *  - 正在传   → 交给 SftpService 去 destroy 读写流，真正停下来。
   *
   * 返回它原本处于哪种状态（没有这条任务则返回 false）。
   */
  cancel(id: string): 'queued' | 'running' | false {
    const i = this.queue.findIndex((j) => j.task.id === id)
    if (i >= 0) {
      const [job] = this.queue.splice(i, 1)
      this.emit({ ...job.task, status: 'cancelled', error: '', current: '' })
      return 'queued'
    }
    // 已经开始跑的：队列里已经没有它了，只能从 service 那边掐流
    return this.svc.cancelTransfer(id) ? 'running' : false
  }

  /** 清空尚未开始的任务（断开连接时调用，避免把旧连接的任务带到下次） */
  clear(): void {
    for (const job of this.queue) {
      this.emit({
        ...job.task,
        status: 'error',
        error: '已取消（连接已断开）',
        current: ''
      })
    }
    this.queue = []
  }

  private pump(): void {
    while (this.running < DOWNLOAD_LIMIT && this.queue.length > 0) {
      const job = this.queue.shift()!
      this.running++
      void this.run(job).finally(() => {
        this.running--
        this.pump()
      })
    }
  }

  private async run(job: Job): Promise<void> {
    try {
      if (job.item.isDir) {
        await this.svc.downloadDir(job.item.path, job.dir, job.overwrite, job.task.id)
      } else {
        await this.svc.downloadFile(job.item.path, job.task.localPath!, job.task.id)
      }
    } catch {
      // service 已经把失败原因写进同一条任务并推给界面了，这里只需要继续跑队列
    }
  }
}
