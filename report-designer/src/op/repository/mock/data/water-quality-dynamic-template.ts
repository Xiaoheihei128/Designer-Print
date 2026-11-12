/**
 * 方案 A 示例：水质检验报告（动态列 / 行转列）
 *
 * 结构 = 三张表：
 *   1. meta 表（5×5 静态）：报告编号 / 产品 / 批号 / 依据 / 结论
 *   2. 动态表（1 固定列 + N 动态列，2 行表头）：检验项目 × 检测标准
 *   3. 签字表（5×4 静态）：检验人 / 复核人 / 审核人 / 日期
 *
 * 只有中间的动态表配置了 `dynamicColumns`；预览 / 打印 / 导出时
 * `result[].resultValue[]` 会按 standard 首次出现顺序摊成表头 N 列。
 */
import type { AnyControl, TableCell, TableCellStyle, TableControl, TableColumn } from '@op/types/control'
import type { TemplateData } from '@op/types/template'

export const WATER_QUALITY_DYNAMIC_TEMPLATE_NAME = '水质检验报告（动态列 · 方案A）'
export const WATER_QUALITY_DYNAMIC_DATA_NAME = '水质检验记录（行转列示例）'

const PAGE_W = 210
const PAGE_H = 297
const LEFT = 12
const CONTENT_W = 186

const HEADER_STYLE: TableCellStyle = {
  bold: true,
  align: 'center',
  backgroundColor: '#f2f2f2',
}
const BODY_STYLE: TableCellStyle = { align: 'center' }
const LABEL_STYLE: TableCellStyle = { bold: true, align: 'left' }

function textCell(value: string, style?: TableCellStyle): TableCell {
  return { segments: value ? [{ kind: 'text', value }] : [], style }
}

function fieldCell(path: string, style?: TableCellStyle): TableCell {
  return { segments: [{ kind: 'field', path }], style }
}

function metaColumns(): TableColumn[] {
  return [30, 46, 28, 46, 36].map((width, i) => ({
    id: `wq-meta-col-${i}`,
    title: '',
    width,
  }))
}

const META_CELLS: TableCell[][] = [
  [textCell('报告编号', LABEL_STYLE), textCell('WQ-2026-1111'), textCell('检测日期', LABEL_STYLE), textCell('2026-11-11'), textCell('')],
  [textCell('产品名称', LABEL_STYLE), textCell('纯化水'), textCell('规格型号', LABEL_STYLE), textCell('25L/桶'), textCell('')],
  [textCell('生产批号', LABEL_STYLE), textCell('20261111-01'), textCell('取样日期', LABEL_STYLE), textCell('2026-11-11'), textCell('')],
  [textCell('检验依据', LABEL_STYLE), textCell('《中国药典》2025年版 四部 通则0261'), textCell(''), textCell(''), textCell('')],
  [textCell('检验结论', LABEL_STYLE), textCell('合格'), textCell(''), textCell(''), textCell('')],
]

const FOOTER_CELLS: TableCell[][] = [
  [textCell('检验人', LABEL_STYLE), textCell(''), textCell('复核人', LABEL_STYLE), textCell(''), textCell('')],
  [textCell('日期', LABEL_STYLE), textCell(''), textCell('日期', LABEL_STYLE), textCell(''), textCell('')],
  [textCell('审核人', LABEL_STYLE), textCell(''), textCell('批准人', LABEL_STYLE), textCell(''), textCell('')],
  [textCell('备注', LABEL_STYLE), textCell(''), textCell(''), textCell(''), textCell('')],
]

/**
 * 构建方案 A 示例模板。
 * 动态表占位列宽 156mm 代表整个动态带；预览 N=7 时每列 156/7 ≈ 22.3mm。
 */
export function createWaterQualityDynamicTemplate(): TemplateData<AnyControl> {
  const metaTable: TableControl = {
    id: 'wq-meta-table',
    type: 'table',
    left: LEFT,
    top: 28,
    width: CONTENT_W,
    height: 38,
    columns: metaColumns(),
    cells: META_CELLS,
    headerRows: 0,
    designRows: META_CELLS.length,
    options: { borders: 'all', rowHeightMode: 'auto', tableStyle: 'none' },
    printable: true,
  }

  const dynamicTable: TableControl = {
    id: 'wq-dynamic-table',
    type: 'table',
    left: LEFT,
    top: 68,
    width: CONTENT_W,
    height: 64,
    dataSource: 'result',
    headerRows: 2,
    staticRows: 0,
    columns: [
      {
        id: 'wq-col-item',
        title: '检验项目',
        field: 'result[].inspectionItem',
        width: 30,
        align: 'center',
        headerAlign: 'center',
      },
      {
        id: 'wq-col-dynamic',
        title: '检测标准',
        field: 'result[].resultValue[].testResult',
        width: 156,
        align: 'center',
        headerAlign: 'center',
      },
    ],
    cells: [
      [textCell('检验项目', HEADER_STYLE), textCell('检测标准', HEADER_STYLE)],
      [textCell('标准要求', HEADER_STYLE), textCell('', HEADER_STYLE)],
      [fieldCell('result[].inspectionItem', BODY_STYLE), fieldCell('result[].resultValue[].testResult', BODY_STYLE)],
    ],
    dynamicColumns: {
      columnId: 'wq-col-dynamic',
      field: 'resultValue',
      keyField: 'standard',
      valueField: 'testResult',
      requirementField: 'standardRequirement',
      headerRow: 0,
      requirementRow: 1,
      maxColumns: 32,
    },
    options: {
      repeatHeader: true,
      borders: 'all',
      rowHeightMode: 'auto',
      tableStyle: 'none',
    },
    printable: true,
  }

  const footerTable: TableControl = {
    id: 'wq-footer-table',
    type: 'table',
    left: LEFT,
    top: 140,
    width: CONTENT_W,
    height: 32,
    columns: metaColumns(),
    cells: FOOTER_CELLS,
    headerRows: 0,
    designRows: FOOTER_CELLS.length,
    options: { borders: 'all', rowHeightMode: 'auto', tableStyle: 'none' },
    printable: true,
  }

  const body: AnyControl[] = [
    {
      id: 'wq-company',
      type: 'text',
      left: LEFT,
      top: 8,
      width: CONTENT_W,
      height: 6,
      value: '示例药业有限公司',
      style: { fontSize: 10, fontWeight: 'bold', fill: '#333333' },
      printable: true,
    },
    {
      id: 'wq-title',
      type: 'text',
      left: LEFT,
      top: 14,
      width: CONTENT_W,
      height: 10,
      value: '水质检验报告',
      style: { fontSize: 18, fontWeight: 'bold', textAlign: 'center' },
      printable: true,
    },
    metaTable,
    dynamicTable,
    footerTable,
  ]

  return {
    version: '1.0',
    document: {
      type: 'report',
      page: {
        width: PAGE_W,
        height: PAGE_H,
        unit: 'mm',
        orientation: 'portrait',
        margin: { top: 12, right: 12, bottom: 12, left: 12 },
      },
      sections: [{ type: 'body', components: body }],
    },
  }
}

/** 与 QMS 前端 init.js 一致的数据形状：result[].resultValue[].{standard,standardRequirement,testResult} */
export const WATER_QUALITY_DYNAMIC_DATA: Record<string, unknown> = {  result: [
    {
      inspectionItem: '自来水',
      resultValue: [
        { standard: '色泽', standardRequirement: '无色透明', testResult: '合格' },
        { standard: '气味', standardRequirement: '无臭无味', testResult: '合格' },
        { standard: '杂项', standardRequirement: '无可见杂质', testResult: '合格' },
        { standard: '电导率', standardRequirement: '≤5.1us/cm（25℃）', testResult: '2.0' },
        { standard: 'PH值', standardRequirement: '6.5-7.5', testResult: '7.0' },
        { standard: '细菌总数', standardRequirement: '≤100cfu/cm', testResult: '<10' },
        { standard: '大肠菌数', standardRequirement: '不得检出', testResult: '未检出' },
      ],
    },
    {
      inspectionItem: '一级RO系统',
      resultValue: [
        { standard: '色泽', standardRequirement: '无色透明', testResult: '合格' },
        { standard: '气味', standardRequirement: '无臭无味', testResult: '合格' },
        { standard: '杂项', standardRequirement: '无可见杂质', testResult: '合格' },
        { standard: '电导率', standardRequirement: '≤5.1us/cm（25℃）', testResult: '1.2' },
        { standard: 'PH值', standardRequirement: '6.5-7.5', testResult: '6.8' },
        { standard: '细菌总数', standardRequirement: '≤100cfu/cm', testResult: '<10' },
        { standard: '大肠菌数', standardRequirement: '不得检出', testResult: '未检出' },
      ],
    },
    {
      inspectionItem: '94.UV紫外线灯灭菌后',
      resultValue: [
        { standard: '色泽', standardRequirement: '无色透明', testResult: '合格' },
        { standard: '气味', standardRequirement: '无臭无味', testResult: '合格' },
        { standard: '杂项', standardRequirement: '无可见杂质', testResult: '合格' },
        { standard: '电导率', standardRequirement: '≤5.1us/cm（25℃）', testResult: '1.1' },
        { standard: 'PH值', standardRequirement: '6.5-7.5', testResult: '6.7' },
        { standard: '细菌总数', standardRequirement: '≤100cfu/cm', testResult: '<5' },
        { standard: '大肠菌数', standardRequirement: '不得检出', testResult: '未检出' },
      ],
    },
    {
      inspectionItem: '二级RO系统',
      resultValue: [
        { standard: '色泽', standardRequirement: '无色透明', testResult: '合格' },
        { standard: '气味', standardRequirement: '无臭无味', testResult: '合格' },
        { standard: '杂项', standardRequirement: '无可见杂质', testResult: '合格' },
        { standard: '电导率', standardRequirement: '≤5.1us/cm（25℃）', testResult: '0.9' },
        { standard: 'PH值', standardRequirement: '6.5-7.5', testResult: '6.6' },
        { standard: '细菌总数', standardRequirement: '≤100cfu/cm', testResult: '<5' },
        { standard: '大肠菌数', standardRequirement: '不得检出', testResult: '未检出' },
      ],
    },
    {
      inspectionItem: '循环回流纯水储水箱',
      resultValue: [
        { standard: '色泽', standardRequirement: '无色透明', testResult: '合格' },
        { standard: '气味', standardRequirement: '无臭无味', testResult: '合格' },
        { standard: '杂项', standardRequirement: '无可见杂质', testResult: '合格' },
        { standard: '电导率', standardRequirement: '≤5.1us/cm（25℃）', testResult: '1.0' },
        { standard: 'PH值', standardRequirement: '6.5-7.5', testResult: '6.9' },
        { standard: '细菌总数', standardRequirement: '≤100cfu/cm', testResult: '<10' },
        { standard: '大肠菌数', standardRequirement: '不得检出', testResult: '未检出' },
      ],
    },
  ],
}

/**
 * 模板市场版本：把示例数据直接写进动态表的 `control.data`，并去掉 `dataSource`
 * （市场模板不依赖后端字段目录）。载入画布后点「预览」即可看到 7 列展开效果，
 * 无需额外准备数据源。
 */
export function createWaterQualityDynamicMarketTemplate(): TemplateData<AnyControl> {
  const template = createWaterQualityDynamicTemplate()
  const body = template.document.sections.find((s) => s.type === 'body')
  const table = body?.components.find((c) => c.id === 'wq-dynamic-table') as
    | TableControl
    | undefined
  if (table) {
    table.dataSource = undefined
    table.data = (WATER_QUALITY_DYNAMIC_DATA.result as Array<Record<string, unknown>>).map(
      (row) => ({ ...row }),
    )
  }
  return template
}
