import { app, BrowserWindow, ipcMain, dialog, shell, nativeImage, clipboard } from 'electron'
import nodePath from 'node:path'
import fs from 'node:fs'
import { SftpService, type ConnectOptions, type TransferProgress } from './sftp'
import type { TextMeta } from './textprobe'
import { RemoteShell } from './remote-exec'
import { listPerl, runPerl, diagnosePerl, type RunOptions } from './perl'
import { listPorts } from './net'
import { killAndRemember, listClosedEvaluated, relaunch } from './proc-actions'
import { closeAllPreviewWindows, openPdfWindow, takePendingPdf } from './preview-window'
import { clearClosed, removeClosed, serverKey } from './closed-store'
import { readSysStatus } from './sysinfo'
import { readClipboardFiles } from './clipboard-files'
import type { TerminalHandle, TerminalSize } from './terminal'
import { copyEntry, moveEntry } from './fileops'
import { OpLogger } from './oplog'
import { DownloadQueue, DOWNLOAD_LIMIT, type BatchItem } from './download-queue'
import { CONNECT_CANCEL_MSG, CONNECT_POLICY } from '../shared/connect'
import {
  loadConnections,
  saveConnections,
  encryptPassword,
  decryptPassword,
  type SavedConnection
} from './store'

let mainWindow: BrowserWindow | null = null

/**
 * 一条连接的全部运行时资源。
 *
 * 0.4.0 之前这里是四个全局单例（service / remoteShell / opLog / downloadQueue），
 * 同一时刻只能有一台服务器。现在改成按会话 id 建池：每个标签页一套资源，
 * 互不干扰——断开一台不影响另一台，传输队列也各自独立。
 */
interface Session {
  id: string
  label: string
  opts: ConnectOptions
  sftp: SftpService
  shell: RemoteShell
  log: OpLogger
  queue: DownloadQueue
  /** 交互式终端（PTY）。一个会话可以开多个终端，用 termId 区分 */
  terms: Map<string, TerminalHandle>
}

const sessions = new Map<string, Session>()

/**
 * 正在建立、还没成功的连接。
 *
 * 连接期间会话还没进池子（先进池子的话，失败的连接会留下一个空标签），
 * 但渲染层这时可能要点「取消连接」——靠这张表找到对应的服务实例，
 * 让它把底层 socket 掐掉。连接成功或失败后立刻从表里摘掉。
 */
const pendingConnects = new Map<string, SftpService>()

type Envelope<T> = { ok: true; data: T } | { ok: false; error: string }

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

async function wrap<T>(fn: () => Promise<T> | T): Promise<Envelope<T>> {
  try {
    return { ok: true, data: await fn() }
  } catch (err) {
    return { ok: false, error: errText(err) }
  }
}

/** 取会话；拿不到就抛一个用户能看懂的错误（标签已关、连接已断都走这里） */
function need(sid: string | undefined): Session {
  const s = sid ? sessions.get(sid) : undefined
  if (!s) throw new Error('该连接已关闭，请重新连接服务器')
  return s
}

/**
 * 会话 → 服务器身份（用户名@主机:端口）。
 *
 * 「已关闭运行的进程」「终端的断开历史」都按这个 key 存，
 * 所以断开重连同一台机器还能看到上次的记录；换一台服务器互不相干。
 */
function keyOf(sid: string): string {
  const s = need(sid)
  return serverKey(s.opts.username, s.opts.host, s.opts.port)
}

/**
 * 与 wrap 相同，但把这次操作写进对应会话的服务器端日志。
 * 日志写入是「尽力而为」：记不下来也不影响操作本身。
 */
async function logged<T>(
  sid: string,
  op: string,
  target: string | (() => string),
  fn: () => Promise<T> | T,
  note?: string | (() => string)
): Promise<Envelope<T>> {
  const t0 = Date.now()
  const pick = (v: string | (() => string) | undefined): string => {
    try {
      return typeof v === 'function' ? v() : (v ?? '')
    } catch {
      return ''
    }
  }
  const log = sessions.get(sid)?.log
  try {
    const data = await fn()
    log?.write(op, pick(target), 'OK', Date.now() - t0, pick(note))
    return { ok: true, data }
  } catch (err) {
    const msg = errText(err)
    log?.write(op, pick(target), 'FAIL', Date.now() - t0, `${pick(note)} ${msg}`.trim())
    return { ok: false, error: msg }
  }
}

/**
 * 关闭一个会话并落盘它的日志。
 * 顺序有讲究：先写 DISCONNECT、flush，再关 shell 与 sftp——
 * 反过来的话 flush 没有可用的 shell，最后几条记录就丢了。
 */
async function closeSession(sid: string, reason: string): Promise<void> {
  const s = sessions.get(sid)
  if (!s) return
  sessions.delete(sid)
  s.queue.clear()
  // 终端要先关：它们的 channel 还挂在同一条 SSH 连接上
  try {
    for (const t of s.terms.values()) t.close()
  } catch {
    /* ignore */
  }
  s.terms.clear()
  try {
    s.log.write('DISCONNECT', reason, 'OK', 0)
    await s.log.flush()
  } catch {
    /* 日志失败不影响断开 */
  }
  try {
    s.shell.close()
  } catch {
    /* ignore */
  }
  await s.sftp.disconnect()
}

/**
 * 窗口/任务栏图标：打包后直接取 exe 内嵌图标，开发时用 build/icon.ico。
 * Windows 上任务栏默认就认 exe 图标，这里显式设置是为了开发态也有图标。
 */
function windowIcon(): string | Electron.NativeImage | undefined {
  if (app.isPackaged) {
    const img = nativeImage.createFromPath(process.execPath)
    if (!img.isEmpty()) return img
  }
  const dev = nodePath.join(app.getAppPath(), 'build', 'icon.ico')
  return fs.existsSync(dev) ? dev : undefined
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 940,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    title: '远程文件管家',
    icon: windowIcon(),
    backgroundColor: '#f3f4f6',
    webPreferences: {
      preload: nodePath.join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      /*
       * 打开 Chromium 的插件机制 —— Electron 的内置 PDF 阅读器就挂在它上面。
       * PDF 预览就是把字节包成 blob URL 丢给一个 iframe 渲染，
       * 不需要引 pdf.js 那类几 MB 的库。
       */
      plugins: true
    }
  })

  mainWindow.on('ready-to-show', () => mainWindow?.show())

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(nodePath.join(__dirname, '../renderer/index.html'))
  }

  mainWindow.on('closed', () => {
    /*
     * 主界面关掉就把预览窗口一起收走。
     * 否则会剩下几个「孤儿窗口」，应用既不退出、用户也没法再回到主界面 ——
     * 在任务管理器里才关得掉，比直接一起关掉难受得多。
     */
    closeAllPreviewWindows()
    mainWindow = null
  })
}

/** 预览窗口该加载哪个页面（开发走 dev server，打包走 asar 里的 preview.html） */
function previewPageUrl(): string {
  const dev = process.env['ELECTRON_RENDERER_URL']
  if (dev) return `${dev}/preview.html`
  return 'file:///' + nodePath.join(__dirname, '../renderer/preview.html').replace(/\\/g, '/')
}

function registerIpc(): void {
  /** 传输进度统一从主窗口推给渲染层；带上 sid 与服务器名，面板才能按会话分组显示 */
  const emit = (sid: string, label: string, p: TransferProgress): void => {
    mainWindow?.webContents.send('transfer:progress', { ...p, sid, label })
  }

  /* ---------- 连接 ---------- */
  ipcMain.handle(
    'sftp:connect',
    (_e, sid: string, opts: ConnectOptions & { label?: string }) => {
      const t0 = Date.now()
      return wrap(async () => {
        if (!sid) throw new Error('缺少会话标识')
        // 同一个 sid 只允许一条连接：重复连就是「重连」，先把旧的收干净
        await closeSession(sid, '重新连接')

        const label = opts.label?.trim() || `${opts.username}@${opts.host}`
        const sftp = new SftpService((p) => emit(sid, label, p))

        // 关键顺序：先在独立实例上把连接建立起来，成功了才登记进池子。
        // 失败时池子里原来那台服务器完全没被动过，用户不会因为点错一行就掉线。
        // 建立期间挂进待连接表，渲染层随时可以喊停。
        pendingConnects.set(sid, sftp)
        try {
          await sftp.connect(opts)
        } finally {
          pendingConnects.delete(sid)
        }

        const shell = new RemoteShell(opts)
        const log = new OpLogger(shell, opts.host, opts.username)
        const queue = new DownloadQueue(sftp, (p) => emit(sid, label, p))

        sessions.set(sid, {
          id: sid,
          label,
          opts,
          sftp,
          shell,
          log,
          queue,
          terms: new Map<string, TerminalHandle>()
        })

        // 不 await：建日志要另开一条 Shell 会话，不能让它拖慢用户感知的连接速度
        void log.begin()
        log.write('CONNECT', `${opts.username}@${opts.host}:${opts.port}`, 'OK', Date.now() - t0)
        return { label }
      })
    }
  )

  ipcMain.handle('sftp:disconnect', (_e, sid: string) =>
    wrap(async () => {
      await closeSession(sid, '用户断开')
    })
  )

  /**
   * 撤销一次正在进行的连接。
   *
   * 倒计时归零、或用户手动点「取消连接」时由渲染层调用。
   * 被撤销的连接不会进会话池，也不会留下标签页，等于这次动作完全没发生。
   */
  ipcMain.handle('sftp:cancelConnect', (_e, sid: string, reason: string) =>
    wrap(async () => {
      pendingConnects.get(sid)?.abortConnect(reason || CONNECT_CANCEL_MSG)
    })
  )

  /**
   * 连接策略（倒计时秒数与提示文案）。
   *
   * 渲染层不直接 import src/shared 下的常量（渲染进程的 vite root 是
   * src/renderer，跨目录引用在开发模式下会被 fs.allow 拦下），
   * 所以从主进程这里拿一份过去，两边保证是同一套数字。
   */
  ipcMain.handle('app:connectPolicy', () => wrap(() => CONNECT_POLICY))

  /* ---------- 服务器端操作日志 ---------- */
  ipcMain.handle('log:list', (_e, sid: string) => wrap(async () => need(sid).log.list()))

  ipcMain.handle('log:read', (_e, sid: string, name: string) =>
    wrap(async () => need(sid).log.read(name))
  )

  /* ---------- Perl 后台进程 ---------- */
  ipcMain.handle('perl:list', (_e, sid: string) => wrap(() => listPerl(need(sid).shell)))

  ipcMain.handle('perl:run', (_e, sid: string, remotePath: string, opts?: RunOptions) =>
    logged(
      sid,
      'RUN',
      opts?.port ? `${remotePath}（端口 ${opts.port}）` : remotePath,
      () => runPerl(need(sid).shell, remotePath, opts ?? {})
    )
  )

  /**
   * 关闭进程（Perl 后台与传输层共用）。
   * 关闭前先把启动信息记进「已关闭运行的进程」，否则杀完就再也拿不到它的命令行，
   * 想重新运行只能靠回忆。sshd 的保护在 killAndRemember 里统一拦。
   */
  ipcMain.handle('perl:kill', (_e, sid: string, pid: number) =>
    logged(sid, 'KILL', `pid ${pid}`, () => killAndRemember(need(sid).shell, keyOf(sid), pid))
  )

  /* ---------- 传输层：关闭进程 ---------- */
  ipcMain.handle('net:kill', (_e, sid: string, pid: number) =>
    logged(sid, 'KILL', `端口进程 pid ${pid}`, () => killAndRemember(need(sid).shell, keyOf(sid), pid))
  )

  /* ---------- 已关闭运行的进程 ---------- */
  // 列表会顺手清掉「端口已被同一程序重新占住」的记录，并把冲突的标出来
  ipcMain.handle('closed:list', (_e, sid: string) =>
    wrap(() => listClosedEvaluated(need(sid).shell, keyOf(sid)))
  )

  ipcMain.handle('closed:run', (_e, sid: string, id: string) =>
    logged(sid, 'RUN', `重新运行已关闭进程 ${id}`, async () => {
      const res = await relaunch(need(sid).shell, keyOf(sid), id)
      if (!res.alive) {
        throw new Error(
          `进程 ${res.pid} 启动后立刻退出了。` + (res.output ? `\n启动日志：\n${res.output}` : '')
        )
      }
      return res
    })
  )

  ipcMain.handle('closed:remove', (_e, sid: string, id: string) =>
    wrap(() => ({ removed: removeClosed(keyOf(sid), id) }))
  )

  ipcMain.handle('closed:clear', (_e, sid: string) =>
    wrap(() => ({ removed: clearClosed(keyOf(sid)) }))
  )

  ipcMain.handle('perl:diag', (_e, sid: string) => wrap(() => diagnosePerl(need(sid).shell)))

  /* ---------- TCP 监听端口 ---------- */
  ipcMain.handle('net:list', (_e, sid: string) => wrap(() => listPorts(need(sid).shell)))

  /* ---------- 服务器状态（内存 / CPU / 存储） ----------
     刻意不走 logged()：这个接口按 10 秒~5 分钟轮询，写进操作日志会把日志刷满，
     而且它是只读采集，没有改动任何东西。 */
  ipcMain.handle('sys:status', (_e, sid: string) => wrap(() => readSysStatus(need(sid).shell)))

  /* ---------- 交互式终端（PTY） ----------
     走 SSH 的 shell channel，与 exec 通道共用同一条 SSH 连接。
     一个会话可以开多个终端（像浏览器标签），用 termId 区分。
     终端里的命令是用户自己敲的，不逐条写进操作日志（否则刷屏），
     但「打开 / 关闭终端」这个动作本身要留痕。 */
  ipcMain.handle('term:open', (_e, sid: string, termId: string, size: TerminalSize) =>
    wrap(async () => {
      const s = need(sid)
      if (!termId) throw new Error('缺少终端标识')
      // 已经开着一个就复用：重连或重复点击不该开出第二个光标
      const exist = s.terms.get(termId)
      if (exist) {
        exist.resize(size)
        return { reused: true }
      }
      const handle = await s.shell.openShell(size, {
        onData: (data) => {
          mainWindow?.webContents.send('term:data', { sid, termId, data })
        },
        onClose: (code) => {
          const cur = sessions.get(sid)
          cur?.terms.delete(termId)
          // reason 区分两种退出：
          // - shell（用户敲 exit/quit 或被服务端踢掉）：渲染层要把列表项删掉
          // - closed（我们主动关闭的，或整个会话断开）：渲染层只标记「已断开」，保留历史
          mainWindow?.webContents.send('term:exit', { sid, termId, code, reason: 'shell' })
        },
        onError: (err) => {
          mainWindow?.webContents.send('term:error', { sid, termId, error: err.message })
        }
      })
      s.terms.set(termId, handle)
      return { reused: false }
    })
  )

  ipcMain.handle('term:write', (_e, sid: string, termId: string, data: string) =>
    wrap(() => {
      const t = need(sid).terms.get(termId)
      if (!t) throw new Error('终端未打开')
      t.write(data)
    })
  )

  ipcMain.handle('term:resize', (_e, sid: string, termId: string, size: TerminalSize) =>
    wrap(() => {
      need(sid).terms.get(termId)?.resize(size)
    })
  )

  ipcMain.handle('term:close', (_e, sid: string, termId: string) =>
    wrap(() => {
      const s = need(sid)
      s.terms.get(termId)?.close()
      s.terms.delete(termId)
    })
  )


  /* ---------- 移动 / 复制 ---------- */
  ipcMain.handle('fs:move', (_e, sid: string, from: string, destDir: string) =>
    logged(sid, 'MOVE', `${from} → ${destDir}`, () => {
      const s = need(sid)
      return moveEntry(s.sftp, s.shell, from, destDir)
    })
  )

  ipcMain.handle('fs:copy', (_e, sid: string, from: string, destDir: string) =>
    logged(sid, 'COPY', `${from} → ${destDir}`, () => {
      const s = need(sid)
      return copyEntry(s.sftp, s.shell, from, destDir)
    })
  )

  /* ---------- 目录与文件 ---------- */
  ipcMain.handle('sftp:list', (_e, sid: string, dir: string) =>
    logged(sid, 'BROWSE', dir, () => need(sid).sftp.list(dir))
  )

  ipcMain.handle('sftp:mkdir', (_e, sid: string, p: string) =>
    logged(sid, 'MKDIR', p, () => need(sid).sftp.mkdir(p))
  )

  ipcMain.handle('sftp:rename', (_e, sid: string, from: string, to: string) =>
    logged(sid, 'RENAME', `${from} → ${to}`, () => need(sid).sftp.rename(from, to))
  )

  ipcMain.handle('sftp:remove', (_e, sid: string, p: string, isDir: boolean) =>
    logged(
      sid,
      'DELETE',
      p,
      () => need(sid).sftp.remove(p, isDir),
      () => (isDir ? '目录' : '文件')
    )
  )

  /* ---------- PDF 预览窗口 ----------
     每次双击都新开一个独立窗口，可以同时看几份文档；
     字节由主进程按 token 暂存，窗口加载后凭 token 取一次。 */
  ipcMain.handle('preview:openPdf', (_e, sid: string, p: string, name: string) =>
    wrap(() =>
      openPdfWindow(
        need(sid).sftp,
        p,
        name,
        nodePath.join(__dirname, '../preload/index.js'),
        previewPageUrl()
      )
    )
  )

  ipcMain.handle('preview:get', (_e, token: string) =>
    wrap(() => {
      const item = takePendingPdf(token)
      if (!item) throw new Error('预览数据已失效，请重新双击这个文件')
      return { name: item.name, size: item.bytes.length, data: item.bytes }
    })
  )

  /* 预览：读取原始字节。
     PDF 要的是字节而不是文本，单独开一条通道，
     免得被 openText 的 2MB 编辑上限和「是不是文本」的判断挡住。 */
  ipcMain.handle('sftp:readBinary', (_e, sid: string, p: string) =>
    wrap(() => need(sid).sftp.readBinary(p))
  )

  /* 打开文本准备编辑：双击每个文件都会先走一次（用来判断是不是二进制），
     属于纯粹的读操作，不写进操作日志 —— 否则日志会被一次浏览刷屏。 */
  ipcMain.handle('sftp:openText', (_e, sid: string, p: string) =>
    wrap(() => need(sid).sftp.openText(p))
  )
  ipcMain.handle(
    'sftp:writeText',
    (_e, sid: string, p: string, content: string, meta: TextMeta) =>
      logged(
        sid,
        'SAVE',
        p,
        () => need(sid).sftp.writeText(p, content, meta),
        () => `${Buffer.byteLength(content, 'utf8')} 字节（按 ${meta.encoding} 编码写回）`
      )
  )
  ipcMain.handle('sftp:createFile', (_e, sid: string, p: string) =>
    logged(sid, 'TOUCH', p, async () => {
      const sftp = need(sid).sftp
      if (await sftp.exists(p)) throw new Error('同名文件已存在，请换一个名字')
      await sftp.createEmptyFile(p)
    })
  )

  ipcMain.handle('sftp:upload', (_e, sid: string, paths: string[], remoteDir: string) =>
    logged(
      sid,
      'UPLOAD',
      remoteDir,
      () => need(sid).sftp.upload(paths, remoteDir),
      () => `${paths.length} 个本地路径`
    )
  )

  ipcMain.handle('sftp:downloadFile', (_e, sid: string, remotePath: string) =>
    logged(
      sid,
      'DOWNLOAD',
      remotePath,
      async () => {
        const res = await dialog.showSaveDialog(mainWindow!, {
          title: '下载到本地',
          buttonLabel: '下载',
          defaultPath: nodePath.basename(remotePath)
        })
        if (res.canceled || !res.filePath) return null
        await need(sid).sftp.downloadFile(remotePath, res.filePath)
        return { localPath: res.filePath }
      },
      () => '文件'
    )
  )

  ipcMain.handle(
    'sftp:downloadDir',
    (_e, sid: string, remotePath: string, opts?: { localDir?: string; overwrite?: boolean }) =>
      logged(
        sid,
        'DOWNLOAD',
        remotePath,
        async () => {
          let dir = opts?.localDir
          if (!dir) {
            const res = await dialog.showOpenDialog(mainWindow!, {
              title: `下载「${nodePath.basename(remotePath)}」到…`,
              buttonLabel: '下载到此文件夹',
              properties: ['openDirectory', 'createDirectory']
            })
            if (res.canceled || res.filePaths.length === 0) return null
            dir = res.filePaths[0]
          }
          return need(sid).sftp.downloadDir(remotePath, dir, opts?.overwrite === true)
        },
        () => '目录'
      )
  )

  /* 批量下载：先选保存位置，再按队列执行（每个会话各自 5 个并行） */
  /**
   * 取消一条传输任务（下载与上传共用）。
   *
   * 排队中的直接出队；正在传的由 SftpService 打断读写流。
   * 上传任务不在队列里（它是按用户选择顺序直接跑的），所以走同一条入口时
   * queue.cancel 会落到 service 的 abort 表上。
   */
  ipcMain.handle('transfer:cancel', (_e, sid: string, taskId: string) =>
    wrap(() => {
      const s = need(sid)
      if (!taskId) throw new Error('缺少任务标识')
      const was = s.queue.cancel(taskId)
      return { cancelled: was !== false, wasQueued: was === 'queued' }
    })
  )

  ipcMain.handle('download:pickFolder', () =>
    wrap(async () => {
      const res = await dialog.showOpenDialog(mainWindow!, {
        title: '选择下载保存位置',
        buttonLabel: '下载到此处',
        properties: ['openDirectory', 'createDirectory']
      })
      if (res.canceled || res.filePaths.length === 0) return null
      return res.filePaths[0]
    })
  )

  ipcMain.handle(
    'download:batch',
    (_e, sid: string, items: BatchItem[], localDir: string, overwrite = false) =>
      logged(
        sid,
        'DOWNLOAD',
        () => `${items?.length ?? 0} 项 → ${localDir}`,
        async () => {
          if (!Array.isArray(items) || items.length === 0) throw new Error('没有要下载的条目')
          if (!localDir) throw new Error('未指定保存位置')

          // 目标同名冲突一次性汇总确认，避免逐个弹窗
          if (!overwrite) {
            const conflicts = items.filter((it) =>
              fs.existsSync(nodePath.join(localDir, nodePath.basename(it.path) || 'root'))
            )
            if (conflicts.length > 0) {
              return {
                needConfirm: true,
                conflicts: conflicts.map((c) => nodePath.basename(c.path)),
                queued: 0,
                total: items.length
              }
            }
          }

          const tasks = need(sid).queue.addAll(items, localDir, overwrite)
          return {
            needConfirm: false,
            conflicts: [] as string[],
            queued: tasks.length,
            total: items.length
          }
        },
        () => `并发上限 ${DOWNLOAD_LIMIT}`
      )
  )

  /* 在本机文件管理器里定位下载结果：目录直接打开，文件选中 */
  ipcMain.handle('app:revealPath', (_e, p: string) =>
    wrap(async () => {
      const full = nodePath.resolve(p)
      let st: fs.Stats
      try {
        st = await fs.promises.stat(full)
      } catch {
        throw new Error('本地路径已不存在（可能被移动或删除）')
      }
      if (st.isDirectory()) {
        const err = await shell.openPath(full)
        if (err) throw new Error(`打开文件夹失败：${err}`)
      } else {
        shell.showItemInFolder(full)
      }
      return true
    })
  )

  ipcMain.handle('dialog:pickFiles', () =>
    wrap(async () => {
      const res = await dialog.showOpenDialog(mainWindow!, {
        title: '选择文件',
        properties: ['openFile', 'multiSelections']
      })
      return res.canceled ? [] : res.filePaths
    })
  )

  ipcMain.handle('dialog:pickFolders', () =>
    wrap(async () => {
      const res = await dialog.showOpenDialog(mainWindow!, {
        title: '选择文件夹',
        properties: ['openDirectory', 'multiSelections']
      })
      return res.canceled ? [] : res.filePaths
    })
  )

  /** 剪贴板里复制的文件/文件夹（Ctrl+V 上传用）；没有文件返回 [] */
  ipcMain.handle('clipboard:files', () => wrap(() => readClipboardFiles()))

  /**
   * 读剪贴板里的纯文本（终端右键「粘贴」用）。
   *
   * 走主进程而不是渲染层的 navigator.clipboard：file:// 下
   * navigator.clipboard.readText() 会因为没有焦点 / 权限而抛，
   * 主进程的 clipboard.readText() 没有这个问题。
   */
  ipcMain.handle('clipboard:text', () => wrap(() => clipboard.readText()))

  /** 写剪贴板（终端右键「复制」用） */
  ipcMain.handle('clipboard:text:write', (_e, text: string) =>
    wrap(() => clipboard.writeText(text))
  )

  ipcMain.handle('conn:list', () => wrap(() => loadConnections()))

  ipcMain.handle(
    'conn:save',
    (_e, conn: SavedConnection & { password?: string; remember?: boolean }) =>
      wrap(() => {
        const list = loadConnections()
        const record: SavedConnection = {
          id: conn.id || `c${Date.now()}`,
          label: conn.label || `${conn.username}@${conn.host}`,
          host: conn.host,
          port: conn.port,
          username: conn.username
        }
        if (conn.remember && conn.password) {
          Object.assign(record, encryptPassword(conn.password))
        }
        const idx = list.findIndex((c) => c.id === record.id)
        if (idx >= 0) list[idx] = record
        else list.push(record)
        saveConnections(list)
        return record.id
      })
  )

  ipcMain.handle('conn:delete', (_e, id: string) =>
    wrap(() => {
      const list = loadConnections().filter((c) => c.id !== id)
      saveConnections(list)
      return true
    })
  )

  ipcMain.handle('conn:password', (_e, id: string) =>
    wrap(() => {
      const found = loadConnections().find((c) => c.id === id)
      return found ? decryptPassword(found) : ''
    })
  )

  /* ---------- 应用信息（右下角版本号） ---------- */
  ipcMain.handle('app:version', () =>
    wrap(() => ({ version: app.getVersion(), electron: process.versions.electron }))
  )
}

// 固定用户数据目录名：开发版（package.json name）与打包版（productName）默认路径不同，
// 不锁定的话同一台机器上会分裂成两套配置，已保存的连接会“消失”。
app.setPath('userData', nodePath.join(app.getPath('appData'), 'remote-file-manager'))

// 单实例：重复双击会开两个窗口，共享同一个 userData 目录，Chromium 的缓存目录会互抢报 0x5
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })
}

app.whenReady().then(() => {
  registerIpc()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  // 多标签：每个会话都要单独收官，日志才不会丢
  for (const s of sessions.values()) {
    s.log.write('DISCONNECT', '窗口关闭', 'OK', 0)
    void s.log.flush()
    s.shell.close()
    void s.sftp.disconnect()
  }
  sessions.clear()
  if (process.platform !== 'darwin') app.quit()
})
