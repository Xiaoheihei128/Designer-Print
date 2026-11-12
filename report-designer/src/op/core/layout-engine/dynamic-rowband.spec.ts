/**
 * 动态列 v2 —— 按行分带（行转列只影响动态表头行 + 数据行）
 *
 * 覆盖：三带物化（结构 / 几何 / 单元格矩阵 / 扁平数据）、配置校验、
 * layout() 跨页行为（静态表头只在第 1 页 / 固定尾行只在末页）、render() HTML 全链路。
 */
import { describe, expect, it } from 'vitest'

import { render } from '@op/core/sdk'
import { layout } from '@op/core/layout-engine/pagination-engine'
import {
  BAND_LAST_ROW_SNAP_MM,
  checkDynamicColumnsConfig,
  DYNAMIC_COLUMN_FIELD_PREFIX,
  materializeDynamicColumns,
  normalizeDynamicRangeIds,
} from '@op/core/layout-engine/dynamic-columns'
import { designRowHeights, isDataTable } from '@op/core/layout-engine/table-cells'
import { createCjkMeasurer } from '@op/core/__tests__/cjk-measurer'
import {
  createWaterQualityRowBandMarketTemplate,
  createWaterQualityRowBandTemplate,
  ROW_BAND_TABLE_ID,
} from '@op/repository/mock/data/water-quality-rowband-template'
import { WATER_QUALITY_DYNAMIC_DATA } from '@op/repository/mock/data/water-quality-dynamic-template'
import type { AnyControl, Segment, TableCell, TableControl } from '@op/types/control'
import type { TemplateData } from '@op/types/template'
import type { LayoutResult, PlacedTable, RenderRow } from './types'

/* ------------------------------- 工具 ------------------------------- */

const MEASURER = createCjkMeasurer()
const HEAD_ID = `${ROW_BAND_TABLE_ID}__head`
const FOOT_ID = `${ROW_BAND_TABLE_ID}__foot`

function cellText(cell: TableCell): string {
  return (cell.segments ?? [])
    .map((s: Segment) => (s.kind === 'text' ? s.value : `{{${s.kind === 'field' ? s.path : s.src}}}`))
    .join('')
}

function bodyComponents(template: TemplateData<AnyControl>): AnyControl[] {
  const body = template.document.sections.find((s) => s.type === 'body')!
  return body.components as AnyControl[]
}

function tables(template: TemplateData<AnyControl>): TableControl[] {
  return bodyComponents(template).filter((c) => c.type === 'table') as TableControl[]
}

function bandTable(template: TemplateData<AnyControl>, id: string): TableControl {
  const table = tables(template).find((t) => t.id === id)
  if (!table) throw new Error(`未找到表格 ${id}`)
  return table
}

function sourceTable(template: TemplateData<AnyControl>): TableControl {
  return bandTable(template, ROW_BAND_TABLE_ID)
}

function cloneTemplate(template: TemplateData<AnyControl>): TemplateData<AnyControl> {
  return JSON.parse(JSON.stringify(template)) as TemplateData<AnyControl>
}

function sum(list: number[]): number {
  return list.reduce((a, b) => a + b, 0)
}

function rowTexts(row: RenderRow | undefined): string[] {
  return (row?.cells ?? []).map((c) => c.text)
}

function tablesById(result: LayoutResult, id: string): PlacedTable[] {
  const out: PlacedTable[] = []
  for (const page of result.pages) {
    for (const node of page.body) {
      if (node.kind === 'table' && node.id === id) out.push(node)
    }
  }
  return out
}

function pagesWithId(result: LayoutResult, id: string): number[] {
  const out: number[] = []
  result.pages.forEach((page, i) => {
    if (page.body.some((n) => n.id === id)) out.push(i)
  })
  return out
}

function countOf(text: string, needle: string): number {
  return text.split(needle).length - 1
}

/** 30 行唯一数据（重复 5 个水质项目并改名） */
function makeManyRows(n: number): Record<string, unknown> {
  const base = WATER_QUALITY_DYNAMIC_DATA.result as Array<{
    inspectionItem: string
    resultValue: unknown[]
  }>
  return {
    result: Array.from({ length: n }, (_, i) => ({
      inspectionItem: `${base[i % base.length]!.inspectionItem}-${i + 1}`,
      resultValue: JSON.parse(JSON.stringify(base[i % base.length]!.resultValue)),
    })),
  }
}

/* ============================== 物化器 ============================== */

describe('materializeDynamicColumns —— 单表分带', () => {
  it('一张设计表拆成 静态表头 / 动态数据 / 固定尾行 三带，顺序与 id 正确', () => {
    const { template, warnings } = materializeDynamicColumns(
      createWaterQualityRowBandTemplate(),
      WATER_QUALITY_DYNAMIC_DATA,
    )

    expect(warnings.filter((w) => w.code.startsWith('DYNAMIC_COLUMNS_'))).toHaveLength(0)
    expect(tables(template).map((t) => t.id)).toEqual([HEAD_ID, ROW_BAND_TABLE_ID, FOOT_ID])

    const head = bandTable(template, HEAD_ID)
    const body = bandTable(template, ROW_BAND_TABLE_ID)
    const foot = bandTable(template, FOOT_ID)

    // 头/尾带是布局网格（无数据源），动态带是唯一数据表
    expect(isDataTable(head)).toBe(false)
    expect(isDataTable(foot)).toBe(false)
    expect(isDataTable(body)).toBe(true)
    expect(body.dataSource).toBe('__embedded__')
    expect(head.dynamicColumns).toBeUndefined()
    expect(foot.dynamicColumns).toBeUndefined()

    // 头/尾保持原 4 列 + 原单元格布局；动态带展开为 8 列 / 2 行动态表头
    expect(head.columns).toHaveLength(4)
    expect(head.cells).toHaveLength(5)
    expect(head.headerRows).toBe(5)
    expect(head.designRows).toBe(0)
    expect(foot.columns).toHaveLength(4)
    expect(foot.cells).toHaveLength(4)
    expect(foot.headerRows).toBe(0)
    expect(foot.designRows).toBe(4)
    expect(body.columns).toHaveLength(8)
    expect(body.headerRows).toBe(2)
    expect(body.staticRows).toBe(0)
  })

  it('几何：三带首尾相接，动态带底 == 原表设计底（下方控件分类零回归）', () => {
    const src = createWaterQualityRowBandTemplate()
    const original = sourceTable(src)
    const heights = designRowHeights(original)
    const H1 = sum(heights.slice(0, 5))
    const H3 = sum(heights.slice(8))
    // b-all + auto 行高：上/下带末行在 DOM 里多画一条 border-bottom，
    // 实际 1px 边框比设计预留的 0.2mm 宽 → 带高比行高和多 2×(1px−0.2mm)。
    const snap = BAND_LAST_ROW_SNAP_MM
    expect(snap).toBeGreaterThan(0)

    const { template } = materializeDynamicColumns(src, WATER_QUALITY_DYNAMIC_DATA)
    const head = bandTable(template, HEAD_ID)
    const body = bandTable(template, ROW_BAND_TABLE_ID)
    const foot = bandTable(template, FOOT_ID)

    expect(head.top).toBeCloseTo(original.top, 6)
    expect(head.height).toBeCloseTo(H1 + snap, 6)
    // b-all：动态带顶边压进静态表头带真实渲染底 0.2mm，接缝单线
    expect(body.top).toBeCloseTo(original.top + H1 + snap - 0.2, 6)
    expect(body.top + body.height).toBeCloseTo(original.top + original.height, 6)
    expect(foot.top).toBeCloseTo(body.top + body.height, 6)
    expect(foot.height).toBeCloseTo(H3 + snap, 6)

    // 逐行设计行高原样保留（不被布局网格均分算法压扁）
    expect(head.rowHeights).toEqual(heights.slice(0, 5))
    expect(foot.rowHeights).toEqual(heights.slice(8))
    expect(designRowHeights(head)).toEqual(heights.slice(0, 5))
    expect(designRowHeights(foot)).toEqual(heights.slice(8))
  })

  it('borders=none 时接缝不位移（无边框无需重叠）', () => {
    const src = createWaterQualityRowBandTemplate()
    sourceTable(src).options = { ...sourceTable(src).options, borders: 'none' }
    const { template } = materializeDynamicColumns(src, WATER_QUALITY_DYNAMIC_DATA)
    const head = bandTable(template, HEAD_ID)
    const body = bandTable(template, ROW_BAND_TABLE_ID)
    expect(body.top).toBeCloseTo(head.top + head.height, 6)
  })

  it('动态带：替换 3 列 → 7 动态列，宽度取范围总宽均分，每行满宽矩阵', () => {
    const { template } = materializeDynamicColumns(
      createWaterQualityRowBandTemplate(),
      WATER_QUALITY_DYNAMIC_DATA,
    )
    const body = bandTable(template, ROW_BAND_TABLE_ID)

    expect(body.columns.map((c) => c.title)).toEqual([
      '检验项目',
      '色泽',
      '气味',
      '杂项',
      '电导率',
      'PH值',
      '细菌总数',
      '大肠菌数',
    ])
    // 范围 50 + 35 + 71 = 156mm → 7 列均分
    expect(sum(body.columns.map((c) => c.width))).toBeCloseTo(186, 6)
    expect(body.columns[1]!.width).toBeCloseTo(156 / 7, 6)

    expect(body.cells).toHaveLength(3)
    for (const row of body.cells!) expect(row).toHaveLength(8)
    expect(body.cells![0]!.map(cellText)).toEqual([
      '检验项目',
      '色泽',
      '气味',
      '杂项',
      '电导率',
      'PH值',
      '细菌总数',
      '大肠菌数',
    ])
    expect(body.cells![1]!.map(cellText)).toEqual([
      '标准要求',
      '无色透明',
      '无臭无味',
      '无可见杂质',
      '≤5.1us/cm（25℃）',
      '6.5-7.5',
      '≤100cfu/cm',
      '不得检出',
    ])
    expect(body.cells![2]![0]!.segments).toEqual([{ kind: 'field', path: 'inspectionItem' }])
    expect(body.cells![2]![1]!.segments).toEqual([
      { kind: 'field', path: `${DYNAMIC_COLUMN_FIELD_PREFIX}0` },
    ])
    expect(body.cells![2]![7]!.segments).toEqual([
      { kind: 'field', path: `${DYNAMIC_COLUMN_FIELD_PREFIX}6` },
    ])

    expect(body.data).toHaveLength(5)
    expect(body.data![0]).toMatchObject({
      inspectionItem: '自来水',
      __op_dyn_0: '合格',
      __op_dyn_6: '未检出',
    })
    expect('resultValue' in body.data![0]!).toBe(false)
  })

  it('静态表头带保留原合并单元格（colSpan=3），固定尾行保持 4 列原布局', () => {
    const { template } = materializeDynamicColumns(
      createWaterQualityRowBandTemplate(),
      WATER_QUALITY_DYNAMIC_DATA,
    )
    const head = bandTable(template, HEAD_ID)
    const foot = bandTable(template, FOOT_ID)

    // 第 3 行「检验依据」的值格跨 3 列
    expect(head.cells![3]![1]!.colSpan).toBe(3)
    expect(head.cells![3]![1]!.segments).toEqual([
      { kind: 'text', value: '《中国药典》2025年版 四部 通则0261' },
    ])
    // 尾行仍然引用原表列（未展开）
    expect(foot.cells![0]!.map(cellText)).toEqual(['检验人', '张晋', '复核人', ''])
    expect(foot.cells![3]![1]!.colSpan).toBe(3)
  })

  it('不修改原模板（纯函数）', () => {
    const src = createWaterQualityRowBandTemplate()
    const original = cloneTemplate(src)
    materializeDynamicColumns(src, WATER_QUALITY_DYNAMIC_DATA)
    expect(src).toEqual(original)
    expect(sourceTable(src).columns).toHaveLength(4)
    expect(sourceTable(src).cells).toHaveLength(12)
  })

  it('替换范围不连续 → INVALID 且原样返回', () => {
    const src = createWaterQualityRowBandTemplate()
    const table = sourceTable(src)
    table.dynamicColumns = {
      ...table.dynamicColumns!,
      columnIds: ['wqrb-col-a', 'wqrb-col-c'],
    }

    const { template, warnings } = materializeDynamicColumns(src, WATER_QUALITY_DYNAMIC_DATA)
    expect(warnings.some((w) => w.code === 'DYNAMIC_COLUMNS_INVALID')).toBe(true)
    expect(tables(template)).toHaveLength(1)
    expect(sourceTable(template).columns).toHaveLength(4)
    expect(sourceTable(template).dynamicColumns).toBeTruthy()
  })

  it('替换范围在数据模板行存在合并单元格 → SPAN_UNSUPPORTED 且不物化', () => {
    const src = createWaterQualityRowBandTemplate()
    sourceTable(src).cells![7]![1]!.colSpan = 2

    const { template, warnings } = materializeDynamicColumns(src, WATER_QUALITY_DYNAMIC_DATA)
    expect(warnings.some((w) => w.code === 'DYNAMIC_COLUMNS_SPAN_UNSUPPORTED')).toBe(true)
    expect(tables(template)).toHaveLength(1)
  })

  it('固定尾行含聚合 token → 回退整表展开并告警（保留聚合语义）', () => {
    const src = createWaterQualityRowBandTemplate()
    sourceTable(src).cells![8]![0] = { segments: [{ kind: 'text', value: '{{#totalSum}}' }] }

    const { template, warnings } = materializeDynamicColumns(src, WATER_QUALITY_DYNAMIC_DATA)
    expect(warnings.some((w) => w.code === 'DYNAMIC_COLUMNS_INVALID')).toBe(true)
    const result = tables(template)
    expect(result).toHaveLength(1)
    // 整表展开：8 列 + 原 7 行表头 + 4 行静态尾行
    expect(result[0]!.columns).toHaveLength(8)
    expect(result[0]!.headerRows).toBe(7)
    expect(result[0]!.staticRows).toBe(4)
  })

  it('maxColumns=3 → 截断到 3 个动态列（替换范围仍生效）', () => {
    const src = createWaterQualityRowBandTemplate()
    sourceTable(src).dynamicColumns = { ...sourceTable(src).dynamicColumns!, maxColumns: 3 }
    const { template, warnings } = materializeDynamicColumns(src, WATER_QUALITY_DYNAMIC_DATA)
    expect(warnings.some((w) => w.code === 'DYNAMIC_COLUMNS_TRUNCATED')).toBe(true)
    const body = bandTable(template, ROW_BAND_TABLE_ID)
    expect(body.columns.map((c) => c.title)).toEqual(['检验项目', '色泽', '气味', '杂项'])
    expect(body.columns).toHaveLength(4)
    for (const row of body.cells!) expect(row).toHaveLength(4)
  })

  it('空数据 → 三带齐全，动态带回退为 1 个空列、0 行数据', () => {
    const { template, warnings } = materializeDynamicColumns(createWaterQualityRowBandTemplate(), {
      result: [],
    })
    expect(warnings.some((w) => w.code === 'DYNAMIC_COLUMNS_EMPTY')).toBe(true)
    const body = bandTable(template, ROW_BAND_TABLE_ID)
    expect(body.columns).toHaveLength(2) // 1 固定 + 1 空列
    expect(body.headerRows).toBe(2)
    expect(body.data).toEqual([])
    expect(body.cells).toHaveLength(3)
    expect(tables(template).map((t) => t.id)).toEqual([HEAD_ID, ROW_BAND_TABLE_ID, FOOT_ID])
  })
})

/* ============================== 配置校验 ============================== */

describe('checkDynamicColumnsConfig —— 面板与运行期共用', () => {
  it('示例模板配置合法', () => {
    expect(checkDynamicColumnsConfig(sourceTable(createWaterQualityRowBandTemplate()))).toEqual([])
  })

  it('动态表头行不在表头末尾 → INVALID', () => {
    const table = sourceTable(createWaterQualityRowBandTemplate())
    table.dynamicColumns = { ...table.dynamicColumns!, headerRow: 3, requirementRow: 4 }
    const issues = checkDynamicColumnsConfig(table)
    expect(issues.some((i) => i.code === 'DYNAMIC_COLUMNS_INVALID')).toBe(true)
    expect(issues[0]!.message).toContain('最后两行')
  })

  it('替换范围引用不存在的列 → INVALID', () => {
    const table = sourceTable(createWaterQualityRowBandTemplate())
    table.dynamicColumns = { ...table.dynamicColumns!, columnId: 'nope', columnIds: ['nope'] }
    expect(
      checkDynamicColumnsConfig(table).some((i) => i.code === 'DYNAMIC_COLUMNS_INVALID'),
    ).toBe(true)
  })
})

describe('normalizeDynamicRangeIds —— 列增删后范围自愈', () => {
  it('中间列被删后剩余列相邻 → 范围自然收缩为 [a, c]', () => {
    const table = sourceTable(createWaterQualityRowBandTemplate())
    table.columns = table.columns.filter((c) => c.id !== 'wqrb-col-b')
    // 当前列序 item, a, c —— a/c 相邻，2 列范围仍合法
    expect(normalizeDynamicRangeIds(table)).toEqual(['wqrb-col-a', 'wqrb-col-c'])
  })

  it('中间列被删 + 新列隔断 → 取仍连续的最长段（靠前的 a）', () => {
    const table = sourceTable(createWaterQualityRowBandTemplate())
    // 模拟 b 被删、同时在 a/c 之间插入了新列 x：当前列序 item, a, x, c
    table.columns = table.columns.filter((c) => c.id !== 'wqrb-col-b')
    table.columns.splice(2, 0, { id: 'wqrb-col-x', title: '新增列', width: 10 })
    expect(normalizeDynamicRangeIds(table)).toEqual(['wqrb-col-a'])
  })

  it('起始列被删 → 顺延到剩余连续段', () => {
    const table = sourceTable(createWaterQualityRowBandTemplate())
    table.columns = table.columns.filter((c) => c.id !== 'wqrb-col-a')
    expect(normalizeDynamicRangeIds(table)).toEqual(['wqrb-col-b', 'wqrb-col-c'])
  })

  it('范围完全失效 → null', () => {
    const table = sourceTable(createWaterQualityRowBandTemplate())
    table.columns = table.columns.filter((c) => c.id === 'wqrb-col-item')
    expect(normalizeDynamicRangeIds(table)).toBeNull()
  })
})

/* ============================== layout 集成 ============================== */

describe('layout() —— 分带跨页行为', () => {
  it('静态表头只出现 1 次（第 1 页）；动态表头每页重复；固定尾行只出现 1 次（末页、紧贴末片）', async () => {
    const result = await layout(createWaterQualityRowBandTemplate(), WATER_QUALITY_DYNAMIC_DATA, {
      measurer: MEASURER,
    })

    const heads = tablesById(result, HEAD_ID)
    expect(heads).toHaveLength(1)
    expect(pagesWithId(result, HEAD_ID)).toEqual([0])
    expect(heads[0]!.columns).toHaveLength(4)
    // 布局网格：5 行全部是 headerRows（designRows=0），正文为空
    expect(heads[0]!.rows).toHaveLength(0)
    expect(heads[0]!.headerRows).toHaveLength(5)
    expect(rowTexts(heads[0]!.headerRows[0])).toEqual([
      '报告编号',
      'WQ-2026-1112',
      '检测日期',
      '2026-11-12',
    ])

    const slices = tablesById(result, ROW_BAND_TABLE_ID)
    expect(slices).toHaveLength(1)
    const slice = slices[0]!
    expect(slice.columns).toHaveLength(8)
    expect(slice.columnWidths).toHaveLength(8)
    expect(sum(slice.columnWidths)).toBeCloseTo(186, 1)
    expect(slice.headerRows).toHaveLength(2)
    expect(rowTexts(slice.headerRows[0])).toEqual([
      '检验项目',
      '色泽',
      '气味',
      '杂项',
      '电导率',
      'PH值',
      '细菌总数',
      '大肠菌数',
    ])
    expect(rowTexts(slice.headerRows[1])).toEqual([
      '标准要求',
      '无色透明',
      '无臭无味',
      '无可见杂质',
      '≤5.1us/cm（25℃）',
      '6.5-7.5',
      '≤100cfu/cm',
      '不得检出',
    ])
    expect(slice.rows).toHaveLength(5)
    expect(rowTexts(slice.rows[0])).toEqual([
      '自来水',
      '合格',
      '合格',
      '合格',
      '2.0',
      '7.0',
      '<10',
      '未检出',
    ])

    const foots = tablesById(result, FOOT_ID)
    expect(foots).toHaveLength(1)
    const lastPage = result.pages.length - 1
    expect(pagesWithId(result, FOOT_ID)).toEqual([lastPage])
    expect(foots[0]!.columns).toHaveLength(4)
    expect(rowTexts(foots[0]!.rows[0])).toEqual(['检验人', '张晋', '复核人', ''])
    // 紧贴动态带末片（border-collapse 上推 0.2mm）
    expect(foots[0]!.top).toBeCloseTo(slice.top + slice.height - 0.2, 1)

    expect(result.warnings.filter((w) => w.code.startsWith('DYNAMIC_COLUMNS_'))).toHaveLength(0)
  })

  it('30 行跨页：每片 2 行动态表头 + 8 列，数据不重不漏；头/尾带仍各 1 次', async () => {
    const result = await layout(createWaterQualityRowBandTemplate(), makeManyRows(30), {
      measurer: MEASURER,
    })
    expect(result.pages.length).toBeGreaterThanOrEqual(2)

    const slices = tablesById(result, ROW_BAND_TABLE_ID)
    expect(slices.length).toBeGreaterThanOrEqual(2)
    for (const slice of slices) {
      expect(slice.headerRows).toHaveLength(2)
      expect(slice.columns).toHaveLength(8)
    }
    const allRows = slices.flatMap((s) => s.rows)
    expect(allRows).toHaveLength(30)
    expect(new Set(allRows.map((r) => r.cells[0]!.text)).size).toBe(30)

    expect(pagesWithId(result, HEAD_ID)).toEqual([0])
    expect(tablesById(result, FOOT_ID)).toHaveLength(1)
    expect(pagesWithId(result, FOOT_ID)).toEqual([result.pages.length - 1])

    // 每页第一片都在该页（动态表头随页重复）
    expect(slices.length).toBeGreaterThanOrEqual(result.pages.length - 1)
  })

  it('空数据：三带齐全，动态带 0 行', async () => {
    const result = await layout(createWaterQualityRowBandTemplate(), { result: [] }, {
      measurer: MEASURER,
    })
    expect(tablesById(result, HEAD_ID)).toHaveLength(1)
    const slices = tablesById(result, ROW_BAND_TABLE_ID)
    expect(slices).toHaveLength(1)
    expect(slices[0]!.rows).toHaveLength(0)
    expect(slices[0]!.headerRows).toHaveLength(2)
    expect(tablesById(result, FOOT_ID)).toHaveLength(1)
  })
})

/* ============================== render 全链路 ============================== */

describe('render() —— HTML 全链路', () => {
  it('meta 表头 / 签字栏全文只出现 1 次；动态列头与要求值正常出现', async () => {
    const res = await render({
      template: createWaterQualityRowBandTemplate(),
      data: WATER_QUALITY_DYNAMIC_DATA,
      layout: { measurer: MEASURER },
    })

    expect(countOf(res.html, '报告编号')).toBe(1)
    expect(countOf(res.html, '检验依据')).toBe(1)
    expect(countOf(res.html, '检验人')).toBe(1)
    expect(countOf(res.html, '本报告仅对本次送检样品负责')).toBe(1)

    for (const text of ['色泽', '气味', '电导率', '大肠菌数', '标准要求', '无色透明', '6.5-7.5', '自来水', '未检出']) {
      expect(res.html, `HTML 应包含「${text}」`).toContain(text)
    }
    expect((res.html.match(/<tr class="is-data"/g) ?? []).length).toBe(5)
    expect(res.warnings.filter((w) => w.code.startsWith('DYNAMIC_COLUMNS_'))).toHaveLength(0)
  })

  it('30 行跨页：报告编号 1 次、色泽随页重复、数据行 30', async () => {
    const res = await render({
      template: createWaterQualityRowBandTemplate(),
      data: makeManyRows(30),
      layout: { measurer: MEASURER },
    })

    expect(res.pages).toBeGreaterThanOrEqual(2)
    expect(countOf(res.html, '报告编号')).toBe(1)
    expect(countOf(res.html, '检验人')).toBe(1)
    expect(countOf(res.html, '色泽')).toBeGreaterThanOrEqual(2)
    expect((res.html.match(/<tr class="is-data"/g) ?? []).length).toBe(30)
    expect(res.warnings.filter((w) => w.code.startsWith('DYNAMIC_COLUMNS_'))).toHaveLength(0)
  })

  it('模板市场版（无 dataSource，内嵌 data）无需业务数据也能分带展开', async () => {
    const res = await render({
      template: createWaterQualityRowBandMarketTemplate(),
      data: {},
      layout: { measurer: MEASURER },
    })

    expect(res.html).toContain('色泽')
    expect(res.html).toContain('无色透明')
    expect(countOf(res.html, '报告编号')).toBe(1)
    expect(countOf(res.html, '检验人')).toBe(1)
    expect((res.html.match(/<tr class="is-data"/g) ?? []).length).toBe(5)
    expect(res.warnings.filter((w) => w.code.startsWith('DYNAMIC_COLUMNS_'))).toHaveLength(0)
    expect(res.warnings.filter((w) => w.code === 'DATASOURCE_EMPTY')).toHaveLength(0)
  })
})
