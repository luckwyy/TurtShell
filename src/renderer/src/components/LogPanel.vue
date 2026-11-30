<script setup lang="ts">
import { inject, onBeforeUnmount, onMounted, ref } from 'vue'
import { humanSize, type OpLogFile } from '../types'
import { SidKey } from '../session'

const sid = inject(SidKey, '')

const emit = defineEmits<{ open: [file: OpLogFile, dir: string] }>()

const files = ref<OpLogFile[]>([])
const dir = ref('')
const degraded = ref(false)
const current = ref('')
const note = ref('')
const errMsg = ref('')
const loading = ref(false)
const lastAt = ref('')
const opened = ref('')

let timer: number | undefined
let ticking = false

async function refresh(silent = false): Promise<void> {
  if (ticking) return
  ticking = true
  if (!silent) loading.value = true
  try {
    const res = await window.api.logList(sid, )
    if (res.ok) {
      files.value = res.data.files
      dir.value = res.data.dir
      degraded.value = res.data.degraded
      current.value = res.data.current
      note.value = res.data.error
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

/** 文件名是 UUID，列表里只显示前 8 位，完整值放 title */
function shortName(f: OpLogFile): string {
  const u = f.uuid || f.name.replace(/\.txt$/i, '')
  return u.slice(0, 8)
}

/**
 * 复制完整路径。日志文件在服务器上，拿到这个路径就能用别的工具去取，
 * 所以路径列带一个「复制」按钮（file:// 下 clipboard API 可能不可用，留了兜底）。
 */
const copiedName = ref('')
let copyTimer: number | undefined

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* 落到兜底方案 */
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.top = '-1000px'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}

async function copyPath(f: OpLogFile): Promise<void> {
  const ok = await copyText(f.path || f.name)
  if (!ok) return
  copiedName.value = f.name
  if (copyTimer !== undefined) window.clearTimeout(copyTimer)
  copyTimer = window.setTimeout(() => {
    copiedName.value = ''
  }, 1400)
}

function openFile(f: OpLogFile): void {
  opened.value = f.name
  emit('open', f, dir.value)
}

onMounted(() => {
  void refresh()
  // 其他客户端/会话可能随时写入新日志，定时刷新列表
  timer = window.setInterval(() => void refresh(true), 8000)
})

onBeforeUnmount(() => {
  if (timer !== undefined) window.clearInterval(timer)
  if (copyTimer !== undefined) window.clearTimeout(copyTimer)
})
</script>

<template>
  <div class="perl-panel">
    <div class="perl-head">
      <span class="perl-count">共 {{ files.length }} 个日志</span>
      <span class="spacer" />
      <span v-if="lastAt" class="perl-time">{{ lastAt }} 更新</span>
      <button class="btn sm" @click="refresh()">刷新</button>
    </div>

    <div v-if="errMsg" class="error-line">{{ errMsg }}</div>
    <div v-else-if="note" class="tcp-hint">{{ note }}</div>
    <div v-else-if="degraded" class="tcp-hint">
      当前账号不能写系统日志目录，日志已存放在用户主目录下（见底部路径）
    </div>

    <div class="perl-body">
      <table class="perl-table log-table">
        <thead>
          <tr>
            <th class="col-lname">日志文件</th>
            <th class="col-lpath">文件路径</th>
            <th class="col-lstart">开始时间</th>
            <th class="col-llines">行数</th>
            <th class="col-lsize">大小</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="f in files"
            :key="f.name"
            :class="{ picked: opened === f.name }"
            :title="`${f.path}\n${f.startedAt} 开始 · ${f.user}@${f.host}`"
            @click="openFile(f)"
          >
            <td class="col-lname">
              <span class="log-uuid">{{ shortName(f) }}</span>
              <span v-if="f.name === current" class="log-chip">本次</span>
            </td>
            <td class="col-lpath" :title="f.path">
              <span class="lpath-text">…/{{ f.name }}</span>
              <button
                class="lpath-copy"
                :class="{ done: copiedName === f.name }"
                title="复制完整路径"
                @click.stop="copyPath(f)"
              >
                {{ copiedName === f.name ? '已复制' : '复制' }}
              </button>
            </td>
            <td class="col-lstart">{{ f.startedAt.replace(/^\d{4}-/, '') }}</td>
            <td class="col-llines">{{ f.lines }}</td>
            <td class="col-lsize">{{ humanSize(f.size) }}</td>
          </tr>
        </tbody>
      </table>

      <div v-if="files.length === 0" class="state-line">
        <template v-if="loading">正在读取日志目录…</template>
        <template v-else>
          还没有操作日志。<br />
          每次连接都会新建一个日志文件，之后的操作会逐条追加进去。
        </template>
      </div>
    </div>

    <div v-if="dir" class="tcp-foot" :title="dir">日志目录：{{ dir }}</div>
  </div>
</template>
