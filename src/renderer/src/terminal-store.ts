import { ref, type InjectionKey, type Ref } from 'vue'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
// 必须引入 xterm 自带的样式：里面把 .xterm-helper-textarea（接收键盘输入的隐藏
// textarea）设为 opacity:0 + left:-9999em。缺了它那个 textarea 会以 8×19 的白框
// 露在终端左上角，聚焦时还会带一圈黄色轮廓。
import '@xterm/xterm/css/xterm.css'
import type { TerminalSize } from './types'

/**
 * 终端会话状态。
 *
 * 布局是「左侧列终端、右侧显示终端」：
 * - 左侧列表点「＋」新建一个，点列表项切换右侧显示的那个；
 * - 右键列表项可以关闭；
 * - 终端里敲 exit / quit 让服务端 shell 退出时，列表项同步消失。
 *
 * 一个 FilePane（= 一个服务器会话）一个 store，各会话的终端互不干扰。
 *
 * ---------- 断开连接后终端保不保留 ----------
 *
 * 活着的终端**不可能**跨断开存活：终端是 SSH 上的一个 PTY channel，
 * 连接断的那一刻服务端 shell 收到 SIGHUP 就退出了，channel 也没了。
 *
 * 但**已经打印出来的内容值得留住**——排查问题到一半掉线，
 * 那些报错信息是最有价值的部分。所以：
 *
 * - 断开时把每个终端的滚动输出抓下来，连同标题一起存到「服务器身份」名下
 *   （host:port:用户名），PTY 与 xterm 实例则真正销毁；
 * - 重新连上同一台服务器时把这些终端原样恢复成列表项，标记为「已断开」，
 *   点一下会在同一个位置开一条新的 shell，并把之前的历史回填进去；
 * - 换成别的服务器则互不相干（历史按服务器身份分开存）。
 *
 * 换句话说：**列表与历史保留，活着的会话不保留**——后者是协议决定的，
 * 不是实现取舍。
 */

/** 终端在列表里的状态 */
export type TermStatus = 'live' | 'dead'

export interface TermEntry {
  id: string
  title: string
  status: TermStatus
  /** 断开时抓下来的滚动输出，重连后回填 */
  history: string
}

export interface TerminalStore {
  /** 终端列表（左侧显示） */
  entries: Ref<TermEntry[]>
  /** 当前显示在右侧的终端 id */
  activeId: Ref<string>
  /** 当前终端有没有选中文字（右键菜单据此禁用「复制」） */
  hasSelection: Ref<boolean>
  /** 把终端挂到右侧容器上 */
  mount: (el: HTMLElement) => void
  /** 新建一个终端 */
  open: () => void
  /** 关闭指定终端（从列表里删掉） */
  close: (id: string) => void
  /** 切换右侧显示的终端；已断开的会尝试重连 */
  select: (id: string) => void
  /** 让输入焦点落在当前终端上 */
  focus: () => void
  /** 清屏 */
  clear: () => void
  /** 复制选中的文字到系统剪贴板；没有选区返回 false */
  copySelection: () => Promise<boolean>
  /** 把系统剪贴板里的文字粘贴进终端（等价于在终端里按 Ctrl+V） */
  pasteClipboard: () => Promise<boolean>
  /** 全选当前终端的输出 */
  selectAll: () => void
  /** 复制当前终端的全部输出 */
  copyAll: () => Promise<boolean>
  /** 整个会话结束时销毁 */
  dispose: () => void
}

export const TerminalKey: InjectionKey<TerminalStore> = Symbol('rme-terminal-store')

interface Live {
  term: Terminal
  fit: FitAddon
  el: HTMLElement
  ro: ResizeObserver
}

/** 保存到磁盘前的历史条数上限，防止 localStorage 撑爆 */
const HISTORY_LINES = 2000

/**
 * 按服务器身份保存的「已断开终端」。
 *
 * key 是 `用户名@主机:端口`——同一台服务器断开再连回来能接上，
 * 换一台就是另一份，互不干扰。
 */
const savedRegistry = new Map<string, { id: string; title: string; history: string }[]>()

function serverKey(username: string, host: string, port: number): string {
  return `${username}@${host}:${port}`
}

/** 抓取 xterm 当前的滚动输出（纯文本，丢掉颜色） */
function captureHistory(term: Terminal): string {
  try {
    const buf = term.buffer.active
    const lines: string[] = []
    const start = Math.max(0, buf.length - HISTORY_LINES)
    for (let i = start; i < buf.length; i++) {
      const l = buf.getLine(i)
      lines.push(l ? l.translateToString(true) : '')
    }
    return lines.join('\r\n')
  } catch {
    return ''
  }
}

/**
 * 抓取 xterm 里的全部输出（含滚动缓冲），用于「复制全部」。
 *
 * 与 captureHistory 的区别：后者只取尾部 HISTORY_LINES 行（断开时留档用），
 * 这里要的是用户看到的全部内容，所以从第 0 行开始取。
 */
function captureAll(term: Terminal): string {
  try {
    const buf = term.buffer.active
    const lines: string[] = []
    for (let i = 0; i < buf.length; i++) {
      const l = buf.getLine(i)
      lines.push(l ? l.translateToString(true) : '')
    }
    return lines.join('\n')
  } catch {
    return ''
  }
}

export function createTerminalStore(
  sid: string,
  key: string
): TerminalStore {

  const entries = ref<TermEntry[]>([])
  const activeId = ref('')
  const hasSelection = ref(false)
  const live = new Map<string, Live>()
  let host: HTMLElement | null = null
  let seq = 0

  // 上一条会话（同服务器）断开时留下的终端，先恢复成「已断开」状态
  const saved = savedRegistry.get(key)
  if (saved && saved.length) {
    for (const s of saved) {
      entries.value.push({ id: s.id, title: s.title, status: 'dead', history: s.history })
    }
    // 标题编号接着往下排，免得出现两个「终端 1」
    for (const s of saved) {
      const m = /(\d+)$/.exec(s.title)
      const n = m ? Number(m[1]) : 0
      if (n > seq) seq = n
    }
  }

  function sizeOf(it: Live): TerminalSize {
    // 直接用 fit 插件算出来的行列数：它按真实字符宽度测量，
    // 比自己按字号估算准得多（中文与 ANSI 转义混排时估算会偏）
    try {
      const d = it.fit.proposeDimensions()
      if (d && d.cols > 0 && d.rows > 0) return { cols: d.cols, rows: d.rows }
    } catch {
      /* 容器不可见时会抛，用兜底值 */
    }
    return { cols: 80, rows: 24 }
  }

  function fitAndTell(id: string): void {
    const it = live.get(id)
    if (!it) return
    try {
      it.fit.fit()
    } catch {
      return
    }
    void window.api.termResize(sid, id, sizeOf(it))
  }

  /** 只让选中的终端可见，其余隐藏但保留（切回来不用重连） */
  function applyVisibility(): void {
    for (const [id, it] of live) {
      it.el.style.display = id === activeId.value ? '' : 'none'
    }
  }

  function createLive(entry: TermEntry): Live {
    const el = document.createElement('div')
    el.className = 'term-screen'
    // 可见性统一由 applyVisibility 管：这里如果先写死 display:none，
    // 新建终端后它就一直是隐藏的（列表里点得到，右侧却看不到）
    host?.appendChild(el)

    const term = new Terminal({
      fontFamily:
        '"Cascadia Mono", Consolas, "Sarasa Mono SC", "Microsoft YaHei Mono", monospace',
      fontSize: 13,
      lineHeight: 1.25,
      cursorBlink: true,
      // block 型光标是实心块，最稳。bar 型在 xterm 5 里靠 box-shadow 实现，
      // 遇到自定义 CSS 覆盖时会被拉成一条贯穿整列的竖线
      cursorStyle: 'block',
      scrollback: 5000,
      allowProposedApi: true,
      theme: {
        background: '#1b1e24',
        foreground: '#d7dae0',
        cursor: '#4f9cf9',
        selectionBackground: '#3a4a63'
      }
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(el)

    // 回填断开前的历史：先写历史再接新输出，看起来就像一直没断过
    if (entry.history) {
      term.write(entry.history.replace(/\r?\n/g, '\r\n'))
      term.write('\r\n\x1b[90m[已重新连接，以下是新会话]\x1b[0m\r\n')
    }

    term.onData((data) => {
      void window.api.termWrite(sid, entry.id, data)
    })

    // 选区变化时记一下，右键菜单里的「复制」据此决定能不能点
    term.onSelectionChange(() => {
      if (activeId.value === entry.id) {
        hasSelection.value = term.hasSelection()
      }
    })

    /*
     * Ctrl+Shift+C / Ctrl+Shift+V：终端里的复制粘贴快捷键。
     *
     * 不能用 Ctrl+C / Ctrl+V：
     * - Ctrl+C 在终端里是 SIGINT（中断当前命令），不能改；
     * - Ctrl+V 走浏览器原生粘贴，xterm 自己监听了 paste 事件，能用，
     *   但和输入框里别的快捷键混在一起不好认。
     *
     * 返回 false 表示「这个键我处理了，你别再管」，
     * 否则 Ctrl+Shift+C 会被 xterm 当成 Ctrl+C 发 \x03 给服务端。
     */
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== 'keydown') return true
      if (!ev.ctrlKey || !ev.shiftKey) return true
      const key = ev.key.toLowerCase()
      if (key === 'c') {
        void copySelection()
        return false
      }
      if (key === 'v') {
        void pasteClipboard()
        return false
      }
      return true
    })

    const it: Live = { term, fit, el, ro: new ResizeObserver(() => {}) }
    live.set(entry.id, it)
    return it
  }

  /**
   * 等一帧再干活，但带定时器兜底。
   *
   * 为什么必须等一帧：`fit()` 要读容器真实尺寸，而刚 append 出来的元素
   * 还没参与布局，clientWidth 是 0，算出来的 cols/rows 会是兜底值，
   * 服务端按错误的宽度收行，行编辑会全乱。
   *
   * 为什么还要定时器兜底：窗口被最小化 / 被别的窗口挡住时浏览器不产帧，
   * rAF 可能长时间不触发。开终端的动作不能因此一直挂着 ——
   * 那样用户点「＋」会毫无反应，连 shell 都不会去建。
   * 兜底跑的时候尺寸可能还没量准，但 ResizeObserver 之后会纠正。
   */
  function afterLayout(fn: () => void): void {
    let done = false
    const go = (): void => {
      if (done) return
      done = true
      fn()
    }
    requestAnimationFrame(go)
    setTimeout(go, 120)
  }

  /** 为一个条目建立活着的终端并连上服务器 */
  function connect(entry: TermEntry): void {
    const it = createLive(entry)
    entry.status = 'live'

    // 先显示出来再算尺寸：隐藏元素的 clientWidth 是 0，
    // 那样报给服务端的 cols/rows 会是兜底值，行编辑会全乱
    applyVisibility()
    afterLayout(() => {
      fitAndTell(entry.id)
      const size = sizeOf(it)
      void window.api.termOpen(sid, entry.id, size).then((res) => {
        if (res.ok) {
          it.term.focus()
          return
        }
        // 开不出来（比如服务器不支持 shell channel）就退回「已断开」状态，
        // 不给用户留一个点开是死的终端
        entry.status = 'dead'
        it.term.write(`\r\n\x1b[31m[${res.error}]\x1b[0m\r\n`)
      })
      it.ro.disconnect()
      it.ro = new ResizeObserver(() => {
        if (activeId.value === entry.id) fitAndTell(entry.id)
      })
      it.ro.observe(it.el)
    })
  }

  function open(): void {
    seq += 1
    const entry: TermEntry = {
      id: `t${Date.now().toString(36)}-${seq}`,
      title: `终端 ${seq}`,
      status: 'dead',
      history: ''
    }
    entries.value.push(entry)
    activeId.value = entry.id
    applyVisibility()
    connect(entry)
  }

  function close(id: string): void {
    void window.api.termClose(sid, id)
    const it = live.get(id)
    if (it) {
      it.ro.disconnect()
      it.term.dispose()
      it.el.remove()
      live.delete(id)
    }
    const i = entries.value.findIndex((e) => e.id === id)
    if (i >= 0) entries.value.splice(i, 1)
    if (activeId.value === id) {
      const next = entries.value[i] ?? entries.value[i - 1]
      activeId.value = next ? next.id : ''
      applyVisibility()
      if (next) {
        const e = live.get(next.id)
        if (e) {
          afterLayout(() => {
            fitAndTell(next.id)
            e.term.focus()
          })
        }
      }
    }
  }

  function select(id: string): void {
    const entry = entries.value.find((e) => e.id === id)
    if (!entry) return
    if (activeId.value === id) {
      // 已经选中了，但它是断开的——点一下就试着重连
      if (entry.status === 'dead' && !live.has(id)) connect(entry)
      return
    }
    activeId.value = id
    applyVisibility()
    // 选区是每个终端各自的，切回来要按新终端的实际选区更新菜单状态
    hasSelection.value = live.get(id)?.term.hasSelection() ?? false

    // 断开的终端没有活实例：建一个并把历史回填进去
    if (!live.has(id)) {
      connect(entry)
      return
    }
    const it = live.get(id)
    if (it) {
      afterLayout(() => {
        fitAndTell(id)
        it.term.focus()
      })
    }
  }

  function focus(): void {
    live.get(activeId.value)?.term.focus()
  }

  function clear(): void {
    live.get(activeId.value)?.term.clear()
  }

  /* ---------- 复制 / 粘贴 ---------- */

  /**
   * 复制当前终端里选中的文字到系统剪贴板。
   *
   * 走主进程的 clipboard.writeText 而不是渲染层的 navigator.clipboard：
   * file:// 下 navigator.clipboard 经常因为没有焦点/权限直接抛，
   * 主进程那条路没有这个问题（与日志面板「复制路径」用的是同一个思路）。
   */
  async function copySelection(): Promise<boolean> {
    const it = live.get(activeId.value)
    if (!it) return false
    const text = it.term.getSelection()
    if (!text) return false
    const res = await window.api.clipboardWriteText(text)
    return res.ok
  }

  /**
   * 把系统剪贴板里的文本粘贴进终端。
   *
   * 用 xterm 的 paste() 而不是直接 termWrite：
   * paste() 会把多行文本里的 \n 换成 \r（终端里回车才是换行），
   * 直接写 \n 会被 shell 当成乱码。
   */
  async function pasteClipboard(): Promise<boolean> {
    const it = live.get(activeId.value)
    if (!it) return false
    const res = await window.api.clipboardText()
    if (!res.ok || !res.data) return false
    it.term.paste(res.data)
    it.term.focus()
    return true
  }

  /** 全选当前终端的输出 */
  function selectAll(): void {
    live.get(activeId.value)?.term.selectAll()
  }

  /** 复制当前终端的全部输出（滚动缓冲里的都算） */
  async function copyAll(): Promise<boolean> {
    const it = live.get(activeId.value)
    if (!it) return false
    const text = captureAll(it.term)
    if (!text.trim()) return false
    const res = await window.api.clipboardWriteText(text)
    return res.ok
  }

  function dispose(): void {
    // 断开时把历史留下来，下次连同一台服务器还能看到
    const keep = entries.value
      .filter((e) => e.status === 'live' || e.history)
      .map((e) => {
        const it = live.get(e.id)
        const hist = it ? captureHistory(it.term) : e.history
        return { id: e.id, title: e.title, history: hist }
      })
    if (keep.length) savedRegistry.set(key, keep)
    else savedRegistry.delete(key)

    for (const id of [...live.keys()]) {
      void window.api.termClose(sid, id)
      const it = live.get(id)
      if (it) {
        it.ro.disconnect()
        it.term.dispose()
        it.el.remove()
      }
    }
    live.clear()
    entries.value = []
    activeId.value = ''
  }

  /* ---------- 主进程事件 ---------- */

  window.api.onTermData((p) => {
    if (p.sid !== sid) return
    live.get(p.termId)?.term.write(p.data)
  })

  window.api.onTermExit((p) => {
    if (p.sid !== sid) return
    // 列表里已经没有这一项 = 用户刚刚右键关掉了它，
    // 那是主动关闭，不必再处理（主进程也会发一次 exit）
    const i = entries.value.findIndex((e) => e.id === p.termId)
    if (i < 0) return

    // 服务端 shell 自己退出了（用户敲 exit / quit，或被服务端踢掉）：
    // 这条终端已经不存在了，列表项同步删掉
    const it = live.get(p.termId)
    if (it) {
      it.term.write('\r\n\x1b[33m[终端已退出]\x1b[0m\r\n')
      it.ro.disconnect()
      it.term.dispose()
      it.el.remove()
      live.delete(p.termId)
    }
    entries.value.splice(i, 1)
    if (activeId.value === p.termId) {
      const next = entries.value[i] ?? entries.value[i - 1]
      activeId.value = next ? next.id : ''
      applyVisibility()
    }
  })

  window.api.onTermError((p) => {
    if (p.sid !== sid) return
    live.get(p.termId)?.term.write(`\r\n\x1b[31m[${p.error}]\x1b[0m\r\n`)
  })

  return {
    entries,
    activeId,
    hasSelection,
    /**
     * 把终端容器指到新的 .term-host 上。
     *
     * 不能只换 host 引用就完事：TerminalView 是 `v-if="sideTab === 'term'"`
     * 挂上来的，切到别的功能标签（服务器目录 / Perl 后台 / …）时那个容器会被
     * 销毁，切回来是**另一个**新元素。已经建好的 xterm 实例挂在旧容器里，
     * 跟着旧容器一起脱离了文档 —— 只改引用的话新容器是空的，
     * 表现就是「切回来整个终端一片空白」。
     *
     * 所以这里要把活着的终端逐个搬进新容器，并按新尺寸重排一遍。
     * 搬家而不是重建，是为了保住实例本身：滚动记录、运行中的命令、
     * 服务端那条 PTY 都还在。
     */
    mount(el) {
      if (host === el) return
      const first = host === null
      host = el
      for (const it of live.values()) el.appendChild(it.el)
      applyVisibility()
      // 首次挂载时终端还没建出来（或已由 connect 自己 append），不必重排
      if (first) return
      const id = activeId.value
      const it = live.get(id)
      if (!it) return
      afterLayout(() => {
        try {
          it.fit.fit()
        } catch {
          /* 容器还没量出尺寸时忽略，尺寸就绪后有 ResizeObserver 兜底 */
        }
        // 换过 DOM 父节点之后渲染层尺寸信息是旧的，强制重绘一遍，
        // 否则文字会按旧宽度排（窄了被截断、宽了留白）
        it.term.refresh(0, it.term.rows - 1)
        it.term.scrollToBottom()
        void window.api.termResize(sid, id, sizeOf(it))
      })
    },
    open,
    close,
    select,
    focus,
    clear,
    copySelection,
    pasteClipboard,
    selectAll,
    copyAll,
    dispose
  }
}
