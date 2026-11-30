<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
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
  { key: 'tport', width: 84, min: 56 },
  { key: 'tproto', width: 52, min: 44 },
  { key: 'tproc', width: 110, min: 60 },
  { key: 'tfile', flex: true, min: 80 },
  { key: 'tpid', width: 78, min: 42 },
  { key: 'tuser', width: 58, min: 52 },
  { key: 'taddr', width: 66, min: 60 }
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

onBeforeUnmount(stopPolling)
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
    <div v-else-if="restricted" class="ports-hint">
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
            </th>
          </tr>
        </thead>
        <tbody>
          <template v-for="g in groups" :key="`${g.port}-${g.proto}-${g.addr}`">
            <tr
              v-for="(r, i) in g.members"
              :key="`${r.port}-${r.proto}-${r.addr}-${r.pid}`"
              :class="{ 'share-row': i > 0, 'group-end': i === g.members.length - 1 }"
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
  </div>
</template>
