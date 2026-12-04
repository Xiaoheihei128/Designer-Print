import { describe, expect, it } from 'vitest'

import {
  buildTableModel,
  normalizeColumnWidths,
  renderedRowHeight,
  sliceTable,
} from '@op/core/layout-engine/table-engine'
import { isDataTable, seedSummaryTail } from '@op/core/layout-engine/table-cells'
import type { TableColumn, TableControl } from '@op/types/control'
import type { EvalContext } from './types'
import { createCjkMeasurer } from '@op/core/__tests__/cjk-measurer'

type Model = ReturnType<typeof buildTableModel>

describe('normalizeColumnWidths —— 列宽归一化', () => {
  it('按比例缩放使列宽和 = totalWidth', () => {
    const cols: TableColumn[] = [
      { title: 'A', field: 'a', width: 10 },
      { title: 'B', field: 'b', width: 20 },
    ]
    const out = normalizeColumnWidths(cols, 30)
    expect(out).toEqual([10, 20])
    expect(out.reduce((s, w) => s + w, 0)).toBeCloseTo(30, 6)
  })

  it('全部为 0 时均分', () => {
    const cols: TableColumn[] = [{ title: 'A', field: 'a', width: 0 }, { title: 'B', field: 'b', width: 0 }]
    const out = normalizeColumnWidths(cols, 10)
    expect(out[0]).toBeCloseTo(5, 6)
    expect(out[1]).toBeCloseTo(5, 6)
  })

  it('含 0 宽列时保持 0，其余按比例', () => {
    const cols: TableColumn[] = [
      { title: 'A', field: 'a', width: 2 },
      { title: 'B', field: 'b', width: 0 },
      { title: 'C', field: 'c', width: 2 },
    ]
    const out = normalizeColumnWidths(cols, 8)
    expect(out[0]).toBeCloseTo(4, 6)
    expect(out[1]).toBe(0)
    expect(out[2]).toBeCloseTo(4, 6)
    expect(out.reduce((s, w) => s + w, 0)).toBeCloseTo(8, 6)
  })
})

describe('buildTableModel —— 表格建模', () => {
  const measurer = createCjkMeasurer()
  const control = {
    id: 'tbl',
    type: 'table',
    left: 0,
    top: 0,
    width: 100,
    height: 50,
    dataSource: 'items',
    columns: [
      { field: 'name', title: '名称', width: 60, align: 'left' },
      { field: 'qty', title: '数量', width: 40, align: 'right' },
    ],
    options: { repeatHeader: true },
  } as unknown as Parameters<typeof buildTableModel>[0]['control']

  it('根据 dataSource 生成与数据等量的数据行', () => {
    const ctx = { data: { items: [{ name: 'A', qty: 1 }, { name: 'B', qty: 2 }, { name: 'C', qty: 3 }] } }
    const model = buildTableModel({ control, ctx, measurer, widthMm: 100, heightMm: 50 })
    expect(model.rows.length).toBe(3)
    expect(model.columnWidths.length).toBe(2)
    expect(model.columnWidths.reduce((s, w) => s + w, 0)).toBeCloseTo(100, 6)
    expect(model.headerRows.length).toBeGreaterThan(0)
    expect(model.isLayoutGrid).toBe(false)
  })

  it('无数据源时退化为布局网格（固定行数）', () => {
    const grid = { ...control, dataSource: '' } as unknown as Parameters<typeof buildTableModel>[0]['control']
    const model = buildTableModel({ control: grid, ctx: { data: {} }, measurer, widthMm: 100, heightMm: 50 })
    expect(model.isLayoutGrid).toBe(true)
    expect(model.rows.length).toBeGreaterThan(0)
  })

  /* —— 动态列 v2 分带：生成的静态带是两种极端布局网格 —— */

  it('布局网格：headerRows=S + designRows=0（静态表头带，只有表头行）', () => {
    const head = {
      ...control,
      dataSource: undefined,
      headerRows: 2,
      designRows: 0,
      rowHeights: [5, 7],
      cells: [
        [
          { segments: [{ kind: 'text', value: '报告编号' }] },
          { segments: [{ kind: 'text', value: 'WQ-1' }] },
        ],
        [
          { segments: [{ kind: 'text', value: '产品名称' }] },
          { segments: [{ kind: 'text', value: '纯化水' }] },
        ],
      ],
    } as unknown as Parameters<typeof buildTableModel>[0]['control']
    const model = buildTableModel({ control: head, ctx: { data: {} }, measurer, widthMm: 100, heightMm: 12 })

    expect(model.isLayoutGrid).toBe(true)
    expect(model.headerRows).toHaveLength(2)
    expect(model.headerRows.map((r) => r.kind)).toEqual(['header', 'header'])
    // rowHeights 覆盖生效：不被 heightMm 均分压扁
    expect(model.headerRows.map((r) => r.height)).toEqual([5, 7])
    expect(model.headerRows[0]!.cells.map((c) => c.text)).toEqual(['报告编号', 'WQ-1'])
    expect(model.rows).toHaveLength(0)
    expect(model.footerRows).toHaveLength(0)
  })

  it('布局网格：headerRows=0 + designRows=F（固定尾行带，全部是 is-static 正文行）', () => {
    const foot = {
      ...control,
      dataSource: undefined,
      headerRows: 0,
      designRows: 2,
      rowHeights: [6, 8],
      columns: [
        { title: '标签', width: 50 },
        { title: '值', width: 50 },
      ],
      cells: [
        [
          { segments: [{ kind: 'text', value: '检验人' }] },
          { segments: [{ kind: 'text', value: '张晋' }] },
        ],
        [{ segments: [{ kind: 'text', value: '复核人' }] }, { segments: [] }],
      ],
    } as unknown as Parameters<typeof buildTableModel>[0]['control']
    const model = buildTableModel({ control: foot, ctx: { data: {} }, measurer, widthMm: 100, heightMm: 14 })

    expect(model.isLayoutGrid).toBe(true)
    expect(model.headerRows).toHaveLength(0)
    expect(model.rows).toHaveLength(2)
    expect(model.rows.map((r) => r.kind)).toEqual(['static', 'static'])
    expect(model.rows.map((r) => r.height)).toEqual([6, 8])
    expect(model.rows[0]!.cells.map((c) => c.text)).toEqual(['检验人', '张晋'])
    expect(model.rows[1]!.cells.map((c) => c.text)).toEqual(['复核人', ''])
  })

  /** 取出第一条数据行的第 col 列渲染文本 */
  function dataCellText(ctrl: Parameters<typeof buildTableModel>[0]['control'], ctx: EvalContext, col: number): string {
    const model = buildTableModel({ control: ctrl, ctx, measurer, widthMm: 100, heightMm: 50 })
    const row = model.rows.find((r) => r.kind === 'data')
    if (!row) throw new Error('no data row')
    return (row.cells[col] as { text: string }).text
  }

  it('列格式 decimal：数字按小数位+千分位渲染', () => {
    const c = {
      ...control,
      columns: [{ field: 'price', title: '单价', width: 40, align: 'right', format: { kind: 'decimal', digits: 2 } }],
    } as unknown as Parameters<typeof buildTableModel>[0]['control']
    expect(dataCellText(c, { data: { items: [{ price: 1234.5 }] } }, 0)).toBe('1,234.50')
  })

  it('列格式 currency：带币种符号', () => {
    const c = {
      ...control,
      columns: [{ field: 'amount', title: '金额', width: 40, align: 'right', format: { kind: 'currency', code: 'CNY' } }],
    } as unknown as Parameters<typeof buildTableModel>[0]['control']
    expect(dataCellText(c, { data: { items: [{ amount: 9999.9 }] } }, 0)).toBe('¥9,999.90')
  })

  it('单元格 format 覆盖列 format', () => {
    const c = {
      ...control,
      columns: [{ field: 'qty', title: '数量', width: 40, align: 'right', format: { kind: 'decimal', digits: 2 } }],
      cells: [
        [{ text: '数量' }],
        [{ field: 'qty', format: { kind: 'int' } }],
      ],
    } as unknown as Parameters<typeof buildTableModel>[0]['control']
    expect(dataCellText(c, { data: { items: [{ qty: 1234.5 }] } }, 0)).toBe('1,235')
  })

  it('单元格显式三态：variable / expression / fixed 各按模式取值（segments 单源）', () => {
    // variable：cell 单 field 段优先（即使列也有 field，也以单元格为准）
    const c1 = {
      ...control,
      columns: [{ field: 'name', title: '名称', width: 60 }],
      cells: [
        [{ segments: [{ kind: 'text', value: '名称' }] }],
        [{ segments: [{ kind: 'field', path: 'qty' }] }],
      ],
    } as unknown as Parameters<typeof buildTableModel>[0]['control']
    expect(dataCellText(c1, { data: { items: [{ name: 'A', qty: 7 }] } }, 0)).toBe('7')

    // expression：单 expr 段，scope 含 row / rowIndex
    const c2 = {
      ...control,
      columns: [{ field: 'name', title: '名称', width: 60 }],
      cells: [
        [{ segments: [{ kind: 'text', value: '名称' }] }],
        [{ segments: [{ kind: 'expr', src: 'row.qty * 2' }] }],
      ],
    } as unknown as Parameters<typeof buildTableModel>[0]['control']
    expect(dataCellText(c2, { data: { items: [{ qty: 3 }] } }, 0)).toBe('6')

    // fixed：单 text 段（即使列有 field 也不走绑定）
    const c3 = {
      ...control,
      columns: [{ field: 'name', title: '名称', width: 60 }],
      cells: [
        [{ segments: [{ kind: 'text', value: '名称' }] }],
        [{ segments: [{ kind: 'text', value: 'N/A' }] }],
      ],
    } as unknown as Parameters<typeof buildTableModel>[0]['control']
    expect(dataCellText(c3, { data: { items: [{ name: 'A' }] } }, 0)).toBe('N/A')
  })

  it('空 segments 数据样例行回落到列 field（不打断整列）', () => {
    // 单元格 segments=[] → dataCellText 返回 ''，列 field 在 cellFromColumn 已落到 cells[1]
    // 本用例验证：把 cells[1] 清空（segments=[]）后，dataCellText 不再兜底列
    // —— 列回退仅 staticCellText 负责（布局网格的 emptyRow 场景）
    const c = {
      ...control,
      columns: [{ field: 'qty', title: '数量', width: 60 }],
      cells: [
        [{ segments: [{ kind: 'text', value: '数量' }] }],
        [{ segments: [] }],
      ],
    } as unknown as Parameters<typeof buildTableModel>[0]['control']
    expect(dataCellText(c, { data: { items: [{ qty: 5 }] } }, 0)).toBe('')
  })

  it('表头/静态行三态：field 段 / expr 段（segments 单源）', () => {
    const c = {
      ...control,
      dataSource: '',
      headerRows: 1,
      staticRows: 1,
      cells: [
        // 表头：field 段绑 order.no
        [{ segments: [{ kind: 'field', path: 'order.no' }] }, { segments: [{ kind: 'text', value: '数量' }] }],
        // 静态尾行：expr 段插值合计
        [{ segments: [{ kind: 'expr', src: 'order.total' }] }, { segments: [{ kind: 'text', value: '' }] }],
      ],
    } as unknown as Parameters<typeof buildTableModel>[0]['control']
    const ctx = { data: { order: { no: 'NO-001', total: 5 } } }
    const model = buildTableModel({ control: c, ctx, measurer, widthMm: 100, heightMm: 50 })
    expect(model.headerRows[0]!.cells[0]!.text).toBe('NO-001')
    const staticRow = model.rows.find((r) => r.kind === 'static')
    expect(staticRow).toBeTruthy()
    expect(staticRow!.cells[0]!.text).toBe('5')
  })

  it('表头/静态行绑定 cell.field 应解析主表标量（回归：staticCellText 曾忽略 field）', () => {
    const c = {
      ...control,
      dataSource: '',
      headerRows: 1,
      staticRows: 1,
      cells: [
        [{ field: 'order.no' }, { text: '数量' }],
        [{ field: 'order.total' }, { text: '' }],
      ],
    } as unknown as Parameters<typeof buildTableModel>[0]['control']
    const ctx = { data: { order: { no: 'NO-001', total: 5 } } }
    const model = buildTableModel({ control: c, ctx, measurer, widthMm: 100, heightMm: 50 })
    // 表头单元格：绑定 order.no → 解析出主表标量（修复前为空）
    expect(model.headerRows[0]!.cells[0]!.text).toBe('NO-001')
    // 静态尾行单元格：绑定 order.total → 解析出 5
    const staticRow = model.rows.find((r) => r.kind === 'static')
    expect(staticRow).toBeTruthy()
    expect(staticRow!.cells[0]!.text).toBe('5')
  })

  // ★ Commit 4:RenderCell.parts + svgCache 命中
  it('svgCache 命中 → 段级 svg 替换占位 text 部分', () => {
    const c: TableControl = {
      id: 'tbl',
      type: 'table',
      left: 0,
      top: 0,
      width: 60,
      height: 30,
      dataSource: 'items',
      columns: [
        {
          field: 'qr',
          title: '码',
          width: 60,
        },
      ],
      cells: [
        // 表头行(0)
        [],
        // 数据样例行(1)
        [
          {
            segments: [{ kind: 'field', path: 'qr', format: { kind: 'qrcode', errorLevel: 'M' } }],
          },
        ],
      ],
    } as TableControl
    const ctx: EvalContext = { data: { items: [{ qr: 'ABC-123' }] } }
    const svgLookup = (_segIdx: number, path: string, value: string) =>
      path === 'qr' && value === 'ABC-123' ? '<svg>FAKE</svg>' : undefined
    const model = buildTableModel({
      control: c,
      ctx,
      measurer,
      widthMm: 60,
      heightMm: 30,
      svgLookup,
    })
    const dataRow = model.rows.find((r) => r.kind === 'data')!
    const cell = dataRow.cells[0]!
    expect(cell.parts).toBeDefined()
    const svgPart = cell.parts!.find((p) => p.kind === 'svg')
    expect(svgPart).toBeDefined()
    expect(svgPart!.kind === 'svg' && svgPart!.svg).toBe('<svg>FAKE</svg>')
  })

  it('未命中 svgCache → parts 含占位 text 但 svg 部分缺失(运行期仍可渲染)', () => {
    const c: TableControl = {
      id: 'tbl',
      type: 'table',
      left: 0,
      top: 0,
      width: 60,
      height: 30,
      dataSource: 'items',
      columns: [{ field: 'qr', title: '码', width: 60 }],
      cells: [
        [],
        [
          {
            segments: [{ kind: 'field', path: 'qr', format: { kind: 'qrcode', errorLevel: 'M' } }],
          },
        ],
      ],
    } as TableControl
    const ctx: EvalContext = { data: { items: [{ qr: 'XYZ' }] } }
    const model = buildTableModel({ control: c, ctx, measurer, widthMm: 60, heightMm: 30 })
    const dataRow = model.rows.find((r) => r.kind === 'data')!
    const cell = dataRow.cells[0]!
    expect(cell.parts).toBeDefined()
    // 没有 cache → 无 svg part,只有占位 text
    expect(cell.parts!.every((p) => p.kind !== 'svg')).toBe(true)
    expect(cell.parts!.some((p) => p.kind === 'text' && p.text === '')).toBe(true)
  })

  it('段级二维码 cell 行高 ≥ 8mm(不被压扁)', () => {
    const c: TableControl = {
      id: 'tbl',
      type: 'table',
      left: 0,
      top: 0,
      width: 60,
      height: 30,
      dataSource: 'items',
      columns: [{ field: 'qr', title: '码', width: 60 }],
      cells: [
        [],
        [
          {
            segments: [{ kind: 'field', path: 'qr', format: { kind: 'qrcode', errorLevel: 'M' } }],
          },
        ],
      ],
    } as TableControl
    const ctx: EvalContext = { data: { items: [{ qr: 'X' }] } }
    const svgLookup = (_segIdx: number, path: string, value: string) =>
      path === 'qr' && value === 'X' ? '<svg/>' : undefined
    // ★ PR-C:传 naturalDims(模拟预编码已完成)→ measurer 走 naturalHeightMm 路径
    //   无 naturalDims 时,默认兜底已由 PR-C 移除,行高退化为文本高度
    const naturalDims = new Map<string, import('./code-runtime-fallback').NaturalCodeDims>([
      ['items[].qr:X::M', { naturalWidthMm: 15, naturalHeightMm: 15, aspect: 1 }],
    ])
    const model = buildTableModel({
      control: c,
      ctx,
      measurer,
      widthMm: 60,
      heightMm: 30,
      svgLookup,
      naturalDims,
    })
    const dataRow = model.rows.find((r) => r.kind === 'data')!
    expect(dataRow.height).toBeGreaterThanOrEqual(8)
  })
})

describe('sliceTable —— 分页切片（含空尾片回归）', () => {
  function mkModel(rowCount: number): Model {
    return {
      control: { id: 't', type: 'table', options: { repeatHeader: true, repeatFooter: false } } as Model['control'],
      columns: [],
      columnWidths: [],
      headerRows: [{ kind: 'header', height: 8, cells: [] }],
      rows: Array.from({ length: rowCount }, (_, i) => ({
        kind: 'data',
        height: 8,
        dataIndex: i,
        cells: [],
      })) as Model['rows'],
      footerRows: [{ kind: 'summary', height: 8, cells: [{ text: '合计', align: 'left' }] }],
      dataRows: [],
      warnings: [],
      isLayoutGrid: false,
    } as Model
  }

  it('从 start=0 切片：取全部行，末片挂合计行', () => {
    const model = mkModel(3)
    const slice = sliceTable(model, { avail: 100, start: 0 })
    expect(slice.rows.length).toBe(3)
    expect(slice.footerRows.length).toBeGreaterThan(0) // 末片 + 空间充足 → 合计行
    expect(slice.isLast).toBe(true)
    expect(slice.nextStart).toBe(3)
  })

  it('空尾片（start 越界）不挂合计行，也不产出多余数据行', () => {
    const model = mkModel(3)
    const slice = sliceTable(model, { avail: 100, start: 3 })
    expect(slice.rows.length).toBe(0) // 关键回归：不再渲染第二个空表
    expect(slice.footerRows.length).toBe(0) // 关键回归：空尾片不再挂合计
    expect(slice.isLast).toBe(true)
    expect(slice.nextStart).toBe(3)
  })

  it('空间不足时本页少放，nextStart 后移（行预算含 0.2mm 边框，防渲染溢出压页脚）', () => {
    const model = mkModel(5)
    // 默认 borders:'all'：header 8+0.2、每行 8+0.2。avail=24 → budget=24-8.2=15.8，
    // 仅放得下 1 行（1×8.2=8.2≤15.8；第 2 行 16.4>15.8）——宁少排一行，不压页脚。
    const slice = sliceTable(model, { avail: 24, start: 0 })
    expect(slice.rows.length).toBe(1)
    expect(slice.nextStart).toBe(1)
    expect(slice.isLast).toBe(false)
  })
})

/* ------------------ 渲染高：边框吸附 vs 分页记账 ------------------ */

const PX_MM = 25.4 / 96
const NATURAL = 7.08625 // 9pt×1.35 + 2×1.2 内边距 + 2×0.2 边框
const SNAP_LAST = 2 * PX_MM - 0.4 // 末行多一条 border-bottom 的吸附增量

describe('renderedRowHeight —— 浏览器真实行高', () => {
  const row = (height: number, contentHeight?: number) => ({
    kind: 'data' as const,
    height,
    contentHeight,
    cells: [],
  })

  it('非逐行边框模式（none/outline/three-line）：行高原样返回', () => {
    expect(renderedRowHeight(row(8, 8), false, false)).toBe(8)
    expect(renderedRowHeight(row(8, 8), true, false)).toBe(8)
    expect(renderedRowHeight(row(6, 4), true, false)).toBe(6)
  })

  it('压缩行（height < NATURAL_H）：非末行渲染高 = height', () => {
    // renderer 用 compactCellStyle 把内容压进 height − 2×0.2 的格内
    expect(renderedRowHeight(row(6, 4), false, true)).toBe(6)
  })

  it('压缩行末行：多画 border-bottom，1px 边框比预留 0.2mm 宽 → +2×(1px−0.2mm)', () => {
    expect(renderedRowHeight(row(6, 4), true, true)).toBeCloseTo(6 + SNAP_LAST, 9)
  })

  it('空白行（contentHeight=0）：没有内容行盒，末行也不会被撑高', () => {
    expect(renderedRowHeight(row(6, 0), true, true)).toBe(6)
  })

  it('未压缩行（height ≥ NATURAL_H）：contentHeight + 边框，末行多 1px', () => {
    // auto 行高下 height === contentHeight（如多行文本行），DOM = content + border
    expect(renderedRowHeight(row(11, 11), false, true)).toBeCloseTo(11 + PX_MM, 9)
    expect(renderedRowHeight(row(11, 11), true, true)).toBeCloseTo(11 + 2 * PX_MM, 9)
  })

  it('未压缩行内容矮于 tr height：以 height 为准（DOM tr 高度下限）', () => {
    expect(renderedRowHeight(row(NATURAL + 0.5, 6.68), true, true)).toBe(NATURAL + 0.5)
    // 末行 +2px 仍顶不到 height → 仍是 height
    expect(renderedRowHeight(row(8, 7.0), true, true)).toBe(8)
  })
})

describe('sliceTable —— 返回真实渲染高（与 DOM 一致）', () => {
  function mkRenderModel(): Model {
    return {
      control: { id: 't', type: 'table', options: { borders: 'all' } } as Model['control'],
      columns: [],
      columnWidths: [],
      // 单行文本：压缩行，高 6.68（< NATURAL_H）
      headerRows: [{ kind: 'header', height: 6.68, contentHeight: 6.68, cells: [] }],
      // 两行数据：一条压缩单行 + 一条未压缩双行
      rows: [
        { kind: 'data', height: 6.68, contentHeight: 6.68, dataIndex: 0, cells: [] },
        { kind: 'data', height: 11, contentHeight: 11, dataIndex: 1, cells: [] },
      ] as Model['rows'],
      footerRows: [],
      dataRows: [{}, {}],
      warnings: [],
      isLayoutGrid: false,
    } as Model
  }

  it('逐行按渲染高累加：压缩行 = height，未压缩行 +1px，末行 +2px', () => {
    const slice = sliceTable(mkRenderModel(), { avail: 100, start: 0 })
    expect(slice.isLast).toBe(true)
    // 表头 6.68（压缩、非末行）+ 数据行1 6.68 + 数据行2（末行）11 + 2px
    expect(slice.height).toBeCloseTo(6.68 + 6.68 + 11 + 2 * PX_MM, 9)
    // 预算仍按 height + 0.2mm/行（保守），但返回高是 DOM 事实
    expect(slice.height).toBeLessThan(6.68 + 6.68 + 11 + 3 * 0.2 + 0.1)
  })

  it('borders=none：不修正边框吸附，高度 = 行高之和', () => {
    const model = mkRenderModel()
    model.control.options = { ...model.control.options, borders: 'none' }
    const slice = sliceTable(model, { avail: 100, start: 0 })
    expect(slice.height).toBeCloseTo(6.68 + 6.68 + 11, 9)
  })

  it('非末片：本片末行也有 border-bottom（tr:last-child）→ 按末行计', () => {
    // 表头 6.68+0.2 → 预算 7.02：放得下压缩行（6.88），放不下 11mm 的多行行
    const slice = sliceTable(mkRenderModel(), { avail: 13.9, start: 0 })
    expect(slice.isLast).toBe(false)
    expect(slice.rows).toHaveLength(1)
    // 表头 + 1 数据行，数据行是本片末行：6.68 + 6.68 + SNAP_LAST
    expect(slice.height).toBeCloseTo(6.68 + 6.68 + SNAP_LAST, 9)
  })
})

/* ----------------------- PR-B:cell 级别 cantSplit ----------------------- */

describe('sliceTable —— PR-B:整行不可切(纯 svg/image cell 触发)', () => {
  function mkRow(h: number, opts: { cantSplit?: boolean; partsKind?: 'svg' | 'image' | 'text-and-svg' }): RenderRow {
    let parts: RenderPart[]
    if (opts.partsKind === 'text-and-svg') {
      parts = [
        { kind: 'text', text: '前缀' },
        { kind: 'svg', svg: '<svg></svg>', meta: { display: { widthMm: 30, heightMm: 25 } } },
      ]
    } else if (opts.partsKind === 'image') {
      parts = [{ kind: 'image', src: 'data:image/png;base64,xxx' }]
    } else {
      // 默认 svg
      parts = [{ kind: 'svg', svg: '<svg></svg>', meta: { display: { widthMm: 30, heightMm: 25 } } }]
    }
    return {
      kind: 'data',
      height: h,
      dataIndex: 0,
      cantSplit: opts.cantSplit ? true : undefined,
      cells: [
        {
          text: '',
          align: 'left',
          parts,
          hasCode: opts.partsKind !== undefined ? true : undefined,
        } as RenderCell,
      ],
    } as RenderRow
  }

  function mkModel(rows: RenderRow[]): Model {
    return {
      control: { id: 't', type: 'table', options: { repeatHeader: true, repeatFooter: false } } as Model['control'],
      columns: [],
      columnWidths: [],
      headerRows: [{ kind: 'header', height: 8, cells: [] }],
      rows,
      footerRows: [],
      dataRows: [],
      warnings: [],
      isLayoutGrid: false,
    } as Model
  }

  it('纯 svg 行 + 超 budget → 整行下推,picked 不含此行 + ROW_HAS_CODE_NOTSPLIT 警告', () => {
    // 3 行: r1(8) r2(cantSplit, 8) r3(cantSplit, 8);avail=20 → budget=20-8.2=11.8
    // i=0: r1 picked (used=8.2)
    // i=1: r2 cantSplit=true + used+rowH=16.4 > 11.8 + picked.length>0 → emit NOTSPLIT, break
    const rows = [
      mkRow(8, {}),
      mkRow(8, { cantSplit: true, partsKind: 'svg' }),
      mkRow(8, { cantSplit: true, partsKind: 'svg' }),
    ]
    const slice = sliceTable(mkModel(rows), { avail: 20, start: 0 })
    expect(slice.rows.length).toBe(1) // 只 picked r1
    expect(slice.nextStart).toBe(1) // r2 是下一个要尝试的行(由 caller 再调一次)
    expect(slice.warnings.some((w) => w.code === 'ROW_HAS_CODE_NOTSPLIT')).toBe(true)
  })

  it('纯 image 行 + 超 budget → 整行下推 + ROW_HAS_CODE_NOTSPLIT', () => {
    const rows = [
      mkRow(8, {}),
      mkRow(8, { cantSplit: true, partsKind: 'image' }),
    ]
    const slice = sliceTable(mkModel(rows), { avail: 20, start: 0 })
    expect(slice.rows.length).toBe(1)
    expect(slice.warnings.some((w) => w.code === 'ROW_HAS_CODE_NOTSPLIT')).toBe(true)
  })

  it('混排 cell(text+svg) + 超 budget → 允许切(走默认 break),不发 NOTSPLIT 警告', () => {
    // 关键改进:混排不被连坐,不会浪费垂直空间
    const rows = [
      mkRow(8, {}),
      mkRow(8, { partsKind: 'text-and-svg' }), // cantSplit undefined(混排路径)
    ]
    const slice = sliceTable(mkModel(rows), { avail: 20, start: 0 })
    expect(slice.rows.length).toBe(1) // r1 picked, r2 走默认 break(无 NOTSPLIT)
    expect(slice.warnings.some((w) => w.code === 'ROW_HAS_CODE_NOTSPLIT')).toBe(false)
  })

  it('纯 svg 行 + rowH > req.avail → 强制放置 + ROW_TOO_TALL(死循环兜底)', () => {
    // picked.length=0 + cantSplit + rowH > req.avail 走原 force-place 路径
    const rows = [mkRow(150, { cantSplit: true, partsKind: 'svg' })]
    const slice = sliceTable(mkModel(rows), { avail: 100, start: 0 })
    expect(slice.rows.length).toBe(1)
    expect(slice.warnings.some((w) => w.code === 'ROW_TOO_TALL')).toBe(true)
    // 注意:force-place 不发 NOTSPLIT(避免双重警告)
    expect(slice.warnings.some((w) => w.code === 'ROW_HAS_CODE_NOTSPLIT')).toBe(false)
  })

  it('纯 svg 行正常 fit 到 budget → picked 正常,无警告', () => {
    const rows = [mkRow(8, { cantSplit: true, partsKind: 'svg' })]
    const slice = sliceTable(mkModel(rows), { avail: 100, start: 0 })
    expect(slice.rows.length).toBe(1)
    expect(slice.warnings.length).toBe(0)
  })
})

/* ----------------------- 合计行（options.summaryRow） ----------------------- */

function mkSummaryControl(opts: TableControl['options']): Parameters<typeof buildTableModel>[0]['control'] {
  return {
    id: 'tbl',
    type: 'table',
    left: 0,
    top: 0,
    width: 100,
    height: 50,
    dataSource: 'items',
    columns: [
      { field: 'name', title: '名称', width: 60, align: 'left' },
      { field: 'qty', title: '数量', width: 40, align: 'right' },
    ],
    options: opts,
  } as unknown as Parameters<typeof buildTableModel>[0]['control']
}

describe('buildTableModel —— 合计行（options.summaryRow）', () => {
  const measurer = createCjkMeasurer()

  it('求和：表尾合计行在聚合列显示总和，首列显示标签', () => {
    const ctx = { data: { items: [{ name: 'A', qty: 1 }, { name: 'B', qty: 2 }, { name: 'C', qty: 3 }] } }
    const model = buildTableModel({
      control: mkSummaryControl({ summaryRow: { type: 'sum', fields: ['qty'], label: '合计' } }),
      ctx,
      measurer,
      widthMm: 100,
      heightMm: 50,
    })
    expect(model.footerRows.length).toBe(1)
    const row = model.footerRows[0]!
    expect(row.kind).toBe('summary')
    expect(row.cells[0]!.text).toBe('合计')
    const qtyCell = row.cells.find((c) => c.text === '6')
    expect(qtyCell).toBeTruthy()
    expect(qtyCell!.bold).toBe(true)
    expect(qtyCell!.align).toBe('right')
  })

  it('计数：聚合列显示数据总行数', () => {
    const ctx = { data: { items: [{ name: 'A', qty: 1 }, { name: 'B', qty: 2 }, { name: 'C', qty: 3 }] } }
    const model = buildTableModel({
      control: mkSummaryControl({ summaryRow: { type: 'count', fields: ['qty'], label: '合计' } }),
      ctx,
      measurer,
      widthMm: 100,
      heightMm: 50,
    })
    const row = model.footerRows[0]!
    expect(row.cells.find((c) => c.text === '3')).toBeTruthy()
  })

  it('未配置合计行时不生成表尾', () => {
    const ctx = { data: { items: [{ name: 'A', qty: 1 }] } }
    const model = buildTableModel({
      control: mkSummaryControl({}),
      ctx,
      measurer,
      widthMm: 100,
      heightMm: 50,
    })
    expect(model.footerRows.length).toBe(0)
  })
})

describe('buildTableModel —— 分组小计（groupBy + summaryRow）', () => {
  const measurer = createCjkMeasurer()
  const control = {
    id: 'tbl',
    type: 'table',
    left: 0,
    top: 0,
    width: 100,
    height: 50,
    dataSource: 'items',
    groupBy: 'cat',
    columns: [
      { field: 'name', title: '名称', width: 60, align: 'left' },
      { field: 'qty', title: '数量', width: 40, align: 'right' },
    ],
    options: { summaryRow: { type: 'sum', fields: ['qty'], label: '合计' } },
  } as unknown as Parameters<typeof buildTableModel>[0]['control']

  it('按分组字段生成组头 + 每组小计 + 末尾总计', () => {
    const ctx = {
      data: {
        items: [
          { name: 'A', qty: 1, cat: 'x' },
          { name: 'B', qty: 2, cat: 'x' },
          { name: 'C', qty: 3, cat: 'y' },
        ],
      },
    }
    const model = buildTableModel({ control, ctx, measurer, widthMm: 100, heightMm: 50 })
    expect(model.rows.some((r) => r.kind === 'group')).toBe(true)
    const subs = model.rows.filter((r) => r.kind === 'subtotal')
    expect(subs.length).toBe(2)
    // 每组内求和：x=1+2=3，y=3，均显示 3
    expect(subs.every((s) => s.cells.find((c) => c.text === '3'))).toBe(true)
    // 末尾总计 = 1+2+3 = 6
    const total = model.footerRows.find((r) => r.kind === 'summary')
    expect(total?.cells.find((c) => c.text === '6')).toBeTruthy()
  })

  it('分组小计应用自定义标签与样式', () => {
    const ctx = {
      data: {
        items: [
          { name: 'A', qty: 1, cat: 'x' },
          { name: 'B', qty: 2, cat: 'x' },
        ],
      },
    }
    const model = buildTableModel({
      control: {
        id: 'tbl',
        type: 'table',
        left: 0,
        top: 0,
        width: 100,
        height: 50,
        dataSource: 'items',
        groupBy: 'cat',
        columns: [
          { field: 'name', title: '名称', width: 60, align: 'left' },
          { field: 'qty', title: '数量', width: 40, align: 'right' },
        ],
        options: {
          summaryRow: {
            type: 'sum',
            fields: ['qty'],
            label: '总计',
            subtotalLabel: '${key} 分组小计',
            subtotalStyle: { bold: true, backgroundColor: '#EEF3FF', color: '#c00' },
          },
        },
      } as unknown as Parameters<typeof buildTableModel>[0]['control'],
      ctx,
      measurer,
      widthMm: 100,
      heightMm: 50,
    })
    const subs = model.rows.filter((r) => r.kind === 'subtotal')
    expect(subs.length).toBe(1)
    expect(subs[0]!.cells[0]!.text).toBe('x 分组小计')
    // 整行套用 subtotalStyle（标签格也应带颜色）
    expect(subs[0]!.cells[0]!.color).toBe('#c00')
    expect(subs[0]!.cells[0]!.background).toBe('#EEF3FF')
    // 聚合列显示本组求和 1+2=3
    expect(subs[0]!.cells.find((c) => c.text === '3')).toBeTruthy()
  })

  it('自定义合计表达式在表尾生效（footer 显示求值结果）', () => {
    const ctx = { data: { items: [{ name: 'A', amount: 10 }, { name: 'B', amount: 20 }] } }
    const model = buildTableModel({
      control: {
        id: 'tbl',
        type: 'table',
        left: 0,
        top: 0,
        width: 100,
        height: 50,
        dataSource: 'items',
        // 首列为非聚合列（放标签），第二列为聚合列（放自定义求值结果）
        columns: [
          { field: 'name', title: '名称', width: 60, align: 'left' },
          { field: 'amount', title: '金额', width: 40, align: 'right' },
        ],
        options: {
          summaryRow: {
            type: 'custom',
            fields: ['amount'],
            label: '自定义合计',
            expression: 'sum.amount + 5',
          },
        },
      } as unknown as Parameters<typeof buildTableModel>[0]['control'],
      ctx,
      measurer,
      widthMm: 100,
      heightMm: 50,
    })
    expect(model.footerRows.length).toBe(1)
    const row = model.footerRows[0]!
    expect(row.kind).toBe('summary')
    expect(row.cells[0]!.text).toBe('自定义合计')
    // 聚合列显示 (10+20) + 5 = 35
    expect(row.cells.find((c) => c.text === '35')).toBeTruthy()
  })
})

describe('rowSpan 纵向合并渲染', () => {
  const measurer = createCjkMeasurer()

  it('布局网格：纵向合并时下方被吞单元格不进 cells，锚点带 rowSpan', () => {
    const control = {
      id: 'tbl',
      type: 'table',
      left: 0,
      top: 0,
      width: 100,
      height: 40,
      columns: [
        { title: 'A', width: 50 },
        { title: 'B', width: 50 },
      ],
      headerRows: 0,
      designRows: 2,
      cells: [
        [
          { rowSpan: 2, text: '合并' },
          { text: '右1' },
        ],
        [
          { text: '下左' },
          { text: '下右' },
        ],
      ],
      options: {},
    } as unknown as TableControl

    const model = buildTableModel({ control, ctx: { data: {} }, measurer, widthMm: 100, heightMm: 40 })
    expect(model.isLayoutGrid).toBe(true)
    // 第 0 行：锚点(合并, rowSpan=2) + 右1 → 2 个单元格
    expect(model.rows[0]!.cells.length).toBe(2)
    expect(model.rows[0]!.cells[0]!.rowSpan).toBe(2)
    // 第 1 行：被吞的"下左"不出现，只剩"下右" → 1 个单元格
    expect(model.rows[1]!.cells.length).toBe(1)
    expect(model.rows[1]!.cells[0]!.text).toBe('下右')
  })

  it('数据行模板的 rowSpan 被强制为 1（不跨记录）', () => {
    const control = {
      id: 'tbl',
      type: 'table',
      left: 0,
      top: 0,
      width: 100,
      height: 60,
      dataSource: 'items',
      columns: [
        { field: 'name', title: '名称', width: 50 },
        { field: 'qty', title: '数量', width: 50 },
      ],
      cells: [
        [{ text: '名称' }, { text: '数量' }],
        [{ rowSpan: 2, field: 'name' }, { field: 'qty' }],
      ],
      options: {},
    } as unknown as TableControl

    const ctx = { data: { items: [{ name: 'A', qty: 1 }, { name: 'B', qty: 2 }] } }
    const model = buildTableModel({ control, ctx, measurer, widthMm: 100, heightMm: 60 })
    // 每条数据行的首格不应带 rowSpan（避免跨记录合并）
    expect(model.rows.every((r) => r.cells[0]!.rowSpan === undefined)).toBe(true)
  })

  it('布局网格 rowSpan：合并组高=各行高之和，内容超高不撑行（差额记 contentHeight）', () => {
    const control = {
      id: 'tbl',
      type: 'table',
      left: 0,
      top: 0,
      width: 100,
      height: 6,
      columns: [
        { title: 'A', width: 50 },
        { title: 'B', width: 50 },
      ],
      headerRows: 0,
      designRows: 2,
      rowHeights: [3, 3],
      cells: [
        [
          { rowSpan: 2, text: '合并单元格内容很长需要换行显示' },
          { text: '右1' },
        ],
        [
          { text: '下左' },
          { text: '下右' },
        ],
      ],
      options: {},
    } as unknown as TableControl

    const model = buildTableModel({ control, ctx: { data: {} }, measurer, widthMm: 100, heightMm: 6 })
    const anchor = model.rows[0]!.cells[0]!
    expect(anchor.rowSpan).toBe(2)
    const measured = measurer.measure(anchor.text, {
      fontSize: anchor.fontSize ?? 9,
      fontWeight: anchor.bold ? 'bold' : 'normal',
      widthMm: 50 - 4,
    })
    const required = measured.heightMm + 2 * 1.2
    // 用户语义：合并单元格不反向改变行高 —— 布局网格行高保持设计值
    expect(model.rows.map((r) => r.height)).toEqual([3, 3])
    // 内容仍高于合并组：超出部分的差额记到锚行 contentHeight（分页预算与 DOM 总高一致）
    expect(model.rows[0]!.contentHeight).toBeGreaterThanOrEqual(3 + (required - 6) - 1e-6)
    expect(model.rows[1]!.height).toBeGreaterThan(0)
  })

  it('固定行高 + rowSpan 内二维码：合并组高不变，svg 等比例 clamp 进组高', () => {
    const control = {
      id: 'tbl',
      type: 'table',
      left: 0,
      top: 0,
      width: 100,
      height: 12,
      columns: [
        { title: 'A', width: 50 },
        { title: 'B', width: 50 },
      ],
      headerRows: 0,
      designRows: 4,
      rowHeights: [3, 3, 3, 3],
      cells: [
        [
          {
            rowSpan: 3,
            segments: [
              {
                kind: 'field',
                path: 'barcode',
                format: {
                  kind: 'qrcode',
                  errorLevel: 'M',
                  display: { scaleFactor: 0.5, fitMode: 'auto' },
                },
              },
            ],
          },
          { text: '右1' },
        ],
        [{ text: '下左2' }, { text: '右2' }],
        [{ text: '下左3' }, { text: '右3' }],
        [{ text: '下左4' }, { text: '右4' }],
      ],
      options: { rowHeightMode: 'fixed', rowHeight: 3 },
    } as unknown as TableControl

    const ctx = { data: { barcode: '20261ASD125_0041' } }
    const svgLookup = (_i: number, path: string, value: string) =>
      path === 'barcode' && value === '20261ASD125_0041'
        ? '<svg viewBox="0 0 30 30"></svg>'
        : undefined
    const naturalDims = new Map<string, import('./code-runtime-fallback').NaturalCodeDims>([
      ['barcode:20261ASD125_0041::M', { naturalWidthMm: 30, naturalHeightMm: 30, aspect: 1 }],
    ])
    const model = buildTableModel({
      control,
      ctx,
      measurer,
      widthMm: 100,
      heightMm: 12,
      svgLookup,
      naturalDims,
    })
    // 用户复现模板：二维码 15mm > 合并组 9mm —— 行高必须保持设计值，不能被撑大
    expect(model.rows.map((r) => r.height)).toEqual([3, 3, 3, 3])
    const anchor = model.rows[0]!.cells[0]!
    expect(anchor.rowSpan).toBe(3)
    const svg = anchor.parts?.find((p) => p.kind === 'svg')
    expect(svg?.kind === 'svg').toBe(true)
    if (svg?.kind === 'svg') {
      // 组高 9 − 上下 padding 2.4 = 6.6；clamp 保持正方形比例
      expect(svg.meta?.clampedH).toBeCloseTo(6.6, 2)
      expect(svg.meta?.clampedW).toBeCloseTo(6.6, 2)
    }
    expect(model.warnings.some((w) => w.code === 'ROWSPAN_TRUNCATED')).toBe(false)
  })

  it('rowSpan 跨行区（表头→正文）→ 收敛到表头剩余行并告警 ROWSPAN_TRUNCATED', () => {
    const control = {
      id: 'tbl',
      type: 'table',
      left: 0,
      top: 0,
      width: 100,
      height: 9,
      dataSource: 'items',
      columns: [
        { title: '名称', field: 'name', width: 50 },
        { title: '数量', field: 'qty', width: 50 },
      ],
      headerRows: 1,
      cells: [
        // 表头锚点跨 2 行（跨进正文区）——数据表按行区分段归一化时应被收敛
        [{ rowSpan: 2, text: '表头跨行' }, { text: '数量' }],
        [{ field: 'name' }, { field: 'qty' }],
      ],
      options: { rowHeightMode: 'fixed', rowHeight: 3 },
    } as unknown as TableControl

    const ctx = { data: { items: [{ name: 'A', qty: 1 }] } }
    const model = buildTableModel({ control, ctx, measurer, widthMm: 100, heightMm: 9 })
    expect(model.headerRows[0]!.cells[0]!.rowSpan).toBeUndefined()
    expect(model.warnings.some((w) => w.code === 'ROWSPAN_TRUNCATED')).toBe(true)
  })

  it('textOverflow="shrink"：固定行高下按「单行放下」自动缩小字号（不折行）', () => {
    // 18 个 CJK ≈ 57mm @9pt > 可用宽 36mm → 9pt 会折成 2 行；shrink 需缩小到能单行的字号
    const text = '供：某某某某某某某某某某某某某某某某'
    const control = {
      id: 'tbl',
      type: 'table',
      left: 0,
      top: 0,
      width: 40,
      height: 7,
      columns: [{ title: 'A', width: 40 }],
      headerRows: 0,
      designRows: 1,
      rowHeights: [7],
      cells: [[{ text, textOverflow: 'shrink' }]],
      options: { rowHeightMode: 'fixed', rowHeight: 7 },
    } as unknown as TableControl

    const model = buildTableModel({ control, ctx: { data: {} }, measurer, widthMm: 40, heightMm: 7 })
    expect(model.rows[0]!.height).toBe(7)
    const cell = model.rows[0]!.cells[0]!
    expect(cell.fontSize).toBeDefined()
    expect(cell.fontSize!).toBeLessThan(9)
    // 选出的字号必须在单元格可用宽内单行放下（没有任何自动折行）
    const m = measurer.measure(text, { fontSize: cell.fontSize!, widthMm: 40 - 2 * 2 })
    expect(m.lines).toBe(1)
    // 内容高按单行记账：不能按折行高把 7mm 行虚增
    expect(model.rows[0]!.contentHeight!).toBeLessThanOrEqual(7 + 1e-6)
  })

  it('textOverflow="shrink"：基础字号就能单行放下时不改字号', () => {
    const control = {
      id: 'tbl',
      type: 'table',
      left: 0,
      top: 0,
      width: 40,
      height: 7,
      columns: [{ title: 'A', width: 40 }],
      headerRows: 0,
      designRows: 1,
      rowHeights: [7],
      cells: [[{ text: '短文本', textOverflow: 'shrink' }]],
      options: { rowHeightMode: 'fixed', rowHeight: 7 },
    } as unknown as TableControl

    const model = buildTableModel({ control, ctx: { data: {} }, measurer, widthMm: 40, heightMm: 7 })
    expect(model.rows[0]!.cells[0]!.fontSize).toBeUndefined()
    expect(model.rows[0]!.contentHeight!).toBeLessThanOrEqual(7 + 1e-6)
  })

  it('textOverflow="shrink"：2pt 仍放不下 → 锁 2pt，内容高仍按单行记账', () => {
    const text = '很'.repeat(200)
    const control = {
      id: 'tbl',
      type: 'table',
      left: 0,
      top: 0,
      width: 20,
      height: 7,
      columns: [{ title: 'A', width: 20 }],
      headerRows: 0,
      designRows: 1,
      rowHeights: [7],
      cells: [[{ text, textOverflow: 'shrink' }]],
      options: { rowHeightMode: 'fixed', rowHeight: 7 },
    } as unknown as TableControl

    const model = buildTableModel({ control, ctx: { data: {} }, measurer, widthMm: 20, heightMm: 7 })
    const cell = model.rows[0]!.cells[0]!
    expect(cell.fontSize).toBe(2)
    // 渲染端白空格:pre + overflow:hidden → 超出部分水平裁切，不折行、不撑高
    expect(model.rows[0]!.contentHeight!).toBeLessThanOrEqual(7 + 1e-6)
  })

  it('textOverflow="shrink" 仅固定行高生效：auto 模式仍按折行计高、不改字号', () => {
    const text = '供：某某某某某某某某某某某某某某某某'
    const control = {
      id: 'tbl',
      type: 'table',
      left: 0,
      top: 0,
      width: 40,
      height: 7,
      columns: [{ title: 'A', width: 40 }],
      headerRows: 0,
      designRows: 1,
      rowHeights: [7],
      cells: [[{ text, textOverflow: 'shrink' }]],
      options: { rowHeightMode: 'auto' },
    } as unknown as TableControl

    const model = buildTableModel({ control, ctx: { data: {} }, measurer, widthMm: 40, heightMm: 7 })
    expect(model.rows[0]!.cells[0]!.fontSize).toBeUndefined()
    // 9pt、36mm 可用宽下 18 个 CJK 折成 2 行 ≈ 10.97mm
    expect(model.rows[0]!.contentHeight!).toBeGreaterThan(7)
  })

  it('用户复现：段绑定「供：supplierCode」长值 + shrink，固定 7mm 行内单行放下、不撑行', () => {
    const supplierCode = 'GYS-2024-CHENGDU-MINGXING-KEJI-YOUXIAN-GONGSI'
    const control = {
      id: 'tbl',
      type: 'table',
      left: 0,
      top: 0,
      width: 77,
      height: 7,
      columns: [
        { title: '列 1', width: 47 },
        { title: '列 2', width: 69 },
        { title: '列 3', width: 60 },
      ],
      headerRows: 0,
      designRows: 1,
      rowHeights: [7],
      cells: [
        [
          { segments: [{ kind: 'text', value: '物料名称：' }], style: { fontSize: 9 } },
          { segments: [{ kind: 'field', path: 'itemName' }], textOverflow: 'shrink' },
          {
            segments: [
              { kind: 'text', value: '供：' },
              { kind: 'field', path: 'supplierCode' },
            ],
            textOverflow: 'shrink',
          },
        ],
      ],
      options: { rowHeightMode: 'fixed', rowHeight: 7 },
    } as unknown as TableControl
    const ctx = {
      data: { itemName: '电池模组', supplierCode },
    } as unknown as EvalContext

    const model = buildTableModel({ control, ctx, measurer, widthMm: 77, heightMm: 7 })
    expect(model.rows[0]!.height).toBe(7)
    const supplyCell = model.rows[0]!.cells[2]!
    // 段值已解析进 cell.text
    expect(supplyCell.text).toContain(supplierCode)
    expect(supplyCell.fontSize).toBeDefined()
    expect(supplyCell.fontSize!).toBeLessThan(9)
    // 列 2 归一化宽 = 69/176×77 ≈ 30.19mm，可用宽 = −2×2mm；选出的字号必须单行放下
    const availW = (69 / 176) * 77 - 2 * 2
    const m = measurer.measure(supplyCell.text!, { fontSize: supplyCell.fontSize!, widthMm: availW })
    expect(m.lines).toBe(1)
    // 不按折行高虚增：内容高不超过固定行高
    expect(model.rows[0]!.contentHeight!).toBeLessThanOrEqual(7 + 1e-6)
  })

  it('textOverflow="clip"：写 clipHeightMm=行高，内容高按行高封顶且不撑行', () => {
    const control = {
      id: 'tbl',
      type: 'table',
      left: 0,
      top: 0,
      width: 40,
      height: 6,
      columns: [{ title: 'A', width: 40 }],
      headerRows: 0,
      designRows: 2,
      rowHeights: [3, 3],
      cells: [
        [{ text: '非常长的一段字段值超出单元格后应该被裁掉不显示', textOverflow: 'clip' }],
        [{ text: '第二行' }],
      ],
      options: { rowHeightMode: 'fixed', rowHeight: 3 },
    } as unknown as TableControl

    const model = buildTableModel({ control, ctx: { data: {} }, measurer, widthMm: 40, heightMm: 6 })
    expect(model.rows.map((r) => r.height)).toEqual([3, 3])
    expect(model.rows[0]!.cells[0]!.clipHeightMm).toBe(3)
    expect(model.rows[0]!.contentHeight!).toBeLessThanOrEqual(3 + 1e-6)
  })

  it('rowSpanHeight="model" 保留旧模型（行高不展开）', () => {
    const control = {
      id: 'tbl',
      type: 'table',
      left: 0,
      top: 0,
      width: 100,
      height: 6,
      columns: [
        { title: 'A', width: 50 },
        { title: 'B', width: 50 },
      ],
      headerRows: 0,
      designRows: 2,
      rowHeights: [3, 3],
      cells: [
        [{ rowSpan: 2, text: '合并单元格内容很长需要换行显示' }, { text: '右1' }],
        [{ text: '下左' }, { text: '下右' }],
      ],
      options: {},
    } as unknown as TableControl

    const model = buildTableModel({
      control,
      ctx: { data: {} },
      measurer,
      widthMm: 100,
      heightMm: 6,
      rowSpanHeight: 'model',
    })
    expect(model.rows.map((r) => r.height)).toEqual([3, 3])
  })

  it('vMerge + colSpan：按列下标映射到压缩后的 cells', () => {
    const control = {
      id: 'tbl',
      type: 'table',
      left: 0,
      top: 0,
      width: 100,
      height: 40,
      dataSource: 'items',
      columns: [
        { id: 'colA', field: 'name', title: '名称', width: 25 },
        { id: 'colB', field: 'unused', title: '', width: 25 },
        { id: 'colC', field: 'qty', title: '数量', width: 50 },
      ],
      headerRows: 1,
      cells: [
        [{ text: '名称' }, { text: '' }, { text: '数量' }],
        [{ colSpan: 2, field: 'name' }, {}, { field: 'qty' }],
      ],
      options: { vMerge: { columns: ['colC'] } },
    } as unknown as TableControl

    const ctx = {
      data: {
        items: [
          { name: 'A', qty: 1 },
          { name: 'A', qty: 1 },
          { name: 'B', qty: 2 },
        ],
      },
    }
    const model = buildTableModel({ control, ctx, measurer, widthMm: 100, heightMm: 40 })
    expect(model.rows).toHaveLength(3)
    // 数据模板首格 colSpan=2 → cells 被压缩为 2 格，vMerge 的 qty 列是 cells[1]
    expect(model.rows[0]!.cells).toHaveLength(2)
    expect(model.rows[0]!.cells[1]!.text).toBe('1')
    expect(model.rows[0]!.cells[1]!.rowSpan).toBe(2)
    expect(model.rows[1]!.cells[1]!.consumed).toBe(true)
    expect(model.rows[2]!.cells[1]!.rowSpan).toBeUndefined()
  })
})

describe('buildTableModel —— 内嵌 data（与 dataSource 字段解耦）', () => {
  const measurer = createCjkMeasurer()

  it('无 dataSource、带 data 时按内嵌数据生成数据行并解析字段', () => {
    const control = {
      id: 'tbl',
      type: 'table',
      left: 0,
      top: 0,
      width: 100,
      height: 50,
      // 注意：这里刻意不设置 dataSource
      columns: [
        { title: '名称', field: 'items[].name', width: 50 },
        { title: '数量', field: 'items[].qty', width: 50 },
      ],
      headerRows: 1,
      data: [
        { name: 'A', qty: 1 },
        { name: 'B', qty: 2 },
      ],
      options: { pageRows: 'auto', repeatHeader: true, borders: 'all' },
    } as unknown as TableControl

    // 全局 ctx 里没有任何 items，证明数据完全来自 control.data
    const ctx = { data: {} } as unknown as EvalContext
    const model = buildTableModel({ control, ctx, measurer, widthMm: 100, heightMm: 50 })
    expect(model.rows).toHaveLength(2)
    expect(model.rows[0]!.cells[0]!.text).toBe('A')
    expect(model.rows[1]!.cells[1]!.text).toBe('2')
    // 表头来自 columns.title
    expect(model.headerRows[0]!.cells[0]!.text).toBe('名称')
  })

  it('isDataTable 对内嵌 data 返回 true（供 analyzeBody 识别为分页流表）', () => {
    const withData = {
      id: 't',
      type: 'table',
      columns: [],
      data: [{ a: 1 }],
    } as unknown as TableControl
    expect(isDataTable(withData)).toBe(true)
    const empty = {
      id: 't2',
      type: 'table',
      columns: [],
      data: [],
    } as unknown as TableControl
    expect(isDataTable(empty)).toBe(false)
  })
})

describe('sliceTable —— 分页聚合（本页合计 / 总计 / 大写金额）', () => {
  const measurer = createCjkMeasurer()
  const amountCol = 1

  function mkSeededTable(): Model {
    const control = {
      id: 't',
      type: 'table',
      left: 0,
      top: 0,
      width: 180,
      height: 50,
      dataSource: 'items',
      columns: [
        { title: '名称', field: 'items[].name', width: 120, align: 'left', headerAlign: 'center' },
        { title: '金额', field: 'items[].amount', width: 60, align: 'right', headerAlign: 'center' },
      ],
      // 10 行内嵌数据，金额 10,20,...,100（全表合计 550）
      data: Array.from({ length: 10 }, (_, i) => ({ name: 'x' + (i + 1), amount: (i + 1) * 10 })),
      options: { repeatHeader: true, repeatFooter: false, pageRows: 2 } as TableControl['options'],
    } as unknown as TableControl
    const seeded = seedSummaryTail(control, { numericColumns: [amountCol], moneyColumn: amountCol, capital: true })
    return buildTableModel({ control: seeded, ctx: {} as EvalContext, measurer, widthMm: 180, heightMm: 50 })
  }

  function sliceAll(model: Model): ReturnType<typeof sliceTable>[] {
    const out: ReturnType<typeof sliceTable>[] = []
    let start = 0
    for (let p = 0; p < 20; p++) {
      const s = sliceTable(model, { avail: 1000, start })
      out.push(s)
      if (s.isLast) break
      start = s.nextStart
    }
    return out
  }

  const num = (t: string | undefined): number => Number((t ?? '').replace(/,/g, ''))

  it('每页本页合计 = 本页数据行之和；非末页不出现总计 / 大写金额', () => {
    const slices = sliceAll(mkSeededTable())
    expect(slices.length).toBe(5) // 10 行 / 每页 2 行
    slices.forEach((s, p) => {
      const subtotal = s.footerRows.find((r) => r.kind === 'subtotal')
      expect(subtotal, `第 ${p + 1} 页应有本页合计`).toBeTruthy()
      const pageSum = num(subtotal!.cells[amountCol]!.text)
      const expected = (p * 2 + 1) * 10 + (p * 2 + 2) * 10
      expect(pageSum).toBe(expected)
      if (p < slices.length - 1) {
        expect(s.footerRows.some((r) => r.footerKind === 'grandTotal')).toBe(false)
        expect(s.footerRows.some((r) => r.footerKind === 'capital')).toBe(false)
      }
    })
  })

  it('末页出现总计（全表之和=550）与大写金额（伍佰伍拾元整）；末页本页合计=末页本页之和', () => {
    const slices = sliceAll(mkSeededTable())
    const last = slices[slices.length - 1]!
    const total = last.footerRows.find((r) => r.footerKind === 'grandTotal')
    const cap = last.footerRows.find((r) => r.footerKind === 'capital')
    expect(total, '末页应有总计').toBeTruthy()
    expect(cap, '末页应有大写金额').toBeTruthy()
    expect(num(total!.cells[amountCol]!.text)).toBe(550) // 10+20+...+100
    expect(cap!.cells[amountCol]!.text).toBe('伍佰伍拾元整')
    // 末页本页合计 = 末页本页数据（第 9、10 行 90+100）
    const subtotal = last.footerRows.find((r) => r.kind === 'subtotal')
    expect(num(subtotal!.cells[amountCol]!.text)).toBe(190)
  })
})

/* ============= P0-2 fixBottomRows 按纸张补空行 ============= */

describe('sliceTable —— P0-2 fixBottomRows 按纸张补空行', () => {
  // 100mm avail + 30mm 表头 = 70mm 给数据/补空
  // 数据行高 8mm → fill 模式应填 ~8 行
  // 补空行高 = max(6, avgDataRowHeight(实际数据行))
  function baseControl(opts: Partial<TableControl['options']> = {}): TableControl {
    return {
      id: 'tbl-fb',
      type: 'table',
      left: 0,
      top: 0,
      width: 100,
      height: 50,
      columns: [
        { title: '序号', expression: '{{rowIndex + 1}}', width: 20 },
        { title: '金额', field: 'amount', width: 40 },
        { title: '名称', field: 'name', width: 40 },
      ],
      options: { borders: 'all', repeatHeader: true, repeatFooter: false, ...opts },
      dataSource: 'items',
    } as unknown as TableControl
  }

  it('fill 模式：中间页被数据行填满，剩余不足一行时保留自然留白（数据行原样保留）', () => {
    const control = baseControl({ fixBottomRows: 'fill' })
    const items = Array.from({ length: 20 }, (_, i) => ({ amount: 10 + i, name: `n${i}` }))
    const ctx: EvalContext = {
      rows: items,
      data: { items },
      pageIndex: 1,
      pageCount: 3,
    }
    const model = buildTableModel({ control, ctx, measurer: createCjkMeasurer() })
    // avail 100mm：数据行贪心填到页底，剩余 < blankH（不足一整行）→ 不补空也不替换数据行
    const slice = sliceTable(model, { avail: 100, start: 0 })
    const dataCount = slice.rows.filter((r) => r.kind === 'data').length
    expect(dataCount).toBeGreaterThan(0)
    expect(slice.isLast).toBe(false)
    expect(slice.rows.filter((r) => r.kind === 'blank').length).toBe(0)
    // 所有放下的数据行连续消费，nextStart 指向下一行（不跳过）
    expect(slice.nextStart).toBe(dataCount)
  })

  it('末页也补空：单页凭证场景下 fill 模式按可用空间补空', () => {
    const control = baseControl({ fixBottomRows: 'fill' })
    const items = Array.from({ length: 3 }, (_, i) => ({ amount: i, name: `n${i}` }))
    const ctx: EvalContext = {
      rows: items,
      data: { items },
      pageIndex: 1,
      pageCount: 1,
      measure: { width: 80, text: () => ({ width: 0, height: 8 }) },
    }
    const model = buildTableModel({ control, ctx, measurer: createCjkMeasurer() })
    // avail 远大于数据+合计高 → 触发补空（凭证场景：把表格块延展至页面底部，供手写留白）
    const slice = sliceTable(model, { avail: 200, start: 0 })
    expect(slice.isLast).toBe(true)
    expect(slice.rows.filter((r) => r.kind === 'blank').length).toBeGreaterThan(0)
  })

  it('{ count: 5 }：固定补空 5 行 blank（数据行原样保留，不让位）', () => {
    const control = baseControl({ fixBottomRows: { count: 5 } })
    const items = Array.from({ length: 20 }, (_, i) => ({ amount: i, name: `n${i}` }))
    const ctx: EvalContext = {
      rows: items,
      data: { items },
      pageIndex: 1,
      pageCount: 3,
      measure: { width: 80, text: () => ({ width: 0, height: 8 }) },
    }
    const model = buildTableModel({ control, ctx, measurer: createCjkMeasurer() })
    // avail 设大一些，让 picked 数据行（≈ 20×6.69+5=138.8）后还能放下 5 个 blank
    const slice = sliceTable(model, { avail: 300, start: 0 })
    const blankCount = slice.rows.filter((r) => r.kind === 'blank').length
    // count 模式：每片都补 N=5 行 blank（只要 N ≤ floor(remainBudget/blankH)）
    expect(blankCount).toBe(5)
  })

  it('{ count: 100 } 超出可用：裁剪到能放下的最多行数（不丢数据）', () => {
    const control = baseControl({ fixBottomRows: { count: 100 } })
    const items = Array.from({ length: 20 }, (_, i) => ({ amount: i, name: `n${i}` }))
    const ctx: EvalContext = {
      rows: items,
      data: { items },
      pageIndex: 1,
      pageCount: 3,
      measure: { width: 80, text: () => ({ width: 0, height: 8 }) },
    }
    const model = buildTableModel({ control, ctx, measurer: createCjkMeasurer() })
    const slice = sliceTable(model, { avail: 300, start: 0 })
    const blankCount = slice.rows.filter((r) => r.kind === 'blank').length
    const dataCount = slice.rows.filter((r) => r.kind === 'data').length
    expect(blankCount).toBeLessThan(100) // 100 放不下，被裁剪
    expect(dataCount).toBeGreaterThan(0) // 数据行不丢
  })

  it('{ count: 0 }：0 行 blank（合法，验证 picked 中无 blank）', () => {
    const control = baseControl({ fixBottomRows: { count: 0 } })
    const items = Array.from({ length: 10 }, (_, i) => ({ amount: i, name: `n${i}` }))
    const ctx: EvalContext = {
      rows: items,
      data: { items },
      pageIndex: 1,
      pageCount: 3,
      measure: { width: 80, text: () => ({ width: 0, height: 8 }) },
    }
    const model = buildTableModel({ control, ctx, measurer: createCjkMeasurer() })
    const slice = sliceTable(model, { avail: 300, start: 0 })
    expect(slice.rows.filter((r) => r.kind === 'blank').length).toBe(0)
  })

  it('fixBottomMargin：减量补空（mm 留白预留）', () => {
    const control = baseControl({ fixBottomRows: 'fill', fixBottomMargin: 10 })
    const items = Array.from({ length: 20 }, (_, i) => ({ amount: i, name: `n${i}` }))
    const ctx: EvalContext = {
      rows: items,
      data: { items },
      pageIndex: 1,
      pageCount: 3,
      measure: { width: 80, text: () => ({ width: 0, height: 8 }) },
    }
    const model = buildTableModel({ control, ctx, measurer: createCjkMeasurer() })
    const sliceFull = sliceTable(
      buildTableModel({ control: baseControl({ fixBottomRows: 'fill' }), ctx, measurer: createCjkMeasurer() }),
      { avail: 100, start: 0 },
    )
    const sliceMargin = sliceTable(model, { avail: 100, start: 0 })
    // 有 margin 的 blank 行更少
    expect(sliceMargin.rows.filter((r) => r.kind === 'blank').length).toBeLessThanOrEqual(
      sliceFull.rows.filter((r) => r.kind === 'blank').length,
    )
  })

  it('与 pageRows 数字互斥：pageRows 优先，warning PAGE_ROWS_CONFLICT', () => {
    const control = baseControl({ fixBottomRows: 'fill', pageRows: 5 })
    const items = Array.from({ length: 20 }, (_, i) => ({ amount: i, name: `n${i}` }))
    const ctx: EvalContext = {
      rows: items,
      data: { items },
      pageIndex: 1,
      pageCount: 3,
      measure: { width: 80, text: () => ({ width: 0, height: 8 }) },
    }
    const model = buildTableModel({ control, ctx, measurer: createCjkMeasurer() })
    const slice = sliceTable(model, { avail: 200, start: 0 })
    expect(slice.warnings.some((w) => w.code === 'PAGE_ROWS_CONFLICT')).toBe(true)
    // pageRows 决定 5 行；fixBottomRows 被忽略
    expect(slice.rows.length).toBe(5)
    expect(slice.rows.filter((r) => r.kind === 'blank').length).toBe(0)
  })

  it('fixBottomRows=off：完全无补空', () => {
    const control = baseControl({ fixBottomRows: 'off' })
    const items = Array.from({ length: 20 }, (_, i) => ({ amount: i, name: `n${i}` }))
    const ctx: EvalContext = {
      rows: items,
      data: { items },
      pageIndex: 1,
      pageCount: 3,
      measure: { width: 80, text: () => ({ width: 0, height: 8 }) },
    }
    const model = buildTableModel({ control, ctx, measurer: createCjkMeasurer() })
    const slice = sliceTable(model, { avail: 100, start: 0 })
    expect(slice.rows.filter((r) => r.kind === 'blank').length).toBe(0)
  })

  // ★ 回归：剩余预算不足一整行 blank 时，绝不能让位（把数据行换成 blank）。
  // 旧实现 fill 模式会把页尾数据行原地替换成同高 blank 行，i 未回退，
  // 下一页从被替换行的后一行开始 → 该数据行永久丢失（YiFu 报告：上页空两行、下页跳过一行）。
  // 现语义：放不下一整行 blank 就保留 < blankH 的自然留白，数据行原样保留。
  it('fill 紧预算：不替换数据行（不丢行、不补 blank、nextStart 正常推进）', () => {
    const control = baseControl({ fixBottomRows: 'fill' })
    const items = Array.from({ length: 3 }, (_, i) => ({ amount: i, name: `n${i}` }))
    const ctx: EvalContext = {
      rows: items,
      data: { items },
      pageIndex: 1,
      pageCount: 1,
      measure: { width: 80, text: () => ({ width: 0, height: 8 }) },
    }
    const model = buildTableModel({ control, ctx, measurer: createCjkMeasurer() })
    // 实测行高 6.69mm。avail=30mm：3 数据(≈23) + header(≈5) = ≈28，remain ≈ 2 < blankH(6.69)
    const slice = sliceTable(model, { avail: 30, start: 0 })
    expect(slice.isLast).toBe(true)
    expect(slice.nextStart).toBe(3) // 三行全部被消费，数据行不会回流到下一页
    expect(slice.rows.filter((r) => r.kind === 'data').length).toBe(3)
    expect(slice.rows.filter((r) => r.kind === 'blank').length).toBe(0)
  })

  it('fill 紧预算 + 多行数据：最后一行不被换成 blank，nextStart 指向下一行', () => {
    const control = baseControl({ fixBottomRows: 'fill' })
    const items = Array.from({ length: 20 }, (_, i) => ({ amount: i, name: `n${i}` }))
    const ctx: EvalContext = {
      rows: items,
      data: { items },
      pageIndex: 1,
      pageCount: 3,
      measure: { width: 80, text: () => ({ width: 0, height: 8 }) },
    }
    const model = buildTableModel({ control, ctx, measurer: createCjkMeasurer() })
    // avail=30mm：只放得下 ~3 行，remain < blankH → 不补空，但也不能替换掉任何数据行
    const slice = sliceTable(model, { avail: 30, start: 0 })
    expect(slice.isLast).toBe(false)
    const dataCount = slice.rows.filter((r) => r.kind === 'data').length
    expect(dataCount).toBeGreaterThan(0)
    expect(slice.rows.filter((r) => r.kind === 'blank').length).toBe(0)
    // 本片放下的数据行 = 0..dataCount-1，nextStart 必须是 dataCount（下一行不被跳过）
    expect(slice.nextStart).toBe(dataCount)
  })

  // 回归：{ count: N } 模式 —— 即使 remainBudget < blankH，也不补空、不动数据行。
  it('{ count: 2 } 紧 avail：数据行原样保留（nextStart === 数据行数）', () => {
    const control = baseControl({ fixBottomRows: { count: 2 } })
    const items = Array.from({ length: 3 }, (_, i) => ({ amount: i, name: `n${i}` }))
    const ctx: EvalContext = {
      rows: items,
      data: { items },
      pageIndex: 1,
      pageCount: 1,
      measure: { width: 80, text: () => ({ width: 0, height: 8 }) },
    }
    const model = buildTableModel({ control, ctx, measurer: createCjkMeasurer() })
    // 行高实测 6.69mm。avail=30mm：3 数据(≈23) + header(≈5) = ≈28，remain ≈ 2 < blankH(6.69)
    // → 放不下一整行 blank，数据行原样保留
    const slice = sliceTable(model, { avail: 30, start: 0 })
    const dataInSlice = slice.rows.filter((r) => r.kind === 'data').length
    // 数据行不丢：nextStart 与数据行数一致（不向下一页让位）
    expect(slice.nextStart).toBe(dataInSlice)
    // remainBudget 太小放不下 N=2 行 blank → 裁剪到 0（仍是合法输出）
    const blankCount = slice.rows.filter((r) => r.kind === 'blank').length
    expect(blankCount).toBeLessThanOrEqual(2)
  })
})

describe('buildBlankPlans —— 补空行生成', () => {
  it('count=0 返回空数组', async () => {
    const { buildBlankPlans } = await import('./group-engine')
    expect(buildBlankPlans(0, 8, [30, 30, 40])).toEqual([])
  })

  it('生成 N 行，每行 cells 数 = 列数（与 colWidths 对齐）', async () => {
    const { buildBlankPlans } = await import('./group-engine')
    const rows = buildBlankPlans(3, 8, [30, 30, 40])
    expect(rows).toHaveLength(3)
    expect(rows[0]!.kind).toBe('blank')
    expect(rows[0]!.height).toBe(8)
    expect(rows[0]!.cells).toHaveLength(3)
    expect(rows[0]!.cells.every((c) => c.text === '')).toBe(true)
  })
})

describe('avgDataRowHeight —— 平均数据行高', () => {
  it('有数据行：返回平均值', async () => {
    const { avgDataRowHeight } = await import('./group-engine')
    const rows = [
      { kind: 'header' as const, height: 10, cells: [] },
      { kind: 'data' as const, height: 6, cells: [], dataIndex: 0 },
      { kind: 'data' as const, height: 10, cells: [], dataIndex: 1 },
      { kind: 'static' as const, height: 20, cells: [] },
    ]
    expect(avgDataRowHeight(rows)).toBe(8)
  })

  it('无数据行：回落到 6mm（MIN_ROW_HEIGHT）', async () => {
    const { avgDataRowHeight } = await import('./group-engine')
    expect(
      avgDataRowHeight([
        { kind: 'header' as const, height: 10, cells: [] },
        { kind: 'static' as const, height: 20, cells: [] },
      ]),
    ).toBe(6)
  })
})

/* ============= M3 P0-1 vMerge 同字段纵向合并（集成 buildTableModel） ============= */

describe('buildTableModel —— vMerge 集成', () => {
  const measurer = createCjkMeasurer()

  /** 构造一个含 id 的列配置，便于 vMerge 用列 id 引用 */
  function buildVMergeControl(opts: {
    columns?: Array<{ id: string; title: string; field: string; width: number }>
    vMerge?: { columns: string[]; breakOnGroup?: boolean; breakOnPage?: boolean }
    groupBy?: string
    data: Array<Record<string, unknown>>
  }): TableControl {
    return {
      id: 'vmt',
      type: 'table',
      left: 0,
      top: 0,
      width: 100,
      height: 50,
      dataSource: 'items',
      columns: opts.columns as TableColumn[],
      data: opts.data,
      groupBy: opts.groupBy,
      options: {
        repeatHeader: true,
        repeatFooter: false,
        vMerge: opts.vMerge,
      },
    } as unknown as TableControl
  }

  const cols = (): Array<{ id: string; title: string; field: string; width: number }> => [
    { id: 'name', title: '客户', field: 'name', width: 50 },
    { id: 'qty', title: '数量', field: 'qty', width: 50 },
  ]

  it('1) vMerge 仅合并指定列：其他列每行独立显示数据，被吞行不删除', () => {
    const control = buildVMergeControl({
      columns: cols(),
      vMerge: { columns: ['name'] },
      data: [
        { name: 'A', qty: 1 },
        { name: 'A', qty: 2 },
        { name: 'A', qty: 3 },
        { name: 'B', qty: 4 },
      ],
    })
    const ctx: EvalContext = { data: { items: control.data } } as EvalContext
    const model = buildTableModel({ control, ctx, measurer, widthMm: 100, heightMm: 50 })
    // 关键修正：4 行数据全部保留（被吞行不删除）
    const dataRows = model.rows.filter((r) => r.kind === 'data')
    expect(dataRows.length).toBe(4)
    // 锚点 row 写 rowSpan=3（> 1 时写）；被吞行 row 0/1/2 上 name 列打 consumed=true
    expect(dataRows[0]!.cells[0]!.rowSpan).toBe(3)
    expect(dataRows[0]!.cells[0]!.consumed).toBeUndefined() // 锚点自身非 consumed
    expect(dataRows[1]!.cells[0]!.consumed).toBe(true) // 被吞
    expect(dataRows[2]!.cells[0]!.consumed).toBe(true)
    expect(dataRows[3]!.cells[0]!.consumed).toBeUndefined() // B 单独
    // 其他列（qty）不受影响，每行独立显示自己的数据
    expect(dataRows[0]!.cells[1]!.text).toBe('1')
    expect(dataRows[1]!.cells[1]!.text).toBe('2')
    expect(dataRows[2]!.cells[1]!.text).toBe('3')
    expect(dataRows[3]!.cells[1]!.text).toBe('4')
    // 行高不放大：HTML rowspan=N 让锚格视觉占 N 行高（浏览器自动撑满）
    // 所以每行 height 应一致
    expect(dataRows[0]!.height).toBeCloseTo(dataRows[1]!.height, 6)
  })

  it('2) vMerge 与 repeatHeader 共存：表头后第一行即开始合并', () => {
    const control = buildVMergeControl({
      columns: cols(),
      vMerge: { columns: ['name'] },
      data: [
        { name: 'X', qty: 1 },
        { name: 'X', qty: 2 },
      ],
    })
    const ctx: EvalContext = { data: { items: control.data } } as EvalContext
    const model = buildTableModel({ control, ctx, measurer, widthMm: 100, heightMm: 50 })
    // 2 行数据全部保留
    expect(model.rows.length).toBe(2)
    expect(model.rows[0]!.kind).toBe('data')
    expect(model.rows[0]!.cells[0]!.rowSpan).toBe(2)
    // 第 2 行 name 列被吞
    expect(model.rows[1]!.cells[0]!.consumed).toBe(true)
    // 第 2 行 qty 列仍显示自己的数据
    expect(model.rows[1]!.cells[1]!.text).toBe('2')
  })

  it('3) vMerge 与 P0-2 补空行：补空行（kind=blank）不参与 vMerge，但被吞行（kind=data）保留在 model.rows', () => {
    const control = buildVMergeControl({
      columns: cols(),
      vMerge: { columns: ['name'] },
      data: [
        { name: 'A', qty: 1 },
        { name: 'B', qty: 2 },
      ],
    })
    const ctx: EvalContext = { data: { items: control.data } } as EvalContext
    const model = buildTableModel({ control, ctx, measurer, widthMm: 100, heightMm: 50 })
    // P0-2 补空逻辑发生在 sliceTable（不是 buildTableModel），所以 model.rows 不含 blank。
    // 这里验证：vMerge 计算后 2 个独立数据行都在（A/B 不同值 → 不合并）
    expect(model.rows.length).toBe(2)
    expect(model.rows[0]!.cells[0]!.rowSpan).toBeUndefined() // A 单独
    expect(model.rows[1]!.cells[0]!.rowSpan).toBeUndefined() // B 单独
    expect(model.rows[0]!.dataIndex).toBe(0)
    expect(model.rows[1]!.dataIndex).toBe(1)
  })

  it('4) 列下标变化（id 稳定）：vMerge 通过列 id 命中正确列', () => {
    // 列顺序变为 [qty, name]，但 vMerge 配 name → 应命中下标 1
    const altColumns = [
      { id: 'qty', title: '数量', field: 'qty', width: 50 },
      { id: 'name', title: '客户', field: 'name', width: 50 },
    ]
    const control = buildVMergeControl({
      columns: altColumns,
      vMerge: { columns: ['name'] },
      data: [
        { name: '阿里', qty: 1 },
        { name: '阿里', qty: 2 },
      ],
    })
    const ctx: EvalContext = { data: { items: control.data } } as EvalContext
    const model = buildTableModel({ control, ctx, measurer, widthMm: 100, heightMm: 50 })
    // 2 行保留
    expect(model.rows.length).toBe(2)
    // name 在列 1，应被合并
    expect(model.rows[0]!.cells[1]!.rowSpan).toBe(2)
    expect(model.rows[1]!.cells[1]!.consumed).toBe(true)
    // qty 在列 0，未启用 vMerge → 不写 rowSpan 也不 consumed
    expect(model.rows[0]!.cells[0]!.rowSpan).toBeUndefined()
    expect(model.rows[1]!.cells[0]!.consumed).toBeUndefined()
  })
})

/* ============= vMerge + sliceTable 跨页(Path B: 续行锚点由 paginateFlowTable 注入) ============= */

describe('sliceTable —— vMerge 跨页 (Path B: 跨页允许,paginateFlowTable 注入续行 anchor)', () => {
  const measurer = createCjkMeasurer()

  function buildModel(rows: Array<Record<string, unknown>>): Model {
    const control: TableControl = {
      id: 'vmerge-cross-page',
      type: 'table',
      left: 0,
      top: 0,
      width: 100,
      height: 50,
      dataSource: 'items',
      columns: [
        { id: 'name', title: '客户', field: 'name', width: 50 },
        { id: 'qty', title: '数量', field: 'qty', width: 50 },
      ],
      data: rows,
      options: {
        repeatHeader: true,
        repeatFooter: false,
        vMerge: { columns: ['name'], breakOnGroup: true },
      },
    } as unknown as TableControl
    const ctx: EvalContext = { data: { items: rows } } as EvalContext
    return buildTableModel({ control, ctx, measurer, widthMm: 100, heightMm: 50 })
  }

  /** 把整表按指定可用高切完,返回所有片 */
  function sliceAll(model: Model, avail: number) {
    const slices = []
    let start = 0
    while (start < model.rows.length) {
      const s = sliceTable(model, { avail, start })
      slices.push(s)
      if (s.isLast || s.nextStart === start) break
      start = s.nextStart
    }
    return slices
  }

  it('Path B: 跨页时 sliceTable 按几何切,vmerge 列正确保留 rowSpan + consumed 标记', () => {
    // 3 行同 name(A) 合并组 → 第 4 行换 B
    // 关键: Path B 允许跨页,合并组可被拦腰切断,新片首行是 consumed 行
    // (paginateFlowTable 负责注入续行 anchor,sliceTable 只做几何切片)
    const model = buildModel([
      { name: 'A', qty: 1 },
      { name: 'A', qty: 2 },
      { name: 'A', qty: 3 },
      { name: 'B', qty: 4 },
    ])
    const oneRowH = model.rows.find((r) => r.kind === 'data')!.height
    const headerH = model.headerRows.reduce((s, r) => s + r.height, 0)
    // avail 只够放下锚点 + 1 个被吞行,第 3 个被吞行塞不下 → 切片可能切到 2 行
    const avail = headerH + oneRowH * 3
    const slices = sliceAll(model, avail)
    // 验证:第 1 片锚点 rowSpan=3,被吞行有 consumed=true
    const s1 = slices[0]!
    expect(s1.rows.length).toBeGreaterThan(0)
    expect(s1.rows[0]!.cells.find((c) => c.rowSpan)?.rowSpan).toBe(3)
    expect(s1.rows[1]!.cells.some((c) => c.consumed)).toBe(true)
    // 如果切了 2 行: 末行是 consumed 行(Path B 允许, paginateFlowTable 会注入 anchor 补救)
    // 如果切了 4 行: 合并组完整+B 行, 不跨页
    if (!s1.isLast && s1.rows.length === 2) {
      // 跨页情况: 末行是 consumed, paginateFlowTable 会处理
      expect(s1.rows[s1.rows.length - 1]!.cells.some((c) => c.consumed)).toBe(true)
    }
  })

  it('Path B: vmerge 组占满整页时,跨页后新片首行是 consumed 行(paginateFlowTable 注入续行 anchor)', () => {
    // 5 行同 name → 整个 vmerge 组 rowSpan=5
    // avail 只够放下 2 行 → 第 1 片装 2 行(锚点+1 被吞行),第 2 片首行是 consumed
    const model = buildModel(
      Array.from({ length: 5 }, (_, i) => ({ name: 'AAA', qty: i + 1 })),
    )
    const oneRowH = model.rows.find((r) => r.kind === 'data')!.height
    const headerH = model.headerRows.reduce((s, r) => s + r.height, 0)
    // 二分找刚好放 2 行的预算:header + 1行 + 2行 + 0.2边框 + 小 buffer
    // 切片预算 = avail - headerH - pageFooterH,pageFooterH=0(repeatFooter=false),
    // 但 sliceTable 内循环按 used + (rowH+rowBorder) > budget 判定,加 rowBorder 0.2 预留
    const avail = headerH + (oneRowH + 0.2) * 2 + 0.5
    const slices = sliceAll(model, avail)
    // 验证:必须产生至少 2 片
    expect(slices.length).toBeGreaterThanOrEqual(2)
    const s1 = slices[0]!
    const s2 = slices[1]!
    // 第 1 片首行是 anchor (rowSpan=5)
    expect(s1.rows[0]!.cells.find((c) => c.rowSpan)?.rowSpan).toBe(5)
    // 跨页场景:第 2 片首行是 consumed 行(Path B 触发条件)
    expect(s2.rows[0]!.cells.some((c) => c.consumed)).toBe(true)
    // 第 2 片首行 vmerge 列 text 必须是 'AAA'(被吞行的值 = 合并组延续值)
    const vmergeColIdx = s2.rows[0]!.cells.findIndex((c) => c.consumed === true)
    expect(s2.rows[0]!.cells[vmergeColIdx]!.text).toBe('AAA')
  })
})

/* ============= Bug7 修复：cell.segments 单 text 段 + 聚合 token → buildFooterRow 识别 ============= */

describe('Bug7 修复：cell.segments 单 text 段 agg token → 走 buildFooterRow 渲染大写', () => {
  /**
   * v2 模型下用户用 ContentValueEditor「聚合」按钮插入 token：
   *   textToSegments('{{#totalCap}}') → [{ kind: 'text', value: '{{#totalCap}}' }]
   *   → cell.text=undefined, cell.segments=[{text,'{{#totalCap}}'}]
   * 老 buildFooterRow 只读 cell.text → 识别不到 token → fk='static' → 画布显示字面 '{{#totalCap}}'
   * 修复后 buildFooterRow 也读 cell.segments（单 text 段），按 capital 渲染大写金额
   */
  function buildModel(control: TableControl, ctx: EvalContext): Model {
    return buildTableModel({
      control,
      ctx,
      measurer: createCjkMeasurer(),
      widthMm: control.width,
      heightMm: control.height,
    })
  }

  function sliceAll(model: Model): Array<ReturnType<typeof sliceTable>> {
    const slices: Array<ReturnType<typeof sliceTable>> = []
    let start = 0
    for (let p = 0; p < 20; p++) {
      const s = sliceTable(model, { avail: 1000, start })
      slices.push(s)
      if (s.isLast) break
      start = s.nextStart
    }
    return slices
  }

  it('segments 单 text 段 + {{#totalCap}} → 末页 footerKind=capital + 渲染大写金额', () => {
    const ctrl: TableControl = {
      id: 't1',
      type: 'table',
      left: 0,
      top: 0,
      width: 100,
      height: 60,
      dataSource: 'items',
      columns: [
        { title: '名称', field: 'items[].name', width: 50 },
        { title: '金额', field: 'items[].amount', width: 50 },
      ],
      // ★ 关键：cell.segments 单 text 段为 agg token，cell.text 为空
      cells: [
        [{ text: '名称' }, { text: '金额' }],
        [{ field: 'name' }, { field: 'amount' }],
        [{ text: '大写：' }, { segments: [{ kind: 'text', value: '{{#totalCap}}' }] }],
      ],
      staticRows: 1,
    }
    const ctx: EvalContext = { data: { items: [{ name: 'A', amount: 100 }, { name: 'B', amount: 50 }] } }
    const model = buildModel(ctrl, ctx)
    const last = sliceAll(model).at(-1)!
    const cap = last.footerRows.find((r) => r.footerKind === 'capital')
    expect(cap, '末页应识别 capital 行').toBeTruthy()
    // 大写金额：100 + 50 = 150 → 壹佰伍拾元整
    expect(cap!.cells[1]!.text).toBe('壹佰伍拾元整')
  })

  it('cell.text 老路径（v1）也仍正常识别（回归保护）', () => {
    const ctrl: TableControl = {
      id: 't2',
      type: 'table',
      left: 0,
      top: 0,
      width: 100,
      height: 60,
      dataSource: 'items',
      columns: [
        { title: '名称', field: 'items[].name', width: 50 },
        { title: '金额', field: 'items[].amount', width: 50 },
      ],
      cells: [
        [{ text: '名称' }, { text: '金额' }],
        [{ field: 'name' }, { field: 'amount' }],
        [{ text: '大写：' }, { text: '{{#totalCap}}' }],
      ],
      staticRows: 1,
    }
    const ctx: EvalContext = { data: { items: [{ name: 'A', amount: 200 }] } }
    const model = buildModel(ctrl, ctx)
    const last = sliceAll(model).at(-1)!
    const cap = last.footerRows.find((r) => r.footerKind === 'capital')
    expect(cap).toBeTruthy()
    expect(cap!.cells[1]!.text).toBe('贰佰元整')
  })
})

/* ============= Bug10 修复：#totalCount / #pageCount 在非数值列也应计算 ============= */

describe('Bug10 修复：count token（pageCount/totalCount）不依赖列字段类型', () => {
  /**
   * count token 语义：rows.length，与列字段无关。
   * 老 buildFooterRow 用 `numeric && field` 双重门 → 字符串列（实测值 FinalVal 等）
   * 的 #totalCount 被吞，画布显示空。
   * 修复后：count token 直接标记 isAgg + tokenKind，不再被「非数值列」分支吞掉。
   */
  function buildModel(control: TableControl, ctx: EvalContext): Model {
    return buildTableModel({
      control,
      ctx,
      measurer: createCjkMeasurer(),
      widthMm: control.width,
      heightMm: control.height,
    })
  }
  function sliceAll(model: Model): Array<ReturnType<typeof sliceTable>> {
    const slices: Array<ReturnType<typeof sliceTable>> = []
    let start = 0
    for (let p = 0; p < 20; p++) {
      const s = sliceTable(model, { avail: 1000, start })
      slices.push(s)
      if (s.isLast) break
      start = s.nextStart
    }
    return slices
  }

  it('#totalCount 放在字符串列（FinalVal=文字）→ 末页 grandTotal 行 text = 数据行数', () => {
    const ctrl: TableControl = {
      id: 't10',
      type: 'table',
      left: 0, top: 0, width: 100, height: 60,
      dataSource: 'items',
      columns: [
        { title: '名称', field: 'items[].name', width: 50 },
        // 字符串列：实测值/结论等文字
        { title: '实测', field: 'items[].finalVal', width: 50 },
      ],
      cells: [
        [{ text: '名称' }, { text: '实测' }],
        [{ field: 'name' }, { field: 'finalVal' }],
        // 末行：「合计」 + #totalCount；#totalCount 在字符串列
        [{ text: '合计' }, { text: '{{#totalCount}}' }],
      ],
      staticRows: 1,
    }
    const ctx: EvalContext = {
      data: {
        items: [
          { name: 'A', finalVal: '符合规定' },
          { name: 'B', finalVal: '合格' },
          { name: 'C', finalVal: '94.6%' },
        ],
      },
    }
    const model = buildModel(ctrl, ctx)
    const last = sliceAll(model).at(-1)!
    const summary = last.footerRows.find((r) => r.footerKind === 'grandTotal')
    expect(summary, '末页应识别 grandTotal 行').toBeTruthy()
    // 修复点：count 列（第 2 列）text = '3'
    expect(summary!.cells[1]!.text).toBe('3')
  })

  it('#pageCount 放在字符串列 → 本页合计行 text = 本页数据行数', () => {
    const ctrl: TableControl = {
      id: 't11',
      type: 'table',
      left: 0, top: 0, width: 100, height: 60,
      dataSource: 'items',
      columns: [
        { title: '名称', field: 'items[].name', width: 50 },
        { title: '实测', field: 'items[].finalVal', width: 50 },
      ],
      cells: [
        [{ text: '名称' }, { text: '实测' }],
        [{ field: 'name' }, { field: 'finalVal' }],
        [{ text: '本页合计' }, { text: '{{#pageCount}}' }],
      ],
      staticRows: 1,
      options: { pageRows: 2 } as TableControl['options'],
    }
    const ctx: EvalContext = {
      data: {
        items: Array.from({ length: 5 }, (_, i) => ({
          name: 'item' + i,
          finalVal: '合格',
        })),
      },
    }
    const model = buildModel(ctrl, ctx)
    const slices = sliceAll(model)
    // 5 行 / 2 行每页 → 3 页（前两页各 2 行，末页 1 行）
    expect(slices.length).toBe(3)
    slices.forEach((s, p) => {
      const sub = s.footerRows.find((r) => r.footerKind === 'pageSubtotal')
      expect(sub, `第 ${p + 1} 页应有本页合计`).toBeTruthy()
      // 第 1、2 页各 2 行；第 3 页 1 行
      const expected = p === 2 ? 1 : 2
      expect(sub!.cells[1]!.text).toBe(String(expected))
    })
  })

  it('回归保护：#totalSum 放在字符串列 → 仍按预期留空（非数值列不计算 sum）', () => {
    const ctrl: TableControl = {
      id: 't12',
      type: 'table',
      left: 0, top: 0, width: 100, height: 60,
      dataSource: 'items',
      columns: [
        { title: '名称', field: 'items[].name', width: 50 },
        { title: '实测', field: 'items[].finalVal', width: 50 },  // 字符串列
      ],
      cells: [
        [{ text: '名称' }, { text: '实测' }],
        [{ field: 'name' }, { field: 'finalVal' }],
        [{ text: '合计' }, { text: '{{#totalSum}}' }],
      ],
      staticRows: 1,
    }
    const ctx: EvalContext = {
      data: { items: [{ name: 'A', finalVal: '10' }, { name: 'B', finalVal: '20' }] },
    }
    const model = buildModel(ctrl, ctx)
    const last = sliceAll(model).at(-1)!
    const summary = last.footerRows.find((r) => r.footerKind === 'grandTotal')
    expect(summary).toBeTruthy()
    // sum 在非数值列不参与计算 → 留空（与原行为一致）
    expect(summary!.cells[1]!.text).toBe('')
  })
})
