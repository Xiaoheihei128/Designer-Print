/**
 * rowSpan 高度展开 —— 把锚点格的内容高差额均分到被跨行。
 *
 * 背景：浏览器对 `td[rowspan=N]` 的处理是「内容撑高整个合并组」。layout engine
 * 原来的 RenderRow.height 只按单行内容测量，锚点格内容更高时模型总高小于实际
 * 渲染高 → 分页预算偏小、表格下方控件重叠。原生（无浏览器）渲染器没有 CSS
 * 表格布局，必须由模型直接给出展开后的行高。
 *
 * 算法（用户确认：差额均分，再根据行内容自适应行高）：
 *   1. 每行先取自身内容高 minH = max(height, contentHeight)
 *   2. 合并组可用内容高 = Σheight + (N−1)×border
 *      （模型 height 不含边框；N 行合并组只有 N−1 条内部横线参与内容区）
 *   3. required > 可用 → total = required − (N−1)×border，把 total 与 ΣminH
 *      的差额按行均分，每行 = minH + 差额/N
 *   4. 迭代处理重叠合并组；行高只增不减，量化到 0.01mm 且向上取整
 *
 * 模块保持纯几何、无 DOM、无表格模型依赖：
 * - caller 给出每行锚点格的可用宽度 / 水平内边距
 * - caller 注入 measureCell（返回「内容 + 上下内边距」，不含边框）
 */

import type { RenderCell, RenderRow, RenderWarning } from './types'

/** 与 RenderRow.cells 对齐的单元格几何（只对锚点行有意义） */
export interface SpanRowMeta {
  /** 每个 cell 起始列下标 */
  cellColStarts: number[]
  /** 每个 cell 的完整宽度（含 colSpan 合并后的宽度，mm） */
  cellWidths: number[]
  /** 每个 cell 的水平内边距（mm，左右各一份） */
  cellPads: number[]
}

/** 返回「内容 + 上下内边距」的高度（mm），不含边框 */
export type MeasureSpanCell = (cell: RenderCell, widthMm: number, padMm: number) => number

export interface ExpandRowSpansOptions {
  /** 逐行边框厚度：b-all / b-horizontal = 0.2，其余 0 */
  borderMm: number
  /** 重叠合并组最大迭代次数（默认 8） */
  maxPasses?: number
  /** 收集「跨区 rowSpan 被收敛」警告 */
  warnings?: RenderWarning[]
  controlId?: string
}

export interface ExpandRowSpansResult {
  changed: boolean
  iterations: number
}

const EPS = 1e-6
const QUANTUM = 0.01

/** 向上量化到 0.01mm：宁可多 0.01，也不欠高 */
function quantizeUp(v: number): number {
  return Math.ceil(v / QUANTUM - 1e-9) * QUANTUM
}

function stripRowSpan(cell: RenderCell): RenderCell {
  const copy = { ...cell }
  delete copy.rowSpan
  return copy
}

/**
 * 原地展开 rows 的 rowSpan 高度（会替换 rows[i] 为新的 RenderRow 对象）。
 *
 * 只处理 `rowSpan > 1` 的锚点格。跨出当前 rows 数组的 rowSpan 会被收敛到数组
 * 末尾并给出 ROWSPAN_TRUNCATED 警告 —— 表头 / 正文 / 表尾在模型中分段存储，
 * 原生渲染器不支持跨段合并；浏览器端也不应产生与模型不一致的跨段视觉。
 */
export function expandRowSpanHeights(
  rows: RenderRow[],
  metas: SpanRowMeta[],
  measureCell: MeasureSpanCell,
  opts: ExpandRowSpansOptions,
): ExpandRowSpansResult {
  const maxPasses = Math.max(1, opts.maxPasses ?? 8)
  const border = Math.max(0, opts.borderMm)
  let changedAny = false
  let iterations = 0

  for (let pass = 0; pass < maxPasses; pass++) {
    iterations = pass + 1
    let changed = false

    for (let r = 0; r < rows.length; r++) {
      const row = rows[r]
      const meta = metas[r]
      if (!row || !meta) continue

      for (let ci = 0; ci < row.cells.length; ci++) {
        let cell = row.cells[ci]
        if (!cell) continue
        const declared = Math.floor(cell.rowSpan ?? 1)
        if (declared <= 1) continue

        const remaining = rows.length - r
        if (remaining <= 1) {
          // 锚点已在行区最后一行：rowSpan 无意义，收敛为单行
          row.cells[ci] = stripRowSpan(cell)
          changed = true
          continue
        }

        const span = Math.min(declared, remaining)
        if (span < declared) {
          const fixed: RenderCell = span > 1 ? { ...cell, rowSpan: span } : stripRowSpan(cell)
          row.cells[ci] = fixed
          cell = fixed
          opts.warnings?.push({
            code: 'ROWSPAN_TRUNCATED',
            message: `rowSpan=${declared} 超出所在行区（剩余 ${remaining} 行），已收敛为 ${span} 行；跨表头/正文/表尾的合并不受支持`,
            controlId: opts.controlId,
          })
          changed = true
        }
        if (span <= 1) continue

        const width = meta.cellWidths[ci] ?? 0
        const pad = meta.cellPads[ci] ?? 0
        const required = measureCell(cell, width, pad)
        if (!(required > 0)) continue

        let sumH = 0
        const minH: number[] = []
        for (let k = 0; k < span; k++) {
          const rr = rows[r + k]
          if (!rr) break
          sumH += rr.height
          minH.push(Math.max(rr.height, rr.contentHeight ?? 0))
        }
        if (minH.length !== span) continue
        const minSum = minH.reduce((s, h) => s + h, 0)
        const available = sumH + (span - 1) * border
        // 已经同时满足「锚点内容」与「每行自身内容」→ 不动
        if (required <= available + EPS && minSum <= sumH + EPS) continue

        const requiredTotal = required - (span - 1) * border
        const total = Math.max(minSum, requiredTotal)
        if (total <= sumH + EPS) continue

        const per = (total - minSum) / span
        for (let k = 0; k < span; k++) {
          const idx = r + k
          const rr = rows[idx]
          if (!rr) continue
          const target = quantizeUp(minH[k]! + per)
          if (target > rr.height + EPS) {
            rows[idx] = { ...rr, height: target }
            changed = true
          }
        }
      }
    }

    if (changed) changedAny = true
    if (!changed) break
  }

  return { changed: changedAny, iterations }
}
