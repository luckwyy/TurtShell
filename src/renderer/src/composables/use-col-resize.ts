import { reactive } from 'vue'

export interface ColSpec {
  /** 与表头一一对应的列标识 */
  key: string
  /** 初始宽度（px）；弹性列不填 */
  width?: number
  /** 最小宽度 */
  min?: number
  /** 该列宽度由表格剩余空间决定（每张表只允许一个） */
  flex?: boolean
  /** 不参与拖动（如第 0 列的勾选框） */
  noResize?: boolean
}

/**
 * 表头列宽拖动（Excel 规则）。
 *
 * 两条硬约束：
 * 1. **表格总宽恒定**——拖动只在面板内重新分配，绝不让各列之和超过容器；
 * 2. **一次拖动只移动被拖的那一条边界**——只调整这条边界两侧相邻的两列宽度。
 *
 * 第 2 条是踩过坑才定下的：早先的做法是「宽度不够就继续向右边的列借」，
 * 借到第三列时，那条列的左边界也会跟着动，于是拖「名称 | 大小」时大小列的
 * 左右两边会一起移动，看起来像「大小列自己在乱跑」。相邻列让到最小宽度时
 * 拖动就停在那里（和 Excel 一致），宁可拖不动，也不让别的边界跟着串。
 *
 * 弹性列（名称 / 运行文件）不设宽度，宽度由剩余空间决定，所以：
 * - 弹性列作为左列变宽 → 只让紧邻的右列让出宽度；
 * - 弹性列作为左列变窄 → 变窄的宽度只交给紧邻的右列；
 * - 弹性列作为右列 → 它随左侧列的宽度自然增减，不写死宽度。
 *
 * 宽度只存在组件内存里，重启程序回到默认，符合「本次会话有效」。
 */
export function useColResize(specs: ColSpec[]) {
  const flexSpec = specs.find((s) => s.flex)
  const minOf = (s: ColSpec): number => s.min ?? (s.flex ? 140 : 48)

  const widths = reactive<Record<string, number>>({})
  function resetWidths(): void {
    for (const s of specs) {
      if (s.flex || s.width == null) delete widths[s.key]
      else widths[s.key] = s.width
    }
  }
  resetWidths()

  function widthOf(key: string): Record<string, string> {
    const s = specs.find((x) => x.key === key)
    if (!s) return {}
    if (s.flex) return { minWidth: `${minOf(s)}px` }
    const w = widths[s.key]
    return w == null ? {} : { width: `${w}px`, minWidth: `${minOf(s)}px` }
  }

  /** 拖动开始时冻结的各列实际宽度，整个手势都基于它换算，保证来回拖可逆 */
  let frozen: Record<string, number> = {}
  let frozenFlex = 0

  /** 该列还能让出多少 */
  function room(s: ColSpec): number {
    return Math.max(0, (frozen[s.key] ?? 0) - minOf(s))
  }

  function applyDelta(idx: number, d: number): void {
    const left = specs[idx]
    const right = specs[idx + 1]
    if (!left || !right) return

    // 每帧都从冻结值重算，避免累积误差导致「往左拖再往右拖回不到原位」
    for (const s of specs) {
      if (!s.flex && frozen[s.key] != null) widths[s.key] = frozen[s.key]
    }
    if (!d) return

    /** 让出宽度的一侧的余量：弹性列没有写死宽度，只能用它的剩余空间 */
    const giveRoom = (s: ColSpec): number =>
      s.flex ? Math.max(0, frozenFlex - minOf(s)) : room(s)

    if (d > 0) {
      // 边界右移：左列变宽，宽度全部由紧邻的右列让出（让到最小为止）
      const take = Math.min(d, giveRoom(right))
      if (take <= 0) return
      if (!right.flex) widths[right.key] = frozen[right.key] - take
      if (!left.flex) widths[left.key] = frozen[left.key] + take
      return
    }

    // 边界左移：左列变窄，宽度全部交给紧邻的右列
    const give = Math.min(-d, giveRoom(left))
    if (give <= 0) return
    if (!left.flex) widths[left.key] = frozen[left.key] - give
    if (!right.flex) widths[right.key] = frozen[right.key] + give
  }

  function startResize(key: string, ev: PointerEvent): void {
    const th = (ev.currentTarget as HTMLElement | null)?.closest('th')
    const table = th?.closest('table')
    const idx = specs.findIndex((s) => s.key === key)
    if (!th || !table || idx < 0) return
    ev.preventDefault()
    ev.stopPropagation()

    // 以实际渲染宽度为基准：弹性列也能从此刻的宽度开始拖
    const ths = Array.from(table.querySelectorAll('thead th')) as HTMLElement[]
    frozen = {}
    specs.forEach((s, i) => {
      const h = ths[i]
      if (h) frozen[s.key] = Math.round(h.getBoundingClientRect().width)
    })
    frozenFlex = flexSpec ? (frozen[flexSpec.key] ?? 0) : 0

    const startX = ev.clientX
    document.body.classList.add('col-resizing')
    applyDelta(idx, 0)

    const move = (e: PointerEvent): void => applyDelta(idx, Math.round(e.clientX - startX))
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      window.removeEventListener('blur', up)
      document.body.classList.remove('col-resizing')
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    // 拖到窗口外松手时 pointerup 可能收不到，失焦也要收尾
    window.addEventListener('blur', up)
  }

  /** 双击列边界恢复默认列宽（弹性列没有固定宽度，故整表一起复位） */
  function resetWidth(_key?: string): void {
    resetWidths()
  }

  return { widths, widthOf, startResize, resetWidth }
}
