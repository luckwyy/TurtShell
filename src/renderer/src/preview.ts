/**
 * PDF 预览窗口的入口。
 *
 * 这里刻意不用 Vue：整个窗口只有一个 iframe 和两行提示，
 * 引一整套框架只为了显示「加载中」不值得，也少一层出错的可能。
 *
 * 数据流：主进程把文件字节按 token 暂存 → 本页面拿 token 来换 →
 * 包成 blob URL 交给 iframe → Chromium 内置阅读器渲染。
 */

const tip = document.getElementById('tip') as HTMLDivElement
const frame = document.getElementById('pdf') as HTMLIFrameElement

/** 大字号的状态提示（加载中 / 出错都在这里说清楚） */
function showTip(text: string, kind: 'info' | 'error' = 'info'): void {
  tip.textContent = text
  tip.className = 'tip tip-' + kind
  tip.style.display = 'block'
  frame.style.display = 'none'
}

function showFrame(): void {
  tip.style.display = 'none'
  frame.style.display = 'block'
}

/** 从 URL 里取 token；主进程创建窗口时带上 */
function tokenFromUrl(): string {
  const p = new URLSearchParams(location.search)
  return p.get('token') ?? ''
}

async function boot(): Promise<void> {
  const token = tokenFromUrl()
  if (!token) {
    showTip('没有拿到要预览的文件', 'error')
    return
  }

  let bytes: Uint8Array | null = null
  try {
    const res = await window.api.previewGet(token)
    if (!res.ok) {
      showTip('读取失败：' + res.error, 'error')
      return
    }
    bytes = res.data.data
  } catch (e) {
    showTip('读取失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    return
  }

  if (!bytes || bytes.length === 0) {
    showTip('文件是空的，或者读取时没有返回内容', 'error')
    return
  }

  try {
    // TypedArray 要切成独立的 ArrayBuffer 再交给 Blob：
    // TS 的 Uint8Array<ArrayBufferLike> 不满足 BlobPart，切一刀也顺便去掉视图偏移
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    const url = URL.createObjectURL(new Blob([ab], { type: 'application/pdf' }))
    frame.src = url
    showFrame()
  } catch (e) {
    showTip('无法准备预览：' + (e instanceof Error ? e.message : String(e)), 'error')
  }
}

/**
 * 窗口标题跟随文档。
 * 系统标题栏已经显示了文件名（主进程设定的），这里只在失败时补一句，
 * 免得用户以为文件读到了却打不开。
 */
window.addEventListener('beforeunload', () => {
  const src = frame.src
  if (src.startsWith('blob:')) URL.revokeObjectURL(src)
})

void boot()
