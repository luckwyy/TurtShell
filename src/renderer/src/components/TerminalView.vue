<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { TerminalKey } from '../terminal-store'

/**
 * 右侧的终端显示区。
 *
 * 只负责提供一个容器；真正的 xterm 实例由 store 创建并挂进这个容器。
 * 这样左侧列表切换时，终端实例不会被销毁重建——切回来还是原来那个会话、
 * 原来的滚动位置、原来的运行中的命令。
 *
 * 右键菜单：终端里的东西本质是文本，所以必须有「复制 / 粘贴 / 全选」，
 * 而且要能选中文本（xterm 自己支持鼠标拖选）。
 */
const store = inject(TerminalKey)
const host = ref<HTMLElement | null>(null)

const title = computed(() => {
  const list = store?.entries.value ?? []
  return list.find((e) => e.id === store?.activeId.value)?.title ?? '终端'
})

/* ---------- 右键菜单 ---------- */

const menu = ref<{ open: boolean; x: number; y: number }>({
  open: false,
  x: 0,
  y: 0
})
const menuEl = ref<HTMLElement | null>(null)

/** 当前有没有选中文本（决定「复制」能不能点） */
const canCopy = computed(() => store?.hasSelection.value ?? false)

function onContext(e: MouseEvent): void {
  // 阻止浏览器/Electron 的默认右键菜单—we 自己画一个
  e.preventDefault()
  e.stopPropagation()
  menu.value = { open: true, x: e.clientX, y: e.clientY }
  void nextTick(adjustMenu)
}

/** 贴着屏幕边缘时把菜单往里挪，别让它跑出可视区 */
function adjustMenu(): void {
  const el = menuEl.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const pad = 8
  const maxX = Math.max(pad, window.innerWidth - rect.width - pad)
  const maxY = Math.max(pad, window.innerHeight - rect.height - pad)
  menu.value.x = Math.min(Math.max(pad, menu.value.x), maxX)
  menu.value.y = Math.min(Math.max(pad, menu.value.y), maxY)
}

function closeMenu(): void {
  menu.value.open = false
}

/**
 * 点菜单项的统一入口。
 *
 * 菜单按钮会抢走焦点，点完之后必须把焦点还给终端，
 * 否则用户接着敲键盘，字符都进了按钮而不是 shell。
 */
async function doAction(fn: () => void | Promise<void>): Promise<void> {
  closeMenu()
  await fn()
  store?.focus()
}

async function copySelection(): Promise<void> {
  await doAction(async () => {
    await store?.copySelection()
  })
}

async function pasteClipboard(): Promise<void> {
  await doAction(async () => {
    await store?.pasteClipboard()
  })
}

async function copyAll(): Promise<void> {
  await doAction(async () => {
    await store?.copyAll()
  })
}

function selectAll(): void {
  void doAction(() => {
    store?.selectAll()
  })
}

function clearScreen(): void {
  void doAction(() => {
    store?.clear()
  })
}

/**
 * 关闭菜单必须用捕获阶段的 pointerdown：
 * 菜单按钮自身有 click 处理，冒泡阶段会被 stopPropagation 拦掉，
 * 菜单就留一个空框不消失。
 */
function onDocPointerDown(ev: PointerEvent): void {
  if (!menu.value.open) return
  const el = ev.target as HTMLElement | null
  if (el && el.closest('.context-menu')) return
  closeMenu()
}

function onKey(ev: KeyboardEvent): void {
  if (ev.key === 'Escape') closeMenu()
}

onMounted(() => {
  window.addEventListener('pointerdown', onDocPointerDown, true)
  window.addEventListener('keydown', onKey)
  window.addEventListener('blur', closeMenu)
  window.addEventListener('resize', closeMenu)
})

onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', onDocPointerDown, true)
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('blur', closeMenu)
  window.removeEventListener('resize', closeMenu)
})

onMounted(() => {
  if (host.value) store?.mount(host.value)
})
</script>

<template>
  <div class="term-view">
    <div class="term-view-bar">
      <span class="tv-title">{{ title }}</span>
      <div class="term-tools">
        <button class="btn sm" title="清屏" @click="store?.clear()">清屏</button>
        <button class="btn sm" title="把输入焦点放回终端" @click="store?.focus()">聚焦</button>
      </div>
    </div>
    <div ref="host" class="term-host" @click="store?.focus()" @contextmenu="onContext" />

    <!-- 右键菜单 -->
    <div
      v-if="menu.open"
      ref="menuEl"
      class="context-menu term-menu"
      :style="{ left: menu.x + 'px', top: menu.y + 'px' }"
      @click.stop
    >
      <button :disabled="!canCopy" title="复制选中的文字" @click="copySelection">
        复制
      </button>
      <button title="把剪贴板里的文字粘贴进终端" @click="pasteClipboard">粘贴</button>
      <hr />
      <button title="选中终端里的全部输出" @click="selectAll">全选</button>
      <button title="复制终端里的全部输出" @click="copyAll">复制全部输出</button>
      <hr />
      <button title="清空终端屏幕" @click="clearScreen">清屏</button>
    </div>
  </div>
</template>
