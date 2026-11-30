<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { humanSize, type OpLogFile } from '../types'
import { SidKey } from '../session'

const sid = inject(SidKey, '')

const props = defineProps<{ file: OpLogFile; dir: string }>()
const emit = defineEmits<{ close: [] }>()

const content = ref('')
const loading = ref(true)
const err = ref('')
const size = ref(0)
const truncated = ref(false)

const findOpen = ref(false)
const query = ref('')
const cursor = ref(0)
const findInput = ref<HTMLInputElement | null>(null)
const bodyEl = ref<HTMLElement | null>(null)

/** 高亮上限：日志里同一个词出现几千次时，只标前 500 处，避免一次生成几万个节点 */
const HIT_CAP = 500

const parts = computed<{ t: string; hit: boolean }[]>(() => {
  const text = content.value
  const needle = query.value.trim()
  if (!needle) return [{ t: text, hit: false }]

  const out: { t: string; hit: boolean }[] = []
  const lower = text.toLowerCase()
  const target = needle.toLowerCase()
  let i = 0
  let hits = 0
  while (hits < HIT_CAP) {
    const j = lower.indexOf(target, i)
    if (j < 0) break
    if (j > i) out.push({ t: text.slice(i, j), hit: false })
    out.push({ t: text.slice(j, j + target.length), hit: true })
    i = j + target.length
    hits++
  }
  if (i < text.length) out.push({ t: text.slice(i), hit: false })
  return out
})

const hitCount = computed(() => parts.value.reduce((n, p) => n + (p.hit ? 1 : 0), 0))

async function load(): Promise<void> {
  loading.value = true
  err.value = ''
  const res = await window.api.logRead(sid, props.file.name)
  loading.value = false
  if (!res.ok) {
    err.value = res.error
    return
  }
  content.value = res.data.content
  size.value = res.data.size
  truncated.value = res.data.truncated
}

async function scrollToHit(): Promise<void> {
  await nextTick()
  const marks = bodyEl.value?.querySelectorAll('mark')
  if (!marks || marks.length === 0) return
  const el = marks[Math.min(Math.max(0, cursor.value), marks.length - 1)]
  el.scrollIntoView({ block: 'center' })
}

function openFind(): void {
  findOpen.value = true
  void nextTick(() => {
    findInput.value?.focus()
    findInput.value?.select()
  })
}

function closeFind(): void {
  findOpen.value = false
  query.value = ''
  cursor.value = 0
}

function step(delta: number): void {
  const n = hitCount.value
  if (n === 0) return
  cursor.value = (cursor.value + delta + n) % n
  void scrollToHit()
}

function onFindEnter(ev: KeyboardEvent): void {
  ev.preventDefault()
  step(ev.shiftKey ? -1 : 1)
}

function onKey(ev: KeyboardEvent): void {
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'f') {
    ev.preventDefault()
    openFind()
    return
  }
  if (ev.key === 'Escape') {
    if (findOpen.value) {
      closeFind()
      return
    }
    emit('close')
  }
}

watch(query, () => {
  cursor.value = 0
  if (hitCount.value > 0) void scrollToHit()
})

watch(
  () => props.file.name,
  () => {
    closeFind()
    void load()
  }
)

onMounted(() => {
  void load()
  window.addEventListener('keydown', onKey)
})

onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="log-viewer">
    <div class="log-bar">
      <span class="log-title" :title="file.name">操作日志 · {{ (file.uuid || '').slice(0, 8) }}</span>
      <span class="log-badge">只读</span>
      <span class="log-meta">{{ file.startedAt }}</span>
      <span class="log-meta">{{ file.user }}@{{ file.host }}</span>
      <span class="log-meta">{{ file.lines }} 行 · {{ humanSize(size || file.size) }}</span>
      <span class="spacer" />
      <button class="btn sm" @click="openFind">查找 (Ctrl+F)</button>
      <button class="btn sm" @click="emit('close')">← 返回文件列表</button>
    </div>

    <div v-if="findOpen" class="log-find">
      <input
        ref="findInput"
        v-model="query"
        type="text"
        placeholder="在日志中查找…"
        spellcheck="false"
        @keydown="onFindEnter"
      />
      <span class="log-find-count">
        <template v-if="!query.trim()">输入关键词</template>
        <template v-else-if="hitCount === 0">未找到</template>
        <template v-else>{{ cursor + 1 }} / {{ hitCount }}</template>
      </span>
      <button class="btn sm" :disabled="hitCount === 0" @click="step(-1)">上一个</button>
      <button class="btn sm" :disabled="hitCount === 0" @click="step(1)">下一个</button>
      <button class="btn ghost sm" @click="closeFind">关闭</button>
    </div>

    <div v-if="err" class="error-line">{{ err }}</div>
    <div v-else-if="truncated" class="tcp-hint">
      日志较大（{{ (size / 1024 / 1024).toFixed(2) }} MB），这里只显示前 2 MB；完整内容在服务器上：{{ dir }}/{{ file.name }}
    </div>

    <div ref="bodyEl" class="log-body">
      <div v-if="loading" class="state-line">正在读取日志…</div>
      <pre v-else class="log-pre"><template v-for="(p, i) in parts" :key="i"><mark v-if="p.hit">{{ p.t }}</mark><span v-else>{{ p.t }}</span></template></pre>
    </div>
  </div>
</template>
