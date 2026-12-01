<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { humanSize, type TransferProgress } from '../types'

const transfers = ref<TransferProgress[]>([])
const speeds = ref<Record<string, number>>({})
const open = ref(true)
let off: (() => void) | null = null
const samples = new Map<string, { t: number; b: number }>()

/**
 * 任务 id 只在各自会话的队列里唯一（每个队列的 seq 都从 0 开始），
 * 多台服务器并存时 `1` 会同时出现在两台机器上——必须拼上 sid 才是全局唯一键，
 * 否则第二条进度会把第一条的行覆盖掉。
 */
function keyOf(t: TransferProgress): string {
  return `${t.sid ?? ''}:${t.id}`
}

function updateSpeed(p: TransferProgress): void {
  const k = keyOf(p)
  const now = Date.now()
  if (p.status === 'running') {
    const prev = samples.get(k)
    if (!prev) {
      samples.set(k, { t: now, b: p.transferred })
      return
    }
    const dt = (now - prev.t) / 1000
    if (dt < 0.2) return
    const delta = p.transferred - prev.b
    if (delta >= 0) {
      const inst = delta / dt
      const old = speeds.value[k]
      speeds.value[k] = old === undefined ? inst : old * 0.55 + inst * 0.45
    }
    samples.set(k, { t: now, b: p.transferred })
  } else if (p.status === 'done') {
    const sec = Math.max(0.001, (now - p.startedAt) / 1000)
    speeds.value[k] = p.total / sec
    samples.delete(k)
  } else {
    samples.delete(k)
  }
}

/**
 * 标签被关掉时，主进程那边这条会话的队列就没了：
 * 还在传输/排队的条目不会再有进度事件进来，必须在这里就地标成中断，
 * 否则面板会一直挂着「进行中 1」却永远不动。
 */
function onSessionClosed(e: Event): void {
  const sid = (e as CustomEvent<string>).detail
  transfers.value = transfers.value.map((t) =>
    t.sid === sid && (t.status === 'running' || t.status === 'queued')
      ? { ...t, status: 'error' as const, error: '连接已关闭，任务中断' }
      : t
  )
}

onMounted(() => {
  off = window.api.onTransfer((p) => {
    updateSpeed(p)
    const k = keyOf(p)
    const idx = transfers.value.findIndex((t) => keyOf(t) === k)
    if (idx >= 0) transfers.value[idx] = p
    else transfers.value.unshift(p)
  })
  window.addEventListener('rme:session-closed', onSessionClosed)
})

onBeforeUnmount(() => {
  off?.()
  window.removeEventListener('rme:session-closed', onSessionClosed)
})

const running = computed(() => transfers.value.filter((t) => t.status === 'running').length)
const queued = computed(() => transfers.value.filter((t) => t.status === 'queued').length)
const failed = computed(() => transfers.value.filter((t) => t.status === 'error').length)

function mbs(v?: number): string {
  if (!v || v <= 0) return '—'
  return (v / 1048576).toFixed(2) + ' MB/s'
}

function percent(t: TransferProgress): number {
  if (t.status === 'done') return 100
  if (t.status === 'queued') return 0
  if (!t.total) return t.status === 'error' ? 0 : 12
  return Math.min(99, Math.round((t.transferred / t.total) * 100))
}

/** 正在发取消请求的任务（防止连点，也用来让按钮立刻变灰） */
const cancelling = ref<Record<string, boolean>>({})

/**
 * 取消一条传输。
 *
 * 排队中的由主进程直接从队列摘掉，进行中的会 destroy 读写流 ——
 * 两种都会在几百毫秒内推一条 status='cancelled' 的进度过来。
 * 这里不乐观改本地状态，但按钮先置灰，避免用户以为没点上而反复点。
 */
async function cancelTransfer(t: TransferProgress): Promise<void> {
  const k = keyOf(t)
  if (cancelling.value[k]) return
  cancelling.value[k] = true
  try {
    const res = await window.api.cancelTransfer(t.sid ?? '', t.id)
    if (!res.ok || !res.data.cancelled) {
      // 已经传完了 / 主进程那边没有任何对应任务：不报错，只把这个按钮复位
      cancelling.value[k] = false
    }
  } catch {
    cancelling.value[k] = false
  }
}

/** 结束了的行：从列表里摘掉（不动磁盘上的文件） */
function dropRow(t: TransferProgress): void {
  const k = keyOf(t)
  transfers.value = transfers.value.filter((x) => keyOf(x) !== k)
  delete cancelling.value[k]
}

/** 这条还在跑（或排队），可以取消 */
function canCancel(t: TransferProgress): boolean {
  return t.status === 'running' || t.status === 'queued'
}

function clearDone(): void {
  // 只清掉结束的任务，进行中和排队中的要留住
  transfers.value = transfers.value.filter((t) => t.status === 'running' || t.status === 'queued')
}

/** 下载完成后点名字，直接在本机文件管理器里定位 */
function reveal(t: TransferProgress): void {
  if (t.status !== 'done' || !t.localPath) return
  void window.api.revealPath(t.localPath)
}

function nameTitle(t: TransferProgress): string {
  if (t.status === 'queued') return `${t.name}\n排队中，等待空位`
  if (t.status === 'running' && t.current) return `${t.name}\n正在下载：${t.current}`
  if (t.localPath) return `${t.name}\n${t.localPath}\n（点击打开所在位置）`
  return t.name
}
</script>

<template>
  <div class="transfer-panel">
    <div class="transfer-head" @click="open = !open">
      <span>{{ open ? '▾' : '▸' }}</span>
      <b>传输任务</b>
      <span v-if="running">· 进行中 {{ running }}</span>
      <span v-if="queued" style="color: #b45309">· 排队 {{ queued }}</span>
      <span v-if="failed" style="color: #dc2626">· 失败 {{ failed }}</span>
      <span v-if="transfers.length === 0" style="color: #9aa3ad">· 暂无任务</span>
      <div class="spacer" />
      <button v-if="transfers.length" class="btn ghost sm" @click.stop="clearDone">
        清除已完成
      </button>
    </div>

    <div v-if="open && transfers.length" class="transfer-list">
      <div v-for="t in transfers" :key="keyOf(t)" class="transfer-item">
        <span style="width: 34px; flex: none; color: #6b7280">
          {{ t.direction === 'up' ? '↑' : '↓' }}
        </span>
        <span v-if="t.label" class="transfer-src" :title="`来自 ${t.label}`">{{ t.label }}</span>
        <span
          class="transfer-name"
          :class="{ link: t.status === 'done' && t.localPath }"
          :title="nameTitle(t)"
          @click="reveal(t)"
        >
          {{ t.name }}
        </span>
        <span v-if="t.filesTotal" class="transfer-files">
          {{ t.filesDone }}/{{ t.filesTotal }} 个
        </span>
        <span v-if="t.status === 'error'" class="transfer-err">{{ t.error }}</span>
        <span style="color: #9aa3ad; width: 96px; text-align: right; flex: none">
          <template v-if="t.status === 'queued'">等待中</template>
          <template v-else>
            {{ humanSize(t.transferred) }}<template v-if="t.total"> / {{ humanSize(t.total) }}</template>
          </template>
        </span>
        <span class="transfer-speed">
          {{ t.status === 'error' || t.status === 'queued' || t.status === 'cancelled' ? '—' : mbs(speeds[keyOf(t)]) }}
        </span>
        <div class="transfer-bar">
          <i
            :class="
              t.status === 'done' ? 'done' : t.status === 'error' ? 'error' : t.status === 'cancelled' ? 'cancelled' : ''
            "
            :style="{ width: percent(t) + '%' }"
          />
        </div>
        <span class="transfer-pct">
          <template v-if="t.status === 'done'">完成</template>
          <template v-else-if="t.status === 'error'">失败</template>
          <template v-else-if="t.status === 'cancelled'">已取消</template>
          <template v-else-if="t.status === 'queued'">排队</template>
          <template v-else>{{ percent(t) }}%</template>
        </span>

        <!-- 每条记录都有按钮：还在跑的给「取消」，结束了的给「移除」 -->
        <button
          v-if="canCancel(t)"
          class="btn ghost sm transfer-act"
          :disabled="!!cancelling[keyOf(t)]"
          :title="
            t.status === 'queued'
              ? '把这条从下载队列里去掉，它还没开始'
              : '停止这次传输（已传的部分会被丢弃）'
          "
          @click="cancelTransfer(t)"
        >
          {{ cancelling[keyOf(t)] ? '取消中…' : '取消' }}
        </button>
        <button
          v-else
          class="btn ghost sm transfer-act"
          title="从列表里移除这条记录（不影响已下载的文件）"
          @click="dropRow(t)"
        >
          移除
        </button>
      </div>
    </div>
  </div>
</template>
