import { BrowserWindow, screen } from 'electron'
import nodePath from 'node:path'
import type { SftpService } from './sftp'

/**
 * PDF 预览窗口。
 *
 * 为什么单独开窗口而不是应用内的模态框：
 *  1. 要能**同时打开好几个**（对着两份文档看是常见需求），模态框只能有一个；
 *  2. 每个 BrowserWindow 是独立渲染进程，几份大 PDF 的内存互不牵连，
 *     关掉一个窗口它那份字节就真的释放了；
 *  3. 拖动、缩放、最小化、贴边都是系统窗口自带的行为，不用自己实现一套。
 *
 * 数据不通过 URL 传（base64 塞 query 会撑爆长度限制）：主进程先按 token 暂存字节，
 * 窗口加载后凭 token 来取一次，取完即删。
 */

interface PendingPdf {
  bytes: Buffer
  name: string
}

/** token → 待取走的文件字节。取一次就删，避免内存里长期躺着 */
const pending = new Map<string, PendingPdf>()
/** 本次运行打开过的窗口，主窗口关闭时要一并收掉 */
const windows = new Set<BrowserWindow>()
/** 记住最后一个窗口的位置，下一个窗口错开一点，免得完全叠在一起 */
let lastBounds: { x: number; y: number; width: number; height: number } | null = null

let seq = 0

function nextToken(): string {
  seq += 1
  return `pdf${seq}_${Date.now().toString(36)}`
}

/**
 * 给新窗口算个位置。
 *
 * 多个窗口完全重叠时用户会以为「怎么点都没反应」，所以依次往右下错开 28px；
 * 一旦要超出屏幕就把位置收回居中。
 */
function nextBounds(): { x: number; y: number; width: number; height: number } {
  const area = screen.getPrimaryDisplay().workAreaSize
  const width = Math.min(1000, Math.round(area.width * 0.8))
  const height = Math.min(760, Math.round(area.height * 0.85))

  if (!lastBounds) {
    return {
      x: Math.round((area.width - width) / 2),
      y: Math.round((area.height - height) / 2),
      width,
      height
    }
  }
  const x = lastBounds.x + 28
  const y = lastBounds.y + 28
  // 错到屏幕外了就从居中重来
  if (x + width > area.width - 8 || y + height > area.height - 8) {
    return {
      x: Math.round((area.width - width) / 2),
      y: Math.round((area.height - height) / 2),
      width,
      height
    }
  }
  return { x, y, width, height }
}

export interface OpenPdfResult {
  /** 超过预览上限时为 true，调用方应改为下载 */
  tooLarge: boolean
  size: number
  limit: number
}

/**
 * 读取远端 PDF 并开一个独立窗口显示。
 *
 * 读取放在开窗之前：这样「文件太大 / 读不到」能立刻回给调用方，
 * 不会先弹一个空窗口再在窗口里报错。
 */
export async function openPdfWindow(
  sftp: SftpService,
  remotePath: string,
  name: string,
  preloadPath: string,
  pageUrl: string
): Promise<OpenPdfResult> {
  const r = await sftp.readBinary(remotePath)
  if (r.tooLarge || !r.data) {
    return { tooLarge: true, size: r.size, limit: r.limit }
  }

  const token = nextToken()
  pending.set(token, { bytes: r.data, name })

  const bounds = nextBounds()
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 480,
    minHeight: 320,
    title: name,
    autoHideMenuBar: true,
    backgroundColor: '#525659',
    show: false,
    webPreferences: {
      preload: preloadPath,
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      // 与主窗口一致：PDF 阅读器挂在插件机制上
      plugins: true
    }
  })

  windows.add(win)
  win.once('ready-to-show', () => {
    win.show()
    lastBounds = win.getBounds()
  })
  win.on('closed', () => {
    windows.delete(win)
    // 窗口没来取（加载失败/被立刻关掉）时，暂存的那份也得清掉
    pending.delete(token)
  })

  // 用户自己拖动/改大小之后更新记录，下一个窗口从这里错开
  win.on('resized', () => {
    if (!win.isDestroyed()) lastBounds = win.getBounds()
  })
  win.on('moved', () => {
    if (!win.isDestroyed()) lastBounds = win.getBounds()
  })

  await win.loadURL(`${pageUrl}?token=${encodeURIComponent(token)}`)
  return { tooLarge: false, size: r.size, limit: r.limit }
}

/** 预览窗口凭 token 取一次字节，取完即删 */
export function takePendingPdf(token: string): PendingPdf | null {
  const item = pending.get(token)
  if (!item) return null
  pending.delete(token)
  return item
}

/** 主窗口关闭时把所有预览窗口一并收掉 */
export function closeAllPreviewWindows(): void {
  for (const w of [...windows]) {
    if (!w.isDestroyed()) w.destroy()
  }
  windows.clear()
  pending.clear()
}

/** 当前打开的预览窗口数量（诊断用） */
export function previewWindowCount(): number {
  return windows.size
}

/** 预览页面的地址：打包后是 asar 里的 preview.html */
export function previewPageUrl(rendererDir: string): string {
  const file = nodePath.join(rendererDir, 'preview.html').replace(/\\/g, '/')
  return `file:///${file}`
}
