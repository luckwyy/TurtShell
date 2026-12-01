<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue'
import type { RemoteEntry } from '../types'
import { SidKey, showHidden } from '../session'
import { DirSyncKey } from '../dir-sync'

/** 所属会话（由 FilePane provide）；递归出来的子节点同样取得到 */
const sid = inject(SidKey, '')
/** 目录同步表（由 FilePane provide）：右侧改动后靠它通知这一层重画 */
const dirSync = inject(DirSyncKey, null)

const props = defineProps<{
  path: string
  name: string
  depth: number
  activePath: string
}>()

const emit = defineEmits<{ navigate: [path: string] }>()

const expanded = ref(false)
const loading = ref(false)
const children = ref<RemoteEntry[]>([])

/** 拉一次本目录的内容 */
async function fetchChildren(): Promise<void> {
  loading.value = true
  try {
    const res = await window.api.list(sid, props.path)
    if (res.ok) children.value = res.data.filter((e) => e.isDir)
  } finally {
    loading.value = false
  }
}

/**
 * 展开时重新拉一次。
 *
 * 原来只在「从没加载过」时才拉（children 为空），目录内容一旦缓存就再也不更新：
 * 右边建了文件夹，左边树里还是旧的，两边对不上。
 * 现在每次展开都重新读服务器，顺带把「这个目录有变动」的信号带给树。
 */
async function toggle(): Promise<void> {
  if (!expanded.value) {
    await fetchChildren()
  }
  expanded.value = !expanded.value
}

function onClickLabel(): void {
  emit('navigate', props.path)
}

/**
 * 右侧在这个目录里增删改之后，本层跟着重画。
 *
 * watch 的是「本目录的版本号」——右侧改了 `/downloads`，
 * 左侧的 `downloads` 节点重新拉一次内容，`456` 就出现了。
 *
 * 只在已展开时才拉：没展开的节点下次展开自然会拿到新内容，
 * 不必为看不见的目录白跑一趟服务器。
 */
if (dirSync) {
  watch(
    () => dirSync.version(props.path).value,
    () => {
      if (expanded.value) void fetchChildren()
    }
  )
}

/** 与右侧列表保持一致：隐藏文件默认不显示 */
const visibleChildren = computed(() =>
  showHidden.value ? children.value : children.value.filter((e) => !e.name.startsWith('.'))
)
</script>

<template>
  <div>
    <div
      class="tree-node"
      :class="{ active: activePath === path }"
      :style="{ paddingLeft: 6 + depth * 13 + 'px' }"
      @click="onClickLabel"
    >
      <span class="tree-caret" @click.stop="toggle">
        {{ loading ? '…' : expanded ? '▾' : '▸' }}
      </span>
      <span class="tree-label">{{ name }}</span>
    </div>

    <div v-if="expanded && visibleChildren.length > 0">
      <TreeNode
        v-for="c in visibleChildren"
        :key="c.name"
        :path="path === '/' ? '/' + c.name : path + '/' + c.name"
        :name="c.name"
        :depth="depth + 1"
        :active-path="activePath"
        @navigate="emit('navigate', $event)"
      />
    </div>
  </div>
</template>
