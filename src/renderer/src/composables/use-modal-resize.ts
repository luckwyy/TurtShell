import { computed, onBeforeUnmount, ref } from 'vue'

/**
 * 让居中模态框可以被拖动边缘/四角改变大小。
 *
 * 为什么不能直接在 `.modal` 上调 width/height：`.mask` 是 flex 居中，
 * 宽度一变左右两边会**同时**往外扩。用户拖的是左边缘，看到的却是两边一起动，
 * 手感完全不对。
 *
 * 所以拖动一开始就把 modal 从 flex 流里摘出来（改 absolute + left/top/width/height，
 * 用当前 getBoundingClientRect 做初值），这样拖哪条边就是哪条边跟手。
 * 松手后保持这个位置，关闭再打开时回到居中（只记住尺寸，不记位置）。
 *
 * 尺寸存 localStorage：调整一次之后就一直是这个大小，不用每次重新拖。
 */

export type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

interface Size {
  w: number
  h: number
}

interface Rect {
  left: number
  top: number
  w: number
  h: number
}

interface Options {
  /** 本地记忆用的 key，不同模态框各存各的 */
  key: string
  defaultW: number
  defaultH: number
  minW?: number
  minH?: number
}

export function useModalResize(opts: Options) {
  const minW = opts.minW ?? 380
  const minH = opts.minH ?? 220

  const load = (): Size => {
    try {
      const raw = localStorage.getItem(opts.key)
      if (!raw) return { w: opts.defaultW, h: opts.defaultH }
      const v = JSON.parse(raw) as Partial<Size>
      if (typeof v.w !== 'number' || typeof v.h !== 'number') return { w: opts.defaultW, h: opts.defaultH }
      // 存过的大小可能比现在的窗口还大（换过小屏），这里夹一下
      return {
        w: Math.min(Math.max(v.w, minW), Math.max(minW, window.innerWidth - 40)),
        h: Math.min(Math.max(v.h, minH), Math.max(minH, window.innerHeight - 40))
      }
    } catch {
      return { w: opts.defaultW, h: opts.defaultH }
    }
  }

  const size = ref<Size>(load())
  /** 拖动期间的具体位置；为 null 表示还没拖过，走 flex 居中 */
  const rect = ref<Rect | null>(null)
  const dragging = ref(false)

  const style = computed((): Record<string, string> => {
    const r = rect.value
    if (!r) return { width: `${size.value.w}px`, height: `${size.value.h}px` }
    return {
      position: 'absolute',
      left: `${r.left}px`,
      top: `${r.top}px`,
      width: `${r.w}px`,
      height: `${r.h}px`,
      // 固定定位后 max-width 还生效的话，拖动会被视口宽度卡住
      maxWidth: 'none',
      maxHeight: 'none'
    }
  })

  const save = (): void => {
    try {
      localStorage.setItem(opts.key, JSON.stringify(size.value))
    } catch {
      /* 存不进去无非是下次回到默认尺寸，不影响使用 */
    }
  }

  function start(dir: ResizeDir, ev: PointerEvent): void {
    const modal = (ev.currentTarget as HTMLElement | null)?.closest('.modal') as HTMLElement | null
    if (!modal) return
    ev.preventDefault()
    ev.stopPropagation()

    const r = modal.getBoundingClientRect()
    const base: Rect = { left: r.left, top: r.top, w: r.width, h: r.height }
    rect.value = { ...base }
    dragging.value = true
    const startX = ev.clientX
    const startY = ev.clientY

    const onMove = (e: PointerEvent): void => {
      const dx = e.clientX - startX
      const dy = e.clientY - startY
      let { left, top } = base
      let w = base.w
      let h = base.h

      if (dir.includes('e')) w = base.w + dx
      if (dir.includes('s')) h = base.h + dy
      if (dir.includes('w')) {
        w = base.w - dx
        left = base.left + dx
      }
      if (dir.includes('n')) {
        h = base.h - dy
        top = base.top + dy
      }

      // 撞到最小尺寸时把对面的边钉住，别让整块跟着鼠标继续跑
      if (w < minW) {
        if (dir.includes('w')) left -= minW - w
        w = minW
      }
      if (h < minH) {
        if (dir.includes('n')) top -= minH - h
        h = minH
      }

      // 不许拖出窗口
      if (left < 0) {
        w += left
        left = 0
      }
      if (top < 0) {
        h += top
        top = 0
      }
      w = Math.min(w, window.innerWidth - left)
      h = Math.min(h, window.innerHeight - top)

      rect.value = { left, top, w, h }
    }

    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      dragging.value = false
      const cur = rect.value
      if (cur) {
        size.value = { w: Math.round(cur.w), h: Math.round(cur.h) }
        save()
      }
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  /**
   * 按住标题栏拖动整个窗口。
   *
   * 和缩放共用同一套 rect 状态与「切绝对定位」的前提：
   * 一旦拖过，窗口就脱离了 flex 居中，位置由 left/top 决定。
   *
   * 标题栏里还有按钮（关闭 / 保存），点在按钮上不该触发拖动，
   * 所以先看事件是不是落在交互控件上。
   */
  function startDrag(ev: PointerEvent): void {
    const t = ev.target as HTMLElement | null
    if (t?.closest('button, input, select, textarea, a')) return
    const modal = (ev.currentTarget as HTMLElement | null)?.closest('.modal') as HTMLElement | null
    if (!modal) return
    ev.preventDefault()

    const r = modal.getBoundingClientRect()
    const base: Rect = { left: r.left, top: r.top, w: r.width, h: r.height }
    rect.value = { ...base }
    dragging.value = true
    const startX = ev.clientX
    const startY = ev.clientY

    const onMove = (e: PointerEvent): void => {
      const dx = e.clientX - startX
      const dy = e.clientY - startY
      // 顶边不许出界：标题栏一旦被拖到屏幕外就再也抓不回来了
      const top = Math.min(Math.max(0, base.top + dy), Math.max(0, window.innerHeight - 40))
      // 左右允许露出一部分，但不至于整个跑到屏幕外
      const left = Math.min(
        Math.max(80 - base.w, base.left + dx),
        Math.max(0, window.innerWidth - 80)
      )
      rect.value = { left, top, w: base.w, h: base.h }
    }

    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      dragging.value = false
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  function reset(): void {
    rect.value = null
    size.value = { w: opts.defaultW, h: opts.defaultH }
    save()
  }

  // 拖动过程中组件被关掉（按 Esc）时，别把监听留在 window 上
  onBeforeUnmount(() => {
    dragging.value = false
  })

  return { style, dragging, start, startDrag, reset }
}
