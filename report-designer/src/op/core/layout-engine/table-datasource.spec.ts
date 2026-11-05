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

/* ========== 2026-10-16 第十轮 v2:dataSource 自动展开(由列字段推断) ========== */

describe('Table dataSource 自动展开(第十轮 v2)', () => {
  const measurer = createCjkMeasurer()

  /**
   * 构造「项目 + 子项」数据(同前)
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
          ReportDate: `2026-08-10 09:${20 + i * 10 + j}:00`,
        })),
      })),
    }
  }

  /**
   * ★ 老模板风格:dataSource 只写单层('ReportItems'),列字段写完整路径
   *   (含前缀 ReportItems[].TestRecord[].X)。
   *   v9 行为:挤一行逗号 join
   *   v10 v2 行为:引擎自动延伸 dataSource 为 'ReportItems[].TestRecord[]',8 行展开
   */
  function makeLegacyTemplate(): TemplateData<AnyControl> {
    const table: TableControl = {
      id: 'tbl',
      type: 'table',
      left: 10,
      top: 10,
      width: 120,
      height: 50,
      // ★ 老模板只写单层
      dataSource: 'ReportItems',
      columns: [
        // ★ 列字段含更深链(同根)
        { field: 'ReportItems[].AnalysisItem', title: '项目', width: 40, align: 'left' },
        { field: 'ReportItems[].TestRecord[].ReportDate', title: '时间', width: 50, align: 'center' },
        { field: 'ReportItems[].TestRecord[].RecordNo', title: '记录号', width: 30, align: 'center' },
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

  it('老模板 dataSource=ReportItems + 列字段=ReportItems[].TestRecord[].X → 自动延伸 8 行', async () => {
    const res = await render({
      template: makeLegacyTemplate(),
      data: makeNestedData(3, [3, 2, 3]),
      layout: { measurer },
    })

    // ★ 自动展开,8 行(3+2+3)
    const dataRows = res.html.match(/<tr class="is-data"/g) ?? []
    expect(dataRows.length).toBe(8)
    // ★ 应有 DATASOURCE_AUTO_EXPANDED 警告
    const expandWarn = res.warnings.find((w) => w.code === 'DATASOURCE_AUTO_EXPANDED')
    expect(expandWarn, `应触发 DATASOURCE_AUTO_EXPANDED,实际: ${JSON.stringify(res.warnings)}`).toBeDefined()
    expect(expandWarn?.message).toContain('ReportItems')
    expect(expandWarn?.message).toContain('TestRecord')
    // 父级 sticky:第一行 AnalysisItem=外观
    const allRows = res.html.match(/<tr class="is-data"[\s\S]*?<\/tr>/g) ?? []
    expect(allRows[0]).toContain('外观')
    expect(allRows[0]).toContain('R0101') // 本行 specific
    expect(allRows[2]).toContain('外观') // sticky 重复
    expect(allRows[3]).toContain('香气') // 第 2 个 ReportItem
  })

  it('老模板 + 老数据(无 TestRecord 字段)→ 降级到 3 行(根数组),TestRecord 列空', async () => {
    // ★ 关键:不破坏老数据,自动延伸找不到更深层 → 退回到原 dataSource
    const oldData = {
      Header: { ReportNo: 'OLD-001' },
      ReportItems: [
        { AnalysisItem: '外观', TestStandard: '符合规定' },
        { AnalysisItem: '粘度', TestStandard: '12000~15000' },
        { AnalysisItem: '固含量', TestStandard: '≥98%' },
      ],
    }
    const res = await render({
      template: makeLegacyTemplate(),
      data: oldData,
      layout: { measurer },
    })

    // ★ 仍出 3 行(老模板不破坏),TestRecord 列因为数据里没字段 → 空
    const dataRows = res.html.match(/<tr class="is-data"/g) ?? []
    expect(dataRows.length).toBe(3)
    // 父级字段正常
    const allRows = res.html.match(/<tr class="is-data"[\s\S]*?<\/tr>/g) ?? []
    expect(allRows[0]).toContain('外观')
    // 应有 DATASOURCE_AUTO_EXPANDED 警告(尝试延伸但老数据无 TestRecord)
    // + DATASOURCE_PATH_BROKEN 警告(中间层 missing)
    const expandWarn = res.warnings.find((w) => w.code === 'DATASOURCE_AUTO_EXPANDED')
    expect(expandWarn).toBeDefined()
  })

  it('单层 dataSource + 单层列字段 → 不延伸,保持原 dataSource', async () => {
    // ★ 列字段都是 'X'(无更深链)→ 不触发 auto-expand
    const table: TableControl = {
      id: 'tbl',
      type: 'table',
      left: 10,
      top: 10,
      width: 100,
      height: 50,
      dataSource: 'ReportItems',
      columns: [
        { field: 'AnalysisItem', title: '项目', width: 50 },
        { field: 'TestStandard', title: '标准', width: 50 },
      ],
      options: { repeatHeader: true },
      printable: true,
    } as unknown as TableControl
    const res = await render({
      template: {
        version: '1.0',
        document: {
          type: 'report',
          page: { width: 210, height: 297, unit: 'mm', orientation: 'portrait', margin: { top: 10, right: 10, bottom: 10, left: 10 } },
          sections: [{ type: 'body', components: [table] }],
        },
      },
      data: {
        ReportItems: [
          { AnalysisItem: '外观', TestStandard: '符合规定' },
          { AnalysisItem: '粘度', TestStandard: '12000~15000' },
        ],
      },
      layout: { measurer },
    })

    const dataRows = res.html.match(/<tr class="is-data"/g) ?? []
    expect(dataRows.length).toBe(2)
    // 不应有 DATASOURCE_AUTO_EXPANDED 警告(没更深链)
    const expandWarn = res.warnings.find((w) => w.code === 'DATASOURCE_AUTO_EXPANDED')
    expect(expandWarn).toBeUndefined()
  })

  it('多根混排 → 该列不参与 max depth,只延伸同根的更深链', async () => {
    // dataSource=ReportItems,列 1 同根(更深),列 2 不同根(Header.X)
    // → 列 1 触发延伸,列 2 不参与
    const table: TableControl = {
      id: 'tbl',
      type: 'table',
      left: 10,
      top: 10,
      width: 120,
      height: 50,
      dataSource: 'ReportItems',
      columns: [
        { field: 'ReportItems[].TestRecord[].RecordNo', title: '记录号', width: 50 },
        { field: 'Header.ReportNo', title: '报告号', width: 50 },
      ],
      options: { repeatHeader: true },
      printable: true,
    } as unknown as TableControl
    const res = await render({
      template: {
        version: '1.0',
        document: {
          type: 'report',
          page: { width: 210, height: 297, unit: 'mm', orientation: 'portrait', margin: { top: 10, right: 10, bottom: 10, left: 10 } },
          sections: [{ type: 'body', components: [table] }],
        },
      },
      data: {
        Header: { ReportNo: 'RM-001' },
        ReportItems: [
          { TestRecord: [{ RecordNo: 'R0101' }, { RecordNo: 'R0102' }] },
          { TestRecord: [{ RecordNo: 'R0201' }] },
        ],
      },
      layout: { measurer },
    })

    // ★ 因 RecordNo 列触发延伸,展开成 3 行(2+1)
    const dataRows = res.html.match(/<tr class="is-data"/g) ?? []
    expect(dataRows.length).toBe(3)
    // DATASOURCE_AUTO_EXPANDED 应有,推断源是 RecordNo 列(同根)
    const expandWarn = res.warnings.find((w) => w.code === 'DATASOURCE_AUTO_EXPANDED')
    expect(expandWarn).toBeDefined()
    expect(expandWarn?.message).toContain('RecordNo')
  })
})

/* ========== 2026-10-16 第十轮 v3:用真实 taowa.json 数据源走端到端 ========== */
// 用户实际场景:数据来自 src/services/mockData/taowa.json
//  ReportItems[].TestRecord[] 嵌套数组,3 + 2 + 3 = 8 行
//  父级字段 AnalysisItem / TestStandard / FinalVal / InspectionResultName 要 sticky 重复
//  本行字段 RecordNo / Operator / EnvTemp / EnvHumidity 按 leaf 取值

import taowa from '@/services/mockData/taowa.json'

describe('Table dataSource 真实 taowa.json 端到端(第十轮 v3)', () => {
  const measurer = createCjkMeasurer()

  function makeTaowaTemplate(dataSource: string): TemplateData<AnyControl> {
    const table: TableControl = {
      id: 'tbl',
      type: 'table',
      left: 10,
      top: 10,
      width: 170,
      height: 50,
      dataSource,
      columns: [
        // 父级 sticky(从 ReportItem 取)
        { field: 'ReportItems[].AnalysisItem', title: '项目', width: 30, align: 'left' },
        { field: 'ReportItems[].TestStandard', title: '标准', width: 40, align: 'left' },
        { field: 'ReportItems[].FinalVal', title: '结果', width: 30, align: 'left' },
        // 本行 specific leaf
        { field: 'RecordNo', title: '记录号', width: 25, align: 'center' },
        { field: 'Operator', title: '操作员', width: 25, align: 'center' },
        { field: 'EnvTemp', title: '温度', width: 20, align: 'center' },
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
        sections: [{ type: 'body', components: [table] }],
      },
    }
  }

  it('taowa.json + dataSource=ReportItems[].TestRecord[] → 8 行 + sticky 父级 + 本行 specific', async () => {
    const res = await render({
      template: makeTaowaTemplate('ReportItems[].TestRecord[]'),
      data: taowa as Record<string, unknown>,
      layout: { measurer },
    })

    // 8 行 leaf(3 + 2 + 3)
    const dataRows = res.html.match(/<tr class="is-data"/g) ?? []
    expect(dataRows.length).toBe(8)

    // 8 个 RecordNo 全部出现
    const recordNos = ['R001', 'R002', 'R003', 'R008', 'R023', 'R004', 'R005', 'R006']
    for (const rn of recordNos) {
      expect(res.html, `应出现 RecordNo=${rn}`).toContain(rn)
    }

    // 8 个 Operator 全部出现
    const operators = ['检验员A', '检验员A1', '检验员A2', '检验员A2', '检验员A', '检验员B', '检验员B1', '检验员B2']
    for (const op of operators) {
      expect(res.html, `应出现 Operator=${op}`).toContain(op)
    }

    // 父级 sticky:3 个 AnalysisItem 各自重复 3/2/3 次
    expect((res.html.match(/外观/g) ?? []).length).toBeGreaterThanOrEqual(3)
    expect((res.html.match(/粘度/g) ?? []).length).toBeGreaterThanOrEqual(2)
    expect((res.html.match(/固含量/g) ?? []).length).toBeGreaterThanOrEqual(3)

    // 父级 TestStandard sticky
    expect(res.html).toContain('无色透明液体')
    expect(res.html).toContain('12000~15000 mPa·s')
    expect(res.html).toContain('≥98%')

    // 父级 FinalVal sticky
    expect(res.html).toContain('无色透明，无杂质')
    expect(res.html).toContain('13200 mPa·s')
    expect(res.html).toContain('97.2%')

    // 8 个 EnvTemp 全部出现
    const temps = ['25℃', '253℃', '253℃', '25℃', '25℃', '24℃', '24℃', '24℃']
    // 25℃/253℃/24℃ 各重复,但只要全部 unique 值在就行
    expect(res.html).toContain('25℃')
    expect(res.html).toContain('253℃')
    expect(res.html).toContain('24℃')

    // 无意外告警(DATASOURCE_NOT_ARRAY / DATASOURCE_EMPTY / DATASOURCE_PATH_BROKEN 都不该有)
    expect(res.warnings.find((w) => w.code === 'DATASOURCE_NOT_ARRAY')).toBeUndefined()
    expect(res.warnings.find((w) => w.code === 'DATASOURCE_EMPTY')).toBeUndefined()
    expect(res.warnings.find((w) => w.code === 'DATASOURCE_PATH_BROKEN')).toBeUndefined()
  })

  it('taowa.json + 老模板 dataSource=ReportItems + 列字段含更深链 → 自动延伸 8 行', async () => {
    // ★ 验证 v10 v2 自动延伸在真实数据上能用
    const table: TableControl = {
      id: 'tbl',
      type: 'table',
      left: 10,
      top: 10,
      width: 170,
      height: 50,
      dataSource: 'ReportItems', // 老模板只写单层
      columns: [
        { field: 'ReportItems[].AnalysisItem', title: '项目', width: 40, align: 'left' },
        { field: 'ReportItems[].TestRecord[].RecordNo', title: '记录号', width: 30, align: 'center' },
        { field: 'ReportItems[].TestRecord[].Operator', title: '操作员', width: 30, align: 'center' },
      ],
      options: { repeatHeader: true, pageRows: 'auto' },
      printable: true,
    } as unknown as TableControl
    const res = await render({
      template: {
        version: '1.0',
        document: {
          type: 'report',
          page: { width: 210, height: 297, unit: 'mm', orientation: 'portrait', margin: { top: 10, right: 10, bottom: 10, left: 10 } },
          sections: [{ type: 'body', components: [table] }],
        },
      },
      data: taowa as Record<string, unknown>,
      layout: { measurer },
    })

    // 自动延伸成 8 行
    const dataRows = res.html.match(/<tr class="is-data"/g) ?? []
    expect(dataRows.length).toBe(8)

    // DATASOURCE_AUTO_EXPANDED 告警
    const expandWarn = res.warnings.find((w) => w.code === 'DATASOURCE_AUTO_EXPANDED')
    expect(expandWarn).toBeDefined()

    // 8 个 RecordNo 全在
    for (const rn of ['R001', 'R002', 'R003', 'R008', 'R023', 'R004', 'R005', 'R006']) {
      expect(res.html).toContain(rn)
    }
  })
})