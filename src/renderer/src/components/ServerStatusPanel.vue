<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ActiveKey, SidKey } from '../session'
import type { SysStatus } from '../types'

/**
 * 服务器状态：内存 / CPU / 存储。
 *
 * 采样在主进程一次 SSH exec 里做完（读 /proc/meminfo、df、/proc/stat 两次），
 * 这里只负责展示与定时触发。刷新间隔存在 localStorage，跨会话、跨重启都记得住。
 *
 * 轮询的三个刹车：① 切到别的侧栏标签时组件被 v-if 卸载，定时器自然停；
 * ② 当前标签不是活动标签（多会话）时暂停；③ 上一次还没返回就不重复发。
 */
const sid = inject(SidKey, '')
const active = inject(ActiveKey, ref(true))

const STORE_KEY = 'rme.statusInterval'
const CHOICES = [10, 30, 60, 300] as const
type Choice = (typeof CHOICES)[number]

function loadInterval(): Choice {
  const raw = Number(localStorage.getItem(STORE_KEY))
  return (CHOICES as readonly number[]).includes(raw) ? (raw as Choice) : 60
}

const intervalSec = ref<Choice>(loadInterval())
const data = ref<SysStatus | null>(null)
const err = ref('')
const busy = ref(false)
const updatedAt = ref(0)

let timer: number | undefined

async function refresh(quiet = false): Promise<void> {
  if (busy.value) return
  busy.value = true
  if (!quiet) err.value = ''
  const res = await window.api.sysStatus(sid)
  busy.value = false
  if (res.ok) {
    data.value = res.data
    updatedAt.value = Date.now()
    err.value = ''
  } else if (!quiet) {
    // 后台轮询失败不弹错，免得每隔 10 秒打断一次；手动刷新和首次加载才提示
    err.value = res.error
  }
}

function stopPolling(): void {
  if (timer !== undefined) {
    window.clearInterval(timer)
    timer = undefined
  }
}

function startPolling(): void {
  stopPolling()
  timer = window.setInterval(() => void refresh(true), intervalSec.value * 1000)
}

watch(intervalSec, (v) => {
  localStorage.setItem(STORE_KEY, String(v))
  if (active.value) startPolling()
})

watch(active, (v) => {
  if (v) {
    void refresh(true)
    startPolling()
  } else {
    stopPolling()
  }
})

onMounted(() => {
  void refresh()
  startPolling()
})

onBeforeUnmount(stopPolling)

/* ---------- 展示 ---------- */

const memPct = computed(() => {
  const d = data.value
  if (!d || d.memTotalMB <= 0) return 0
  return (d.memUsedMB / d.memTotalMB) * 100
})

const diskPct = computed(() => {
  const d = data.value
  if (!d || d.diskTotalMB <= 0) return 0
  return (d.diskUsedMB / d.diskTotalMB) * 100
})

const cpuText = computed(() => {
  const p = data.value?.cpuPercent ?? -1
  return p < 0 ? '—' : `${p.toFixed(1)}%`
})

const timeText = computed(() => {
  if (!updatedAt.value) return ''
  const d = new Date(updatedAt.value)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
})

/** 千分位 + 取整：容量单位固定 MB，不换算成 GB，与用户要求一致 */
function mb(v: number): string {
  return Math.round(v).toLocaleString('en-US')
}

function pctText(v: number): string {
  return `${Math.round(v)}%`
}

function barColor(v: number): string {
  if (v >= 85) return '#dc2626'
  if (v >= 70) return '#f59e0b'
  return '#2563eb'
}
</script>

<template>
  <div class="status-panel">
    <div class="status-head">
      <span class="status-every">
        每
        <select v-model.number="intervalSec" class="status-select">
          <option :value="10">10 秒</option>
          <option :value="30">30 秒</option>
          <option :value="60">1 分钟</option>
          <option :value="300">5 分钟</option>
        </select>
        刷新
      </span>
      <span class="status-time">{{ timeText ? `更新于 ${timeText}` : '' }}</span>
      <button class="btn sm" :disabled="busy" @click="refresh()">
        {{ busy ? '读取中…' : '立即刷新' }}
      </button>
    </div>

    <div v-if="err" class="status-err">{{ err }}</div>

    <div class="status-cards">
      <div class="status-card">
        <div class="sc-head">
          <span class="sc-name">内存</span>
          <b class="sc-pct" :style="{ color: barColor(memPct) }">{{ pctText(memPct) }}</b>
        </div>
        <div class="sc-bar"><i :style="{ width: memPct + '%', background: barColor(memPct) }" /></div>
        <div class="sc-foot">
          已用 <b>{{ mb(data?.memUsedMB ?? 0) }}</b> MB / 全部
          <b>{{ mb(data?.memTotalMB ?? 0) }}</b> MB
        </div>
      </div>

      <div class="status-card">
        <div class="sc-head">
          <span class="sc-name">CPU</span>
          <b class="sc-pct" :style="{ color: barColor(data?.cpuPercent ?? 0) }">{{ cpuText }}</b>
        </div>
        <div class="sc-bar">
          <i
            :style="{
              width: (data && data.cpuPercent >= 0 ? data.cpuPercent : 0) + '%',
              background: barColor(data?.cpuPercent ?? 0)
            }"
          />
        </div>
        <div class="sc-foot">整体占用 · 两次采样间隔 0.3 秒</div>
      </div>

      <div class="status-card">
        <div class="sc-head">
          <span class="sc-name">存储 <small>{{ data?.diskMount ?? '/' }}</small></span>
          <b class="sc-pct" :style="{ color: barColor(diskPct) }">{{ pctText(diskPct) }}</b>
        </div>
        <div class="sc-bar">
          <i :style="{ width: diskPct + '%', background: barColor(diskPct) }" />
        </div>
        <div class="sc-foot">
          已用 <b>{{ mb(data?.diskUsedMB ?? 0) }}</b> MB / 全部
          <b>{{ mb(data?.diskTotalMB ?? 0) }}</b> MB
        </div>
      </div>
    </div>

    <p class="status-tip">
      数据取自服务器自身（/proc/meminfo、df、/proc/stat），与云厂商控制台的口径可能略有差异。
    </p>
  </div>
</template>
