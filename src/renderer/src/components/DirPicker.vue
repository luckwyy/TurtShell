<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue'
import type { RemoteEntry } from '../types'
import { SidKey, showHidden } from '../session'

const sid = inject(SidKey, '')

const props = defineProps<{
  open: boolean
  mode: 'move' | 'copy'
  /** 要搬动的条目：单选时 1 个，勾选多个时就是一批 */
  sources: { path: string; name: string; isDir: boolean }[]
  startDir: string
}>()

const emit = defineEmits<{ (e: 'close'): void; (e: 'pick', dir: string): void }>()

const browse = ref('/')
const dirs = ref<RemoteEntry[]>([])
const loading = ref(false)
const errMsg = ref('')
/** 用户点选的子目录；为空表示「就放在当前浏览的目录」 */
const picked = ref('')

function join(dir: string, name: string): string {
  if (!dir || dir === '/') return '/' + name
  return dir.replace(/\/+$/, '') + '/' + name
}

function parentOf(p: string): string {
  if (!p || p === '/') return '/'
  const i = p.replace(/\/+$/, '').lastIndexOf('/')
  return i <= 0 ? '/' : p.slice(0, i)
}

async function load(dir: string): Promise<void> {
  loading.value = true
  errMsg.value = ''
  try {
    const res = await window.api.list(sid, dir)
    if (!res.ok) {
      errMsg.value = res.error
      return
    }
    // 与主列表一致：隐藏文件默认不显示
    dirs.value = res.data.filter((d) => d.isDir && (showHidden.value || !d.name.startsWith('.')))
    browse.value = dir
    picked.value = ''
  } finally {
    loading.value = false
  }
}

watch(
  () => props.open,
  (v) => {
    if (v) void load(props.startDir || '/')
  }
)

const crumbs = computed(() => {
  const p = browse.value
  const out = [{ name: '根目录', path: '/' }]
  if (!p || p === '/') return out
  let acc = ''
  for (const part of p.split('/').filter(Boolean)) {
    acc += '/' + part
    out.push({ name: part, path: acc })
  }
  return out
})

/** 最终落地目录：选中了子目录就用子目录，否则用当前浏览目录 */
const targetDir = computed(() => picked.value || browse.value)

/** 标题上显示的对象名 */
const sourceLabel = computed(() =>
  props.sources.length > 1 ? `${props.sources.length} 个项目` : (props.sources[0]?.name ?? '')
)

/**
 * 明显不合法的目标，提前说明，避免用户点了才报错。
 *
 * 多选时逐条检查：只要有一个源是文件夹、而目标落在它自己的子树里，
 * 整个操作都不能做（真做下去会把文件夹搬进自己里面，数据就丢了）。
 */
const blocked = computed(() => {
  const t = targetDir.value
  for (const src of props.sources) {
    if (!src.isDir) continue
    if (t === src.path) return `「${src.name}」就是源文件夹本身`
    if (t.startsWith(src.path.replace(/\/+$/, '') + '/')) return `不能把「${src.name}」放进它自己的子目录`
  }
  if (props.sources.length > 0 && props.sources.every((x) => t === parentOf(x.path))) {
    return props.sources.length > 1
      ? '这就是它们当前所在的目录，无需操作'
      : '这就是它当前所在的目录，无需操作'
  }
  return ''
})

function enter(d: RemoteEntry): void {
  void load(join(browse.value, d.name))
}

function up(): void {
  void load(parentOf(browse.value))
}

function confirm(): void {
  if (blocked.value) return
  emit('pick', targetDir.value)
}
</script>

<template>
  <div v-if="open" class="mask" style="z-index: 330">
    <div class="modal picker-modal">
      <div class="modal-head">
        <h2>{{ mode === 'move' ? '移动' : '复制' }}「{{ sourceLabel }}」到…</h2>
        <div class="spacer" />
        <button class="btn ghost sm" @click="emit('close')">关闭</button>
      </div>

      <div class="picker-bar">
        <button class="btn sm" :disabled="browse === '/'" @click="up">↑ 上一级</button>
        <button class="btn sm" @click="load('/')">根目录</button>
        <div class="crumb picker-crumb">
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
      </div>

      <div v-if="errMsg" class="error-line">{{ errMsg }}</div>

      <div class="picker-body">
        <div
          v-for="d in dirs"
          :key="d.name"
          class="picker-row"
          :class="{ picked: picked === join(browse, d.name) }"
          @click="picked = join(browse, d.name)"
          @dblclick="enter(d)"
        >
          <span class="f-icon">📁</span>
          <span class="f-name">{{ d.name }}</span>
        </div>
        <div v-if="!loading && dirs.length === 0" class="state-line">
          这个目录下没有子文件夹，可以直接放在这里。
        </div>
        <div v-if="loading" class="state-line">正在读取目录…</div>
      </div>

      <div class="picker-target">
        <span class="hint">目标位置</span>
        <code>{{ targetDir }}</code>
      </div>
      <div v-if="blocked" class="error-line" style="margin: 0 16px 8px">{{ blocked }}</div>

      <div class="modal-foot">
        <span class="hint">双击文件夹进入，单击选中后点右侧按钮</span>
        <div class="spacer" />
        <button class="btn" @click="emit('close')">取消</button>
        <button class="btn primary" :disabled="!!blocked" @click="confirm">
          {{ mode === 'move' ? '移动到此' : '复制到此' }}
        </button>
      </div>
    </div>
  </div>
</template>
