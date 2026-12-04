import { describe, expect, it } from 'vitest'

import { layout } from '@op/core/layout-engine/pagination-engine'
import { renderHtml, renderPage, renderStyle } from '@op/core/renderer-html'
import { createDemoTemplate } from '@op/repository/mock/data/demo-template'
import { createCjkMeasurer } from '@op/core/__tests__/cjk-measurer'
import type { RectControl, TableControl } from '@op/types/control'
import type {
  LayoutPage,
  PlacedControl,
  PlacedTable,
  RenderCell,
  RenderRow,
} from '@op/core/layout-engine/types'

function rectControl(overrides: Partial<RectControl>): RectControl {
  return {
    id: 'r1',
    type: 'rect',
    left: 0,
    top: 0,
    width: 40,
    height: 25,
    ...overrides,
  }
}

function makeData(rows: number): Record<string, unknown> {
  const items = Array.from({ length: rows }, (_, i) => {
    const qty = (i % 5) + 1
    const price = 10 + (i % 9)
    return {
      productCode: `P${String(i + 1).padStart(4, '0')}`,
      productName: `商品${i + 1}`,
      spec: '规格A',
      unit: '件',
      qty,
      price,
      amount: qty * price,
    }
  })
  return { order: { orderNo: 'SO-001' }, customer: { name: '客户' }, items }
}

describe('renderer-html —— HTML 输出', () => {
  const template = createDemoTemplate()
  const measurer = createCjkMeasurer()

  it('renderHtml 输出多页文档结构', async () => {
    const result = await layout(template, makeData(30), { measurer })
    const html = renderHtml(result, { screen: false })
    expect(html).toContain('op-doc')
    expect(html).toContain('op-page')
    expect(html).toContain('op-page-wrap')
    expect(html).toContain('销售出库单')
  })

  it('renderStyle 注入打印分页样式', async () => {
    const result = await layout(template, makeData(10), { measurer })
    const style = renderStyle(result, { screen: false })
    expect(style).toContain('@page')
    expect(style).toContain('break-after')
  })

  describe('renderShape —— 形状样式', () => {
    /** 用一个只含单个形状控件的页面直接喂给 renderPage 验证 CSS 输出 */
    function renderShapeHtml(c: RectControl): string {
      const node: PlacedControl = {
        kind: 'control',
        id: c.id,
        left: c.left,
        top: c.top,
        width: c.width,
        height: c.height,
        content: { kind: 'shape' },
        control: c,
      }
      const page: LayoutPage = {
        index: 0,
        pageNo: 1,
        header: [],
        body: [node],
        footer: [],
      }
      return renderPage(page)
    }

    it('四角独立圆角输出四值 border-radius', () => {
      const html = renderShapeHtml(
        rectControl({ cornerRadiusTL: 5, cornerRadiusTR: 10, cornerRadiusBR: 15, cornerRadiusBL: 20 }),
      )
      expect(html).toContain('border-radius:5px 10px 15px 20px')
    })

    it('仅设置部分角时，未设置角回落到统一 cornerRadius', () => {
      const html = renderShapeHtml(rectControl({ cornerRadius: 8, cornerRadiusTR: 30 }))
      // TR=30 覆盖统一值，其余三角=8
      expect(html).toContain('border-radius:8px 30px 8px 8px')
    })

    it('统一 cornerRadius 输出单值 border-radius', () => {
      const html = renderShapeHtml(rectControl({ cornerRadius: 8 }))
      expect(html).toContain('border-radius:8px')
      expect(html).not.toContain('8px 8px 8px 8px')
    })

    it('虚线模式输出 border-style:dashed', () => {
      const html = renderShapeHtml(rectControl({ strokeDashArray: [6, 4] }))
      expect(html).toContain('border-style:dashed')
    })

    it('圆形（正方形外接框）输出 border-radius:50%', () => {
      const html = renderShapeHtml(rectControl({ shape: 'circle', width: 40, height: 40 }))
      expect(html).toContain('border-radius:50%')
      expect(html).toContain('op-circle')
    })

    it('圆形宽高不等时为椭圆（仍用 border-radius:50%，CSS 自动椭圆化）', () => {
      const html = renderShapeHtml(rectControl({ shape: 'circle', width: 60, height: 30 }))
      expect(html).toContain('border-radius:50%')
    })
  })

  describe('blank 行（P0-2 按纸张补空行）', () => {
    /** 构造一个含 blank 行的 PlacedTable，喂给 renderPage 验证 HTML 输出 */
    function blankTableHtml(rows: RenderRow[]): string {
      const cell = (text: string): RenderCell => ({ text, align: 'left' })
      const dataRow: RenderRow = {
        kind: 'data',
        height: 8,
        dataIndex: 0,
        cells: [cell('A'), cell('1')],
      }
      const blankRow: RenderRow = {
        kind: 'blank',
        height: 8,
        cells: [cell(''), cell('')],
      }
      const table: PlacedTable = {
        kind: 'table',
        id: 't',
        left: 0,
        top: 0,
        width: 40,
        height: 40,
        control: { id: 't', type: 'table' } as TableControl,
        columns: [
          { title: '名称', width: 20 },
          { title: '数量', width: 20 },
        ],
        columnWidths: [20, 20],
        headerRows: [{ kind: 'header', height: 8, cells: [cell('名称'), cell('数量')] }],
        rows: [dataRow, ...rows],
        footerRows: [],
        isLastSlice: false,
      }
      const page: LayoutPage = {
        index: 0,
        pageNo: 1,
        header: [],
        body: [table],
        footer: [],
      }
      return renderPage(page)
    }

    it('blank 行输出 <tr class="is-blank">，单元格内容空', () => {
      const html = blankTableHtml([
        { kind: 'blank', height: 8, cells: [{ text: '', align: 'left' }, { text: '', align: 'left' }] },
        { kind: 'blank', height: 8, cells: [{ text: '', align: 'left' }, { text: '', align: 'left' }] },
      ])
      expect((html.match(/<tr class="is-blank"/g) || []).length).toBe(2)
      expect((html.match(/<tr class="is-data"/g) || []).length).toBe(1)
    })

    it('blank 行的 td 保留边框（让补空行视觉上"是表格的一行"），仅去 padding', () => {
      const html = blankTableHtml([
        { kind: 'blank', height: 8, cells: [{ text: '', align: 'left' }, { text: '', align: 'left' }] },
      ])
      // 渲染器不输出内联 border-top/border-bottom（边框由 .op-table.b-all td 类规则兜底画横线）
      const blankTr = html.match(/<tr class="is-blank"[\s\S]*?<\/tr>/)![0]!
      const blankTdMatches = blankTr.match(/<td[^>]*>/g)
      expect(blankTdMatches).toBeTruthy()
      for (const td of blankTdMatches!) {
        expect(td).not.toContain('border-top')
        expect(td).not.toContain('border-bottom')
      }
      // 空白单元格：内容用 <br> 占位，确保 cell 有最小高度（即使 padding:0 也能撑开行高）
      expect(blankTr).toContain('<br>')
    })

    it('blank 行最右一格：CSS 必须输出 border-right 兜底（5 列表格补空行最右侧边线缺失回归）', () => {
      // 复现：5 列表格 fill 模式补空 → 末页 blank 行的第 5 列右侧边线在某些浏览器里不渲染。
      // 修复：不再把 padding:0 写进 tr.is-blank td（避免 padding:0 + overflow:hidden + 空内容塌陷），
      // 同时加一条高优先级 .b-all tr.is-blank td.is-edge-right { border-right } 兜底。
      const html = blankTableHtml([
        { kind: 'blank', height: 8, cells: [
          { text: '', align: 'left' },
          { text: '', align: 'left' },
          { text: '', align: 'left' },
          { text: '', align: 'left' },
          { text: '', align: 'left' },
        ] },
      ])
      // 用 renderStyle 取 CSS（不是 renderPage —— renderPage 只输出 HTML body）
      const layoutResult = {
        metrics: { width: 40, height: 60, pageHeight: 297, pageWidth: 210, margin: { top: 0, right: 0, bottom: 0, left: 0 }, headerHeight: 0, footerHeight: 0, bodyHeight: 60 },
        pages: [],
        warnings: [],
      } as any
      const css = renderStyle(layoutResult, { screen: false })

      // 关键：CSS 里必须出现"blank 行边缘格 border-right"兜底规则
      expect(css).toMatch(/\.op-table\.b-all\s+tr\.is-blank\s+td\.is-edge-right[^}]*border-right/)
      // 兜底：base 的 is-edge-right 规则也得在（替代旧的 td:last-child —— 合并覆盖行会误命中内部末格）
      expect(css).toMatch(/\.op-table\.b-all\s+td\.is-edge-right[^}]*border-right/)
      expect(css).not.toContain('td:last-child')
      // 不应再把 padding:0 写进 blank td（避免塌陷）
      expect(css).not.toMatch(/tr\.is-blank\s+td\s*\{[^}]*padding:\s*0/)
      // HTML 部分: 5 个 td 都有 br（确保行高），且末格标记 is-edge-right
      const blankTr = html.match(/<tr class="is-blank"[\s\S]*?<\/tr>/)![0]!
      const blankTdMatches = blankTr.match(/<td[^>]*>/g)
      expect(blankTdMatches).toHaveLength(5)
      expect(blankTdMatches![4]).toContain('is-edge-right')
      expect(blankTr.match(/<br>/g)).toHaveLength(5)
    })
  })

  /* ============= M3 P0-1 vMerge 同值纵向合并（运行期 HTML 输出） ============= */

  describe('vMerge —— 运行期 HTML 输出', () => {
    /** 构造一个含 vMerge 锚点行的 PlacedTable */
    function vMergeTableHtml(rows: RenderRow[]): string {
      const table: PlacedTable = {
        kind: 'table',
        id: 't',
        left: 0,
        top: 0,
        width: 40,
        height: 40,
        control: { id: 't', type: 'table' } as TableControl,
        columns: [
          { title: '客户', width: 20 },
          { title: '金额', width: 20 },
        ],
        columnWidths: [20, 20],
        headerRows: [
          { kind: 'header', height: 8, cells: [{ text: '客户', align: 'center' }, { text: '金额', align: 'center' }] },
        ],
        rows,
        footerRows: [],
        isLastSlice: false,
      }
      const page: LayoutPage = {
        index: 0,
        pageNo: 1,
        header: [],
        body: [table],
        footer: [],
      }
      return renderPage(page)
    }

    it('vMerge 锚点行：cell.rowSpan=N → HTML 输出 rowspan="N"', () => {
      const html = vMergeTableHtml([
        {
          kind: 'data',
          height: 24,
          dataIndex: 0,
          cells: [
            { text: '阿里', align: 'left', rowSpan: 3 },
            { text: '100', align: 'right' },
          ],
        },
      ])
      // 锚点 td 含 rowspan="3"
      expect(html).toMatch(/<td[^>]*rowspan="3"[^>]*>阿里<\/td>/)
      // 第二个单元格（金额列）无 rowSpan 属性
      const amtTd = html.match(/<td[^>]*>100<\/td>/)![0]!
      expect(amtTd).not.toContain('rowspan')
    })

    it('vMerge 锚点行高 × N：合并组视觉占 N × 单行高（数据样例）', () => {
      // 锚点 row.height 应等于"合并组高度"——engine 已写入，渲染期直接透传
      const html = vMergeTableHtml([
        {
          kind: 'data',
          height: 24, // 3 × 8
          dataIndex: 0,
          cells: [
            { text: 'A', align: 'left', rowSpan: 2 },
            { text: '1', align: 'right' },
          ],
        },
        {
          kind: 'data',
          height: 8,
          dataIndex: 1,
          cells: [
            { text: 'B', align: 'left' },
            { text: '2', align: 'right' },
          ],
        },
      ])
      // 渲染期 <tr height="24mm"> / <tr height="8mm">
      expect(html).toMatch(/<tr class="is-data"[^>]*style="height:24mm"/)
      expect(html).toMatch(/<tr class="is-data"[^>]*style="height:8mm"/)
      // 仅锚点输出 rowspan
      expect((html.match(/rowspan="2"/g) || []).length).toBe(1)
    })

    it('vMerge 仅合并指定列：被吞行不渲染被吞列的 <td>，其他列照常输出', () => {
      // 这是用户报的 bug 的回归用例：
      // 勾选 col 0「同值合并」→ 行 1/2/3 同值时，row 1 锚点 rowspan=3，
      // row 2/3 在 col 0 不输出 <td>，但 col 1/2/3 照常输出自己的值
      const html = vMergeTableHtml([
        {
          kind: 'data',
          height: 8,
          dataIndex: 0,
          cells: [
            { text: '外观', align: 'left', rowSpan: 3 }, // 锚点：rowspan=3
            { text: 'data1_col2', align: 'left' },
            { text: 'data1_col3', align: 'left' },
            { text: 'data1_col4', align: 'left' },
          ],
        },
        {
          kind: 'data',
          height: 8,
          dataIndex: 1,
          cells: [
            { text: '外观', align: 'left', consumed: true }, // 被吞
            { text: 'data2_col2', align: 'left' },
            { text: 'data2_col3', align: 'left' },
            { text: 'data2_col4', align: 'left' },
          ],
        },
        {
          kind: 'data',
          height: 8,
          dataIndex: 2,
          cells: [
            { text: '外观', align: 'left', consumed: true }, // 被吞
            { text: 'data3_col2', align: 'left' },
            { text: 'data3_col3', align: 'left' },
            { text: 'data3_col4', align: 'left' },
          ],
        },
      ])
      // 3 个数据行都在 tr 里
      const trMatches = html.match(/<tr class="is-data"/g)
      expect(trMatches).toHaveLength(3)
      // 每个被吞行只有 3 个 td（col 1/2/3 跳过 col 0）
      const consumedRowRegex = /<tr class="is-data"(?:(?!<\/tr>)[\s\S])*?<\/tr>/g
      const allRows = html.match(consumedRowRegex) ?? []
      // 第 1 行（锚点）：4 个 td
      expect((allRows[0]!.match(/<td/g) || []).length).toBe(4)
      // 第 2 行（被吞）：3 个 td（col 0 被 rowspan 吞掉，渲染器跳过）
      expect((allRows[1]!.match(/<td/g) || []).length).toBe(3)
      // 第 3 行（被吞）：3 个 td
      expect((allRows[2]!.match(/<td/g) || []).length).toBe(3)
      // 被吞行各自的数据保留（关键！不能再丢失其他列的数据）
      expect(allRows[1]).toContain('data2_col2')
      expect(allRows[1]).toContain('data2_col3')
      expect(allRows[1]).toContain('data2_col4')
      expect(allRows[2]).toContain('data3_col2')
      expect(allRows[2]).toContain('data3_col3')
      expect(allRows[2]).toContain('data3_col4')
      // 锚点行：rowspan=3 写在 col 0
      expect(allRows[0]).toContain('rowspan="3"')
    })

    it('合并组触底：rowspan 锚点输出 is-rowspan-end（末行下边框由 class 规则补）', () => {
      // 表头 1 行 + 数据 2 行，锚点在第 1 行（0-based）rowSpan=2 → 触达末行
      const html = vMergeTableHtml([
        {
          kind: 'data',
          height: 8,
          dataIndex: 0,
          cells: [
            { text: '阿里', align: 'left', rowSpan: 2 },
            { text: '100', align: 'right' },
          ],
        },
        {
          kind: 'data',
          height: 8,
          dataIndex: 1,
          cells: [
            { text: '阿里', align: 'left', consumed: true },
            { text: '200', align: 'right' },
          ],
        },
      ])
      expect(html).toMatch(/<td[^>]*rowspan="2"[^>]*class="is-rowspan-end"[^>]*>阿里<\/td>/)
    })

    it('★ 双线修复：合并组在表中间结束时不输出 is-rowspan-end（下一行 td 的 border-top 已是唯一横线）', () => {
      // 表头 1 行 + 数据 3 行，锚点在第 1 行（0-based）rowSpan=2 → 只覆盖第 1/2 行，未触底
      const html = vMergeTableHtml([
        {
          kind: 'data',
          height: 8,
          dataIndex: 0,
          cells: [
            { text: '阿里', align: 'left', rowSpan: 2 },
            { text: '100', align: 'right' },
          ],
        },
        {
          kind: 'data',
          height: 8,
          dataIndex: 1,
          cells: [
            { text: '阿里', align: 'left', consumed: true },
            { text: '200', align: 'right' },
          ],
        },
        {
          kind: 'data',
          height: 8,
          dataIndex: 2,
          cells: [
            { text: '腾讯', align: 'left' },
            { text: '300', align: 'right' },
          ],
        },
      ])
      expect(html).toContain('rowspan="2"')
      expect(html).not.toContain('is-rowspan-end')
    })

    it('★ 粗黑边修复：末列 rowspan 覆盖行的内部末格不输出 is-edge-right（否则与锚点左边框叠成 0.4mm）', () => {
      // 两列：col 1（末列）在第 1 个数据行 rowSpan=2 → 第 2 个数据行只渲染 col 0
      const html = vMergeTableHtml([
        {
          kind: 'data',
          height: 8,
          dataIndex: 0,
          cells: [
            { text: '阿里', align: 'left' },
            { text: 'A', align: 'left', rowSpan: 2 },
          ],
        },
        {
          kind: 'data',
          height: 8,
          dataIndex: 1,
          cells: [
            { text: '腾讯', align: 'left' },
            { text: 'A', align: 'left', consumed: true },
          ],
        },
      ])
      const dataRows = html.match(/<tr class="is-data"[\s\S]*?<\/tr>/g) ?? []
      expect(dataRows).toHaveLength(2)
      // 锚点 td 压到表格右边缘 → is-edge-right（右边框只由它画一条）
      expect(dataRows[0]).toMatch(/<td[^>]*rowspan="2"[^>]*class="[^"]*is-edge-right/)
      // 被覆盖行：末格是 col 0（表格内部），不能再补右边框
      expect(dataRows[1]).not.toContain('is-edge-right')
    })
  })

  // ★ 2026-10-28 行高压缩：tr height < NATURAL_H 时输出 compact CSS 变量
  describe('行高压缩 —— tr 输出 compact CSS 变量', () => {
    const NATURAL_H = (9 * (25.4 / 72)) * 1.35 + 2 * 1.2 + 2 * 0.2

    function compactTableHtml(rowH: number): string {
      const cell = (text: string): RenderCell => ({ text, align: 'left' })
      const table: PlacedTable = {
        kind: 'table',
        id: 't',
        left: 0,
        top: 0,
        width: 40,
        height: 40,
        control: { id: 't', type: 'table' } as TableControl,
        columns: [{ title: '名称', width: 20 }, { title: '数量', width: 20 }],
        columnWidths: [20, 20],
        headerRows: [{ kind: 'header', height: NATURAL_H, cells: [cell('名称'), cell('数量')] }],
        rows: [{ kind: 'data', height: rowH, dataIndex: 0, cells: [cell('A'), cell('1')] }],
        footerRows: [],
        isLastSlice: false,
      }
      const page: LayoutPage = {
        index: 0,
        pageNo: 1,
        header: [],
        body: [table],
        footer: [],
      }
      return renderPage(page)
    }

    it('行高 < NATURAL_H：tr 带 --op-cell-* 变量（字号/行高/内边距缩放）', () => {
      const html = compactTableHtml(4)
      const tr = html.match(/<tr class="is-data"[^>]*style="[^"]*"/)![0]!
      expect(tr).toContain('height:4mm')
      expect(tr).toContain('--op-cell-font:')
      expect(tr).toContain('--op-cell-lh:')
      expect(tr).toContain('--op-cell-pad-y:')
      expect(tr).toContain('--op-cell-pad-x:')
    })

    it('行高 ≥ NATURAL_H：tr 只输出高度，不带变量（向后兼容）', () => {
      const html = compactTableHtml(8)
      const tr = html.match(/<tr class="is-data"[^>]*style="[^"]*"/)![0]!
      expect(tr).toContain('height:8mm')
      expect(tr).not.toContain('--op-cell-font')
      expect(tr).not.toContain('--op-cell-pad-y')
    })
  })

  // ★ textOverflow='shrink'（固定行高）：td 强制 white-space:pre —— 引擎已按
  //   「单行放下」缩小字号，渲染端不能再自动折行把行撑高
  describe('textOverflow=shrink —— 固定行高单元格不折行', () => {
    function shrinkTableHtml(mode: 'fixed' | 'auto'): string {
      const table: PlacedTable = {
        kind: 'table',
        id: 't',
        left: 0,
        top: 0,
        width: 40,
        height: 8,
        control: {
          id: 't',
          type: 'table',
          options: { rowHeightMode: mode, rowHeight: 7 },
        } as TableControl,
        columns: [{ title: 'X', width: 40 }],
        columnWidths: [40],
        headerRows: [],
        rows: [
          {
            kind: 'static',
            height: 7,
            cells: [{ text: '很长的字段值', align: 'left', fontSize: 5, textOverflow: 'shrink' }],
          },
        ],
        footerRows: [],
        isLastSlice: false,
      }
      const page: LayoutPage = { index: 0, pageNo: 1, header: [], body: [table], footer: [] }
      return renderPage(page)
    }

    it('固定行高：td 输出 white-space:pre（不自动折行）+ 引擎缩小的字号', () => {
      const html = shrinkTableHtml('fixed')
      const td = html.match(/<td[^>]*>/)![0]!
      expect(td).toContain('white-space:pre')
      expect(td).toContain('font-size:5pt')
    })

    it('auto 行高：保持折行（不输出 white-space:pre）', () => {
      const html = shrinkTableHtml('auto')
      const td = html.match(/<td[^>]*>/)![0]!
      expect(td).not.toContain('white-space:pre')
    })
  })

  // ★ Commit 5:段级 parts 渲染
  describe('段级形态(text/svg/image)parts 渲染', () => {
    function segTableHtml(cells: RenderCell[]): string {
      const table: PlacedTable = {
        kind: 'table',
        id: 't',
        left: 0,
        top: 0,
        width: 60,
        height: 30,
        control: { id: 't', type: 'table' } as TableControl,
        columns: [{ title: 'X', width: 60 }],
        columnWidths: [60],
        headerRows: [{ kind: 'header', height: 8, cells: [{ text: 'X', align: 'left' }] }],
        rows: [{ kind: 'data', height: 12, cells }],
        footerRows: [],
        isLastSlice: false,
      }
      const page: LayoutPage = {
        index: 0,
        pageNo: 1,
        header: [],
        body: [table],
        footer: [],
      }
      const doc: LayoutResult = {
        pages: [page],
        metrics: {
          pageWidth: 210,
          pageHeight: 297,
          margin: { top: 10, right: 10, bottom: 10, left: 10 },
          contentWidth: 190,
          contentHeight: 277,
          headerHeight: 0,
          footerHeight: 0,
          bodyHeight: 277,
        },
        page: { size: 'A4', orientation: 'portrait', unit: 'mm' },
        warnings: [],
      }
      return renderHtml(doc)
    }

    it('text part 走 escapeHtml,防止 XSS', () => {
      const html = segTableHtml([
        {
          text: '',
          align: 'left',
          parts: [{ kind: 'text', text: '<img src=x onerror=alert(1)>' }],
        },
      ])
      expect(html).not.toContain('<img src=x')
      expect(html).toContain('&lt;img src=x')
    })

    it('svg part 内联 <svg> 且不转义', () => {
      const html = segTableHtml([
        {
          text: '',
          align: 'left',
          parts: [{ kind: 'svg', svg: '<svg><rect/></svg>' }],
        },
      ])
      expect(html).toMatch(/<span class="op-code-seg"><svg><rect\/><\/svg><\/span>/)
    })

    // ★ Bug 修复：段级 svg/image 容器必须是 inline-block,否则 height/width 样式
    //   被 <span> 默认 display:inline 忽略,SVG 用 viewBox 原始尺寸渲染,撑爆 cell。
    it('★ CSS 包含 .op-code-seg / .op-image-seg 设为 inline-block', async () => {
      const result = await layout(template, makeData(5), { measurer })
      const css = renderStyle(result, { screen: false })
      expect(css).toMatch(/\.op-code-seg[\s\S]*?display\s*:\s*inline-block/)
      expect(css).toMatch(/\.op-image-seg[\s\S]*?display\s*:\s*inline-block/)
    })

    it('image part 输出 <img> 且 src/alt 走 escapeHtml', () => {
      const html = segTableHtml([
        {
          text: '',
          align: 'left',
          parts: [{ kind: 'image', src: 'javascript:alert(1)', alt: '"onload=x"' }],
        },
      ])
      // src "javascript:" 协议被 escapeHtml 防 XSS
      expect(html).toContain('src="javascript:alert(1)"') // 内容保留但作为属性值无害
      expect(html).toContain('alt="&quot;onload=x&quot;"')
    })

    it('混排:text + svg + text → 按 parts 顺序串联', () => {
      const html = segTableHtml([
        {
          text: '',
          align: 'left',
          parts: [
            { kind: 'text', text: '扫描:' },
            { kind: 'svg', svg: '<svg/>' },
            { kind: 'text', text: '核对' },
          ],
        },
      ])
      expect(html).toMatch(/扫描:.*?<svg\/>.*?核对/)
    })

    it('无 parts → 走老路径 escapeHtml(cell.text)', () => {
      const html = segTableHtml([{ text: 'hello', align: 'left' }])
      // 单列表格：td 带 is-edge-right 类，断言只关心文本渲染路径
      expect(html).toMatch(/<td[^>]*style="text-align:left"[^>]*>hello<\/td>/)
    })

    // ★ PR-C:lockRatio=true + 仅设 widthMm → 用 computedW/computedH 输出 width + height
    //   (renderer 读 meta.computedW/computedH,确保 measurer 算出的精确尺寸被原样渲染)
    it('★ PR-C svg lockRatio + widthMm → 输出 width + height (读 meta.computedW/H)', () => {
      const html = segTableHtml([
        {
          text: '',
          align: 'left',
          parts: [
            {
              kind: 'svg',
              svg: '<svg/>',
              meta: {
                display: { widthMm: 40, lockRatio: true },
                computedW: 40,
                computedH: 10,
                aspect: 4,
              },
            },
          ],
        },
      ])
      expect(html).toMatch(/width:\s*40mm/)
      expect(html).toMatch(/height:\s*10mm/)
    })

    // ★ PR-C:用户都设了 widthMm + heightMm → renderer 直接用 display,忽略 computedW/H
    it('★ PR-C svg widthMm + heightMm 都设 → 严格用 display,忽略 lockRatio', () => {
      const html = segTableHtml([
        {
          text: '',
          align: 'left',
          parts: [
            {
              kind: 'svg',
              svg: '<svg/>',
              meta: {
                display: { widthMm: 40, heightMm: 30, lockRatio: true },
                computedW: 40,
                computedH: 10,
                aspect: 4,
              },
            },
          ],
        },
      ])
      expect(html).toMatch(/width:\s*40mm/)
      expect(html).toMatch(/height:\s*30mm/) // 用 display.heightMm=30 而非 computedH=10
    })

    // ★ PR-D.1:lockRatio=false + 仅设 widthMm + computedH 已知 → 同步输出 width AND height
    //   旧版只输出 width 让 SVG viewBox 自动算高度 → bwip-js bars 变窄(<0.25mm)→ 扫不出
    //   现在不论 lockRatio,只要 computedW/computedH 已知就输出双维,保持 bars 自然厚度
    it('★ PR-D.1 svg lockRatio=false + widthMm + computedH → 同步输出 width AND height', () => {
      const html = segTableHtml([
        {
          text: '',
          align: 'left',
          parts: [
            {
              kind: 'svg',
              svg: '<svg/>',
              meta: {
                display: { widthMm: 40, lockRatio: false },
                computedW: 40,
                computedH: 10,
                aspect: 4,
              },
            },
          ],
        },
      ])
      expect(html).toMatch(/width:\s*40mm/)
      // ★ PR-D.1:不论 lockRatio,只要 computedW/H 已知 → 输出双维(避免 bars 被压窄)
      expect(html).toMatch(/height:\s*10mm/)
    })
  })
})
