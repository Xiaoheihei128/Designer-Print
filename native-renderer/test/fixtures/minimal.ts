/**
 * 合成模板夹具 —— 不依赖任何外部模板库，覆盖渲染链路的关键分支：
 * 文本 / 表格（colSpan + rowSpan）/ 条码 / 二维码 / 矩形形状。
 */
import type { AnyControl, TableCell, TextControl } from '@op/types/control'
import type { TemplateData } from '@op/types/template'

/** 等宽测试测量器：1 字符 = 10px，方便断言换行 */
export const monoMeasure = (text: string): number => Array.from(text).length * 10

export function a4Page(): TemplateData<AnyControl>['document']['page'] {
  return {
    width: 210,
    height: 297,
    unit: 'mm',
    orientation: 'portrait',
    margin: { top: 10, bottom: 10, left: 10, right: 10 },
  }
}

function text(id: string, value: string, left: number, top: number, width = 80, height = 8): TextControl {
  return {
    id,
    type: 'text',
    left,
    top,
    width,
    height,
    value,
    style: { fontSize: 12, fontWeight: 'normal' },
  }
}

function cell(text: string, extra: Partial<TableCell> = {}): TableCell {
  return { text, ...extra }
}

/**
 * 最小可渲染模板（A4 纵向）：
 * - 行 0：标题文本
 * - 表格：表头 1 行（两列合并），正文 2 行（含 rowSpan=2 的锚点）
 * - 条码 / 二维码 / 圆角矩形
 */
export function minimalTemplate(): TemplateData<AnyControl> {
  const table = {
    id: 't1',
    type: 'table' as const,
    left: 10,
    top: 30,
    width: 120,
    height: 40,
    headerRows: 1,
    columns: [
      { id: 'c1', title: '项目', width: 60 },
      { id: 'c2', title: '结果', width: 60 },
    ],
    cells: [
      [cell('检验项目', { colSpan: 2, style: { bold: true } }), cell('')],
      [cell('尺寸', { rowSpan: 2 }), cell('合格')],
      [cell('外观'), cell('不合格')],
    ],
    options: { borders: 'all' as const, tableStyle: 'header' as const },
  }

  return {
    version: '1.0',
    document: {
      type: 'report',
      page: a4Page(),
      sections: [
        {
          type: 'body',
          components: [
            text('title', '成品检验报告', 10, 12, 120, 10),
            table,
            {
              id: 'barcode1',
              type: 'barcode',
              left: 10,
              top: 80,
              width: 50,
              height: 15,
              value: '2026-11-26',
              format: 'CODE128',
              showText: true,
            },
            {
              id: 'qr1',
              type: 'qrcode',
              left: 70,
              top: 80,
              width: 25,
              height: 25,
              value: 'BG-20261126-001',
              errorLevel: 'M',
            },
            {
              id: 'rect1',
              type: 'rect',
              left: 150,
              top: 80,
              width: 20,
              height: 20,
              shape: 'circle',
              fill: 'transparent',
              stroke: '#333333',
              strokeWidth: 1,
            },
          ],
        },
      ],
    },
  }
}
