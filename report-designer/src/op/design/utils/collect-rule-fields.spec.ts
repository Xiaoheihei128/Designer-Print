import { describe, expect, it } from 'vitest'
import { collectRuleFields } from './collect-rule-fields'

/** 最小模板壳：一段 body，components 由用例提供 */
function tpl(components: unknown[]): unknown {
  return { document: { sections: [{ type: 'body', components }] } }
}

describe('collectRuleFields', () => {
  it('从文本 / 条码 / 表格 / 标签网格绑定中提取，并归一化为服务端可匹配的 key', () => {
    const options = collectRuleFields(
      tpl([
        { type: 'text', segments: [{ kind: 'field', path: 'Header.Code' }] },
        { type: 'text', binding: 'code' },
        { type: 'barcode', binding: 'ReportItems[].Code' },
        {
          type: 'table',
          columns: [{ field: 'qty' }, { expression: '{{row.price * row.qty}}' }],
          cells: [
            [
              { segments: [{ kind: 'field', path: 'ReportItems[].TestRecord[].X' }] },
              { field: 'ReportItems[].Item' },
            ],
          ],
        },
        {
          type: 'labelgrid',
          children: [
            { type: 'image', value: { mode: 'binding', content: 'photoUrl' } },
          ],
        },
      ]),
    )
    expect(options.map((o) => o.value)).toEqual([
      'Header.Code',
      'Code',
      'X',
      'Item',
      'code',
      'qty',
      'photoUrl',
    ])
    // 明细字段带提示，Header 字段保持原样
    expect(options.find((o) => o.value === 'Code')?.label).toBe('Code（明细）')
    expect(options.find((o) => o.value === 'Header.Code')?.label).toBe('Header.Code')
  })

  it('从富文本 / 静态文本的 {{}} 里提取，复杂表达式与上下文变量跳过', () => {
    const options = collectRuleFields(
      tpl([
        { type: 'richtext', value: '<p>{{Header.Name | upper}}</p>' },
        { type: 'text', value: '{{qty > 0 ? qty : "-"}}' },
        { type: 'text', expression: '{{page}} / {{pages}}' },
        { type: 'text', segments: [{ kind: 'expr', src: 'rowIndex + 1' }] },
      ]),
    )
    expect(options.map((o) => o.value)).toEqual(['Header.Name'])
  })

  it('data. / row. 前缀按裸字段处理，嵌套对象路径丢弃', () => {
    const options = collectRuleFields(
      tpl([
        { type: 'text', binding: 'data.code' },
        { type: 'text', binding: 'row.qty' },
        { type: 'text', binding: 'customer.name' },
        { type: 'text', binding: 'items[0].price' },
      ]),
    )
    expect(options.map((o) => o.value)).toEqual(['code', 'qty'])
  })

  it('去重且 Header 优先排序', () => {
    const options = collectRuleFields(
      tpl([
        { type: 'text', binding: 'code' },
        { type: 'text', binding: 'Header.Code' },
        { type: 'text', binding: 'ReportItems[].Code' },
        { type: 'text', binding: 'Header.Code' },
      ]),
    )
    expect(options.map((o) => o.value)).toEqual(['Header.Code', 'Code', 'code'])
  })

  it('空模板 / 脏数据不抛错', () => {
    expect(collectRuleFields(undefined)).toEqual([])
    expect(collectRuleFields({})).toEqual([])
    expect(collectRuleFields({ document: { sections: null } })).toEqual([])
    expect(collectRuleFields(tpl([null, 42, { type: 'text', segments: 'oops' }]))).toEqual([])
  })
})
