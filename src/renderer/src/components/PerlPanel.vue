<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useColResize } from '../composables/use-col-resize'
import { ActiveKey, SidKey } from '../session'

const sid = inject(SidKey, '')
/** 非活动标签暂停轮询：后台会话没必要每 3 秒发一次 ps */
const active = inject(ActiveKey, ref(true))

/**
 * 表头列宽可拖动；运行文件列是弹性列，吃掉剩余空间。
 *
 * 字段与传输层面板**完全一致**（端口 / 协议 / 进程 / 运行文件 / PID / 用户 /
 * 监听地址 / 常驻 / 已运行时长），用户在两个标签之间来回切换时不用重新找列。
 * 九列在 470px 里放不下，所以 Perl 标签也用 .side-xwide（同传输层），
 * `min` 一律按「表头文字完整显示」取值。
 */
const colW = useColResize([
  { key: 'port', width: 70, min: 44 },
  { key: 'proto', width: 46, min: 44 },
  { key: 'proc', width: 90, min: 48 },
  { key: 'file', flex: true, min: 90 },
  { key: 'pid', width: 62, min: 40 },
  { key: 'user', width: 54, min: 46 },
  { key: 'addr', width: 66, min: 60 },
  { key: 'daemon', width: 46, min: 44 },
  { key: 'up', width: 74, min: 66 }
])

interface PerlProcess {
  pid: number
  ppid: number
  file: string
  /** 运行文件的绝对路径 */
  path: string
  /** 进程名（脚本名优先） */
  proc: string
  cmd: string
  ports: string
  proto: string
  addr: string
  user: string
  daemon: boolean
  uptime: string
  tty: string
}

const rows = ref<PerlProcess[]>([])
const errMsg = ref('')
const okMsg = ref('')
const loading = ref(false)
const killing = ref(false)
const lastAt = ref('')

/** 长路径中间省略：保留目录开头与文件名，结尾的文件名不会被切掉 */
function shortPath(p: string, max = 30): string {
  if (!p || p.length <= max) return p
  const i = p.lastIndexOf('/')
  if (i <= 0) return p
  const name = p.slice(i + 1)
  const dir = p.slice(0, i)
  const keep = Math.max(4, max - name.length - 2)
  if (dir.length <= keep) return p
  return `${dir.slice(0, keep)}…/${name}`
}

const menu = ref<{ open: boolean; x: number; y: number; row: PerlProcess | null }>({
  open: false,
  x: 0,
  y: 0,
  row: null
})

const confirmDlg = ref<{ open: boolean; row: PerlProcess | null }>({ open: false, row: null })

/** 待结束的若本身是 fork 子进程，提示父进程仍在（可能把它重新拉起来） */
const killParent = computed(() => {
  const r = confirmDlg.value.row
  return r ? parentOf(r) : null
})

/* ---------- 父子关系 ----------
 * Perl 服务常用「父进程守着监听 socket、fork 子进程处理请求」的模型，
 * 两个 pid 都在列表里但看起来是两条互不相干的进程。这里按 ppid 配对标出来，
 * 和 TCP 面板的「×N」保持同一套语义：不是重复，是同一服务的父子进程。
 */
const byPid = computed(() => new Map(rows.value.map((r) => [r.pid, r])))

function parentOf(r: PerlProcess): PerlProcess | null {
  return r.ppid > 0 ? (byPid.value.get(r.ppid) ?? null) : null
}

function childCount(r: PerlProcess): number {
  return rows.value.filter((x) => x.ppid === r.pid).length
}

const childTotal = computed(() => rows.value.filter((r) => parentOf(r)).length)

/* 诊断：把服务器上 ps / ss 的原始输出带回来，排查“明明有进程却识别不到” */
const diag = ref({ open: false, loading: false, text: '', copied: false })

async function openDiag(): Promise<void> {
  diag.value = { open: true, loading: true, text: '', copied: false }
  const res = await window.api.perlDiag(sid, )
  if (!res.ok) {
    diag.value = { open: true, loading: false, text: `诊断失败：${res.error}`, copied: false }
    return
  }
  const d = res.data
  const parts: string[] = []
  parts.push('===== 服务器信息 =====')
  parts.push(d.system || '(空)')
  parts.push('')
  parts.push('===== 进程命令尝试 =====')
  for (const p of d.ps) {
    parts.push(`$ ${p.cmd}`)
    parts.push(`退出码=${p.code}  识别到 ${p.matched} 个 perl 进程`)
    if (p.err.trim()) parts.push(`[stderr] ${p.err.trim()}`)
    parts.push(p.out.trim() || '(无输出)')
    parts.push('')
  }
  parts.push('===== 端口命令尝试 =====')
  for (const p of d.ports) {
    parts.push(`$ ${p.cmd}`)
    parts.push(p.out.trim() || '(无输出)')
    parts.push('')
  }
  parts.push(`===== 最终识别结果：${d.rows.length} 个 =====`)
  for (const r of d.rows) {
    parts.push(
      `${r.pid}\t父=${r.ppid}\t${r.file}\t端口=${r.ports}\t常驻=${r.daemon}\t${r.uptime}\ttty=${r.tty}`
    )
  }
  diag.value = { open: true, loading: false, text: parts.join('\n'), copied: false }
}

async function copyDiag(): Promise<void> {
  try {
    await navigator.clipboard.writeText(diag.value.text)
    diag.value.copied = true
  } catch {
    diag.value.copied = false
  }
}

let timer: number | undefined

async function refresh(silent = false): Promise<void> {
  if (loading.value || killing.value) return
  if (!silent) loading.value = true
  const res = await window.api.perlList(sid, )
  loading.value = false
  if (res.ok) {
    rows.value = res.data
    errMsg.value = ''
    lastAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
  } else {
    errMsg.value = res.error
  }
}

const menuEl = ref<HTMLElement | null>(null)

function openMenu(ev: MouseEvent, row: PerlProcess): void {
  menu.value = { open: true, x: ev.clientX, y: ev.clientY, row }
  void nextTick(clampMenu)
}

/** 菜单贴近窗口底部时向上收，避免被裁掉 */
function clampMenu(): void {
  const el = menuEl.value
  if (!el || !menu.value.open) return
  const pad = 6
  const rect = el.getBoundingClientRect()
  menu.value.x = Math.min(menu.value.x, Math.max(pad, window.innerWidth - rect.width - pad))
  menu.value.y = Math.min(menu.value.y, Math.max(pad, window.innerHeight - rect.height - pad))
}

function askKill(): void {
  const row = menu.value.row
  menu.value.open = false
  if (!row) return
  confirmDlg.value = { open: true, row }
}

async function doKill(): Promise<void> {
  const row = confirmDlg.value.row
  confirmDlg.value.open = false
  if (!row) return
  killing.value = true
  okMsg.value = ''
  errMsg.value = ''
  try {
    const res = await window.api.perlKill(sid, row.pid)
    if (!res.ok) {
      errMsg.value = res.error
    } else if (!res.data.ok) {
      const tail = res.data.survivors.length
        ? `（仍在运行：${res.data.survivors.join('、')}）`
        : ''
      errMsg.value = `进程 ${row.pid} 未能结束${tail}，可能权限不足（需要 root 或同一用户）`
    } else if (res.data.children.length > 0) {
      okMsg.value =
        `已结束进程 ${row.pid}，并一并结束了它 fork 出的 ${res.data.children.length} 个子进程` +
        `（${res.data.children.join('、')}），共 ${res.data.killed.length} 个进程退出。监听端口已释放。` +
        '已记入「已关闭进程」，需要时可一键重新运行。'
    } else {
      okMsg.value =
        `已结束进程 ${row.pid}。已记入「已关闭进程」，需要时可一键重新运行。`
    }
  } finally {
    killing.value = false
    await refresh()
  }
}

function closeMenu(): void {
  menu.value.open = false
}

function startPolling(): void {
  if (timer !== undefined) return
  // 每 3 秒自动刷新；右键菜单或确认框打开时暂停，避免行被刷掉点不到
  timer = window.setInterval(() => {
    if (!menu.value.open && !confirmDlg.value.open) void refresh(true)
  }, 3000)
}

function stopPolling(): void {
  if (timer !== undefined) {
    window.clearInterval(timer)
    timer = undefined
  }
}

onMounted(() => {
  void refresh()
  if (active.value) startPolling()
  window.addEventListener('click', closeMenu)
})

watch(active, (on) => {
  if (on) {
    void refresh(true)
    startPolling()
  } else {
    stopPolling()
  }
})

onBeforeUnmount(() => {
  stopPolling()
  window.removeEventListener('click', closeMenu)
})
</script>

<template>
  <div class="perl-panel">
    <div class="perl-head">
      <span class="perl-count">
        共 {{ rows.length }} 个进程
        <template v-if="childTotal > 0">· {{ childTotal }} 个为 fork 子进程</template>
      </span>
      <span class="spacer" />
      <span v-if="lastAt" class="perl-time">{{ lastAt }} 更新</span>
      <button class="btn sm" @click="refresh()">刷新</button>
      <button class="btn sm" title="查看服务器上 ps / ss 的原始输出" @click="openDiag">诊断</button>
    </div>

    <div v-if="errMsg" class="error-line">{{ errMsg }}</div>
    <div v-if="okMsg" class="ok-line">{{ okMsg }}</div>

    <div class="perl-body">
      <table class="perl-table">
        <thead>
          <tr>
            <th class="col-tport" :style="colW.widthOf('port')">
              端口
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('port', $event)"
                @dblclick.stop.prevent="colW.resetWidth('port')"
              />
            </th>
            <th class="col-tproto" :style="colW.widthOf('proto')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('port', $event)"
                @dblclick.stop.prevent="colW.resetWidth('port')"
              />
              协议
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('proto', $event)"
                @dblclick.stop.prevent="colW.resetWidth('proto')"
              />
            </th>
            <th class="col-tproc" :style="colW.widthOf('proc')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('proto', $event)"
                @dblclick.stop.prevent="colW.resetWidth('proto')"
              />
              进程
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('proc', $event)"
                @dblclick.stop.prevent="colW.resetWidth('proc')"
              />
            </th>
            <th class="col-tfile" :style="colW.widthOf('file')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('proc', $event)"
                @dblclick.stop.prevent="colW.resetWidth('proc')"
              />
              运行文件
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('file', $event)"
                @dblclick.stop.prevent="colW.resetWidth('file')"
              />
            </th>
            <th class="col-tpid" :style="colW.widthOf('pid')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('file', $event)"
                @dblclick.stop.prevent="colW.resetWidth('file')"
              />
              PID
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('pid', $event)"
                @dblclick.stop.prevent="colW.resetWidth('pid')"
              />
            </th>
            <th class="col-tuser" :style="colW.widthOf('user')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('pid', $event)"
                @dblclick.stop.prevent="colW.resetWidth('pid')"
              />
              用户
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('user', $event)"
                @dblclick.stop.prevent="colW.resetWidth('user')"
              />
            </th>
            <th class="col-taddr" :style="colW.widthOf('addr')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('user', $event)"
                @dblclick.stop.prevent="colW.resetWidth('user')"
              />
              监听地址
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('addr', $event)"
                @dblclick.stop.prevent="colW.resetWidth('addr')"
              />
            </th>
            <th class="col-daemon" :style="colW.widthOf('daemon')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('addr', $event)"
                @dblclick.stop.prevent="colW.resetWidth('addr')"
              />
              常驻
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('daemon', $event)"
                @dblclick.stop.prevent="colW.resetWidth('daemon')"
              />
            </th>
            <th class="col-up" :style="colW.widthOf('up')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('daemon', $event)"
                @dblclick.stop.prevent="colW.resetWidth('daemon')"
              />
              已运行时长
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="r in rows"
            :key="r.pid"
            @contextmenu.prevent="openMenu($event, r)"
            @click.stop
          >
            <td class="col-tport">
              <b>{{ r.ports }}</b>
            </td>
            <td class="col-tproto">{{ r.proto }}</td>
            <td class="col-tproc">
              <div class="name-inner">
                <span class="perl-name" :title="r.cmd ? `${r.path}\n${r.cmd}` : r.path">
                  {{ r.proc }}
                </span>
                <span
                  v-if="parentOf(r)"
                  class="child-chip"
                  :title="`由父进程 ${r.ppid}（${parentOf(r)?.file}）fork 而来，两者共用同一监听 socket`"
                  >子</span
                >
                <span
                  v-else-if="childCount(r) > 0"
                  class="parent-chip"
                  :title="`有 ${childCount(r)} 个子进程：${rows
                    .filter((x) => x.ppid === r.pid)
                    .map((x) => x.pid)
                    .join('、')}`"
                  >父 ×{{ childCount(r) }}</span
                >
              </div>
            </td>
            <td class="col-tfile" :title="r.path || r.cmd">
              <span class="tfile">{{ shortPath(r.path || r.file) }}</span>
            </td>
            <td class="col-tpid">{{ r.pid }}</td>
            <td class="col-tuser">{{ r.user }}</td>
            <td class="col-taddr" :title="r.addr">{{ r.addr }}</td>
            <td class="col-daemon">
              <span :class="['daemon-badge', r.daemon ? 'on' : 'off']">
                {{ r.daemon ? '是' : '否' }}
              </span>
            </td>
            <td class="col-up">{{ r.uptime }}</td>
          </tr>
        </tbody>
      </table>

      <div v-if="rows.length === 0" class="state-line">
        <template v-if="loading">正在读取进程列表…</template>
        <template v-else>
          当前没有正在运行的 perl 程序。<br />
          在右侧文件列表里右键 <b>.pl</b> 文件 →「在后台运行」即可启动。<br />
          <span class="hint">
            nohup ./x.pl、perl x.pl、直接执行脚本三种启动方式都会被识别。
          </span>
        </template>
      </div>
    </div>

    <!-- 行右键菜单 -->
    <div
      v-if="menu.open"
      ref="menuEl"
      class="context-menu"
      :style="{ left: menu.x + 'px', top: menu.y + 'px' }"
      @click.stop
    >
      <button class="danger" @click="askKill">关闭运行</button>
    </div>

    <!-- 二次确认 -->
    <div v-if="confirmDlg.open && confirmDlg.row" class="mask" style="z-index: 300">
      <div class="modal" style="width: 400px">
        <div class="modal-head">
          <h2>确认关闭进程</h2>
        </div>
        <div style="padding: 18px 20px; line-height: 1.9">
          <p>
            即将结束进程 <b>#{{ confirmDlg.row.pid }}</b>
            （{{ confirmDlg.row.file }}）。
          </p>
          <p class="hint" style="margin-top: 8px">
            先发送 TERM 信号，若 1 秒内未退出会自动改用 KILL 强制结束；由它 fork
            出的子进程会一并结束。该操作不可撤销。
          </p>
          <p v-if="killParent" class="hint" style="margin-top: 8px; color: #a15c00">
            注意：#{{ confirmDlg.row.pid }} 是 #{{ killParent.pid }}（{{ killParent.file }}）fork
            出的子进程，只结束它的话父进程还在，可能重新把它拉起来——通常应该结束父进程。
          </p>
        </div>
        <div class="modal-foot">
          <div class="spacer" />
          <button class="btn" @click="confirmDlg.open = false">取消</button>
          <button class="btn danger-solid" @click="doKill">确认关闭</button>
        </div>
      </div>
    </div>

    <!-- 正在结束 -->
    <div v-if="killing" class="mask" style="z-index: 320">
      <div class="block-box">
        <div class="spinner" />
        <div class="block-text">正在结束进程…</div>
      </div>
    </div>

    <!-- 诊断 -->
    <div v-if="diag.open" class="mask" style="z-index: 340">
      <div class="modal" style="width: 820px; max-width: 92vw">
        <div class="modal-head">
          <h2>Perl 识别诊断</h2>
          <div class="spacer" />
          <button class="btn ghost sm" @click="diag.open = false">关闭</button>
        </div>
        <div class="diag-wrap">
          <div v-if="diag.loading" class="state-line">正在采集服务器输出…</div>
          <pre v-else class="diag-pre">{{ diag.text }}</pre>
        </div>
        <div class="modal-foot">
          <span class="hint">
            把这段内容整段发我，就能定位为什么有的进程没被识别。
          </span>
          <div class="spacer" />
          <button class="btn" :disabled="diag.loading" @click="copyDiag">
            {{ diag.copied ? '已复制' : '复制全部' }}
          </button>
          <button class="btn primary" @click="diag.open = false">知道了</button>
        </div>
      </div>
    </div>
  </div>
</template>
