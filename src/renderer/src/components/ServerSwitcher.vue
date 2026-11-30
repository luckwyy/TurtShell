<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { SavedConnection, SessionInfo } from '../types'

/**
 * 标题栏右上角的服务器切换器。
 *
 * 分两段列：先列「已经打开的连接」（点一下就是切换标签），再列「已保存的连接」
 * （点一下开一个新标签；如果这台已经开着，父层会直接切过去而不是开第二个）。
 * 切换 ≠ 重连：已打开的会话一直活着，切过去还是原来那个目录、原来那些勾选。
 */
const props = defineProps<{
  sessions: SessionInfo[]
  activeSid: string
  active: SessionInfo | null
}>()

const emit = defineEmits<{
  switch: [sid: string]
  open: [conn: SavedConnection]
  create: []
  close: [sid: string]
}>()

const open = ref(false)
const saved = ref<SavedConnection[]>([])

async function loadSaved(): Promise<void> {
  const res = await window.api.listConnections()
  if (res.ok) saved.value = res.data
}

function toggle(): void {
  open.value = !open.value
  if (open.value) void loadSaved()
}

function pickSession(sid: string): void {
  open.value = false
  emit('switch', sid)
}

function pickSaved(c: SavedConnection): void {
  open.value = false
  emit('open', c)
}

function create(): void {
  open.value = false
  emit('create')
}

function closeCurrent(sid: string): void {
  open.value = false
  emit('close', sid)
}

/** 点面板外任意位置收起；放在捕获阶段，免得被按钮的 click 抢先 */
function onDocDown(e: PointerEvent): void {
  if (!open.value) return
  const el = e.target as HTMLElement | null
  if (el?.closest('.switcher')) return
  open.value = false
}

onMounted(() => {
  void loadSaved()
  window.addEventListener('pointerdown', onDocDown, true)
})

onBeforeUnmount(() => window.removeEventListener('pointerdown', onDocDown, true))
</script>

<template>
  <div class="switcher">
    <button class="switch-btn" :class="{ 'is-empty': !active }" @click="toggle">
      <span class="dot" :class="{ on: !!active }" />
      <span class="switch-label">{{ active ? active.label : '未连接' }}</span>
      <span v-if="active" class="switch-host">{{ active.host }}</span>
      <span class="caret">▾</span>
    </button>

    <div v-if="open" class="switch-menu" @click.stop>
      <template v-if="props.sessions.length">
        <div class="switch-group">已打开的连接</div>
        <button
          v-for="s in props.sessions"
          :key="s.sid"
          class="switch-item"
          :class="{ current: s.sid === props.activeSid }"
          @click="pickSession(s.sid)"
        >
          <span class="dot on" />
          <span class="si-label">{{ s.label }}</span>
          <span class="si-host">{{ s.host }}:{{ s.port }}</span>
          <span v-if="s.sid === props.activeSid" class="si-tag">当前</span>
        </button>
        <div class="switch-sep" />
      </template>

      <div class="switch-group">已保存的连接</div>
      <button v-for="c in saved" :key="c.id" class="switch-item" @click="pickSaved(c)">
        <span class="dot" />
        <span class="si-label">{{ c.label }}</span>
        <span class="si-host">{{ c.host }}:{{ c.port }}</span>
      </button>
      <div v-if="saved.length === 0" class="switch-empty">还没有保存过连接</div>

      <div class="switch-sep" />
      <button class="switch-item" @click="create">＋ 新建连接…</button>
      <button
        v-if="props.active"
        class="switch-item danger"
        @click="closeCurrent(props.active.sid)"
      >
        关闭当前标签
      </button>
    </div>
  </div>
</template>
