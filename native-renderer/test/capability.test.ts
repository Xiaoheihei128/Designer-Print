/**
 * 发布期能力校验 —— 规格 §4.2。
 */
import { describe, expect, it } from 'vitest'
import type { AnyControl, TableCell, TableControl } from '@op/types/control'
import type { TemplateData } from '@op/types/template'
import { validateTemplate } from '../src/capability/validate'
import { a4Page } from './fixtures/minimal'

function templateWith(components: AnyControl[]): TemplateData<AnyControl> {
  return {
    version: '1.0',
    document: { type: 'report', page: a4Page(), sections: [{ type: 'body', components }] },
  }
}

function table(partial: Partial<TableControl> = {}): TableControl {
  return {
    id: 't',
    type: 'table',
    left: 10,
    top: 10,
    width: 100,
    height: 30,
    headerRows: 1,
    columns: [
      { id: 'c1', title: 'A', width: 50 },
      { id: 'c2', title: 'B', width: 50 },
    ],
    cells: [
      [{ text: 'H1' }, { text: 'H2' }],
      [{ text: '1' }, { text: '2' }],
      [{ text: '3' }, { text: '4' }],
    ],
    options: { borders: 'all' },
    ...partial,
  }
}

const codes = (r: ReturnType<typeof validateTemplate>) => r.issues.map((i) => i.code)

describe('validateTemplate —— 能力矩阵', () => {
  it('最小合成模板通过', () => {
    const report = validateTemplate(templateWith([table()]))
    expect(report.ok).toBe(true)
    expect(report.issues).toHaveLength(0)
    expect(report.stats.tables).toBe(1)
  })

  it('单元格 italic=true 拒绝', () => {
    const t = table({
      cells: [
        [{ text: 'H1' }, { text: 'H2' }],
        [{ text: '1', style: { italic: true } }, { text: '2' }],
      ],
    })
    const report = validateTemplate(templateWith([t]))
    expect(report.ok).toBe(false)
    expect(codes(report)).toContain('TEMPLATE_UNSUPPORTED')
    expect(report.issues[0]!.path).toContain('cells[1][0].style.italic')
  })

  it('单元格 italic=false 视为显式关闭，不拒绝（真实模板存在）', () => {
    const t = table({ options: { borders: 'all', defaultCellStyle: { italic: false } } })
    expect(validateTemplate(templateWith([t])).ok).toBe(true)
  })

  it('单元格 fontFamily 拒绝', () => {
    const t = table({
      cells: [
        [{ text: 'H1' }, { text: 'H2' }],
        [{ text: '1', style: { fontFamily: 'SimSun' } }, { text: '2' }],
      ],
    })
    const report = validateTemplate(templateWith([t]))
    expect(report.ok).toBe(false)
    expect(report.issues[0]!.path).toContain('cells[1][0].style.fontFamily')
  })

  it('列 style / 表格 defaultCellStyle 的 italic=true 同样拒绝', () => {
    const byColumn = table({
      columns: [
        { id: 'c1', title: 'A', width: 50, style: { italic: true } },
        { id: 'c2', title: 'B', width: 50 },
      ],
    })
    expect(validateTemplate(templateWith([byColumn])).ok).toBe(false)
    const byDefault = table({ options: { borders: 'all', defaultCellStyle: { italic: true } } })
    expect(validateTemplate(templateWith([byDefault])).ok).toBe(false)
  })

  it('富文本 / 图表 / 公式 / 签名控件拒绝', () => {
    for (const type of ['richtext', 'chart', 'math', 'signature'] as const) {
      const report = validateTemplate(
        templateWith([
          { id: type, type, left: 0, top: 0, width: 10, height: 10 } as AnyControl,
        ]),
      )
      expect(report.ok).toBe(false)
      expect(report.issues[0]!.message).toContain('能力矩阵外')
    }
  })

  it('labelgrid 子控件递归校验', () => {
    const report = validateTemplate(
      templateWith([
        {
          id: 'g',
          type: 'labelgrid',
          left: 0,
          top: 0,
          width: 100,
          height: 100,
          children: [
            { id: 'rt', type: 'richtext', left: 0, top: 0, width: 10, height: 10 } as AnyControl,
          ],
        } as AnyControl,
      ]),
    )
    expect(report.ok).toBe(false)
    expect(report.issues[0]!.path).toBe('sections[0].components[0].children[0]')
  })

  it('rowSpan 跨表头/正文段拒绝', () => {
    const t = table({
      cells: [
        [{ text: 'H1', rowSpan: 3 }, { text: 'H2' }],
        [{ text: '1' }, { text: '2' }],
        [{ text: '3' }, { text: '4' }],
      ],
    })
    const report = validateTemplate(templateWith([t]))
    expect(report.ok).toBe(false)
    expect(report.issues[0]!.message).toContain('跨段')
  })

  it('rowSpan 段内合法（表头内部合并 2 行）', () => {
    const t = table({
      headerRows: 2,
      cells: [
        [{ text: 'H1', rowSpan: 2 }, { text: 'H2' }],
        [{ text: 'H3' }, { text: 'H4' }],
        [{ text: '1' }, { text: '2' }],
      ],
    })
    expect(validateTemplate(templateWith([t])).ok).toBe(true)
  })

  it('rowSpan 超出网格拒绝', () => {
    const t = table({
      cells: [
        [{ text: 'H1' }, { text: 'H2' }],
        [{ text: '1', rowSpan: 9 }, { text: '2' }],
      ],
    })
    const report = validateTemplate(templateWith([t]))
    expect(report.ok).toBe(false)
    expect(report.issues[0]!.message).toContain('超出表格网格')
  })

  it('数据模板行的 rowSpan 不拒绝（引擎强制降为 1）', () => {
    const t = table({
      dataSource: 'items',
      staticRows: 1,
      cells: [
        [{ text: 'H1' }, { text: 'H2' }],
        [{ text: '1', rowSpan: 2 }, { text: '2' }],
        [{ text: '合计' }, { text: '' }],
      ],
    })
    expect(validateTemplate(templateWith([t])).ok).toBe(true)
  })

  it('未知字体族只告警不拒绝', () => {
    const t = table({
      cells: [
        [{ text: 'H1' }, { text: 'H2' }],
        [{ text: '1' }, { text: '2' }],
      ],
    })
    const text: AnyControl = {
      id: 'txt',
      type: 'text',
      left: 0,
      top: 0,
      width: 50,
      height: 8,
      value: 'x',
      style: { fontFamily: 'Comic Sans MS' },
    } as AnyControl
    const report = validateTemplate(templateWith([t, text]))
    expect(report.ok).toBe(true)
    expect(report.warnings.map((w) => w.code)).toEqual(['FONT_FALLBACK'])
    expect(report.warnings[0]!.message).toContain('Comic Sans MS')
  })

  it('§3.2 映射表内的字体族（思源宋体 / 默认栈）不告警', () => {
    const cases = [
      '思源宋体',
      'Source Han Sans CN, PingFang SC, sans-serif',
      '"Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", "Source Han Sans SC", sans-serif',
      '黑体',
      'SimSun',
    ]
    for (const family of cases) {
      const text: AnyControl = {
        id: 'txt',
        type: 'text',
        left: 0,
        top: 0,
        width: 50,
        height: 8,
        value: 'x',
        style: { fontFamily: family },
      } as AnyControl
      const report = validateTemplate(templateWith([text]))
      expect(report.warnings, family).toEqual([])
    }
  })

  it('统计条码/二维码（顶层控件 + 单元格段级 format）', () => {
    const withCodeCell = table({
      cells: [
        [{ text: 'H1' }, { text: 'H2' }],
        [{ text: '1', format: { kind: 'qrcode' } }, { text: '2' }],
      ] as TableCell[][],
    })
    const report = validateTemplate(
      templateWith([
        withCodeCell,
        {
          id: 'q',
          type: 'qrcode',
          left: 0,
          top: 0,
          width: 20,
          height: 20,
          value: 'X',
        } as AnyControl,
      ]),
    )
    expect(report.stats.hasCodes).toBe(true)
  })

  it('非法输入返回 TEMPLATE_INVALID', () => {
    expect(validateTemplate('{').issues[0]!.code).toBe('TEMPLATE_INVALID')
    expect(validateTemplate({}).issues[0]!.code).toBe('TEMPLATE_INVALID')
    expect(
      validateTemplate({ document: { type: 'report', page: a4Page() } }).issues[0]!.code,
    ).toBe('TEMPLATE_INVALID')
  })
})
