import { describe, expect, it } from 'vitest'

import { expandRowSpanHeights, type SpanRowMeta } from './span-height'
import type { RenderCell, RenderRow, RenderWarning } from './types'

function row(height: number, contentHeight: number, cells: RenderCell[]): RenderRow {
  return { kind: 'static', height, contentHeight, cells }
}

function meta(width: number, pad = 2): SpanRowMeta {
  return { cellColStarts: [0], cellWidths: [width], cellPads: [pad] }
}

const measureRequired = (required: number) => () => required

describe('expandRowSpanHeights —— rowSpan 高度展开', () => {
  it('2 行合并：差额均分到两行', () => {
    const rows = [
      row(6, 0, [{ text: '合并', align: 'left', rowSpan: 2 }]),
      row(6, 0, [{ text: '右', align: 'left' }]),
    ]
    const warnings: RenderWarning[] = []
    const res = expandRowSpanHeights(rows, [meta(50), meta(50)], measureRequired(20), {
      borderMm: 0.2,
      warnings,
    })

    expect(res.changed).toBe(true)
    // required=20，内部横线 1 条 → 两行总高需 19.8；均分后每行 ≥ 9.9
    expect(rows[0]!.height).toBeGreaterThanOrEqual(9.9)
    expect(rows[1]!.height).toBeGreaterThanOrEqual(9.9)
    const available = rows[0]!.height + rows[1]!.height + 0.2
    expect(available).toBeGreaterThanOrEqual(20 - 1e-6)
    expect(warnings).toHaveLength(0)
  })

  it('行自身内容更高：先满足各行内容，再均分锚点差额', () => {
    const rows = [
      row(6, 0, [{ text: '合并', align: 'left', rowSpan: 2 }]),
      row(6, 15, [{ text: '高内容', align: 'left' }]),
    ]
    expandRowSpanHeights(rows, [meta(50), meta(50)], measureRequired(20), { borderMm: 0.2 })

    // 第二行自身需 15mm；锚点 required=20 已被 6+15+0.2 覆盖
    expect(rows[0]!.height).toBe(6)
    expect(rows[1]!.height).toBe(15)
  })

  it('3 行合并：均匀分配后总可用高不欠', () => {
    const rows = [
      row(6, 0, [{ text: '合并', align: 'left', rowSpan: 3 }]),
      row(6, 0, [{ text: 'a', align: 'left' }]),
      row(6, 0, [{ text: 'b', align: 'left' }]),
    ]
    expandRowSpanHeights(rows, [meta(40), meta(40), meta(40)], measureRequired(30), {
      borderMm: 0.2,
    })
    const available = rows.reduce((s, r) => s + r.height, 0) + 2 * 0.2
    expect(available).toBeGreaterThanOrEqual(30 - 1e-6)
    // 三行高度差 ≤ 0.01mm（量化误差）
    const hs = rows.map((r) => r.height)
    expect(Math.max(...hs) - Math.min(...hs)).toBeLessThanOrEqual(0.011)
  })

  it('跨出行区的 rowSpan 收敛并告警', () => {
    const rows = [
      row(6, 0, [{ text: '合并', align: 'left', rowSpan: 5 }]),
      row(6, 0, [{ text: '尾', align: 'left' }]),
    ]
    const warnings: RenderWarning[] = []
    expandRowSpanHeights(rows, [meta(50), meta(50)], measureRequired(10), {
      borderMm: 0.2,
      warnings,
    })
    expect(rows[0]!.cells[0]!.rowSpan).toBe(2)
    expect(warnings.map((w) => w.code)).toContain('ROWSPAN_TRUNCATED')
  })

  it('重叠合并组迭代收敛，且不压缩已有高度', () => {
    const rows = [
      row(6, 0, [{ text: '上', align: 'left', rowSpan: 2 }]),
      row(6, 0, [{ text: '中', align: 'left', rowSpan: 2 }]),
      row(6, 0, [{ text: '下', align: 'left' }]),
    ]
    // 第一组 required 20，第二组 required 24（测量函数按调用次序返回）
    let n = 0
    expandRowSpanHeights(rows, [meta(40), meta(40), meta(40)], () => (n++ === 0 ? 20 : 24), {
      borderMm: 0.2,
    })
    const h0 = rows[0]!.height
    const h1 = rows[1]!.height
    const h2 = rows[2]!.height
    // 第一组：h0+h1+0.2 >= 20；第二组：h1+h2+0.2 >= 24
    expect(h0 + h1 + 0.2).toBeGreaterThanOrEqual(20 - 1e-6)
    expect(h1 + h2 + 0.2).toBeGreaterThanOrEqual(24 - 1e-6)
    expect(h2).toBeGreaterThanOrEqual(6)
  })

  it('已满足要求时完全不改行高', () => {
    const rows = [
      row(20, 0, [{ text: '合并', align: 'left', rowSpan: 2 }]),
      row(20, 0, [{ text: '尾', align: 'left' }]),
    ]
    const res = expandRowSpanHeights(rows, [meta(50), meta(50)], measureRequired(10), {
      borderMm: 0.2,
    })
    expect(res.changed).toBe(false)
    expect(rows.map((r) => r.height)).toEqual([20, 20])
  })
})
