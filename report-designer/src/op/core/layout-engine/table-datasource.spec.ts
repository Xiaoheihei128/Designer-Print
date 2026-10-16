/**
 * Table dataSource 误用回归测试
 *
 * 触发背景：TableProps 错误地把 <BindingEditor>（字段路径编辑器）当 Table 的
 * dataSource 下拉用，导致用户能选到 "Header.ReportNo" 这类字段路径——运行时
 * resolveRows() 拿到一个字符串（不是数组），触发 DATASOURCE_NOT_ARRAY 告警、
 * 表格一行不渲染。
 *
 * 本测试不依赖后端/网络，纯走 render() 全链路，覆盖三类易错场景：
 * 1. dataSource 写成字段路径（Header.ReportNo / ReportItems[].AnalysisItem）→ 必告警
 * 2. dataSource 写成正确的数组路径（ReportItems）→ 不告警，按数据展开行
 * 3. dataSource 路径在 data 中不存在 → 告警 DATASOURCE_EMPTY（而不是静默丢行）
 *
 * 后续若改 UI 让 BindingEditor 出现在 Table 之外其他地方，本测试会先红——防止回归。
 */
import { describe, expect, it } from 'vitest'

import { render } from '@op/core/sdk'
import type { AnyControl, TableControl } from '@op/types/control'
import type { TemplateData } from '@op/types/template'
import { createCjkMeasurer } from '@op/core/__tests__/cjk-measurer'

/** 最小化 Table 控件模板：1 表头 + 2 列 + 5 个设计行 */
function makeTableTemplate(dataSource: string): TemplateData<AnyControl> {
  const table: TableControl = {
    id: 'tbl',
    type: 'table',
    left: 10,
    top: 10,
    width: 100,
    height: 40,
    dataSource,
    columns: [
      { field: 'AnalysisItem', title: '项目', width: 50, align: 'left' },
      { field: 'FinalVal',     title: '值',   width: 50, align: 'right' },
    ],
    options: { repeatHeader: true, pageRows: 'auto' },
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
        margin: { top: 10, right: 10, bottom: 10, left: 10 },
      },
      sections: [
        { type: 'body', components: [table] },
      ],
    },
  }
}

/** 标准检验报告业务数据（沿用后端 catalog 契约） */
function makeReportData(rows = 3): Record<string, unknown> {
  return {
    Header: {
      ReportNo: 'RM-2026-00123',
      ReportDate: '2026-08-12',
      Inspector: '张伟',
    },
    ReportItems: Array.from({ length: rows }, (_, i) => ({
      AnalysisItem: ['外观', '香气', '含量'][i % 3] ?? `项目${i + 1}`,
      TestStandard: '符合规定',
      FinalVal: ['符合规定', '99.5%', '0.872'][i % 3] ?? `val${i + 1}`,
      InspectionResultName: '合格',
    })),
  }
}

describe('Table dataSource 误用回归', () => {
  const measurer = createCjkMeasurer()

  it('dataSource 写成字段路径（Header.ReportNo）→ 触发 DATASOURCE_NOT_ARRAY，0 行', async () => {
    const res = await render({
      template: makeTableTemplate('Header.ReportNo'),
      data: makeReportData(),
      layout: { measurer },
    })

    const warn = res.warnings.find((w) => w.code === 'DATASOURCE_NOT_ARRAY')
    expect(warn, `应触发 DATASOURCE_NOT_ARRAY，实际: ${JSON.stringify(res.warnings)}`).toBeDefined()
    expect(warn?.message).toContain('Header.ReportNo')
    expect(warn?.message).toMatch(/string|number|boolean|object/)
    // 没有数据行（is-data class 的 <tr>）
    const dataRows = res.html.match(/<tr class="is-data"/g) ?? []
    expect(dataRows.length).toBe(0)
  })

  it('dataSource 写成 number 字段路径（Header 不存在 → 取到对象/字符串）→ 触发 DATASOURCE_NOT_ARRAY', async () => {
    // 再压一个「数字字段」场景，验证 typeof 在 number 时也能正确告警
    const data = makeReportData()
    ;(data.Header as Record<string, unknown>).Quantity = 50
    const res = await render({
      template: makeTableTemplate('Header.Quantity'),
      data,
      layout: { measurer },
    })

    const warn = res.warnings.find((w) => w.code === 'DATASOURCE_NOT_ARRAY')
    expect(warn, `应触发 DATASOURCE_NOT_ARRAY，实际: ${JSON.stringify(res.warnings)}`).toBeDefined()
    expect(warn?.message).toContain('number')
  })

  it('dataSource = 正确数组路径（ReportItems）→ 不告警，按 data 长度展开行', async () => {
    const res = await render({
      template: makeTableTemplate('ReportItems'),
      data: makeReportData(5),
      layout: { measurer },
    })

    expect(res.warnings.filter((w) =>
      w.code === 'DATASOURCE_NOT_ARRAY' || w.code === 'DATASOURCE_EMPTY'
    )).toEqual([])
    const dataRows = res.html.match(/<tr class="is-data"/g) ?? []
    expect(dataRows.length).toBe(5)
  })

  it('dataSource 路径在 data 中不存在 → 触发 DATASOURCE_EMPTY（而非静默）', async () => {
    const res = await render({
      template: makeTableTemplate('NonExistentArray'),
      data: makeReportData(),
      layout: { measurer },
    })

    expect(res.warnings.some((w) => w.code === 'DATASOURCE_EMPTY')).toBe(true)
  })

  it('dataSource 留空 → 退化为布局网格（不告警）', async () => {
    const res = await render({
      template: makeTableTemplate(''),
      data: makeReportData(),
      layout: { measurer },
    })

    expect(res.warnings.filter((w) =>
      w.code === 'DATASOURCE_NOT_ARRAY' || w.code === 'DATASOURCE_EMPTY'
    )).toEqual([])
  })
})

/* ========== 2026-10-16 第十轮:嵌套数组行扩展(ReportItems[].TestRecord[]) ========== */

describe('Table dataSource 嵌套数组行扩展(第十轮)', () => {
  const measurer = createCjkMeasurer()

  /**
   * 构造「项目 + 子项」数据。
   * 例:items=2, children=[3,2] → 5 个 TestRecord leaf 行
   */
  function makeNestedData(items: number, children: number[]): Record<string, unknown> {
    return {
      Header: { ReportNo: 'RM-2026-00123', ReportDate: '2026-08-12' },
      ReportItems: Array.from({ length: items }, (_, i) => ({
        AnalysisItem: ['外观', '香气', '含量'][i % 3] ?? `项目${i + 1}`,
        TestStandard: '符合规定',
        TestRecord: Array.from({ length: children[i] ?? 0 }, (_, j) => ({
          RecordNo: `R${String(i + 1).padStart(2, '0')}${String(j + 1).padStart(2, '0')}`,
          Operator: ['张三', '李四', '王五'][j % 3] ?? `op${j + 1}`,
          FinalVal: `${99 + i * 0.1 + j * 0.01}`,
        })),
      })),
    }
  }

  /**
   * 构造一个 dataSource=最深层的表模板 + 4 列(父级 sticky 2 + 本行 specific 2)
   */
  function makeNestedTableTemplate(dataSource: string): TemplateData<AnyControl> {
    const table: TableControl = {
      id: 'tbl',
      type: 'table',
      left: 10,
      top: 10,
      width: 120,
      height: 50,
      dataSource,
      columns: [
        // 父级 sticky 列(从 ReportItem 取)
        { field: 'ReportItems[].AnalysisItem', title: '项目', width: 40, align: 'left' },
        { field: 'ReportItems[].TestStandard', title: '标准', width: 30, align: 'left' },
        // 本行 specific leaf 列(从 TestRecord 取)
        { field: 'RecordNo', title: '记录号', width: 30, align: 'center' },
        { field: 'Operator', title: '操作员', width: 20, align: 'center' },
      ],
      options: { repeatHeader: true, pageRows: 'auto' },
      printable: true,
    } as unknown as TableControl
    return {
      version: '1.0',
      document: {
        type: 'report',
        page: {
          width: 210,
          height: 297,
          unit: 'mm',
          orientation: 'portrait',
          margin: { top: 10, right: 10, bottom: 10, left: 10 },
        },
        sections: [
          { type: 'body', components: [table] },
        ],
      },
    }
  }

  it('dataSource=ReportItems[].TestRecord[] → 8 行(3+2+3),父级 sticky 重复', async () => {
    const res = await render({
      template: makeNestedTableTemplate('ReportItems[].TestRecord[]'),
      data: makeNestedData(3, [3, 2, 3]),
      layout: { measurer },
    })

    // 8 行 leaf
    const dataRows = res.html.match(/<tr class="is-data"/g) ?? []
    expect(dataRows.length).toBe(8)
    // 父级 sticky:每个 leaf 行都显示所属 ReportItem 的 AnalysisItem
    // 3 + 2 + 3 = 8,前 3 行 = 外观,中间 2 行 = 香气,最后 3 行 = 含量
    const projectCol = res.html.match(/<tr class="is-data"[\s\S]*?<\/tr>/g) ?? []
    expect(projectCol[0]).toContain('外观')
    expect(projectCol[0]).toContain('符合规定')
    expect(projectCol[2]).toContain('外观') // 重复(sticky)
    expect(projectCol[3]).toContain('香气')
    expect(projectCol[5]).toContain('含量')
    // 本行 specific:RecordNo 递增(R0101, R0102, R0103 / R0201, R0202 / R0301, R0302, R0303)
    expect(projectCol[0]).toContain('R0101') // i=0, j=0
    expect(projectCol[0]).toContain('张三')
    expect(projectCol[3]).toContain('R0201') // i=1, j=0
  })

  it('dataSource=ReportItems[].TestRecord[] + 中间层空数组 → 仍 1 行(空 cell)', async () => {
    // items=2, children=[3, 0] → 第 2 个 ReportItem 的 TestRecord 是空数组
    // 用户要求:中间层空数组 → 显示 1 行空(父级 sticky 仍展示)
    const res = await render({
      template: makeNestedTableTemplate('ReportItems[].TestRecord[]'),
      data: makeNestedData(2, [3, 0]),
      layout: { measurer },
    })

    const dataRows = res.html.match(/<tr class="is-data"/g) ?? []
    expect(dataRows.length).toBe(4) // 3 + 1(空) = 4
    // 最后一行是空(无 RecordNo / Operator),但父级 sticky 仍在
    // i=1 → AnalysisItem = ['外观','香气'][1%3] = '香气'
    const lastRow = (res.html.match(/<tr class="is-data"[\s\S]*?<\/tr>/g) ?? []).slice(-1)[0]!
    expect(lastRow).toContain('香气') // 父级 sticky,ReportItem[1].AnalysisItem
  })

  it('dataSource 路径在 data 中不存在 → 告警 + 0 行', async () => {
    const res = await render({
      template: makeNestedTableTemplate('ReportItems[].TestRecord[]'),
      data: { Header: { ReportNo: 'X' } }, // 没有 ReportItems 字段
      layout: { measurer },
    })

    expect(res.warnings.some((w) => w.code === 'DATASOURCE_EMPTY')).toBe(true)
    const dataRows = res.html.match(/<tr class="is-data"/g) ?? []
    expect(dataRows.length).toBe(0)
  })
})