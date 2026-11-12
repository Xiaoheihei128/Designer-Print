/**
 * 动态列 v2 示例：水质检验报告（单表分带）
 *
 * 与 v1 三表方案（water-quality-dynamic-template.ts）的区别：
 * **整张报告表就是一张设计表**，配置 `dynamicColumns` 后，排版时自动拆成三带：
 *
 *   ┌ 静态表头带（5 行 meta：报告编号 / 产品 / 批号 / 依据 / 结论）—— 只在第 1 页
 *   ├ 动态数据带（列名行 + 标准要求行 + 数据行）—— 每页重复动态表头
 *   └ 固定尾行带（4 行签字栏）—— 只在最后一页、紧贴末片
 *
 * 替换范围 = 第 2～4 列（检测标准 / 检测值 / 检测结果，共 156mm），
 * 按 `result[].resultValue[].standard` 首次出现顺序展开为 N 列。
 */
import type {
  AnyControl,
  TableCell,
  TableCellStyle,
  TableControl,
  TableColumn,
} from '@op/types/control'
import type { TemplateData } from '@op/types/template'
import { WATER_QUALITY_DYNAMIC_DATA } from './water-quality-dynamic-template'

export const WATER_QUALITY_ROW_BAND_TEMPLATE_NAME = '水质检验报告（动态列 · 单表分带）'

const PAGE_W = 210
const PAGE_H = 297
const LEFT = 12
const CONTENT_W = 186
/** 动态表 ID（测试/调试用 data-id 亦为此值） */
export const ROW_BAND_TABLE_ID = 'wqrb-table'

const HEADER_STYLE: TableCellStyle = {
  bold: true,
  align: 'center',
  backgroundColor: '#f2f2f2',
}
const META_LABEL_STYLE: TableCellStyle = { bold: true, align: 'left' }
const BODY_STYLE: TableCellStyle = { align: 'center' }

function textCell(value: string, style?: TableCellStyle, colSpan?: number): TableCell {
  const cell: TableCell = { segments: value ? [{ kind: 'text', value }] : [], style }
  if (colSpan && colSpan > 1) cell.colSpan = colSpan
  return cell
}

function fieldCell(path: string, style?: TableCellStyle): TableCell {
  return { segments: [{ kind: 'field', path }], style }
}

function columns(): TableColumn[] {
  return [
    { id: 'wqrb-col-item', title: '检验项目', field: 'result[].inspectionItem', width: 30, align: 'center', headerAlign: 'center' },
    { id: 'wqrb-col-a', title: '检测标准', field: 'result[].resultValue[].testResult', width: 50, align: 'center', headerAlign: 'center' },
    { id: 'wqrb-col-b', title: '检测值', field: 'result[].resultValue[].testResult', width: 35, align: 'center', headerAlign: 'center' },
    { id: 'wqrb-col-c', title: '检测结果', field: 'result[].resultValue[].testResult', width: 71, align: 'center', headerAlign: 'center' },
  ]
}

/**
 * 12 行设计网格：
 * 0-4 meta（静态表头带） / 5 列名行 + 6 标准要求行（动态表头） / 7 数据模板行 / 8-11 签字栏（固定尾行）
 */
function cells(): TableCell[][] {
  return [
    [textCell('报告编号', META_LABEL_STYLE), textCell('WQ-2026-1112'), textCell('检测日期', META_LABEL_STYLE), textCell('2026-11-12')],
    [textCell('产品名称', META_LABEL_STYLE), textCell('纯化水'), textCell('规格型号', META_LABEL_STYLE), textCell('25L/桶')],
    [textCell('生产批号', META_LABEL_STYLE), textCell('20261112-01'), textCell('取样日期', META_LABEL_STYLE), textCell('2026-11-12')],
    [textCell('检验依据', META_LABEL_STYLE), textCell('《中国药典》2025年版 四部 通则0261', undefined, 3)],
    [textCell('检验结论', META_LABEL_STYLE), textCell('合格', { align: 'left', bold: true }, 3)],

    // 动态表头：列名行（key）+ 标准要求行
    [textCell('检验项目', HEADER_STYLE), textCell('检测标准', HEADER_STYLE), textCell('检测值', HEADER_STYLE), textCell('检测结果', HEADER_STYLE)],
    [textCell('标准要求', HEADER_STYLE), textCell('', HEADER_STYLE), textCell('', HEADER_STYLE), textCell('', HEADER_STYLE)],

    // 数据模板行（运行期按 result 行逐条实例化）
    [
      fieldCell('result[].inspectionItem', BODY_STYLE),
      fieldCell('result[].resultValue[].testResult', BODY_STYLE),
      fieldCell('result[].resultValue[].testResult', BODY_STYLE),
      fieldCell('result[].resultValue[].testResult', BODY_STYLE),
    ],

    // 固定尾行（保持 4 列原布局）
    [textCell('检验人', META_LABEL_STYLE), textCell('张晋'), textCell('复核人', META_LABEL_STYLE), textCell('')],
    [textCell('日期', META_LABEL_STYLE), textCell('2026-11-12'), textCell('日期', META_LABEL_STYLE), textCell('')],
    [textCell('审核人', META_LABEL_STYLE), textCell(''), textCell('批准人', META_LABEL_STYLE), textCell('')],
    [textCell('备注', META_LABEL_STYLE), textCell('本报告仅对本次送检样品负责', { align: 'left' }, 3)],
  ]
}

export function createWaterQualityRowBandTemplate(): TemplateData<AnyControl> {
  const table: TableControl = {
    id: ROW_BAND_TABLE_ID,
    type: 'table',
    left: LEFT,
    top: 28,
    width: CONTENT_W,
    height: 100,
    dataSource: 'result',
    headerRows: 7,
    staticRows: 4,
    columns: columns(),
    cells: cells(),
    dynamicColumns: {
      columnId: 'wqrb-col-a',
      columnIds: ['wqrb-col-a', 'wqrb-col-b', 'wqrb-col-c'],
      field: 'resultValue',
      keyField: 'standard',
      valueField: 'testResult',
      requirementField: 'standardRequirement',
      headerRow: 5,
      requirementRow: 6,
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

  const body: AnyControl[] = [
    {
      id: 'wqrb-company',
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
      id: 'wqrb-title',
      type: 'text',
      left: LEFT,
      top: 14,
      width: CONTENT_W,
      height: 10,
      value: '水质检验报告',
      style: { fontSize: 18, fontWeight: 'bold', textAlign: 'center' },
      printable: true,
    },
    table,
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

/**
 * 模板市场版本：把示例数据直接写进表格 `control.data`，并去掉 `dataSource`
 * （市场模板不依赖后端字段目录）。载入画布后点「预览」即可看到分带展开效果。
 */
export function createWaterQualityRowBandMarketTemplate(): TemplateData<AnyControl> {
  const template = createWaterQualityRowBandTemplate()
  const body = template.document.sections.find((s) => s.type === 'body')
  const table = body?.components.find((c) => c.id === ROW_BAND_TABLE_ID) as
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
