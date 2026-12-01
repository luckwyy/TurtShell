<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useColResize } from '../composables/use-col-resize'
import { ActiveKey, SidKey } from '../session'

const sid = inject(SidKey, '')
/** 非活动标签暂停轮询 */
const active = inject(ActiveKey, ref(true))

/**
 * 表头列宽可拖动；运行文件列是弹性列，吃掉剩余空间。
 * 这是七列表格，信息密度比其它面板高，470px 会把「用户」「协议」挤成省略号，
 * 所以传输层标签的侧栏宽度单独放宽到 minmax(520px, 44%)（见 styles.css 的 .side-xwide）。
 * 默认值按 520px 留余量：固定列合计 448px，弹性列最少 80px，加起来仍小于面板宽度。
 * 进程列给到 110px 是为了完整显示 expend4_client.pl 这类带下划线的脚本名。
 * `min` 取「表头完整显示」的宽度（端口/协议/PID 等各留 6~8px 余量）；
 * 进程名与路径超宽时用省略号截断是既有设计，表头不允许被拖到看不见。
 */
const colW = useColResize([
  { key: 'tport', width: 70, min: 44 },
  { key: 'tproto', width: 48, min: 44 },
  { key: 'tproc', width: 92, min: 48 },
  { key: 'tfile', flex: true, min: 80 },
  { key: 'tpid', width: 64, min: 40 },
  { key: 'tuser', width: 54, min: 46 },
  { key: 'taddr', width: 66, min: 60 },
  { key: 'tdaemon', width: 46, min: 44 },
  { key: 'tup', width: 74, min: 66 }
])

interface PortRow {
  port: number
  addr: string
  /** TCP / TCP6 / UDP / UDP6 */
  proto: string
  pid: number
  ppid: number
  proc: string
  file: string
  user: string
  uptime: string
  /** 无控制终端 = 后台常驻 */
  daemon: boolean
  cmd: string
}

interface PortGroup {
  port: number
  addr: string
  proto: string
  members: PortRow[]
}

const rows = ref<PortRow[]>([])
const errMsg = ref('')
const loading = ref(false)
const lastAt = ref('')
const source = ref('')
const restricted = ref(false)

let timer: number | undefined
let ticking = false

/**
 * 同一个 socket 可能被多个进程共同持有：父进程 bind 后 fork，
 * 子进程继承该 fd，ss 的 users:() 会把所有持有者都列出来。
 * 这类记录按 (端口, 协议, 监听地址) 归成一组，端口与协议列只显示一次。
 *
 * 协议必须进 key：同一台机器上 53/tcp 与 53/udp 是两个完全独立的 socket，
 * 只按端口和地址分组会把 DNS 的 TCP 与 UDP 混成一组，误标成「多个进程共享」。
 */
const groups = computed<PortGroup[]>(() => {
  const map = new Map<string, PortGroup>()
  for (const r of rows.value) {
    const key = `${r.port}|${r.proto}|${r.addr}`
    const g = map.get(key)
    if (g) g.members.push(r)
    else map.set(key, { port: r.port, addr: r.addr, proto: r.proto, members: [r] })
  }
  return [...map.values()]
})

const tcpCount = computed(() => groups.value.filter((g) => g.proto.startsWith('TCP')).length)
const udpCount = computed(() => groups.value.filter((g) => g.proto.startsWith('UDP')).length)

/** 该行是否为同组内某个成员的子进程（继承父进程的 socket） */
function isChild(g: PortGroup, r: PortRow): boolean {
  return r.ppid > 0 && g.members.some((m) => m.pid === r.ppid)
}

const sharedGroups = computed(() => groups.value.filter((g) => g.members.length > 1).length)

/** 长路径中间省略：保留目录开头与文件名，结尾的文件名不会被切掉 */
function shortPath(p: string, max = 32): string {
  if (!p || p.length <= max) return p
  const i = p.lastIndexOf('/')
  if (i <= 0) return p
  const name = p.slice(i + 1)
  const dir = p.slice(0, i)
  const keep = Math.max(4, max - name.length - 2)
  if (dir.length <= keep) return p
  return `${dir.slice(0, keep)}…/${name}`
}

async function refresh(silent = false): Promise<void> {
  // 上一次还没回来就跳过这一轮，避免网络慢时请求堆积
  if (ticking) return
  ticking = true
  if (!silent) loading.value = true
  try {
    const res = await window.api.netList(sid)
    if (res.ok) {
      rows.value = res.data.rows
      source.value = res.data.source
      restricted.value = res.data.restricted
      errMsg.value = ''
      lastAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
    } else {
      errMsg.value = res.error
    }
  } finally {
    loading.value = false
    ticking = false
  }
}

function startPolling(): void {
  if (timer !== undefined) return
  timer = window.setInterval(() => void refresh(true), 4000)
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
})

watch(active, (on) => {
  if (on) {
    void refresh(true)
    startPolling()
  } else {
    stopPolling()
  }
})

/* ---------- 关闭进程 ---------- */

/**
 * 右键菜单（需求：传输层也能关进程）。
 *
 * sshd 不提供这个入口：它就是当前这条 SSH 连接本身，关掉当场掉线，
 * 而且服务器上往往没有第二个入口能连回去。主进程那边还会再拦一次 ——
 * 界面隐藏只是第一道，真正兜底的是主进程的 isProtectedProc。
 */
// 与主进程 procs.ts 的 PROTECTED_NAME 保持一致（词边界，覆盖 sshd: user@pts/0 这类 argv[0]）
const PROTECTED = /^(?:sshd\b|systemd-ssh\b|dropbear\b)/i

const menu = ref<{ open: boolean; x: number; y: number; row: PortRow | null }>({
  open: false,
  x: 0,
  y: 0,
  row: null
})
const menuEl = ref<HTMLElement | null>(null)
const confirmDlg = ref<{ open: boolean; row: PortRow | null }>({ open: false, row: null })
const killing = ref(false)
const okMsg = ref('')

function isProtected(r: PortRow | null): boolean {
  if (!r) return false
  if (r.pid <= 1) return true
  return PROTECTED.test(r.proc.trim())
}

/** 没有 pid（非 root 读不到归属）或受保护的进程，不给关闭入口 */
function canKill(r: PortRow | null): boolean {
  return !!r && r.pid > 0 && !isProtected(r)
}

function openMenu(ev: MouseEvent, r: PortRow): void {
  if (!canKill(r)) {
    // 受保护的进程也弹一下，但只说明原因，不给「关闭」按钮 —— 静默无反应更让人困惑
    menu.value = { open: true, x: ev.clientX, y: ev.clientY, row: r }
    void nextTick(clampMenu)
    return
  }
  menu.value = { open: true, x: ev.clientX, y: ev.clientY, row: r }
  void nextTick(clampMenu)
}

function clampMenu(): void {
  const el = menuEl.value
  if (!el || !menu.value.open) return
  const pad = 6
  const rect = el.getBoundingClientRect()
  menu.value.x = Math.min(menu.value.x, Math.max(pad, window.innerWidth - rect.width - pad))
  menu.value.y = Math.min(menu.value.y, Math.max(pad, window.innerHeight - rect.height - pad))
}

function closeMenu(): void {
  menu.value.open = false
}

function askKill(): void {
  const row = menu.value.row
  menu.value.open = false
  if (!row || !canKill(row)) return
  confirmDlg.value = { open: true, row }
}

async function doKill(): Promise<void> {
  const row = confirmDlg.value.row
  confirmDlg.value.open = false
  if (!row) return
  killing.value = true
  okMsg.value = ''
  errMsg.value = ''
  stopPolling()
  try {
    const res = await window.api.netKill(sid, row.pid)
    if (!res.ok) {
      errMsg.value = res.error
    } else if (!res.data.ok) {
      const tail = res.data.survivors.length
        ? `（仍在运行：${res.data.survivors.join('、')}）`
        : ''
      errMsg.value = `进程 ${row.pid} 未能结束${tail}，可能权限不足（需要 root 或同一用户）`
    } else {
      const kids = res.data.children.length
      okMsg.value =
        `已结束进程 ${row.pid}（${row.proc}，端口 ${row.port}/${row.proto}）` +
        (kids > 0 ? `，并一并结束了 ${kids} 个子进程` : '') +
        '。它已记入「已关闭运行的进程」，需要时可以一键重新运行。'
    }
  } finally {
    killing.value = false
    await refresh()
    if (active.value) startPolling()
  }
}

onMounted(() => window.addEventListener('click', closeMenu))

onBeforeUnmount(() => {
  stopPolling()
  window.removeEventListener('click', closeMenu)
})
</script>

<template>
  <div class="perl-panel">
    <div class="perl-head">
      <span class="perl-count">
        共 {{ groups.length }} 个端口 · TCP {{ tcpCount }} / UDP {{ udpCount }}
        <template v-if="rows.length > groups.length">· {{ rows.length }} 个进程</template>
      </span>
      <span class="spacer" />
      <span v-if="lastAt" class="perl-time">{{ lastAt }} 更新</span>
      <button class="btn sm" @click="refresh()">刷新</button>
    </div>

    <div v-if="errMsg" class="error-line">{{ errMsg }}</div>
    <div v-if="okMsg" class="ok-line">{{ okMsg }}</div>
    <div v-if="!errMsg && !okMsg && restricted" class="ports-hint">
      部分端口读不到进程归属（需要 root 权限才能看到其他用户的 socket）
    </div>

    <div class="perl-body">
      <table class="perl-table">
        <thead>
          <tr>
            <th class="col-tport" :style="colW.widthOf('tport')">
              端口
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('tport', $event)"
                @dblclick.stop.prevent="colW.resetWidth('tport')"
              />
            </th>
            <th class="col-tproto" :style="colW.widthOf('tproto')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('tport', $event)"
                @dblclick.stop.prevent="colW.resetWidth('tport')"
              />
              协议
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('tproto', $event)"
                @dblclick.stop.prevent="colW.resetWidth('tproto')"
              />
            </th>
            <th class="col-tproc" :style="colW.widthOf('tproc')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('tproto', $event)"
                @dblclick.stop.prevent="colW.resetWidth('tproto')"
              />
              进程
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('tproc', $event)"
                @dblclick.stop.prevent="colW.resetWidth('tproc')"
              />
            </th>
            <th class="col-tfile" :style="colW.widthOf('tfile')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('tproc', $event)"
                @dblclick.stop.prevent="colW.resetWidth('tproc')"
              />
              运行文件
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('tfile', $event)"
                @dblclick.stop.prevent="colW.resetWidth('tfile')"
              />
            </th>
            <th class="col-tpid" :style="colW.widthOf('tpid')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('tfile', $event)"
                @dblclick.stop.prevent="colW.resetWidth('tfile')"
              />
              PID
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('tpid', $event)"
                @dblclick.stop.prevent="colW.resetWidth('tpid')"
              />
            </th>
            <th class="col-tuser" :style="colW.widthOf('tuser')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('tpid', $event)"
                @dblclick.stop.prevent="colW.resetWidth('tpid')"
              />
              用户
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('tuser', $event)"
                @dblclick.stop.prevent="colW.resetWidth('tuser')"
              />
            </th>
            <th class="col-taddr" :style="colW.widthOf('taddr')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('tuser', $event)"
                @dblclick.stop.prevent="colW.resetWidth('tuser')"
              />
              监听地址
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('taddr', $event)"
                @dblclick.stop.prevent="colW.resetWidth('taddr')"
              />
            </th>
            <th class="col-daemon" :style="colW.widthOf('tdaemon')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('taddr', $event)"
                @dblclick.stop.prevent="colW.resetWidth('taddr')"
              />
              常驻
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('tdaemon', $event)"
                @dblclick.stop.prevent="colW.resetWidth('tdaemon')"
              />
            </th>
            <th class="col-up" :style="colW.widthOf('tup')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('tdaemon', $event)"
                @dblclick.stop.prevent="colW.resetWidth('tdaemon')"
              />
              已运行时长
            </th>
          </tr>
        </thead>
        <tbody>
          <template v-for="g in groups" :key="`${g.port}-${g.proto}-${g.addr}`">
            <tr
              v-for="(r, i) in g.members"
              :key="`${r.port}-${r.proto}-${r.addr}-${r.pid}`"
              :class="{ 'share-row': i > 0, 'group-end': i === g.members.length - 1 }"
              :title="
                isProtected(r)
                  ? `${r.proc} 是远程连接服务，关闭会断开当前连接，不提供关闭入口`
                  : canKill(r)
                    ? '右键可关闭这个进程'
                    : '读不到进程归属（需要 root 权限），无法关闭'
              "
              @contextmenu.prevent="openMenu($event, r)"
              @click.stop
            >
              <td v-if="i === 0" class="col-tport" :rowspan="g.members.length">
                <b>{{ g.port }}</b>
                <span
                  v-if="g.members.length > 1"
                  class="share-chip"
                  :title="`该端口只有 1 个 socket，由 ${g.members.length} 个进程共同持有（父进程 fork 后子进程继承同一个 fd，不是重复监听）`"
                  >×{{ g.members.length }}</span
                >
              </td>
              <td
                v-if="i === 0"
                class="col-tproto"
                :rowspan="g.members.length"
                :title="g.proto.endsWith('6') ? 'IPv6 socket（ss 里的 tcp6 / udp6）' : ''"
              >
                {{ g.proto }}
              </td>
              <td :title="r.cmd">
                <span v-if="i > 0" class="share-branch">└</span>
                <span v-if="isProtected(r)" class="lock-chip" title="远程连接服务，不可关闭">🔒</span>
                {{ r.proc }}
              </td>
              <td class="col-tfile" :title="r.file || r.cmd || '读不到文件路径（可能权限不足）'">
                <span :class="['tfile', { 'tfile-unknown': !r.file }]">
                  {{ r.file ? shortPath(r.file) : '—' }}
                </span>
              </td>
              <td class="col-tpid">
                {{ r.pid || '—' }}
                <span
                  v-if="isChild(g, r)"
                  class="child-chip"
                  :title="`${r.pid} 是父进程 ${r.ppid} 的子进程，共用父进程的 socket`"
                  >子</span
                >
              </td>
              <td class="col-tuser">{{ r.user }}</td>
              <td class="col-taddr" :title="r.addr">{{ r.addr }}</td>
              <td class="col-daemon">
                <span :class="['daemon-badge', r.daemon ? 'on' : 'off']">
                  {{ r.daemon ? '是' : '否' }}
                </span>
              </td>
              <td class="col-up">{{ r.uptime }}</td>
            </tr>
          </template>
        </tbody>
      </table>

      <div v-if="rows.length === 0" class="state-line">
        <template v-if="loading">正在读取端口占用…</template>
        <template v-else>没有读到 TCP / UDP 端口。</template>
      </div>
    </div>

    <div v-if="sharedGroups > 0" class="ports-legend">
      标 <span class="share-chip">×N</span> 的端口是一个 socket 被 N 个进程共同持有（通常是父进程 fork
      出子进程后继承 fd），不是重复监听。
    </div>
    <div v-if="source" class="ports-foot">采集命令：{{ source }}</div>

    <!-- 行右键菜单 -->
    <div
      v-if="menu.open"
      ref="menuEl"
      class="context-menu"
      :style="{ left: menu.x + 'px', top: menu.y + 'px' }"
      @click.stop
    >
      <template v-if="canKill(menu.row)">
        <button class="danger" @click="askKill">关闭运行</button>
      </template>
      <template v-else>
        <button disabled>
          {{ isProtected(menu.row) ? '远程连接服务，不可关闭' : '读不到进程归属，无法关闭' }}
        </button>
      </template>
    </div>

    <!-- 二次确认 -->
    <div v-if="confirmDlg.open && confirmDlg.row" class="mask" style="z-index: 300">
      <div class="modal" style="width: 420px">
        <div class="modal-head">
          <h2>确认关闭进程</h2>
        </div>
        <div style="padding: 18px 20px; line-height: 1.9">
          <p>
            即将结束进程 <b>#{{ confirmDlg.row.pid }}</b>（{{ confirmDlg.row.proc }}），
            它正在监听 <b>{{ confirmDlg.row.addr }}:{{ confirmDlg.row.port }}/{{ confirmDlg.row.proto }}</b>。
          </p>
          <p class="hint" style="margin-top: 8px">
            先发 TERM，1 秒内没退出会改用 KILL；由它 fork
            出的子进程一并结束，端口随之释放。关闭前会记下它的启动命令，
            之后可以在「已关闭运行的进程」里一键重新运行。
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
  </div>
</template>
