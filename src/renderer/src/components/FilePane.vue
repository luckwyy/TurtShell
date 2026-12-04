<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  provide,
  ref,
  watch
} from 'vue'
import TreeNode from './TreeNode.vue'
import PerlPanel from './PerlPanel.vue'
import PortsPanel from './PortsPanel.vue'
import LogPanel from './LogPanel.vue'
import LogViewer from './LogViewer.vue'
import DirPicker from './DirPicker.vue'
import ServerStatusPanel from './ServerStatusPanel.vue'
import TerminalList from './TerminalList.vue'
import TerminalView from './TerminalView.vue'
import ClosedProcsPanel from './ClosedProcsPanel.vue'
import {
  humanSize,
  type ClosedProc,
  type DownloadDirResult,
  type OpLogFile,
  type RemoteEntry,
  type TextEncoding,
  type TextEol
} from '../types'
import { useColResize } from '../composables/use-col-resize'
import { useModalResize } from '../composables/use-modal-resize'
import { ActiveKey, SidKey, showHidden, sideOpen } from '../session'
import { createDirSync, DirSyncKey } from '../dir-sync'
import { createTerminalStore, TerminalKey } from '../terminal-store'

/**
 * 一个文件区实例 = 一个会话。
 * 所有已打开的会话各有一份实例（非活动的用 v-show 隐藏，这样路径、勾选、
 * 日志视图、面板位置都留着，切回来还是原来那一眼）。
 * sid 在实例生命周期内不变，解构出来省去逐处 props.sid。
 */
const props = defineProps<{ sid: string; active: boolean; serverKey: string }>()
const sid = props.sid
provide(SidKey, sid)

/**
 * 左侧目录树与右侧列表的同步表。
 *
 * 右侧在本目录里增删改了东西，就 bump 一下，
 * 左侧那个目录的树节点 watch 到版本号变了，自己重新拉一次内容。
 * 没有这一步，两边就是各读各的缓存，同一个目录看到的内容对不上。
 */
const dirSync = createDirSync()
provide(DirSyncKey, dirSync)

/**
 * 终端状态：左侧列表 + 右侧显示，两边共享同一个 store。
 * 每个会话一份，所以两台服务器的终端互不干扰。
 */
const termStore = createTerminalStore(sid, props.serverKey)
provide(TerminalKey, termStore)
provide(ActiveKey, computed(() => props.active))

/**
 * 表头列宽可拖动；名称列是弹性列，吃掉剩余空间。
 *
 * `min` 是**内容完整显示所需的最小宽度**，实测得来（把列压到 1px 读 scrollWidth，
 * 表头与单元格取大者）：大小 71、修改时间 130、权限 83。下限绝不能比它小——
 * 早先为了「能拖得动」把下限降到 52，结果拖到底时数字和表头「大小」一起被
 * ellipsis 裁空，整列看起来像消失了。
 *
 * 想拖动有余量，只能把**默认宽度**放宽（默认 100 / 158 / 104，比内容多 20~28px），
 * 而不是把下限压低：这一列的内容长度是固定的，能拖多远 = 默认宽 − 内容宽，
 * 这是面板宽度固定时的几何必然。
 */
const colW = useColResize([
  { key: 'check', width: 44, min: 44, noResize: true },
  { key: 'name', flex: true, min: 140 },
  { key: 'size', width: 96, min: 72 },
  { key: 'time', width: 168, min: 132 },
  { key: 'rights', width: 108, min: 84 }
])

const currentPath = ref('/')
const entries = ref<RemoteEntry[]>([])
const loading = ref(false)
const errMsg = ref('')
const notice = ref('')
let noticeTimer: number | undefined

/** 清空提示条（同时停掉自动消失计时） */
function clearNotice(): void {
  notice.value = ''
  if (noticeTimer !== undefined) {
    window.clearTimeout(noticeTimer)
    noticeTimer = undefined
  }
}

/** 成功提示：几秒后自动消失，不再一直挂着挡列表（进度看底部传输面板） */
function showNotice(text: string, ms = 6000): void {
  notice.value = text
  if (noticeTimer !== undefined) window.clearTimeout(noticeTimer)
  noticeTimer = window.setTimeout(() => {
    notice.value = ''
    noticeTimer = undefined
  }, ms)
}
const selected = ref('')
/** 复选框多选：只服务于「批量下载」，与单选的 selected 互不影响 */
const checked = ref<string[]>([])
const busy = ref(false)
const tools = ref(false)
/**
 * 左栏标签页：目录树 / Perl 后台进程 / 传输层端口（TCP+UDP） / 操作日志 / 服务器状态 / 终端
 *
 * 「终端」这一项比较特殊：左侧显示的是终端**列表**，
 * 终端本体显示在右侧主区（和文件列表同一块地方）。
 */
type SideTab = 'tree' | 'perl' | 'tcp' | 'log' | 'status' | 'closed' | 'term'
const sideTab = ref<SideTab>('tree')

/** 右侧的日志查看器（只读）。打开时占据文件列表的位置 */
const logView = ref<{ open: boolean; file: OpLogFile | null; dir: string }>({
  open: false,
  file: null,
  dir: ''
})

function setTab(t: SideTab): void {
  sideTab.value = t
  // 离开日志标签就回到文件列表，避免右侧定格在一份日志上
  if (t !== 'log') logView.value.open = false
}

function openLog(f: OpLogFile, dir: string): void {
  logView.value = { open: true, file: f, dir }
}

function closeLog(): void {
  logView.value.open = false
}

const editor = ref({
  open: false,
  path: '',
  name: '',
  content: '',
  /** 打开时的原文，用来判断「有未保存改动」——切换/关闭标签前要拦一下 */
  original: '',
  size: 0,
  /** 打开时探测到的编码与换行风格，保存时按原样写回 */
  encoding: 'utf-8' as TextEncoding,
  eol: 'lf' as TextEol,
  saving: false,
  msg: ''
})

/* ---------- 编辑器窗口大小 ---------- */

/**
 * 编辑器默认 820×560，可以拖边缘/四角改，尺寸记在本地。
 * 812 行的配置文件挤在固定 430px 高的框里翻起来很难受，让用户自己决定。
 */
const {
  style: editorStyle,
  dragging: editorResizing,
  start: startEditorResize,
  startDrag: startEditorDrag
} = useModalResize({
  key: 'rfm.editor.size',
  defaultW: 820,
  defaultH: 560,
  minW: 420,
  minH: 320
})

/* ---------- 编辑器内的查找 ---------- */

/**
 * 查找状态。
 *
 * 为什么用「选中」而不是自绘高亮层：textarea 里的文字不是 DOM 节点，
 * 没法像普通元素那样给匹配包 <mark>。要做出「全部匹配高亮」只能再铺一层
 * 等宽的 div 复刻排版，然后同步滚动 —— 而 textarea 与 div 的**软换行断行点**
 * 并不保证逐像素一致（长行、中英混排尤其明显），一旦错位，高亮会飘在别的行上，
 * 比不做高亮更糟。
 *
 * 所以这里走「跳转 + 原生选中」：选中态本身就是系统高亮，位置绝对准确，
 * 配合 n/N 计数和上/下跳转，找配置项这个场景够用。
 */
const find = ref({
  open: false,
  q: '',
  /** 区分大小写 */
  caseSensitive: false,
  /** 当前停在第几个匹配（0 基） */
  index: 0,
  /** 是否已经跳转过：没跳过时按「下一个」要落在第一个，而不是第二个 */
  jumped: false
})

const editorEl = ref<HTMLTextAreaElement | null>(null)
const findInput = ref<HTMLInputElement | null>(null)

/** 匹配上限：极端文件（满屏同一个词）不必把几十万个区间都算出来 */
const MAX_HITS = 5000

/** 在文本里找出全部匹配区间（不区分大小写时按小写比对） */
function scanHits(text: string, q: string, caseSensitive: boolean): { start: number; end: number }[] {
  if (!q) return []
  let hay = text
  let needle = q
  if (!caseSensitive) {
    const lowerHay = text.toLowerCase()
    const lowerNeedle = q.toLowerCase()
    // 少数语言的大小写转换会改变长度（比如 ß → ss），一旦变了就没法用下标换算回原文，
    // 这时退回区分大小写，宁可少匹配也不能把选区落在错的位置
    if (lowerHay.length === text.length && lowerNeedle.length === q.length) {
      hay = lowerHay
      needle = lowerNeedle
    }
  }
  const out: { start: number; end: number }[] = []
  let i = hay.indexOf(needle)
  const step = Math.max(1, needle.length)
  while (i >= 0 && out.length < MAX_HITS) {
    out.push({ start: i, end: i + needle.length })
    i = hay.indexOf(needle, i + step)
  }
  return out
}

const findHits = computed(() =>
  find.value.open ? scanHits(editor.value.content, find.value.q, find.value.caseSensitive) : []
)

const findTotal = computed(() => findHits.value.length)

/** 计数文案：还没输入时留空，没命中单独标红 */
const findLabel = computed(() => {
  if (!find.value.q) return ''
  if (findTotal.value === 0) return '无匹配'
  const pos = Math.min(find.value.index, findTotal.value - 1) + 1
  return `${pos} / ${findTotal.value}`
})

function openFind(): void {
  if (!editor.value.open) return
  find.value.open = true
  // 先把当前选中的文字带进搜索框（选中一段再按 Ctrl+F 是常见习惯）
  const ta = editorEl.value
  if (ta && ta.selectionStart !== ta.selectionEnd) {
    const picked = editor.value.content.slice(ta.selectionStart, ta.selectionEnd)
    // 跨行选中不适合当搜索词
    if (picked && !picked.includes('\n')) find.value.q = picked
  }
  find.value.jumped = false
  void nextTick(() => {
    findInput.value?.focus()
    findInput.value?.select()
  })
}

function closeFind(): void {
  find.value.open = false
  find.value.jumped = false
  // 焦点交回编辑区，用户可以接着改
  void nextTick(() => editorEl.value?.focus())
}

function toggleCase(): void {
  find.value.caseSensitive = !find.value.caseSensitive
  find.value.jumped = false
  find.value.index = 0
  findInput.value?.focus()
}

/**
 * 把某个匹配滚到视野中间。
 *
 * 为什么不能只靠 `setSelectionRange` 自动滚：
 * textarea 未聚焦时浏览器记着的光标位置在**文本末尾**，
 * `focus()` 会先把视图滚到那儿；这个滚动会盖掉紧随其后的
 * `setSelectionRange` 所触发的滚动 —— 表现就是「选中位置对了，视图却停在文件末尾」。
 *
 * 所以这里自己算：用一个和 textarea 完全同宽同字体的镜像元素，
 * 量出「光标之前的文本」有多高，那个高度就是匹配所在的行位置。
 * 只有测量才敢处理软换行（长行折行后行高不等于「行号 × 行距」）。
 */
function scrollOffsetIntoView(ta: HTMLTextAreaElement, offset: number): void {
  const cs = getComputedStyle(ta)
  const mirror = document.createElement('div')
  const paddingX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)
  const width = Math.max(0, ta.clientWidth - paddingX)

  mirror.style.cssText = [
    'position:absolute',
    'left:0',
    'top:0',
    'visibility:hidden',
    'pointer-events:none',
    `width:${width}px`,
    `font:${cs.font}`,
    `line-height:${cs.lineHeight}`,
    `letter-spacing:${cs.letterSpacing}`,
    `padding:${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}`,
    `tab-size:${cs.tabSize}`,
    'white-space:pre-wrap',
    'overflow-wrap:break-word',
    'word-break:normal',
    'box-sizing:border-box'
  ].join(';')

  // 末尾补一个零宽字符：匹配正好落在文末时，空的最后一行也要占高度
  mirror.textContent = ta.value.slice(0, offset) + '\u200b'
  document.body.appendChild(mirror)
  const y = mirror.getBoundingClientRect().height
  mirror.remove()

  // 放在上方 1/3 处而不是正中：继续往下找时，后面的内容还在视野里
  const target = Math.max(0, y - ta.clientHeight / 3)
  ta.scrollTop = Math.min(target, ta.scrollHeight - ta.clientHeight)
}

/**
 * 跳到第 i 个匹配（自动绕回）。
 */
function applyHit(i: number): void {
  const hits = findHits.value
  if (hits.length === 0) return
  const idx = ((i % hits.length) + hits.length) % hits.length
  find.value.index = idx
  const ta = editorEl.value
  if (!ta) return
  const h = hits[idx]
  ta.focus()
  ta.setSelectionRange(h.start, h.end)
  scrollOffsetIntoView(ta, h.start)
}

function findNext(dir: 1 | -1): void {
  const n = findTotal.value
  if (n === 0) return
  let i: number
  if (!find.value.jumped) {
    i = dir === 1 ? 0 : n - 1
  } else {
    i = find.value.index + dir
  }
  find.value.jumped = true
  applyHit(i)
}

/**
 * 当前光标/选区是否正好停在「查找结果的那一处」。
 *
 * 用来决定 Enter 该干什么：跳转之后焦点在编辑区（否则选区看不见），
 * 这时候如果 Enter 走默认行为，就会在文件里**插入一个换行**——
 * 用户只是想「继续找下一个」，结果把内容改了，这是不可接受的。
 */
function isAtCurrentHit(): boolean {
  const ta = editorEl.value
  const hits = findHits.value
  if (!ta || !find.value.jumped) return false
  const h = hits[find.value.index]
  return !!h && ta.selectionStart === h.start && ta.selectionEnd === h.end
}

/**
 * 编辑区里的按键。
 *
 * - 停在查找结果上按 Enter / Shift+Enter → 继续找下一个 / 上一个（不插换行）
 * - 其余情况 Enter 正常换行；用户自己把光标挪开后就不再拦截
 */
function onEditorKey(ev: KeyboardEvent): void {
  if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && ev.key.toLowerCase() === 's') {
    ev.preventDefault()
    void saveEditor()
    return
  }
  if (ev.key === 'Enter' && find.value.open && isAtCurrentHit()) {
    ev.preventDefault()
    findNext(ev.shiftKey ? -1 : 1)
  }
}

/** 搜索框里的按键：Enter 下一个、Shift+Enter 上一个、Esc 关闭 */
function onFindKey(ev: KeyboardEvent): void {
  if (ev.key === 'Enter') {
    ev.preventDefault()
    findNext(ev.shiftKey ? -1 : 1)
    return
  }
  if (ev.key === 'Escape') {
    ev.preventDefault()
    ev.stopPropagation()
    closeFind()
  }
}

// 搜索词或大小写开关一变，就当作「还没跳过」，让下一次 Enter 落在第一个
watch(
  () => [find.value.q, find.value.caseSensitive],
  () => {
    find.value.jumped = false
    find.value.index = 0
  }
)

function toolDo(fn: () => void | Promise<void>): void {
  tools.value = false
  void fn()
}

/**
 * 切换隐藏文件显示。菜单**不关闭**：勾选状态就在眼前，用户能立刻看到效果，
 * 想关掉再点别处即可（点菜单外仍会收起）。
 */
function toggleHidden(): void {
  showHidden.value = !showHidden.value
}

const dragOver = ref(false)
const dropDir = ref('')
let dragDepth = 0

/** 远程操作阻塞遮罩：删除 / 重命名 / 打开目录时全屏等待，避免用户重复点击 */
const blocking = ref<{ active: boolean; text: string }>({ active: false, text: '' })
const waited = ref(0)
let ticker: number | undefined
// 嵌套计数：load() 里也可能被带遮罩的操作调用，计数可避免内层提前收起遮罩
let blockDepth = 0

function beginBlock(text: string): void {
  blockDepth++
  if (blockDepth > 1) {
    // 已有遮罩在显示：只更新文案，不重置计时器
    blocking.value.text = text
    return
  }
  blocking.value = { active: true, text }
  waited.value = 0
  const t0 = Date.now()
  ticker = window.setInterval(() => {
    waited.value = Math.round((Date.now() - t0) / 1000)
  }, 500)
}

function setBlockText(text: string): void {
  if (blocking.value.active) blocking.value.text = text
}

function endBlock(): void {
  blockDepth = Math.max(0, blockDepth - 1)
  if (blockDepth > 0) return
  blocking.value.active = false
  if (ticker !== undefined) {
    window.clearInterval(ticker)
    ticker = undefined
  }
}

const textDlg = ref<{
  open: boolean
  title: string
  value: string
  resolve?: (v: string | null) => void
}>({ open: false, title: '', value: '' })

const confirmDlg = ref<{ open: boolean; text: string; resolve?: (v: boolean) => void }>({
  open: false,
  text: ''
})

const menu = ref<{ open: boolean; x: number; y: number; entry: RemoteEntry | null }>({
  open: false,
  x: 0,
  y: 0,
  entry: null
})

function join(dir: string, name: string): string {
  if (!dir || dir === '/') return '/' + name
  return dir.replace(/\/+$/, '') + '/' + name
}

function askText(title: string, value = ''): Promise<string | null> {
  return new Promise((resolve) => {
    textDlg.value = { open: true, title, value, resolve }
  })
}

function askConfirm(text: string): Promise<boolean> {
  return new Promise((resolve) => {
    confirmDlg.value = { open: true, text, resolve }
  })
}

function submitText(): void {
  const d = textDlg.value
  d.open = false
  d.resolve?.(d.value.trim() || null)
}

function cancelText(): void {
  const d = textDlg.value
  d.open = false
  d.resolve?.(null)
}

function submitConfirm(v: boolean): void {
  const d = confirmDlg.value
  d.open = false
  d.resolve?.(v)
}

/** 等 Vue 更新完 DOM，再等浏览器真正画出这一帧（大目录一次性渲染几千行会很耗时） */
function afterPaint(): Promise<void> {
  return nextTick().then(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  )
}

/**
 * 读取目录。
 * quiet = true 用于「外层已有遮罩」的场景（删除/重命名/保存后刷新），避免遮罩文案被覆盖。
 * 进入大目录时 readdir 可能要几秒，表格渲染上千行也要几百毫秒，
 * 所以遮罩要一直挂到 DOM 渲染完成（nextTick + 双 rAF）之后再收起，否则用户会看到假死。
 *
 * 读完顺手 bump 一下这个目录的版本号：左侧目录树里对应的那一节点
 * watch 着它，变了就重新拉一次，两边看到的内容就不会对不上。
 */
async function load(dir: string, quiet = false): Promise<void> {
  const navigating = dir !== currentPath.value
  const label = dir === '/' ? '根目录' : dir.replace(/\/+$/, '').split('/').pop() || '/'
  // 正在看日志时导航，先退回文件列表
  if (logView.value.open) logView.value.open = false
  loading.value = true
  errMsg.value = ''
  if (navigating) clearNotice()
  if (!quiet) beginBlock(navigating ? `正在打开「${label}」…` : '正在刷新目录…')
  try {
    const res = await window.api.list(sid, dir)
    if (!res.ok) {
      errMsg.value = res.error
      return
    }
    entries.value = res.data
    currentPath.value = dir
    selected.value = ''
    checked.value = []
    anchorIdx.value = -1
    syncRangeBase()
    dropDir.value = ''
    // 右侧刚拿到这个目录的最新内容，左侧那棵树也得跟上
    dirSync.bump(dir)
    if (!quiet) setBlockText(`正在显示 ${res.data.length} 个条目…`)
    // 等表格真正渲染并绘制完成，遮罩在渲染期间保持显示
    await afterPaint()
  } finally {
    loading.value = false
    if (!quiet) endBlock()
  }
}

const crumbs = computed(() => {
  const p = currentPath.value
  if (p === '/' || !p) return [{ name: '根目录', path: '/' }]
  const parts = p.split('/').filter(Boolean)
  const out: { name: string; path: string }[] = [{ name: '根目录', path: '/' }]
  let acc = ''
  for (const part of parts) {
    acc += '/' + part
    out.push({ name: part, path: acc })
  }
  return out
})

function up(): void {
  if (currentPath.value === '/') return
  const idx = currentPath.value.lastIndexOf('/')
  void load(idx <= 0 ? '/' : currentPath.value.slice(0, idx))
}

/**
 * 双击一行。
 *
 * 文件夹进去；文件**先判断是不是文本**——是就打开编辑器，不是（二进制 / 太大）
 * 就退回下载。不按扩展名判断：.conf / .ini / .env / .sh 都是文本，
 * 硬编码扩展名必然漏，用户会遇到「这个文件明明能看却打不开」。
 */
function openEntry(e: RemoteEntry): void {
  if (e.isDir) {
    void load(join(currentPath.value, e.name))
    return
  }
  // PDF 走预览，别丢进「是不是文本」那条路（那里 2MB 上限，还会白白探一遍二进制）
  if (/\.pdf$/i.test(e.name)) {
    void openPdf(e)
    return
  }
  void openOrDownload(e)
}

/* ---------- PDF 预览 ---------- */

/**
 * 双击 PDF：交给主进程开一个**独立的预览窗口**。
 *
 * 不再用应用内的模态框，因为那个同一时刻只能有一个；独立窗口可以同时开好几份
 * （对文档比内容很常见），而且每个窗口是单独的渲染进程，关掉即释放它那份内存。
 * 拖动、缩放、最小化也直接由系统窗口提供，不用自己再实现一遍。
 */
async function openPdf(e: RemoteEntry): Promise<void> {
  const full = join(currentPath.value, e.name)
  errMsg.value = ''
  clearNotice()
  beginBlock('正在读取 PDF…')
  let tooLarge: { size: number; limit: number } | null = null
  try {
    const res = await window.api.openPdfWindow(sid, full, e.name)
    if (!res.ok) {
      errMsg.value = res.error
      return
    }
    if (res.data.tooLarge) tooLarge = { size: res.data.size, limit: res.data.limit }
  } finally {
    endBlock()
  }
  if (!tooLarge) return
  // 超过预览上限就退回下载；提示放在 download 之后，它会 clearNotice
  await download(e)
  showNotice(
    `「${e.name}」${(tooLarge.size / 1048576).toFixed(1)} MB，超过 ${Math.round(
      tooLarge.limit / 1048576
    )} MB 预览上限，已改为下载`
  )
}

/**
 * 双击文件：是文本就编辑，不是就下载。
 *
 * 「改为下载」这句话必须在 download() **之后**说：download 开头会 clearNotice()
 * （它自己要说「已下载到 …」），先说会被立刻清掉，用户双击一个 .zip
 * 会看到「什么都没发生，只是弹了个保存框」，不知道是设计如此还是出错了。
 */
async function openOrDownload(e: RemoteEntry): Promise<void> {
  const r = await openEditor(e)
  if (r !== 'binary') return
  await download(e)
  showNotice(`「${e.name}」${binaryReason.value}，已改为下载`)
}

/** 上一步判定为非文本的原因，用来拼提示语 */
const binaryReason = ref('不是文本文件')

async function newFolder(): Promise<void> {
  const name = await askText('新建文件夹，输入名称：')
  if (!name) return
  beginBlock('正在新建文件夹…')
  try {
    const res = await window.api.mkdir(sid, join(currentPath.value, name))
    if (!res.ok) errMsg.value = res.error
    await load(currentPath.value, true)
  } finally {
    endBlock()
  }
}

async function newTxt(): Promise<void> {
  const name = await askText('新建文本文件，输入文件名：', '新建文本文档.txt')
  if (!name) return
  beginBlock('正在新建文件…')
  try {
    const res = await window.api.createFile(sid, join(currentPath.value, name))
    if (!res.ok) errMsg.value = res.error
    await load(currentPath.value, true)
  } finally {
    endBlock()
  }
}

/* ---------- 在线编辑文本 ---------- */

/**
 * 打开文件编辑。
 *
 * 主进程读出来顺便做三件事：判断是不是文本、认出编码、认出换行风格。
 * 不是文本就**改为下载**——用户双击一个 .zip 期待的本来就是拿到文件，
 * 而不是一个「无法编辑」的报错。
 */
/** 打开结果：'opened' 打开了；'binary' 不是文本（调用方去下载）；'failed' 读失败 */
type OpenResult = 'opened' | 'binary' | 'failed'

async function openEditor(e: RemoteEntry): Promise<OpenResult> {
  const full = join(currentPath.value, e.name)
  beginBlock('正在读取文件…')
  let res: Awaited<ReturnType<typeof window.api.openText>>
  try {
    res = await window.api.openText(sid, full)
  } finally {
    endBlock()
  }
  if (!res.ok) {
    errMsg.value = res.error
    return 'failed'
  }
  const d = res.data
  if (!d.text) {
    // 二进制或超过编辑上限：交给调用方去下载
    binaryReason.value = d.reason ?? '不是文本文件'
    return 'binary'
  }

  editor.value = {
    open: true,
    path: full,
    name: e.name,
    content: d.content,
    original: d.content,
    size: d.size,
    encoding: d.encoding,
    eol: d.eol,
    saving: false,
    msg:
      d.encoding === 'utf-8' && d.eol === 'lf'
        ? ''
        : `该文件原编码为 ${encodingName(d.encoding)}、换行 ${
            d.eol === 'crlf' ? 'CRLF' : 'LF'
          }，保存时会按原样写回，不会改变文件格式。`
  }
  return 'opened'
}

/** 编码的显示名 */
function encodingName(enc: TextEncoding): string {
  switch (enc) {
    case 'utf-8-bom':
      return 'UTF-8（带 BOM）'
    case 'gb18030':
      return 'GB18030 / GBK'
    case 'latin1':
      return 'Latin-1'
    default:
      return 'UTF-8'
  }
}

async function saveEditor(): Promise<void> {
  if (editor.value.saving) return
  editor.value.saving = true
  editor.value.msg = ''
  beginBlock('正在保存文件…')
  try {
    const res = await window.api.writeText(sid, editor.value.path, editor.value.content, {
      encoding: editor.value.encoding,
      eol: editor.value.eol
    })
    if (!res.ok) {
      editor.value.msg = res.error
      return
    }
    editor.value.open = false
    await load(currentPath.value, true)
  } finally {
    endBlock()
    editor.value.saving = false
  }
}

function closeEditor(): void {
  editor.value.open = false
  // 下次打开是另一个文件，沿用上次的搜索词只会莫名其妙
  find.value = { open: false, q: '', caseSensitive: false, index: 0, jumped: false }
}

async function renameEntry(e: RemoteEntry): Promise<void> {
  const name = await askText('重命名：', e.name)
  if (!name || name === e.name) return
  beginBlock('正在重命名…')
  try {
    const res = await window.api.rename(sid, 
      join(currentPath.value, e.name),
      join(currentPath.value, name)
    )
    if (!res.ok) errMsg.value = res.error
    await load(currentPath.value, true)
  } finally {
    endBlock()
  }
}

async function removeEntry(e: RemoteEntry): Promise<void> {
  const tip = e.isDir
    ? `确定删除文件夹「${e.name}」吗？\n文件夹内的全部内容会一并删除，且不可恢复。`
    : `确定删除文件「${e.name}」吗？\n删除后不可恢复。`
  if (!(await askConfirm(tip))) return
  beginBlock('正在删除…')
  try {
    const res = await window.api.remove(sid, join(currentPath.value, e.name), e.isDir)
    if (!res.ok) errMsg.value = res.error
    await load(currentPath.value, true)
  } finally {
    endBlock()
  }
}

/**
 * 下载：文件走「另存为」，文件夹走「选保存位置 → 递归下载」。
 * 下载是长任务且不修改服务器，所以不挂全屏遮罩（挡着也帮不上忙），
 * 进度统一在底部传输面板体现；这里只负责把结果讲清楚。
 */
async function download(e: RemoteEntry): Promise<void> {
  errMsg.value = ''
  clearNotice()
  const full = join(currentPath.value, e.name)

  if (!e.isDir) {
    const res = await window.api.downloadFile(sid, full)
    if (!res.ok) {
      errMsg.value = res.error
      return
    }
    if (!res.data) return // 用户取消了保存框
    showNotice(`已下载「${e.name}」到 ${res.data.localPath}`)
    return
  }

  const first = await window.api.downloadDir(sid, full)
  if (!first.ok) {
    errMsg.value = first.error
    return
  }
  if (!first.data) return // 取消了选择位置

  if (!first.data.needConfirm) {
    showNotice(doneDirText(e.name, first.data))
    return
  }

  const target = first.data.target
  const cut = Math.max(target.lastIndexOf('\\'), target.lastIndexOf('/'))
  const parent = cut > 0 ? target.slice(0, cut) : target
  const go = await askConfirm(
    `本地已经有同名文件夹：\n${target}\n\n继续下载会覆盖其中的同名文件；本地多出来的文件不会被删除。`
  )
  if (!go) return

  const second = await window.api.downloadDir(sid, full, { localDir: parent, overwrite: true })
  if (!second.ok) {
    errMsg.value = second.error
    return
  }
  if (!second.data) return
  showNotice(doneDirText(e.name, second.data))
}

function doneDirText(name: string, r: DownloadDirResult): string {
  return `已下载文件夹「${name}」到 ${r.target}（${r.files} 个文件，${humanSize(r.bytes)}）`
}

/* ---------- 排序 ----------
 * 只在前端排，不改动后端返回顺序；目录始终排在文件前面（与资源管理器的习惯一致）。
 * 表头点击：同一列切换升降序，换列时先按升序。
 */
type SortKey = 'name' | 'size' | 'time'
const sortKey = ref<SortKey>('name')
const sortDir = ref<1 | -1>(1)

/**
 * 以 `.` 开头的隐藏文件默认不显示（服务器上 .git / .ssh / .bashrc 之类会淹没列表）。
 * 只过滤「显示」，不动 entries 本身——多选与批量下载仍以服务器返回的真实列表为准。
 */
const hiddenCount = computed(
  () => (showHidden.value ? 0 : entries.value.filter((e) => e.name.startsWith('.')).length)
)

const viewEntries = computed(() => {
  const list = showHidden.value
    ? entries.value.slice()
    : entries.value.filter((e) => !e.name.startsWith('.'))
  const dir = sortDir.value
  const byName = sortKey.value === 'name'
  list.sort((a, b) => {
    // 只有按名称排序时保持「目录在前」这一文件夹习惯；
    // 按大小 / 修改时间排序时目录也一起参与，否则整列会断成
    // 「目录块 + 文件块」两段，时间看起来像乱序
    if (byName && a.isDir !== b.isDir) return a.isDir ? -1 : 1
    if (byName) return a.name.localeCompare(b.name, 'zh-CN', { numeric: true }) * dir
    if (sortKey.value === 'size') return (a.size - b.size) * dir
    return ((a.modifyTime || 0) - (b.modifyTime || 0)) * dir
  })
  return list
})

function sortBy(k: SortKey): void {
  if (sortKey.value === k) sortDir.value = sortDir.value === 1 ? -1 : 1
  else {
    sortKey.value = k
    sortDir.value = 1
  }
  // 顺序变了，原来的 Shift 锚点下标已经指不到同一行，重置避免连选错段
  anchorIdx.value = -1
  syncRangeBase()
}

const selectedEntry = computed(
  () => entries.value.find((x) => x.name === selected.value) ?? null
)

/* ---------- 多选 / 批量下载 ---------- */
const checkedEntries = computed(() => entries.value.filter((e) => checked.value.includes(e.name)))
const allChecked = computed(
  () => entries.value.length > 0 && checkedEntries.value.length === entries.value.length
)

/** Shift 连选的锚点：上一次非 Shift 点击所在行的下标，-1 表示还没点过 */
const anchorIdx = ref(-1)
/** Shift 连选的基准集合：非 Shift 操作结束时的勾选快照，区间在此基础上叠加 */
let rangeBase: string[] = []

function rowIndex(name: string): number {
  return viewEntries.value.findIndex((x) => x.name === name)
}

function syncRangeBase(): void {
  rangeBase = [...checked.value]
}

/**
 * Shift 连选：把「锚点行 → 目标行」整段并入基准集合。
 * 每次都从基准重算，所以往回点更近的一行会自然收起多选的部分，跟文本选择一致。
 */
function applyRange(target: string, anchor: number): boolean {
  const idx = rowIndex(target)
  if (idx < 0 || anchor < 0 || anchor >= viewEntries.value.length) return false
  const [from, to] = anchor <= idx ? [anchor, idx] : [idx, anchor]
  const next = new Set(rangeBase)
  for (let i = from; i <= to; i++) next.add(viewEntries.value[i].name)
  checked.value = viewEntries.value.filter((e) => next.has(e.name)).map((e) => e.name)
  return true
}

function toggleCheck(name: string, shift = false): void {
  // Shift 只用于「往前扩选」：目标行还没勾上时才做区间；
  // 已经勾上的行，不管是否按着 Shift，点它就是取消——否则按住 Shift 期间一项也取消不掉。
  if (shift && anchorIdx.value >= 0 && !checked.value.includes(name)) {
    if (applyRange(name, anchorIdx.value)) {
      selected.value = name
      return
    }
  }
  const i = checked.value.indexOf(name)
  if (i >= 0) checked.value.splice(i, 1)
  else checked.value.push(name)
  // 统一按列表顺序归一化，勾选集合的顺序与视觉顺序一致，后续全选判断也不会被顺序干扰
  checked.value = viewEntries.value.filter((e) => checked.value.includes(e.name)).map((e) => e.name)
  anchorIdx.value = rowIndex(name)
  selected.value = name
  syncRangeBase()
}

function toggleAll(): void {
  checked.value = allChecked.value ? [] : viewEntries.value.map((e) => e.name)
  anchorIdx.value = checked.value.length > 0 ? 0 : -1
  syncRangeBase()
}

/** 点整行：普通点只移高亮；Ctrl 切换该行；Shift 从锚点连选到这一行 */
function onRowClick(e: RemoteEntry, ev: MouseEvent): void {
  selected.value = e.name
  if (ev.shiftKey && anchorIdx.value >= 0) {
    // Shift 只负责「向前扩选」；已勾选的行点它就是取消，不能又按区间加回来
    if (checked.value.includes(e.name)) toggleCheck(e.name)
    else applyRange(e.name, anchorIdx.value)
    return
  }
  if (ev.ctrlKey || ev.metaKey) {
    toggleCheck(e.name)
    return
  }
  anchorIdx.value = rowIndex(e.name)
}

/** 点勾选框：纯数据驱动（自绘方框，无浏览器默认行为可争） */
function onCheckClick(e: RemoteEntry, ev: MouseEvent): void {
  toggleCheck(e.name, ev.shiftKey)
}

/**
 * 批量下载：只弹一次「保存到哪个文件夹」，全部条目按队列送入主进程，
 * 由主进程控制最多 5 个并发，其余在传输面板里排队。
 */
async function downloadChecked(): Promise<void> {
  const items = checkedEntries.value
  if (items.length === 0) return
  errMsg.value = ''
  clearNotice()

  const pick = await window.api.pickDownloadFolder()
  if (!pick.ok) {
    errMsg.value = pick.error
    return
  }
  if (!pick.data) return
  const dir = pick.data
  const payload = items.map((e) => ({ path: join(currentPath.value, e.name), isDir: e.isDir }))

  let run = await window.api.downloadBatch(sid, payload, dir, false)
  if (!run.ok) {
    errMsg.value = run.error
    return
  }
  if (run.data.needConfirm) {
    const shown = run.data.conflicts.slice(0, 6).join('、')
    const more =
      run.data.conflicts.length > 6 ? ` 等 ${run.data.conflicts.length} 项` : ''
    const go = await askConfirm(
      `本地已存在同名文件或文件夹：\n${shown}${more}\n\n继续下载会覆盖其中的同名内容；本地多出来的文件不会被删除。`
    )
    if (!go) return
    run = await window.api.downloadBatch(sid, payload, dir, true)
    if (!run.ok) {
      errMsg.value = run.error
      return
    }
  }

  showNotice(
    `已加入下载队列：${items.length} 项，最多 5 个同时下载，其余排队等待。` +
      `进度与速度见底部「传输任务」。`
  )
  checked.value = []
  anchorIdx.value = -1
  syncRangeBase()
}

function downloadAction(): void {
  if (checkedEntries.value.length > 0) void downloadChecked()
  else if (selectedEntry.value) void download(selectedEntry.value)
}

/** 右键时若点在已勾选的一行上，就对整个勾选集合操作 */
function downloadFromMenu(e: RemoteEntry): void {
  if (checked.value.length > 1 && checked.value.includes(e.name)) void downloadChecked()
  else void download(e)
}

const menuDownloadLabel = computed(() => {
  const e = menu.value.entry
  if (!e) return '下载…'
  if (checked.value.length > 1 && checked.value.includes(e.name))
    return `下载选中的 ${checked.value.length} 项…`
  return e.isDir ? '下载文件夹…' : '下载…'
})

/** .pl 脚本才提供「在后台运行」 */
function isPerlFile(e: RemoteEntry | null): boolean {
  return !!e && !e.isDir && /\.pl$/i.test(e.name)
}

/**
 * 后台运行弹窗。
 * 不是每个 .pl 都有默认端口，所以端口做成可填项：
 *   - 填了端口 + Mojolicious 方式 → `perl x.pl daemon -l http://*:9527`
 *   - 填了端口 + 裸参数方式     → `perl x.pl 9527`
 *   - 端口留空                   → 按脚本自己的默认端口启动
 * 下面实时显示拼出来的命令，避免用户猜参数形态。
 */
const runDlg = ref({
  open: false,
  name: '',
  path: '',
  port: '',
  mojo: true,
  extra: '',
  busy: false,
  msg: ''
})

const runCommand = computed(() => {
  const d = runDlg.value
  const parts = ['perl', d.name]
  const p = Number(d.port.trim())
  if (Number.isInteger(p) && p > 0) {
    if (d.mojo) parts.push('daemon', '-l', `http://*:${p}`)
    else parts.push(String(p))
  }
  const extra = d.extra.trim()
  if (extra) parts.push(extra)
  return parts.join(' ')
})

function askRun(e: RemoteEntry): void {
  runDlg.value = {
    open: true,
    name: e.name,
    path: join(currentPath.value, e.name),
    port: '',
    mojo: true,
    extra: '',
    busy: false,
    msg: ''
  }
}

async function submitRun(): Promise<void> {
  const d = runDlg.value
  if (d.busy) return

  const text = d.port.trim()
  let port: number | null = null
  if (text) {
    const n = Number(text)
    if (!/^\d+$/.test(text) || n < 1 || n > 65535) {
      d.msg = '端口需为 1–65535 之间的整数'
      return
    }
    port = n
  }

  d.busy = true
  d.msg = ''
  try {
    const res = await window.api.perlRun(sid, d.path, { port, mojo: d.mojo, extra: d.extra.trim() })
    if (!res.ok) {
      d.msg = res.error
      return
    }
    const r = res.data
    if (!r.alive) {
      d.msg =
        `进程 ${r.pid} 启动后立即退出（脚本报错、端口被占或缺少依赖）。日志 ${r.log}\n` +
        (r.output || '(日志为空)')
      return
    }
    d.open = false
    showNotice(
      `已在后台启动 ${d.name}${port ? `（端口 ${port}）` : ''}，PID ${r.pid}，日志：${r.log}`
    )
    sideTab.value = 'perl'
  } finally {
    d.busy = false
  }
}

async function uploadPaths(paths: string[], target: string): Promise<void> {
  const list = paths.filter(Boolean)
  if (list.length === 0) return
  busy.value = true
  errMsg.value = ''
  const res = await window.api.upload(sid, list, target)
  busy.value = false
  if (!res.ok) errMsg.value = res.error
  await load(currentPath.value)
}

async function uploadPicked(kind: 'file' | 'folder'): Promise<void> {
  const res = kind === 'file' ? await window.api.pickFiles() : await window.api.pickFolders()
  if (!res.ok) {
    errMsg.value = res.error
    return
  }
  if (res.data.length === 0) return
  await uploadPaths(res.data, currentPath.value)
}

/**
 * Ctrl+V：把 Windows 资源管理器里复制的文件/文件夹上传到当前目录。
 *
 * 剪贴板里的东西看不见，所以必须先列清楚「哪几项、传到哪、会不会覆盖」，
 * 由用户点确认后才真正上传——粘贴是隐式动作，误触时不该直接覆盖服务器文件。
 */
async function pasteUpload(): Promise<void> {
  const res = await window.api.clipboardFiles()
  if (!res.ok) {
    errMsg.value = res.error
    return
  }
  const paths = Array.isArray(res.data) ? res.data : []
  if (paths.length === 0) {
    showNotice('剪贴板里没有文件或文件夹（先在资源管理器里复制，再按 Ctrl+V）')
    return
  }

  const names = paths.map((p) => p.split(/[\\/]/).filter(Boolean).pop() || p)
  const shown = names.slice(0, 5)
  const target = currentPath.value
  const exists = new Set(entries.value.map((e) => e.name))
  const dup = names.filter((n) => exists.has(n))

  const lines = [
    `检测到剪贴板里有 ${names.length} 项，将上传到 ${target === '/' ? '根目录' : target}：`,
    ...shown.map((n) => `　· ${n}`),
    names.length > shown.length ? `　· 等共 ${names.length} 项` : '',
    dup.length > 0 ? `其中 ${dup.length} 项与当前目录同名，上传后会覆盖服务器上的原文件。` : ''
  ].filter((s) => s !== '')

  const ok = await askConfirm(`${lines.join('\n')}\n\n确定上传吗？`)
  if (!ok) return

  await uploadPaths(paths, target)
  if (!errMsg.value) showNotice(`已上传 ${names.length} 项到 ${target === '/' ? '根目录' : target}`)
}

/* ---------- 拖拽 ---------- */
function onDragEnter(): void {
  dragDepth++
  dragOver.value = true
}

function onDragLeave(): void {
  dragDepth--
  if (dragDepth <= 0) {
    dragDepth = 0
    dragOver.value = false
  }
}

function onDrop(e: DragEvent): void {
  dragOver.value = false
  dragDepth = 0
  const target = dropDir.value || currentPath.value
  dropDir.value = ''
  const files = Array.from(e.dataTransfer?.files ?? [])
  if (files.length === 0) return
  const paths = files.map((f) => window.api.pathForFile(f)).filter(Boolean)
  void uploadPaths(paths, target)
}

/* ---------- 右键菜单 ---------- */
const menuEl = ref<HTMLElement | null>(null)

function openMenu(ev: MouseEvent, e: RemoteEntry): void {
  selected.value = e.name
  menu.value = { open: true, x: ev.clientX, y: ev.clientY, entry: e }
  // 菜单渲染出来才知道真实高度，之后再按视口夹取位置
  void nextTick(clampMenu)
}

/**
 * 把菜单夹进可视区。
 * 原来直接用鼠标坐标定位，在窗口最下面几行右键时菜单会超出窗口底部——
 * 因为 fixed 定位不会自动避让边界。这里按实际尺寸把 x/y 压回视口内。
 */
function clampMenu(): void {
  const el = menuEl.value
  if (!el || !menu.value.open) return
  const pad = 6
  const rect = el.getBoundingClientRect()
  const maxX = Math.max(pad, window.innerWidth - rect.width - pad)
  const maxY = Math.max(pad, window.innerHeight - rect.height - pad)
  menu.value.x = Math.min(Math.max(pad, menu.value.x), maxX)
  menu.value.y = Math.min(Math.max(pad, menu.value.y), maxY)
}

function closeMenu(): void {
  menu.value.open = false
  tools.value = false
}

/**
 * 关闭右键菜单 / 工具下拉。
 * 必须用捕获阶段的 pointerdown：列表行和菜单内部都有 click 处理，
 * 一旦在冒泡阶段监听，点到行上就会被 stopPropagation 拦掉，菜单留一个空框不消失。
 */
function onDocPointerDown(ev: PointerEvent): void {
  if (!menu.value.open && !tools.value) return
  const el = ev.target as HTMLElement | null
  if (el && (el.closest('.context-menu') || el.closest('.tool-wrap'))) return
  closeMenu()
}

function menuDo(fn: (e: RemoteEntry) => void): void {
  const e = menu.value.entry
  closeMenu()
  if (e) fn(e)
}

/* ---------- 删除 / 移动 / 复制（支持多选） ---------- */

const picker = ref<{ open: boolean; mode: 'move' | 'copy'; entries: RemoteEntry[] }>({
  open: false,
  mode: 'move',
  entries: []
})

/** 目录选择器要的源信息 */
const pickerSources = computed(() =>
  picker.value.entries.map((e) => ({
    path: join(currentPath.value, e.name),
    name: e.name,
    isDir: e.isDir
  }))
)

/** 只有一条时不弹空选择器，直接提示 */
function askRelocate(entries: RemoteEntry[], mode: 'move' | 'copy'): void {
  errMsg.value = ''
  clearNotice()
  if (entries.length === 0) return
  picker.value = { open: true, mode, entries }
}

function closePicker(): void {
  picker.value.open = false
}

/**
 * 执行移动 / 复制。
 *
 * 一批里可能有单个失败（权限、同名冲突），不能因为第一个失败就整批放弃：
 * 逐条做、把失败的收集起来最后一起报，成功的那些照常生效。
 */
async function doRelocate(dir: string): Promise<void> {
  const entries = picker.value.entries
  const mode = picker.value.mode
  picker.value.open = false
  if (entries.length === 0) return

  const verb = mode === 'move' ? '移动' : '复制'
  const one = entries.length === 1
  beginBlock(
    one
      ? `正在${verb}「${entries[0].name}」，文件较大时请耐心等待…`
      : `正在${verb} ${entries.length} 个项目，文件较大时请耐心等待…`
  )
  const failed: string[] = []
  try {
    for (const e of entries) {
      const from = join(currentPath.value, e.name)
      const res =
        mode === 'move'
          ? await window.api.moveEntry(sid, from, dir)
          : await window.api.copyEntry(sid, from, dir)
      if (!res.ok) failed.push(`${e.name}：${res.error}`)
    }
    if (failed.length > 0) {
      errMsg.value = `${failed.length} 项${verb}失败：\n${failed.slice(0, 5).join('\n')}${
        failed.length > 5 ? '\n…' : ''
      }`
    }
    if (failed.length < entries.length) {
      showNotice(
        one
          ? `已将「${entries[0].name}」${verb}到 ${dir}`
          : `已将 ${entries.length - failed.length} 个项目${verb}到 ${dir}`
      )
      // 目标目录也多了一项，两边的树都要跟着更新
      dirSync.bump(dir)
    }
    await load(currentPath.value, true)
  } finally {
    endBlock()
  }
}

/** 当前要操作的对象：优先勾选的多项，其次单击选中的那一行 */
const targets = computed<RemoteEntry[]>(() => {
  if (checkedEntries.value.length > 0) return checkedEntries.value
  return selectedEntry.value ? [selectedEntry.value] : []
})

/** 工具栏三个按钮共用：没东西可操作就置灰 */
const noTarget = computed(() => targets.value.length === 0)

/** 按钮上的数量后缀 */
const targetCount = computed(() =>
  targets.value.length > 1 ? ` (${targets.value.length})` : ''
)

/**
 * 批量删除。
 *
 * 二次确认要说清「删几个、删的是什么」——一次删掉十几个文件是不可逆的，
 * 只写「确定删除吗」等于没提示。
 */
async function deleteChecked(): Promise<void> {
  const items = targets.value
  if (items.length === 0) return
  errMsg.value = ''
  clearNotice()

  const dirs = items.filter((e) => e.isDir)
  const head =
    items.length === 1
      ? items[0].isDir
        ? `确定删除文件夹「${items[0].name}」吗？\n文件夹内的全部内容会一并删除，且不可恢复。`
        : `确定删除文件「${items[0].name}」吗？\n删除后不可恢复。`
      : `确定删除这 ${items.length} 项吗？${
          dirs.length > 0 ? `\n其中 ${dirs.length} 个是文件夹，里面的内容会一并删除。` : ''
        }\n删除后不可恢复。`
  const preview = items.slice(0, 6).map((e) => `${e.isDir ? '📁' : '📄'} ${e.name}`).join('\n')
  const more = items.length > 6 ? `\n…共 ${items.length} 项` : ''
  if (!(await askConfirm(`${head}\n\n${preview}${more}`))) return

  beginBlock(items.length > 1 ? `正在删除 ${items.length} 项…` : '正在删除…')
  const failed: string[] = []
  try {
    for (const e of items) {
      const res = await window.api.remove(sid, join(currentPath.value, e.name), e.isDir)
      if (!res.ok) failed.push(`${e.name}：${res.error}`)
    }
    if (failed.length > 0) {
      errMsg.value = `${failed.length} 项删除失败：\n${failed.slice(0, 5).join('\n')}`
    }
    if (failed.length < items.length) {
      showNotice(
        items.length === 1
          ? `已删除「${items[0].name}」`
          : `已删除 ${items.length - failed.length} 项`
      )
    }
    checked.value = []
    await load(currentPath.value, true)
  } finally {
    endBlock()
  }
}

/* ---------- 快捷键 ---------- */

/**
 * 焦点是否落在可编辑控件里。
 * 输入框内的 Backspace / Delete / F2 属于「编辑文字」，不能被文件的
 * 「返回上级 / 删除 / 重命名」抢走——否则端口号填进去就删不掉了。
 */
function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  if (!el || typeof el.tagName !== 'string') return false
  return (
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    el.isContentEditable
  )
}

function onKey(ev: KeyboardEvent): void {
  // 终端视图下所有快捷键都让给终端：Delete / F2 / Ctrl+V 在 shell 里都有意义，
  // 抢走会让用户根本没法在终端里正常输入
  if (sideTab.value === 'term') return

  /*
   * 编辑器里 Ctrl+F / Cmd+F 打开查找。
   *
   * 放在「输入框只放行 Esc」那条判断**之前**：搜索框本身也是 input，
   * 若放在后面，用户在搜索框里再按一次 Ctrl+F 就会被拦掉（想重新聚焦时很别扭）。
   * 这里不自己复用浏览器的查找：Electron 没有默认查找栏，按下什么都不会发生。
   */
  if (
    (ev.ctrlKey || ev.metaKey) &&
    !ev.altKey &&
    ev.key.toLowerCase() === 'f' &&
    editor.value.open
  ) {
    ev.preventDefault()
    openFind()
    return
  }

  // 弹窗打开时按键交给弹窗自己；只有「后台运行」用 Esc 关闭
  if (textDlg.value.open || confirmDlg.value.open || runDlg.value.open) {
    if (ev.key === 'Escape' && runDlg.value.open && !runDlg.value.busy) {
      ev.preventDefault()
      runDlg.value.open = false
    }
    return
  }

  // 在输入框里只放行 Esc（用于关闭浮层），其余按键一律留在控件内部
  if (isTypingTarget(ev.target) && ev.key !== 'Escape') return

  if (ev.key === 'Escape') {
    if (picker.value.open) {
      closePicker()
      return
    }
    // 查找开着时，Esc 先收起查找栏，别把整个编辑器关掉（还可能丢了未保存的改动）
    if (editor.value.open && find.value.open) {
      closeFind()
      return
    }
    if (editor.value.open) closeEditor()
    closeMenu()
    return
  }
  if (editor.value.open || picker.value.open || logView.value.open) return

  // Ctrl+B：收起 / 展开左侧栏（与 VS Code 同键）
  if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && ev.key.toLowerCase() === 'b') {
    ev.preventDefault()
    sideOpen.value = !sideOpen.value
    return
  }

  // Ctrl+V（macOS 是 Cmd+V）：把系统剪贴板里复制的文件/文件夹上传到当前目录。
  // 只在文件列表本身有焦点时生效；输入框里的粘贴已经在上面 return 掉了。
  if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && ev.key.toLowerCase() === 'v') {
    ev.preventDefault()
    if (blocking.value.active || busy.value) return
    void pasteUpload()
    return
  }

  const cur = entries.value.find((x) => x.name === selected.value)
  if (ev.key === 'F2' && cur) {
    ev.preventDefault()
    void renameEntry(cur)
  } else if (ev.key === 'Delete' && cur) {
    ev.preventDefault()
    void removeEntry(cur)
  } else if (ev.key === 'Backspace') {
    ev.preventDefault()
    up()
  }
}

/** 全局按键/鼠标监听：菜单要「点哪儿关哪儿」，这些必须挂在 window 上 */
function bindGlobal(): void {
  window.addEventListener('keydown', onKey)
  window.addEventListener('pointerdown', onDocPointerDown, true)
  window.addEventListener('scroll', closeMenu, true)
  window.addEventListener('resize', closeMenu)
  // 弹出系统对话框/切走窗口时菜单也该收起，回来不能留个空框
  window.addEventListener('blur', closeMenu)
}

function unbindGlobal(): void {
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('pointerdown', onDocPointerDown, true)
  window.removeEventListener('scroll', closeMenu, true)
  window.removeEventListener('resize', closeMenu)
  window.removeEventListener('blur', closeMenu)
}

/**
 * 多标签下每个会话都有一份 FilePane，非活动的只是 display:none。
 * 隐藏的实例如果继续监听 window 按键，后台标签也会跟着响应 Delete、F2、Ctrl+V，
 * 所以活动状态一变就要挂上/摘下监听（addEventListener 传同一函数是幂等的）。
 */
watch(
  () => props.active,
  (on) => {
    if (on) bindGlobal()
    else {
      unbindGlobal()
      closeMenu()
    }
  }
)

onMounted(() => {
  void load('/')
  if (props.active) bindGlobal()
})

onBeforeUnmount(() => {
  unbindGlobal()
  // 终端随会话一起收掉：活着的 PTY 通道会随 SSH 连接断开，
  // 滚动输出已经存进 savedRegistry，重新连上同一台还能看到
  termStore.dispose()
  if (ticker !== undefined) window.clearInterval(ticker)
  if (noticeTimer !== undefined) window.clearTimeout(noticeTimer)
})

/**
 * 给父层用：关标签 / 切走之前先问一句「编辑器里还有没保存的改动吗」。
 * 只判断文本框内容与打开时的原文是否一致，不做更细的 diff。
 */
defineExpose({
  hasUnsaved: (): boolean => editor.value.open && editor.value.content !== editor.value.original
})
</script>

<template>
  <div
    class="pane"
    :class="{
      'side-wide': sideOpen && sideTab !== 'tree',
      'side-xwide': sideOpen && (sideTab === 'tcp' || sideTab === 'perl' || sideTab === 'closed'),
      'side-off': !sideOpen
    }"
  >
    <aside v-show="sideOpen" class="side">
      <div class="side-tabs">
        <button
          class="side-tab"
          :class="{ active: sideTab === 'tree' }"
          @click="setTab('tree')"
        >
          服务器目录
        </button>
        <button
          class="side-tab"
          :class="{ active: sideTab === 'perl' }"
          @click="setTab('perl')"
        >
          Perl 后台
        </button>
        <button
          class="side-tab"
          :class="{ active: sideTab === 'tcp' }"
          @click="setTab('tcp')"
        >
          传输层
        </button>
        <button class="side-tab" :class="{ active: sideTab === 'log' }" @click="setTab('log')">
          操作日志
        </button>
        <button
          class="side-tab"
          :class="{ active: sideTab === 'status' }"
          @click="setTab('status')"
        >
          服务器状态
        </button>
        <button
          class="side-tab"
          :class="{ active: sideTab === 'closed' }"
          title="被关闭的进程会记在这里，可以一键重新运行"
          @click="setTab('closed')"
        >
          已关闭进程
        </button>
        <button class="side-tab" :class="{ active: sideTab === 'term' }" @click="setTab('term')">
          终端
        </button>
        <button class="side-fold" title="收起左侧栏（留一条窄边，点它再展开）" @click="sideOpen = false">
          ‹
        </button>
      </div>

      <div v-if="sideTab === 'tree'" class="tree">
        <TreeNode path="/" name="根目录" :depth="0" :active-path="currentPath" @navigate="load" />
      </div>
      <PerlPanel v-else-if="sideTab === 'perl'" />
      <PortsPanel v-else-if="sideTab === 'tcp'" />
      <ServerStatusPanel v-else-if="sideTab === 'status'" />
      <LogPanel v-else-if="sideTab === 'log'" @open="openLog" />
      <ClosedProcsPanel v-else-if="sideTab === 'closed'" />
      <TerminalList v-else />
    </aside>

    <!-- 收起后只剩这条 16px 窄边，点它（或按 Ctrl+B）展开；不做成浮层，免得压住文件列表的复选框列 -->
    <button v-if="!sideOpen" class="side-rail" title="展开左侧栏（Ctrl+B）" @click="sideOpen = true">
      <span>›</span>
    </button>

    <section
      class="main-col"
      @dragenter.prevent="onDragEnter"
      @dragover.prevent="dragOver = true"
      @dragleave="onDragLeave"
      @drop.prevent="onDrop"
    >
      <!-- 日志查看：覆盖在文件列表之上，只读，Ctrl+F 查找 -->
      <LogViewer
        v-if="logView.open && logView.file"
        class="log-overlay"
        :file="logView.file"
        :dir="logView.dir"
        @close="closeLog"
      />

      <!-- 终端视图：占满整个主区，工具栏与文件列表此时让位 -->
      <TerminalView v-if="sideTab === 'term'" class="term-view" />

      <!-- 日志查看是覆盖在文件区之上的独立视图，工具栏此时让位：
           两者叠着显示会互相压字（工具栏 z-index 与覆盖层相同时，
           后出现的工具栏反过来盖住日志标题栏） -->
      <div v-if="!logView.open && sideTab !== 'term'" class="toolbar">
        <!-- 左侧栏收起后，这条 20px 窄边在宽窗口里不显眼，工具栏再给一个入口 -->
        <button
          v-if="!sideOpen"
          class="btn sm"
          title="展开左侧栏（Ctrl+B）"
          @click="sideOpen = true"
        >
          ☰
        </button>
        <button class="btn sm" :disabled="currentPath === '/'" @click="up">↑ 上一级</button>
        <button class="btn sm" @click="load(currentPath)">刷新</button>
        <button
          class="btn sm"
          :disabled="!selectedEntry && checkedEntries.length === 0"
          :title="
            checkedEntries.length > 0
              ? `下载勾选的 ${checkedEntries.length} 项（最多 5 个同时下载）`
              : selectedEntry
                ? `下载「${selectedEntry.name}」${selectedEntry.isDir ? '（整个文件夹）' : ''}`
                : '先在列表里勾选或选中文件、文件夹'
          "
          @click="downloadAction"
        >
          ⤓ 下载<template v-if="checkedEntries.length"> ({{ checkedEntries.length }})</template>
        </button>

        <button
          class="btn sm"
          :disabled="noTarget"
          :title="
            noTarget
              ? '先在列表里勾选或选中文件、文件夹'
              : targets.length > 1
                ? `移动勾选的 ${targets.length} 项到另一个目录`
                : `把「${targets[0]?.name}」移动到另一个目录`
          "
          @click="askRelocate(targets, 'move')"
        >
          ⇄ 移动至{{ targetCount }}
        </button>

        <button
          class="btn sm"
          :disabled="noTarget"
          :title="
            noTarget
              ? '先在列表里勾选或选中文件、文件夹'
              : targets.length > 1
                ? `复制勾选的 ${targets.length} 项到另一个目录`
                : `把「${targets[0]?.name}」复制到另一个目录`
          "
          @click="askRelocate(targets, 'copy')"
        >
          ⧉ 复制至{{ targetCount }}
        </button>

        <button
          class="btn sm danger"
          :disabled="noTarget"
          :title="
            noTarget
              ? '先在列表里勾选或选中文件、文件夹'
              : targets.length > 1
                ? `删除勾选的 ${targets.length} 项（不可恢复）`
                : `删除「${targets[0]?.name}」（不可恢复）`
          "
          @click="deleteChecked"
        >
          🗑 删除{{ targetCount }}
        </button>

        <div class="tool-wrap">
          <button class="btn sm" @click.stop="tools = !tools">新建 / 上传 ▾</button>
          <div v-if="tools" class="context-menu tool-menu" @click.stop>
            <button @click="toolDo(newFolder)">新建文件夹</button>
            <button @click="toolDo(newTxt)">新建 TXT 文件</button>
            <hr />
            <button @click="toolDo(() => uploadPicked('file'))">上传文件</button>
            <button @click="toolDo(() => uploadPicked('folder'))">上传文件夹</button>
            <button title="把资源管理器里复制的文件粘贴到当前目录" @click="toolDo(pasteUpload)">
              粘贴上传（Ctrl+V）
            </button>
            <hr />
            <button
              class="menu-toggle"
              :class="{ on: showHidden }"
              title="显示 / 隐藏以 . 开头的隐藏文件（.git、.ssh、.bashrc 等）"
              @click.stop="toggleHidden"
            >
              <span class="menu-box">{{ showHidden ? '☑' : '☐' }}</span>
              显示隐藏文件（. 开头）
            </button>
          </div>
        </div>

        <div class="crumb">
          <template v-for="(c, i) in crumbs" :key="c.path">
            <span v-if="i > 0" class="crumb-sep">/</span>
            <span
              class="crumb-item"
              :class="{ current: i === crumbs.length - 1 }"
              @click="load(c.path)"
              >{{ c.name }}</span
            >
          </template>
        </div>

        <span v-if="hiddenCount > 0" class="tool-hidden" title="这些以 . 开头的隐藏文件当前不显示，可在「新建 / 上传」菜单里勾选「显示隐藏文件」">
          隐藏 {{ hiddenCount }} 项
        </span>

        <span v-if="busy" style="color: #2563eb; font-size: 12px">上传中…</span>
      </div>

      <div v-if="errMsg && sideTab !== 'term'" class="error-line">{{ errMsg }}</div>
      <div v-if="sideTab !== 'term'" class="notice-slot" :class="{ open: !!notice }">
        <div class="notice-inner">
          <Transition name="ok-float">
            <div v-if="notice" class="ok-line">{{ notice }}</div>
          </Transition>
        </div>
      </div>

      <div v-if="sideTab !== 'term'" class="table-wrap">
        <table class="files">
          <thead>
            <tr>
              <th class="col-check">
                <span
                  class="cb"
                  :class="{ on: allChecked, half: checked.length > 0 && !allChecked }"
                  role="checkbox"
                  :aria-checked="allChecked"
                  :title="allChecked ? '取消全选' : '全选'"
                  tabindex="0"
                  @click.stop="toggleAll"
                  @dblclick.stop
                  @keydown.space.prevent.stop="toggleAll"
                ></span>
              </th>
              <th class="sortable" :style="colW.widthOf('name')" title="点击按名称排序" @click="sortBy('name')">
                名称<span class="sort-ind" :class="{ on: sortKey === 'name' }">{{
                  sortKey === 'name' ? (sortDir === 1 ? '↑' : '↓') : '↕'
                }}</span>
                <span
                  class="col-resizer at-r"
                  title="拖动调整列宽，双击恢复默认"
                  @pointerdown.stop.prevent="colW.startResize('name', $event)"
                  @dblclick.stop.prevent="colW.resetWidth('name')"
                  @click.stop
                />
              </th>
              <th
                class="col-size sortable"
                :style="colW.widthOf('size')"
                title="点击按大小排序"
                @click="sortBy('size')"
              >
                <span
                  class="col-resizer at-l"
                  title="拖动调整列宽，双击恢复默认"
                  @pointerdown.stop.prevent="colW.startResize('name', $event)"
                  @dblclick.stop.prevent="colW.resetWidth('name')"
                  @click.stop
                />
                大小<span class="sort-ind" :class="{ on: sortKey === 'size' }">{{
                  sortKey === 'size' ? (sortDir === 1 ? '↑' : '↓') : '↕'
                }}</span>
                <span
                  class="col-resizer at-r"
                  title="拖动调整列宽，双击恢复默认"
                  @pointerdown.stop.prevent="colW.startResize('size', $event)"
                  @dblclick.stop.prevent="colW.resetWidth('size')"
                  @click.stop
                />
              </th>
              <th
                class="col-time sortable"
                :style="colW.widthOf('time')"
                title="点击按修改时间排序"
                @click="sortBy('time')"
              >
                <span
                  class="col-resizer at-l"
                  title="拖动调整列宽，双击恢复默认"
                  @pointerdown.stop.prevent="colW.startResize('size', $event)"
                  @dblclick.stop.prevent="colW.resetWidth('size')"
                  @click.stop
                />
                修改时间<span class="sort-ind" :class="{ on: sortKey === 'time' }">{{
                  sortKey === 'time' ? (sortDir === 1 ? '↑' : '↓') : '↕'
                }}</span>
                <span
                  class="col-resizer at-r"
                  title="拖动调整列宽，双击恢复默认"
                  @pointerdown.stop.prevent="colW.startResize('time', $event)"
                  @dblclick.stop.prevent="colW.resetWidth('time')"
                  @click.stop
                />
              </th>
              <th class="col-rights" :style="colW.widthOf('rights')">
                <span
                  class="col-resizer at-l"
                  title="拖动调整列宽，双击恢复默认"
                  @pointerdown.stop.prevent="colW.startResize('time', $event)"
                  @dblclick.stop.prevent="colW.resetWidth('time')"
                  @click.stop
                />
                权限
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="e in viewEntries"
              :key="e.name"
              :class="{
                selected: selected === e.name,
                'drop-target': dropDir === join(currentPath, e.name)
              }"
              @click.stop="onRowClick(e, $event)"
              @dblclick="openEntry(e)"
              @contextmenu.prevent="openMenu($event, e)"
              @dragenter.stop.prevent="dropDir = e.isDir ? join(currentPath, e.name) : currentPath"
            >
              <td class="col-check">
                <span
                  class="cb"
                  :class="{ on: checked.includes(e.name) }"
                  role="checkbox"
                  :aria-checked="checked.includes(e.name)"
                  :title="checked.includes(e.name) ? '取消勾选' : '勾选（Shift 可连选）'"
                  tabindex="0"
                  @click.stop="onCheckClick(e, $event)"
                  @dblclick.stop
                  @keydown.space.prevent.stop="toggleCheck(e.name)"
                ></span>
              </td>
              <td class="name-cell">
                <div class="name-inner">
                  <span class="f-icon">{{ e.isDir ? '📁' : '📄' }}</span>
                  <span class="f-name">{{ e.name }}</span>
                </div>
              </td>
              <td class="col-size">{{ e.isDir ? '—' : humanSize(e.size) }}</td>
              <td class="col-time">{{ e.modifyText }}</td>
              <td class="col-rights">{{ e.rights }}</td>
            </tr>
          </tbody>
        </table>

        <div v-if="loading" class="state-line">正在读取目录…</div>
        <div v-else-if="viewEntries.length === 0" class="state-line">
          这个目录是空的，可以直接把文件或文件夹拖进来上传。
        </div>
      </div>

      <div v-if="dragOver" class="drop-overlay">
        松开即上传到 {{ dropDir || currentPath }}
      </div>
    </section>

    <!-- 右键菜单 -->
    <div
      v-if="menu.open"
      ref="menuEl"
      class="context-menu"
      :style="{ left: menu.x + 'px', top: menu.y + 'px' }"
      @click.stop
    >
      <button v-if="menu.entry" @click="menuDo(downloadFromMenu)">
        {{ menuDownloadLabel }}
      </button>
      <button v-if="isPerlFile(menu.entry)" @click="menuDo(askRun)">在后台运行…</button>
      <hr v-if="menu.entry" />
      <button @click="menuDo((e) => askRelocate([e], 'move'))">移动至…</button>
      <button @click="menuDo((e) => askRelocate([e], 'copy'))">复制至…</button>
      <hr />
      <button @click="menuDo(renameEntry)">重命名</button>
      <button class="danger" @click="menuDo(removeEntry)">删除</button>
    </div>

    <!-- 选择目标目录（移动 / 复制） -->
    <DirPicker
      :open="picker.open"
      :mode="picker.mode"
      :sources="pickerSources"
      :start-dir="currentPath"
      @close="closePicker"
      @pick="doRelocate"
    />

    <!-- 在后台运行：可指定端口 -->
    <div v-if="runDlg.open" class="mask" style="z-index: 305">
      <div class="modal" style="width: 470px">
        <div class="modal-head">
          <h2>在后台运行</h2>
          <div class="spacer" />
          <span class="hint">{{ runDlg.name }}</span>
        </div>

        <div class="run-body">
          <div class="run-row">
            <span class="run-label">端口</span>
            <input
              v-model="runDlg.port"
              class="run-input"
              type="text"
              inputmode="numeric"
              placeholder="留空 = 用脚本自己的默认端口"
              @keyup.enter="submitRun"
              @keyup.esc="runDlg.open = false"
            />
          </div>

          <label class="run-check">
            <input v-model="runDlg.mojo" type="checkbox" class="run-cb" />
            <span>
              按 Mojolicious 方式传端口（
              <code>daemon -l http://*:端口</code>
              ）；取消勾选则把端口号裸传给脚本
            </span>
          </label>

          <div class="run-row">
            <span class="run-label">其他参数</span>
            <input
              v-model="runDlg.extra"
              class="run-input"
              type="text"
              placeholder="可留空，例如 -c config.conf"
              @keyup.enter="submitRun"
              @keyup.esc="runDlg.open = false"
            />
          </div>

          <div class="run-preview" title="实际执行的命令">
            <span class="run-preview-label">将执行</span>
            <code>{{ runCommand }}</code>
          </div>

          <div v-if="runDlg.msg" class="run-err">{{ runDlg.msg }}</div>
        </div>

        <div class="modal-foot">
          <span class="hint">进程脱离 SSH 会话常驻，日志写到 /tmp</span>
          <div class="spacer" />
          <button class="btn" :disabled="runDlg.busy" @click="runDlg.open = false">取消</button>
          <button class="btn primary" :disabled="runDlg.busy" @click="submitRun">
            {{ runDlg.busy ? '启动中…' : '启动' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 输入弹窗 -->
    <div v-if="textDlg.open" class="mask" style="z-index: 300">
      <div class="modal" style="width: 380px">
        <div class="modal-head">
          <h2>{{ textDlg.title }}</h2>
        </div>
        <div style="padding: 16px 20px">
          <input
            v-model="textDlg.value"
            type="text"
            autofocus
            style="
              width: 100%;
              height: 32px;
              border: 1px solid #cfd4da;
              border-radius: 6px;
              padding: 0 10px;
              font-size: 13px;
              font-family: inherit;
              outline: none;
            "
            @keyup.enter="submitText"
            @keyup.esc="cancelText"
          />
        </div>
        <div class="modal-foot">
          <div class="spacer" />
          <button class="btn" @click="cancelText">取消</button>
          <button class="btn primary" @click="submitText">确定</button>
        </div>
      </div>
    </div>

    <!-- 确认弹窗 -->
    <div v-if="confirmDlg.open" class="mask" style="z-index: 300">
      <div class="modal" style="width: 400px">
        <div class="modal-head">
          <h2>请确认</h2>
        </div>
        <div style="padding: 18px 20px; white-space: pre-wrap; line-height: 1.8">
          {{ confirmDlg.text }}
        </div>
        <div class="modal-foot">
          <div class="spacer" />
          <button class="btn" @click="submitConfirm(false)">取消</button>
          <button class="btn primary" @click="submitConfirm(true)">确定</button>
        </div>
      </div>
    </div>

    <!-- 文本在线编辑 -->
    <div
      v-if="editor.open"
      class="mask"
      :class="{ 'is-resizing': editorResizing }"
      style="z-index: 320"
    >
      <div class="modal editor-modal" :style="editorStyle">
        <!-- 按住标题栏可以拖动整个窗口（点在按钮上不会触发） -->
        <div class="modal-head" @pointerdown="startEditorDrag">
          <h2>{{ editor.name }}</h2>
          <div class="spacer" />
          <!-- 编码与换行写在这里：保存会按原样写回，用户看得见才不会担心被改格式 -->
          <span class="editor-meta" :title="`保存时按 ${encodingName(editor.encoding)} 编码、${
            editor.eol === 'crlf' ? 'CRLF' : 'LF'
          } 换行写回，不会改变文件格式`">
            {{ encodingName(editor.encoding) }} · {{ editor.eol === 'crlf' ? 'CRLF' : 'LF' }}
          </span>
          <span class="hint">{{ editor.size }} 字节</span>
          <button class="btn ghost sm" @click="closeEditor">关闭</button>
        </div>

        <!-- 查找栏：Ctrl+F 呼出，Esc 收起 -->
        <div v-if="find.open" class="editor-find">
          <input
            ref="findInput"
            v-model="find.q"
            class="editor-find-input"
            placeholder="在文件中查找"
            spellcheck="false"
            autocomplete="off"
            @keydown="onFindKey"
          />
          <span
            class="editor-find-count"
            :class="{ 'is-none': find.q && findTotal === 0 }"
            :title="find.q ? `共 ${findTotal} 处匹配` : ''"
            >{{ findLabel }}</span
          >
          <button
            class="btn sm"
            :disabled="findTotal === 0"
            title="上一个匹配（Shift + Enter）"
            @click="findNext(-1)"
          >
            ↑
          </button>
          <button class="btn sm" :disabled="findTotal === 0" title="下一个匹配（Enter）" @click="findNext(1)">
            ↓
          </button>
          <button
            class="btn sm"
            :class="{ 'is-on': find.caseSensitive }"
            title="区分大小写"
            @click="toggleCase"
          >
            Aa
          </button>
          <button class="btn ghost sm" title="关闭查找（Esc）" @click="closeFind">✕</button>
        </div>

        <textarea
          ref="editorEl"
          v-model="editor.content"
          class="editor-area"
          spellcheck="false"
          :readonly="editor.saving"
          @keydown="onEditorKey"
        />

        <div v-if="editor.msg" class="editor-note">
          {{ editor.msg }}
        </div>

        <div class="modal-foot">
          <span class="hint">Ctrl + S 保存 · Ctrl + F 查找 · 按原编码与原换行写回</span>
          <div class="spacer" />
          <button class="btn" @click="closeEditor">取消</button>
          <button class="btn primary" :disabled="editor.saving" @click="saveEditor">
            {{ editor.saving ? '保存中…' : '保存到服务器' }}
          </button>
        </div>

        <!-- 拖边缘 / 四角改窗口大小 -->
        <div class="rz n" @pointerdown="startEditorResize('n', $event)" />
        <div class="rz s" @pointerdown="startEditorResize('s', $event)" />
        <div class="rz w" @pointerdown="startEditorResize('w', $event)" />
        <div class="rz e" @pointerdown="startEditorResize('e', $event)" />
        <div class="rz nw" @pointerdown="startEditorResize('nw', $event)" />
        <div class="rz ne" @pointerdown="startEditorResize('ne', $event)" />
        <div class="rz sw" @pointerdown="startEditorResize('sw', $event)" />
        <div class="rz se" @pointerdown="startEditorResize('se', $event)" />
      </div>
    </div>

    <!-- 远程操作进行中：全屏阻塞 -->
    <div v-if="blocking.active" class="block-overlay">
      <div class="block-box">
        <div class="block-text">{{ blocking.text }}</div>
        <div class="block-track"><i /></div>
        <div class="block-sub">
          已等待 {{ waited }} 秒 · 网络响应较慢时请耐心等待，不要重复操作
        </div>
      </div>
    </div>
  </div>
</template>
