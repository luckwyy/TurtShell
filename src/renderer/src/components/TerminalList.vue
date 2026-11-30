<script setup lang="ts">
import { computed, inject, ref } from 'vue'
import { TerminalKey } from '../terminal-store'

/**
 * 左侧的终端列表。
 *
 * 每个会话（每台服务器）一份：点「＋」新建一个终端，
 * 点列表项切换右侧显示的那个，右键可以关掉。
 */
const store = inject(TerminalKey)

/** 右键菜单 */
const menu = ref<{ open: boolean; x: number; y: number; id: string }>({
  open: false,
  x: 0,
  y: 0,
  id: ''
})

const list = computed(() => store?.entries.value ?? [])

function closeMenu(): void {
  menu.value.open = false
}

function onContext(e: MouseEvent, id: string): void {
  e.preventDefault()
  e.stopPropagation()
  menu.value = { open: true, x: e.clientX, y: e.clientY, id }
}

function remove(id: string): void {
  closeMenu()
  store?.close(id)
}
</script>

<template>
  <div class="term-list" @click="closeMenu">
    <div class="term-list-head">
      <span class="tl-title">终端</span>
      <button class="tl-add" title="新建一个终端" @click="store?.open()">＋</button>
    </div>

    <div v-if="list.length === 0" class="tl-empty">
      还没有终端。<br />点右上角的 ＋ 开一个。
    </div>

    <div
      v-for="t in list"
      :key="t.id"
      class="tl-item"
      :class="{ on: store?.activeId.value === t.id, dead: t.status === 'dead' }"
      :title="
        t.status === 'dead'
          ? `${t.title}（连接已断开，点一下重新连接并恢复历史输出）`
          : `${t.title}（右键可关闭）`
      "
      @click="store?.select(t.id)"
      @contextmenu="onContext($event, t.id)"
    >
      <span class="tl-dot" />
      <span class="tl-name">{{ t.title }}</span>
    </div>

    <div
      v-if="menu.open"
      class="context-menu tl-menu"
      :style="{ left: menu.x + 'px', top: menu.y + 'px' }"
      @click.stop
    >
      <button class="danger" @click="remove(menu.id)">关闭该终端</button>
    </div>
  </div>
</template>
