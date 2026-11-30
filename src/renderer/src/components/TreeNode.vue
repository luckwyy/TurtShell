<script setup lang="ts">
import { computed, inject, ref } from 'vue'
import type { RemoteEntry } from '../types'
import { SidKey, showHidden } from '../session'

/** 所属会话（由 FilePane provide）；递归出来的子节点同样取得到 */
const sid = inject(SidKey, '')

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

async function toggle(): Promise<void> {
  if (!expanded.value && children.value.length === 0) {
    loading.value = true
    const res = await window.api.list(sid, props.path)
    loading.value = false
    if (res.ok) children.value = res.data.filter((e) => e.isDir)
  }
  expanded.value = !expanded.value
}

function onClickLabel(): void {
  emit('navigate', props.path)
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
