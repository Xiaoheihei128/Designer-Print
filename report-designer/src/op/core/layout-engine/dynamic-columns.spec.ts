/**
 * 动态列（行转列）测试 —— 物化器 + layout() 集成
 */
import { describe, expect, it } from 'vitest'

import { render } from '@op/core/sdk'
import { layout } from '@op/core/layout-engine/pagination-engine'
import {
  checkDynamicColumnsConfig,
  DYNAMIC_COLUMN_FIELD_PREFIX,
  materializeDynamicColumns,
} from '@op/core/layout-engine/dynamic-columns'
import { createCjkMeasurer } from '@op/core/__tests__/cjk-measurer'
import {
  createWaterQualityDynamicMarketTemplate,
  createWaterQualityDynamicTemplate,
  WATER_QUALITY_DYNAMIC_DATA,
} from '@op/repository/mock/data/water-quality-dynamic-template'
import type {
  AnyControl,
  DynamicColumnsSpec,
  Segment,
  TableCell,
  TableControl,
} from '@op/types/control'
import type { TemplateData } from '@op/types/template'
import type { LayoutResult, PlacedTable, RenderRow } from './types'

/* ------------------------------- 工具 ------------------------------- */

function cellText(cell: TableCell): string {
  return (cell.segments ?? [])
    .map((s: Segment) => (s.kind === 'text' ? s.value : `{{${s.kind === 'field' ? s.path : s.src}}}`))
    .join('')
}

function bodyComponents(template: TemplateData<AnyControl>): AnyControl[] {
  const body = template.document.sections.find((s) => s.type === 'body')!
  return body.components as AnyControl[]
}

function dynamicTableOf(template: TemplateData<AnyControl>): TableControl {
  return bodyComponents(template).find(
    (c) => c.type === 'table' && (c as TableControl).id === 'wq-dynamic-table',
  ) as TableControl
}

function cloneTemplate(template: TemplateData<AnyControl>): TemplateData<AnyControl> {
  return JSON.parse(JSON.stringify(template)) as TemplateData<AnyControl>
}

function setSpec(
  template: TemplateData<AnyControl>,
  patch: Partial<DynamicColumnsSpec>,
): void {
  const table = dynamicTableOf(template)
  table.dynamicColumns = { ...table.dynamicColumns!, ...patch }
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

function nodesById(result: LayoutResult, id: string): Array<{ id: string; top: number }> {
  const out: Array<{ id: string; top: number }> = []
  for (const page of result.pages) {
    for (const node of page.body) {
      if (node.id === id) out.push({ id: node.id, top: node.top })
    }
  }
  return out
}

const MEASURER = createCjkMeasurer()

/* ============================== 物化器 ============================== */

describe('materializeDynamicColumns —— 物化器', () => {
  it('7 个标准 → 1 固定列 + 7 动态列；表头/要求/数据模板行全部重建', () => {
    const template = createWaterQualityDynamicTemplate()
    const { template: next, warnings } = materializeDynamicColumns(
      template,
      WATER_QUALITY_DYNAMIC_DATA,
    )

    expect(warnings).toHaveLength(0)
    const table = dynamicTableOf(next)
    expect(table.columns).toHaveLength(8)
    expect(table.columns[0]!.id).toBe('wq-col-item')
    expect(table.columns[1]!.id).toBe('wq-col-dynamic__dyn_0')
    expect(table.columns[1]!.title).toBe('色泽')
    expect(table.columns[1]!.field).toBe(`${DYNAMIC_COLUMN_FIELD_PREFIX}0`)
    expect(table.columns.map((c) => c.title)).toEqual([
      '检验项目',
      '色泽',
      '气味',
      '杂项',
      '电导率',
      'PH值',
      '细菌总数',
      '大肠菌数',
    ])

    // 表头 / 要求行 / 数据模板行
    expect(table.cells).toHaveLength(3)
    expect(table.cells![0]!).toHaveLength(8)
    expect(table.cells![0]!.map(cellText)).toEqual([
      '检验项目',
      '色泽',
      '气味',
      '杂项',
      '电导率',
      'PH值',
      '细菌总数',
      '大肠菌数',
    ])
    expect(table.cells![1]!.map(cellText)).toEqual([
      '标准要求',
      '无色透明',
      '无臭无味',
      '无可见杂质',
      '≤5.1us/cm（25℃）',
      '6.5-7.5',
      '≤100cfu/cm',
      '不得检出',
    ])
    expect(table.cells![2]![0]!.segments).toEqual([
      { kind: 'field', path: 'inspectionItem' },
    ])
    expect(table.cells![2]![1]!.segments).toEqual([
      { kind: 'field', path: `${DYNAMIC_COLUMN_FIELD_PREFIX}0` },
    ])
    expect(table.cells![2]![7]!.segments).toEqual([
      { kind: 'field', path: `${DYNAMIC_COLUMN_FIELD_PREFIX}6` },
    ])
  })

  it('数据行扁平化：去掉 resultValue，追加 __op_dyn_i，dataSource 切到 __embedded__', () => {
    const template = createWaterQualityDynamicTemplate()
    const { template: next } = materializeDynamicColumns(template, WATER_QUALITY_DYNAMIC_DATA)
    const table = dynamicTableOf(next)

    expect(table.dataSource).toBe('__embedded__')
    expect(table.dynamicColumns).toBeUndefined()
    expect(table.data).toHaveLength(5)
    expect(table.data![0]).toMatchObject({
      inspectionItem: '自来水',
      __op_dyn_0: '合格',
      __op_dyn_3: '2.0',
      __op_dyn_6: '未检出',
    })
    expect('resultValue' in table.data![0]!).toBe(false)
    expect(table.headerRows).toBe(2)
  })

  it('不修改原模板（纯函数）', () => {
    const template = createWaterQualityDynamicTemplate()
    const original = JSON.parse(JSON.stringify(template))
    materializeDynamicColumns(template, WATER_QUALITY_DYNAMIC_DATA)

    expect(template).toEqual(original)
    expect(dynamicTableOf(template).columns).toHaveLength(2)
    expect(dynamicTableOf(template).dynamicColumns?.columnId).toBe('wq-col-dynamic')
  })

  it('某行缺少某标准 → 该格留空', () => {
    const template = createWaterQualityDynamicTemplate()
    const data = JSON.parse(JSON.stringify(WATER_QUALITY_DYNAMIC_DATA)) as {
      result: Array<{ inspectionItem: string; resultValue: Array<{ standard: string }> }>
    }
    // 第一行删掉「杂项」
    data.result[0]!.resultValue = data.result[0]!.resultValue.filter(
      (x) => x.standard !== '杂项',
    )

    const { template: next } = materializeDynamicColumns(template, data)
    const table = dynamicTableOf(next)
    const miscIndex = table.columns.findIndex((c) => c.title === '杂项')
    expect(miscIndex).toBeGreaterThan(0)
    expect(table.data![0]![`${DYNAMIC_COLUMN_FIELD_PREFIX}${miscIndex - 1}`]).toBe('')
  })

  it('标准要求冲突 → 取首个非空值并告警', () => {
    const template = createWaterQualityDynamicTemplate()
    const data = JSON.parse(JSON.stringify(WATER_QUALITY_DYNAMIC_DATA)) as {
      result: Array<{
        resultValue: Array<{ standard: string; standardRequirement: string }>
      }>
    }
    data.result[1]!.resultValue[0]!.standardRequirement = '微黄'

    const { template: next, warnings } = materializeDynamicColumns(template, data)
    expect(warnings.some((w) => w.code === 'DYNAMIC_COLUMNS_CONFLICT')).toBe(true)
    const table = dynamicTableOf(next)
    const colorIndex = table.columns.findIndex((c) => c.title === '色泽')
    expect(cellText(table.cells![1]![colorIndex]!)).toBe('无色透明')
  })

  it('超过 maxColumns → 截断并告警', () => {
    const template = createWaterQualityDynamicTemplate()
    setSpec(template, { maxColumns: 3 })

    const { template: next, warnings } = materializeDynamicColumns(
      template,
      WATER_QUALITY_DYNAMIC_DATA,
    )
    expect(warnings.some((w) => w.code === 'DYNAMIC_COLUMNS_TRUNCATED')).toBe(true)
    expect(dynamicTableOf(next).columns).toHaveLength(4) // 1 固定 + 3 动态
    expect(dynamicTableOf(next).columns.map((c) => c.title)).toEqual([
      '检验项目',
      '色泽',
      '气味',
      '杂项',
    ])
  })

  it('数据为空 → 回退为 1 个空列并告警', () => {
    const template = createWaterQualityDynamicTemplate()
    const { template: next, warnings } = materializeDynamicColumns(template, { result: [] })
    expect(warnings.some((w) => w.code === 'DYNAMIC_COLUMNS_EMPTY')).toBe(true)
    const table = dynamicTableOf(next)
    expect(table.columns).toHaveLength(2)
    expect(table.data).toEqual([])
  })

  it('数组字段在行数据上不是数组 → 不物化（保留原表），不静默退化成 1 个空列', () => {
    const template = createWaterQualityDynamicTemplate()
    setSpec(template, { field: 'notAnArray' })

    const { template: next, warnings } = materializeDynamicColumns(
      template,
      WATER_QUALITY_DYNAMIC_DATA,
    )
    const warn = warnings.find((w) => w.code === 'DYNAMIC_COLUMNS_EMPTY')
    expect(warn?.message).toContain('不是数组')
    const table = dynamicTableOf(next)
    expect(table.columns).toHaveLength(2)
    expect(table.dataSource).toBe('result')
    expect(table.dynamicColumns).toBeDefined()
  })

  it('数组字段填成数据源本身 → 配置校验直接给出成因，不物化', () => {
    const template = createWaterQualityDynamicTemplate()
    setSpec(template, { field: 'result' })
    const issues = checkDynamicColumnsConfig(dynamicTableOf(template))
    expect(issues.some((i) => i.message.includes('数据源本身'))).toBe(true)

    const { template: next, warnings } = materializeDynamicColumns(
      template,
      WATER_QUALITY_DYNAMIC_DATA,
    )
    expect(warnings.some((w) => w.code === 'DYNAMIC_COLUMNS_INVALID')).toBe(true)
    expect(dynamicTableOf(next).dataSource).toBe('result')
  })

  it('数组字段的条目缺少列名 key → 不物化（保留原表）', () => {
    const template = createWaterQualityDynamicTemplate()
    setSpec(template, { keyField: 'nope' })

    const { template: next, warnings } = materializeDynamicColumns(
      template,
      WATER_QUALITY_DYNAMIC_DATA,
    )
    const warn = warnings.find((w) => w.code === 'DYNAMIC_COLUMNS_EMPTY')
    expect(warn?.message).toContain('列名 key')
    expect(dynamicTableOf(next).columns).toHaveLength(2)
  })

  it('替换范围外的列绑定动态列数组 → 配置校验报错；渲染按行展开，不 join 成逗号串', async () => {
    const template = createWaterQualityDynamicTemplate()
    const table = dynamicTableOf(template)
    // 固定列改成绑定嵌套数组的元素字段（用户实际症状：范围没覆盖这一列）
    table.columns[0]!.field = 'result[].resultValue[].standardRequirement'
    table.cells![2]![0] = {
      segments: [{ kind: 'field', path: 'result[].resultValue[].standardRequirement' }],
    }

    const issues = checkDynamicColumnsConfig(table)
    expect(issues.some((i) => i.code === 'DYNAMIC_COLUMNS_INVALID')).toBe(true)
    expect(issues.map((i) => i.message).join()).toContain('不在替换范围内')

    const { template: next, warnings } = materializeDynamicColumns(
      template,
      WATER_QUALITY_DYNAMIC_DATA,
    )
    expect(warnings.some((w) => w.code === 'DYNAMIC_COLUMNS_INVALID')).toBe(true)
    expect(dynamicTableOf(next).dynamicColumns).toBeDefined()

    const res = await render({ template: next, data: WATER_QUALITY_DYNAMIC_DATA, layout: { measurer: MEASURER } })
    const text = res.html
      .replace(/<style[\s\S]*?<\/style>/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
    expect(text).not.toContain('无色透明,无臭无味')
    expect(text).toContain('无臭无味')
  })

  it('占位列 id 不存在 → 不物化，原样返回并告警', () => {
    const template = createWaterQualityDynamicTemplate()
    setSpec(template, { columnId: 'nope' })

    const { template: next, warnings } = materializeDynamicColumns(
      template,
      WATER_QUALITY_DYNAMIC_DATA,
    )
    expect(warnings.some((w) => w.code === 'DYNAMIC_COLUMNS_INVALID')).toBe(true)
    expect(dynamicTableOf(next).columns).toHaveLength(2)
    expect(dynamicTableOf(next).dataSource).toBe('result')
  })

  it('labelgrid 内的动态列表格 → 告警跳过', () => {
    const template = createWaterQualityDynamicTemplate()
    const dynamic = dynamicTableOf(template)
    const components = bodyComponents(template)
    components.splice(
      components.indexOf(dynamic),
      1,
      {
        id: 'grid',
        type: 'labelgrid',
        left: 0,
        top: 0,
        width: 100,
        height: 50,
        children: [dynamic],
        printable: true,
      } as AnyControl,
    )

    const { warnings } = materializeDynamicColumns(template, WATER_QUALITY_DYNAMIC_DATA)
    expect(warnings.some((w) => w.code === 'DYNAMIC_COLUMNS_NESTED_UNSUPPORTED')).toBe(true)
  })
})

/* ============================== layout 集成 ============================== */

describe('layout() —— 动态列集成', () => {
  it('PlacedTable 展开为 8 列 / 2 行表头 / 5 行数据，内容与参考图一致', async () => {
    const result = await layout(
      createWaterQualityDynamicTemplate(),
      WATER_QUALITY_DYNAMIC_DATA,
      { measurer: MEASURER },
    )

    const tables = tablesById(result, 'wq-dynamic-table')
    expect(tables).toHaveLength(1)
    const table = tables[0]!

    expect(table.columns).toHaveLength(8)
    expect(table.columnWidths).toHaveLength(8)
    const widthSum = table.columnWidths.reduce((s, w) => s + w, 0)
    expect(widthSum).toBeCloseTo(186, 1)

    expect(table.headerRows).toHaveLength(2)
    expect(rowTexts(table.headerRows[0])).toEqual([
      '检验项目',
      '色泽',
      '气味',
      '杂项',
      '电导率',
      'PH值',
      '细菌总数',
      '大肠菌数',
    ])
    expect(rowTexts(table.headerRows[1])).toEqual([
      '标准要求',
      '无色透明',
      '无臭无味',
      '无可见杂质',
      '≤5.1us/cm（25℃）',
      '6.5-7.5',
      '≤100cfu/cm',
      '不得检出',
    ])

    expect(table.rows).toHaveLength(5)
    expect(rowTexts(table.rows[0])).toEqual([
      '自来水',
      '合格',
      '合格',
      '合格',
      '2.0',
      '7.0',
      '<10',
      '未检出',
    ])
    expect(rowTexts(table.rows[2])[0]).toBe('94.UV紫外线灯灭菌后')
    expect(rowTexts(table.rows[4])[0]).toBe('循环回流纯水储水箱')

    // meta / 签字表仍然存在
    expect(nodesById(result, 'wq-meta-table').length).toBeGreaterThanOrEqual(1)
    expect(nodesById(result, 'wq-footer-table').length).toBeGreaterThanOrEqual(1)

    // 不应有动态列相关告警
    expect(
      result.warnings.filter((w) => w.code.startsWith('DYNAMIC_COLUMNS_')),
    ).toHaveLength(0)
  })

  it('30 个项目跨页：每页表头 2 行重复，数据不重不漏，签字表在末页之后', async () => {
    const base = WATER_QUALITY_DYNAMIC_DATA.result as Array<{
      inspectionItem: string
      resultValue: unknown[]
    }>
    const data = {
      result: Array.from({ length: 30 }, (_, i) => ({
        inspectionItem: `${base[i % base.length]!.inspectionItem}-${i + 1}`,
        resultValue: JSON.parse(JSON.stringify(base[i % base.length]!.resultValue)),
      })),
    }

    const result = await layout(createWaterQualityDynamicTemplate(), data, {
      measurer: MEASURER,
    })
    expect(result.pages.length).toBeGreaterThanOrEqual(2)

    const slices = tablesById(result, 'wq-dynamic-table')
    expect(slices.length).toBeGreaterThanOrEqual(2)
    for (const slice of slices) {
      expect(slice.headerRows).toHaveLength(2)
      expect(slice.columns).toHaveLength(8)
    }

    const allRows = slices.flatMap((s) => s.rows)
    expect(allRows).toHaveLength(30)
    expect(new Set(allRows.map((r) => r.cells[0]!.text)).size).toBe(30)

    // 签字表在最后一页的最后一刀之后
    const lastPage = result.pages[result.pages.length - 1]!
    const footer = lastPage.body.find((n) => n.id === 'wq-footer-table')
    expect(footer).toBeTruthy()
    const lastSlice = [...lastPage.body]
      .reverse()
      .find((n) => n.kind === 'table' && n.id === 'wq-dynamic-table') as
      | PlacedTable
      | undefined
    if (lastSlice && footer) {
      expect(footer.top).toBeGreaterThanOrEqual(lastSlice.top + lastSlice.height - 1)
    }
  })
})

/* ============================== 嵌套数组字段 ============================== */

/**
 * 真实数据形状（YF-Stability-Report）：要摊成列名的数组在「子列表」里，
 *   stabilityTestItems[].testCondition[].testContent[]
 * 行粒度 = 每个 testCondition 一行；序号 / 测试间隔是父级字段，每行重复。
 */
const NESTED_DYNAMIC_DATA: Record<string, unknown> = {
  stabilityTestItems: [
    {
      itemSeq: '1',
      testInterval: '0月',
      testPicture: ['FileUpload/pic/item1-1.PNG'],
      customerTestPicture: ['FileUpload/pic/customer1-1.PNG'],
      testCondition: [
        {
          testItem: '-10℃',
          testContent: [
            { itemName: '测试温度', itemResult: '-10℃' },
            { itemName: '质感', itemResult: '正常' },
            { itemName: '颜色', itemResult: '无色' },
          ],
        },
        {
          testItem: '25℃',
          testContent: [
            { itemName: '测试温度', itemResult: '25℃' },
            { itemName: '质感', itemResult: '正常' },
            { itemName: '颜色', itemResult: '微黄' },
          ],
        },
      ],
    },
    {
      itemSeq: '2',
      testInterval: '3月',
      testPicture: ['FileUpload/pic/item2-1.PNG'],
      customerTestPicture: ['FileUpload/pic/customer2-1.PNG'],
      testCondition: [
        {
          testItem: '4℃',
          testContent: [
            { itemName: '测试温度', itemResult: '4℃' },
            { itemName: '质感', itemResult: '正常' },
            { itemName: '颜色', itemResult: '无色' },
          ],
        },
        {
          testItem: '40℃',
          testContent: [
            { itemName: '测试温度', itemResult: '40℃' },
            { itemName: '质感', itemResult: '偏软' },
            { itemName: '颜色', itemResult: '微黄' },
          ],
        },
      ],
    },
  ],
}

function createNestedDynamicTemplate(patch?: {
  field?: string
  dataSource?: string
  /** 追加在动态列之后的固定列（用于验证「范围外不受影响」） */
  extraColumns?: Array<{ id: string; title: string; field: string }>
}): TemplateData<AnyControl> {
  const extra = patch?.extraColumns ?? []
  const table: TableControl = {
    id: 'n-dyn-table',
    type: 'table',
    left: 12,
    top: 20,
    width: 186,
    height: 60,
    dataSource: patch?.dataSource ?? 'stabilityTestItems',
    headerRows: 1,
    staticRows: 0,
    columns: [
      { id: 'n-col-seq', title: '序号', field: 'stabilityTestItems[].itemSeq', width: 20 },
      {
        id: 'n-col-interval',
        title: '测试间隔',
        field: 'stabilityTestItems[].testInterval',
        width: 30,
      },
      { id: 'n-col-cond', title: '测试条件', field: 'testItem', width: 30 },
      {
        id: 'n-col-dyn',
        title: '检测结果',
        field: 'stabilityTestItems[].testCondition[].testContent[].itemResult',
        width: 60,
      },
      ...extra.map((c) => ({ ...c, width: 16 })),
    ],
    cells: [
      [
        { segments: [{ kind: 'text', value: '序号' }] },
        { segments: [{ kind: 'text', value: '测试间隔' }] },
        { segments: [{ kind: 'text', value: '测试条件' }] },
        { segments: [{ kind: 'text', value: '检测结果' }] },
        ...extra.map((c) => ({ segments: [{ kind: 'text' as const, value: c.title }] })),
      ],
      [
        { segments: [{ kind: 'field', path: 'stabilityTestItems[].itemSeq' }] },
        { segments: [{ kind: 'field', path: 'stabilityTestItems[].testInterval' }] },
        { segments: [{ kind: 'field', path: 'testItem' }] },
        {
          segments: [
            {
              kind: 'field',
              path: 'stabilityTestItems[].testCondition[].testContent[].itemResult',
            },
          ],
        },
        ...extra.map((c) => ({ segments: [{ kind: 'field' as const, path: c.field }] })),
      ],
    ],
    dynamicColumns: {
      columnId: 'n-col-dyn',
      field: patch?.field ?? 'testCondition[].testContent',
      keyField: 'itemName',
      valueField: 'itemResult',
      headerRow: 0,
      requirementRow: -1,
      maxColumns: 32,
    },
    options: { borders: 'all', rowHeightMode: 'auto', tableStyle: 'none' },
    printable: true,
  }

  return {
    version: '1.0',
    document: {
      type: 'report',
      page: {
        width: 210,
        height: 297,
        unit: 'mm',
        orientation: 'portrait',
        margin: { top: 12, right: 12, bottom: 12, left: 12 },
      },
      sections: [{ type: 'body', components: [table] }],
    },
  }
}

function nestedTableOf(template: TemplateData<AnyControl>): TableControl {
  return bodyComponents(template).find((c) => c.type === 'table') as TableControl
}

describe('动态列 —— 嵌套数组字段（数据源子列表下的数组）', () => {
  it('field = testCondition[].testContent：行粒度下钻到 testCondition，父级字段 sticky', async () => {
    const template = createNestedDynamicTemplate()
    const { template: next, warnings } = materializeDynamicColumns(
      template,
      NESTED_DYNAMIC_DATA,
    )
    expect(warnings).toHaveLength(0)

    const table = nestedTableOf(next)
    expect(table.columns.map((c) => c.title)).toEqual([
      '序号',
      '测试间隔',
      '测试条件',
      '测试温度',
      '质感',
      '颜色',
    ])
    expect(table.data).toHaveLength(4)
    // 父级链随行下传：每行 2 层（stabilityTestItems 项 + testCondition 项）
    expect(table.dataParents).toHaveLength(4)
    expect((table.dataParents![0]![0] as Record<string, unknown>).itemSeq).toBe('1')
    expect((table.dataParents![2]![0] as Record<string, unknown>).itemSeq).toBe('2')
    expect(table.dataParents![0]).toHaveLength(2)

    // 数据行 = testCondition 对象本身；testContent 已扁平化进 __op_dyn_i
    expect(table.data![0]).toMatchObject({
      testItem: '-10℃',
      __op_dyn_0: '-10℃',
      __op_dyn_2: '无色',
    })
    expect('testContent' in table.data![0]!).toBe(false)

    // 父级绝对路径保持完整（不能剥成 itemSeq），靠 __parentRows 解析
    expect(table.cells![1]![0]!.segments).toEqual([
      { kind: 'field', path: 'stabilityTestItems[].itemSeq' },
    ])
    expect(table.cells![1]![2]!.segments).toEqual([{ kind: 'field', path: 'testItem' }])

    // layout 全链路：4 行 × 6 列，父级字段每行重复而不是 join 成 "1,2"
    const res = await layout(next, NESTED_DYNAMIC_DATA, { measurer: MEASURER })
    const slices = tablesById(res, 'n-dyn-table')
    expect(slices.length).toBe(1)
    const rows = slices[0]!.rows
    expect(rows).toHaveLength(4)
    expect(rowTexts(rows[0])).toEqual(['1', '0月', '-10℃', '-10℃', '正常', '无色'])
    expect(rowTexts(rows[1])).toEqual(['1', '0月', '25℃', '25℃', '正常', '微黄'])
    expect(rowTexts(rows[2])).toEqual(['2', '3月', '4℃', '4℃', '正常', '无色'])
    expect(rowTexts(rows[3])).toEqual(['2', '3月', '40℃', '40℃', '偏软', '微黄'])
  })

  it('替换范围外的固定列沿用原数据源行语义：数组字段 / 父级字段不因下钻变空', async () => {
    // 用户症状：只配了替换范围，范围外的图片数组列（testPicture 等）渲染为空
    const template = createNestedDynamicTemplate({
      extraColumns: [
        { id: 'n-col-pic', title: '图片', field: 'testPicture' },
        { id: 'n-col-pic2', title: '图片[]', field: 'testPicture[]' },
        { id: 'n-col-cpic', title: '客户图片', field: 'customerTestPicture' },
        { id: 'n-col-seq2', title: '序号2', field: 'itemSeq' },
      ],
    })
    const { template: next, warnings } = materializeDynamicColumns(
      template,
      NESTED_DYNAMIC_DATA,
    )
    expect(warnings).toHaveLength(0)

    const res = await layout(next, NESTED_DYNAMIC_DATA, { measurer: MEASURER })
    const slices = tablesById(res, 'n-dyn-table')
    expect(slices).toHaveLength(1)
    expect(rowTexts(slices[0]!.rows[0])).toEqual([
      '1',
      '0月',
      '-10℃',
      '-10℃',
      '正常',
      '无色',
      'FileUpload/pic/item1-1.PNG',
      'FileUpload/pic/item1-1.PNG',
      'FileUpload/pic/customer1-1.PNG',
      '1',
    ])
    expect(rowTexts(slices[0]!.rows[2])).toEqual([
      '2',
      '3月',
      '4℃',
      '4℃',
      '正常',
      '无色',
      'FileUpload/pic/item2-1.PNG',
      'FileUpload/pic/item2-1.PNG',
      'FileUpload/pic/customer2-1.PNG',
      '2',
    ])
  })

  it('field 写完整路径（含数据源前缀）等价', () => {
    const template = createNestedDynamicTemplate({
      field: 'stabilityTestItems[].testCondition[].testContent',
    })
    const { template: next, warnings } = materializeDynamicColumns(
      template,
      NESTED_DYNAMIC_DATA,
    )
    expect(warnings).toHaveLength(0)
    const table = nestedTableOf(next)
    expect(table.columns).toHaveLength(6)
    expect(table.data).toHaveLength(4)
  })

  it('dataSource 本身就下钻到子列表（…testCondition[]）+ field=testContent 也可用', () => {
    const template = createNestedDynamicTemplate({
      dataSource: 'stabilityTestItems[].testCondition[]',
      field: 'testContent',
    })
    const { template: next, warnings } = materializeDynamicColumns(
      template,
      NESTED_DYNAMIC_DATA,
    )
    expect(warnings).toHaveLength(0)
    const table = nestedTableOf(next)
    expect(table.columns).toHaveLength(6)
    expect(table.data).toHaveLength(4)
    expect((table.dataParents![3]![0] as Record<string, unknown>).itemSeq).toBe('2')
  })

  it('嵌套路径以 [] 结尾 → 配置校验直接报路径非法，不物化', () => {
    const template = createNestedDynamicTemplate({ field: 'testCondition[].testContent[]' })
    const issues = checkDynamicColumnsConfig(nestedTableOf(template))
    expect(issues.some((i) => i.message.includes('路径非法'))).toBe(true)

    const { template: next, warnings } = materializeDynamicColumns(
      template,
      NESTED_DYNAMIC_DATA,
    )
    expect(warnings.some((w) => w.code === 'DYNAMIC_COLUMNS_INVALID')).toBe(true)
    const table = nestedTableOf(next)
    expect(table.columns).toHaveLength(4)
    expect(table.dynamicColumns).toBeDefined()
  })

  it('嵌套路径里叶子字段写错 → 告警指出下钻层级与叶子字段，不静默占位', () => {
    const template = createNestedDynamicTemplate({ field: 'testCondition[].nope' })
    const { template: next, warnings } = materializeDynamicColumns(
      template,
      NESTED_DYNAMIC_DATA,
    )
    const warn = warnings.find((w) => w.code === 'DYNAMIC_COLUMNS_EMPTY')
    expect(warn?.message).toContain('叶子字段')
    expect(warn?.message).toContain('已保留原表')
    expect(nestedTableOf(next).columns).toHaveLength(4)
  })

  it('子列表全为空数组 → 按空数据处理（1 个占位列），不报路径损坏以外的错', () => {
    const template = createNestedDynamicTemplate()
    const { template: next, warnings } = materializeDynamicColumns(template, {
      stabilityTestItems: [{ itemSeq: '1', testInterval: '0月', testCondition: [] }],
    })
    const warn = warnings.find((w) => w.code === 'DYNAMIC_COLUMNS_EMPTY')
    expect(warn?.message).toContain('数据为空')
    const table = nestedTableOf(next)
    expect(table.columns).toHaveLength(4) // 3 固定 + 1 占位
    expect(table.data).toEqual([])
  })

  it('嵌套字段不会被误判成「数组字段填成数据源本身」', () => {
    const template = createNestedDynamicTemplate()
    const issues = checkDynamicColumnsConfig(nestedTableOf(template))
    expect(issues.filter((i) => i.message.includes('数据源本身'))).toHaveLength(0)
  })
})

/* ============================== render 全链路（HTML） ============================== */

describe('render() —— 动态列 HTML 全链路', () => {
  /** 30 行数据：重复 5 个水质项目，重命名保证每行唯一 */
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

  it('预览 HTML 含 7 个动态列头 / 标准要求行 / 5 行数据', async () => {
    const res = await render({
      template: createWaterQualityDynamicTemplate(),
      data: WATER_QUALITY_DYNAMIC_DATA,
      layout: { measurer: MEASURER },
    })

    for (const text of [
      '色泽',
      '气味',
      '杂项',
      '电导率',
      'PH值',
      '细菌总数',
      '大肠菌数',
      '标准要求',
      '无色透明',
      '6.5-7.5',
      '自来水',
      '未检出',
    ]) {
      expect(res.html, `HTML 应包含「${text}」`).toContain(text)
    }

    // 数据行 = 5（表头 / 要求行不是 is-data）
    expect((res.html.match(/<tr class="is-data"/g) ?? []).length).toBe(5)
    expect(res.warnings.filter((w) => w.code.startsWith('DYNAMIC_COLUMNS_'))).toHaveLength(0)
  })

  it('30 行跨页：每页都带「色泽」表头（表头随页重复）', async () => {
    const res = await render({
      template: createWaterQualityDynamicTemplate(),
      data: makeManyRows(30),
      layout: { measurer: MEASURER },
    })

    expect(res.pages).toBeGreaterThanOrEqual(2)
    const headerCount = (res.html.match(/色泽/g) ?? []).length
    expect(headerCount).toBeGreaterThanOrEqual(2)
    expect((res.html.match(/<tr class="is-data"/g) ?? []).length).toBe(30)
    expect(res.warnings.filter((w) => w.code.startsWith('DYNAMIC_COLUMNS_'))).toHaveLength(0)
  })

  it('模板市场版（无 dataSource，内嵌 data）无需业务数据也能展开 7 列', async () => {
    const res = await render({
      template: createWaterQualityDynamicMarketTemplate(),
      data: {},
      layout: { measurer: MEASURER },
    })

    expect(res.html).toContain('色泽')
    expect(res.html).toContain('无色透明')
    expect((res.html.match(/<tr class="is-data"/g) ?? []).length).toBe(5)
    expect(res.warnings.filter((w) => w.code.startsWith('DYNAMIC_COLUMNS_'))).toHaveLength(0)
    expect(res.warnings.filter((w) => w.code === 'DATASOURCE_EMPTY')).toHaveLength(0)
  })
})
