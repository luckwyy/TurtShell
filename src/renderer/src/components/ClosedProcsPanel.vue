<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useColResize } from '../composables/use-col-resize'
import { ActiveKey, SidKey } from '../session'
import type { ClosedProc } from '../types'

/**
 * 已关闭运行的进程。
 *
 * 关掉的进程不是消失了事：用户经常「关错了」「改完脚本想再起一次」。
 * 这里把它们列出来，并且每条都带着**关闭前抓下来的启动命令**，
 * 点一下就能原样重新运行 —— 这也是这个面板唯一存在的理由：
 * 没有那条命令，「一键重新运行」就无从谈起（进程死了，/proc 里什么都不剩）。
 */
const sid = inject(SidKey, '')
const active = inject(ActiveKey, ref(true))

const colW = useColResize([
  { key: 'cport', width: 66, min: 48 },
  { key: 'cproto', width: 48, min: 44 },
  { key: 'caddr', width: 80, min: 64 },
  { key: 'cfile', flex: true, min: 96 },
  { key: 'cact', width: 132, min: 120 }
])

const rows = ref<ClosedProc[]>([])
const errMsg = ref('')
const okMsg = ref('')
const loading = ref(false)
const lastAt = ref('')
/** 正在重跑的那条（按 id），用于按钮转圈与防重复点击 */
const running = ref('')

let timer: number | undefined

function shortPath(p: string, max = 28): string {
  if (!p || p.length <= max) return p
  const i = p.lastIndexOf('/')
  if (i <= 0) return p
  const name = p.slice(i + 1)
  const dir = p.slice(0, i)
  const keep = Math.max(4, max - name.length - 2)
  if (dir.length <= keep) return p
  return `${dir.slice(0, keep)}…/${name}`
}

function portsOf(r: ClosedProc): string {
  return r.sockets.length > 0 ? r.sockets.map((s) => String(s.port)).join(', ') : '—'
}

function protoOf(r: ClosedProc): string {
  return r.sockets.length > 0 ? r.sockets.map((s) => s.proto).join(', ') : '—'
}

function addrOf(r: ClosedProc): string {
  return r.sockets.length > 0 ? r.sockets.map((s) => s.addr).join(', ') : '—'
}

function timeOf(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', { hour12: false })
}

/**
 * 刷新列表。
 *
 * 主进程会顺手做一件重要的事：按**实时端口快照**判断每条记录还成不成立。
 * 如果用户没用「一键运行」而是自己在终端里把服务起了回来（原端口又被同一个文件监听），
 * 这条记录的目标已经达成，主进程会把它删掉并告诉我们（recovered）——
 * 不这么做的话，界面上会一直留着一条「可以运行」的记录，看着像服务还停着。
 *
 * 注意这里**不能**用「文件还有进程在跑」来判断：同一个脚本本来就允许起多个实例。
 * 端口才是排他的那个信号。
 */
async function refresh(silent = false): Promise<void> {
  if (!silent) loading.value = true
  const res = await window.api.closedList(sid)
  loading.value = false
  if (!res.ok) {
    errMsg.value = res.error
    return
  }
  rows.value = res.data.records
  errMsg.value = ''
  lastAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })

  const recovered = res.data.recovered
  if (recovered.length > 0) {
    const names = recovered.slice(0, 3).map((r) => shortPath(r.file)).join('、')
    const more = recovered.length > 3 ? ` 等 ${recovered.length} 条` : ''
    okMsg.value = `检测到 ${names}${more} 已在运行（原端口已被同一程序重新监听），已自动移除这些记录。`
  }
}

/**
 * 一键重新运行。
 *
 * 成功后这一行自动消失：记录的作用是「把被关掉的东西找回来」，
 * 已经跑起来了就不该继续占着列表。
 */
/** 冲突说明：谁占着原端口 */
function conflictText(r: ClosedProc): string {
  const list = r.occupiedBy ?? []
  if (list.length === 0) return '原端口已被占用，无法一键运行'
  const ports = [...new Set(list.map((o) => `${o.port}/${o.proto}`))].join('、')
  const who = [...new Set(list.map((o) => `${o.proc}（PID ${o.pid}）`))].join('、')
  return `端口 ${ports} 已被 ${who} 占用，现在启动会因端口冲突失败`
}

async function run(r: ClosedProc): Promise<void> {
  if (running.value) return
  // 按钮已置灰，这里再挡一次：轮询与点击之间有间隙，快照可能刚变
  if (r.state === 'conflict') {
    errMsg.value = conflictText(r)
    return
  }
  running.value = r.id
  errMsg.value = ''
  okMsg.value = ''
  try {
    const res = await window.api.closedRun(sid, r.id)
    if (!res.ok) {
      errMsg.value = res.error
      return
    }
    if (!res.data.alive) {
      errMsg.value = `进程 ${res.data.pid} 启动后立刻退出了，记录已保留，可以改完脚本再试。`
      return
    }
    rows.value = rows.value.filter((x) => x.id !== r.id)
    okMsg.value = `已重新运行「${shortPath(r.file)}」，新进程号 ${res.data.pid}。`
  } finally {
    running.value = ''
  }
}

async function remove(r: ClosedProc): Promise<void> {
  const res = await window.api.closedRemove(sid, r.id)
  if (!res.ok) {
    errMsg.value = res.error
    return
  }
  rows.value = rows.value.filter((x) => x.id !== r.id)
}

async function clearAll(): Promise<void> {
  const res = await window.api.closedClear(sid)
  if (!res.ok) {
    errMsg.value = res.error
    return
  }
  rows.value = []
  okMsg.value = `已清空 ${res.data.removed} 条记录。`
}

function startPolling(): void {
  if (timer !== undefined) return
  timer = window.setInterval(() => void refresh(true), 5000)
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

const count = computed(() => rows.value.length)
</script>

<template>
  <div class="perl-panel">
    <div class="perl-head">
      <span class="perl-count">共 {{ count }} 条已关闭记录</span>
      <span class="spacer" />
      <span v-if="lastAt" class="perl-time">{{ lastAt }} 更新</span>
      <button class="btn sm" @click="refresh()">刷新</button>
      <button class="btn sm" :disabled="count === 0" title="清空全部记录" @click="clearAll">
        清空
      </button>
    </div>

    <div v-if="errMsg" class="error-line">{{ errMsg }}</div>
    <div v-if="okMsg" class="ok-line">{{ okMsg }}</div>

    <div class="perl-body">
      <table class="perl-table">
        <thead>
          <tr>
            <th class="col-tport" :style="colW.widthOf('cport')">
              原端口
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('cport', $event)"
                @dblclick.stop.prevent="colW.resetWidth('cport')"
              />
            </th>
            <th class="col-tproto" :style="colW.widthOf('cproto')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('cport', $event)"
                @dblclick.stop.prevent="colW.resetWidth('cport')"
              />
              原协议
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('cproto', $event)"
                @dblclick.stop.prevent="colW.resetWidth('cproto')"
              />
            </th>
            <th class="col-taddr" :style="colW.widthOf('caddr')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('cproto', $event)"
                @dblclick.stop.prevent="colW.resetWidth('cproto')"
              />
              原监听地址
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('caddr', $event)"
                @dblclick.stop.prevent="colW.resetWidth('caddr')"
              />
            </th>
            <th class="col-tfile" :style="colW.widthOf('cfile')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('caddr', $event)"
                @dblclick.stop.prevent="colW.resetWidth('caddr')"
              />
              文件
              <span
                class="col-resizer at-r"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('cfile', $event)"
                @dblclick.stop.prevent="colW.resetWidth('cfile')"
              />
            </th>
            <th class="col-tact" :style="colW.widthOf('cact')">
              <span
                class="col-resizer at-l"
                title="拖动调整列宽，双击恢复默认"
                @pointerdown.stop.prevent="colW.startResize('cfile', $event)"
                @dblclick.stop.prevent="colW.resetWidth('cfile')"
              />
              操作
            </th>
          </tr>
        </thead>
        <tbody>
          <template v-for="r in rows" :key="r.id">
            <tr class="closed-row">
              <td class="col-tport">
                <b>{{ portsOf(r) }}</b>
                <span v-if="r.state === 'conflict'" class="warn-chip" :title="conflictText(r)">⚠</span>
              </td>
              <td class="col-tproto">{{ protoOf(r) }}</td>
              <td class="col-taddr" :title="addrOf(r)">{{ addrOf(r) }}</td>
              <td class="col-tfile" :title="r.file">
                <span class="tfile">{{ shortPath(r.file) }}</span>
              </td>
              <td class="col-tact">
                <button
                  class="btn sm primary"
                  :disabled="!r.relaunchable || !!running || r.state === 'conflict'"
                  :title="
                    r.state === 'conflict'
                      ? conflictText(r)
                      : r.relaunchable
                        ? `按关闭前的命令重新运行（工作目录 ${r.cwd}）`
                        : '关闭时没能读到它的命令行，无法一键重跑'
                  "
                  @click="run(r)"
                >
                  {{ running === r.id ? '启动中…' : '▶ 一键运行' }}
                </button>
                <button class="btn sm ghost" title="删除这条记录（不启动任何东西）" @click="remove(r)">
                  ✕
                </button>
              </td>
            </tr>
            <tr class="closed-cmd-row">
              <td :colspan="5">
                <div class="closed-cmd" :title="r.runCommand">
                  <span class="closed-cmd-time">{{ timeOf(r.at) }}</span>
                  <code>{{ r.runCommand || '（没有可执行命令）' }}</code>
                </div>
                <div v-if="r.state === 'conflict'" class="closed-warn">⚠ {{ conflictText(r) }}</div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>

      <div v-if="rows.length === 0" class="state-line">
        <template v-if="loading">正在读取记录…</template>
        <template v-else>
          还没有关闭过进程。<br />
          在「Perl 后台」或「传输层」里右键 <b>关闭运行</b> 之后，那条进程会出现在这里，
          带着它关闭前的启动命令，随时可以一键重新运行。
        </template>
      </div>
    </div>
  </div>
</template>
