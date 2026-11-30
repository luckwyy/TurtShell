<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import ConnectView from './components/ConnectView.vue'
import FilePane from './components/FilePane.vue'
import TransferPanel from './components/TransferPanel.vue'
import ServerSwitcher from './components/ServerSwitcher.vue'
import type { SavedConnection, SessionInfo } from './types'

/**
 * 多会话：sessions 里每个元素对应一条活着的 SFTP 连接，
 * 也对应一份常驻的 FilePane（非活动的 v-show 隐藏，不销毁），
 * 所以切回来时目录、勾选、滚动位置、日志视图都还在原处。
 */
const sessions = ref<SessionInfo[]>([])
const activeSid = ref('')
const active = computed(() => sessions.value.find((s) => s.sid === activeSid.value) ?? null)

const showConnect = ref(false)
/** 从切换器点「已保存的连接」进来时预填的那条 */
const preset = ref<SavedConnection | null>(null)

const version = ref('')
const electronVer = ref('')

/* ---------- 文件区实例登记：关标签前要问它有没有未保存的编辑 ---------- */
const panes = new Map<string, { hasUnsaved: () => boolean }>()

function setPane(sid: string, el: unknown): void {
  if (el) panes.set(sid, el as { hasUnsaved: () => boolean })
  else panes.delete(sid)
}

function onConnected(info: SessionInfo): void {
  sessions.value.push(info)
  activeSid.value = info.sid
  showConnect.value = false
  preset.value = null
}

function activate(sid: string): void {
  activeSid.value = sid
}

/**
 * 关标签 = 关掉这条会话。
 * 顺序：先问未保存 → 再断开（主进程 flush 日志）→ 通知传输面板把该会话的
 * 进行中任务标成「已中断」→ 最后从列表里摘掉并决定下一个活动标签。
 */
async function closeSession(sid: string): Promise<void> {
  if (panes.get(sid)?.hasUnsaved()) {
    const ok = window.confirm('这个标签的编辑器里还有未保存的改动，关闭会一起丢掉。仍要关闭吗？')
    if (!ok) return
  }
  const idx = sessions.value.findIndex((s) => s.sid === sid)
  panes.delete(sid)
  await window.api.disconnect(sid)
  window.dispatchEvent(new CustomEvent('rme:session-closed', { detail: sid }))
  sessions.value = sessions.value.filter((s) => s.sid !== sid)
  if (activeSid.value === sid) {
    // 关掉当前标签后落到原位置的那一条（关最后一个就回到空态）
    activeSid.value = sessions.value[Math.min(idx, sessions.value.length - 1)]?.sid ?? ''
  }
}

/**
 * 从切换器点一条已保存的连接：
 * 这台要是已经开着，就切过去（不开第二个同样的标签），否则带着预填信息去连。
 */
function openSaved(c: SavedConnection): void {
  const hit = sessions.value.find(
    (s) => s.host === c.host && s.port === c.port && s.username === c.username
  )
  if (hit) {
    activeSid.value = hit.sid
    return
  }
  preset.value = c
  showConnect.value = true
}

function openCreate(): void {
  preset.value = null
  showConnect.value = true
}

onMounted(async () => {
  const res = await window.api.appVersion()
  if (res.ok) {
    version.value = res.data.version
    electronVer.value = res.data.electron
  }
})
</script>

<template>
  <div class="app">
    <header class="titlebar">
      <div class="brand">远程文件管家</div>
      <div class="spacer" />
      <ServerSwitcher
        :sessions="sessions"
        :active-sid="activeSid"
        :active="active"
        @switch="activate"
        @open="openSaved"
        @create="openCreate"
        @close="closeSession"
      />
    </header>

    <nav v-if="sessions.length" class="tabbar">
      <button
        v-for="s in sessions"
        :key="s.sid"
        class="tab"
        :class="{ active: s.sid === activeSid }"
        :title="`${s.username}@${s.host}:${s.port}`"
        @click="activate(s.sid)"
      >
        <span class="dot on" />
        <span class="tab-label">{{ s.label }}</span>
        <span class="tab-x" title="关闭这个连接" @click.stop="closeSession(s.sid)">✕</span>
      </button>
      <button class="tab-new" title="新建连接" @click="openCreate">＋</button>
    </nav>

    <main class="body">
      <template v-if="sessions.length">
        <FilePane
          v-for="s in sessions"
          v-show="s.sid === activeSid"
          :key="s.sid"
          :sid="s.sid"
          :active="s.sid === activeSid"
          :server-key="`${s.username}@${s.host}:${s.port}`"
          :ref="(el) => setPane(s.sid, el)"
        />
      </template>
      <div v-else class="empty">
        <p>尚未连接服务器</p>
        <button class="btn primary" @click="openCreate">连接服务器</button>
      </div>
    </main>

    <TransferPanel v-if="sessions.length" />

    <footer class="statusbar">
      <span class="status-left">
        <template v-if="active">
          已连接 · {{ active.label }}（{{ active.username }}@{{ active.host }}:{{ active.port }}）
        </template>
        <template v-else>未连接</template>
      </span>
      <span class="spacer" />
      <span v-if="sessions.length > 1" class="status-count">{{ sessions.length }} 个连接</span>
      <span v-if="version" class="status-ver" :title="electronVer ? `Electron ${electronVer}` : ''">
        v{{ version }}
      </span>
    </footer>

    <ConnectView
      v-if="showConnect"
      :preset="preset"
      @connected="onConnected"
      @close="showConnect = false"
    />
  </div>
</template>
