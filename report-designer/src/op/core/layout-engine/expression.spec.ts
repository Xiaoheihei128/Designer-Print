import { describe, expect, it } from 'vitest'

import {
  evaluate,
  evaluateVisible,
  interpolate,
  resolveBinding,
} from '@op/core/layout-engine/expression'

// EvalContext 必须有 data 字段；测试里无变量时用 { data: {} }


describe('expression 安全表达式引擎', () => {
  it('基础算术与优先级', () => {
    expect(evaluate('1 + 2 * 3', { data: {} })).toBe(7)
    expect(evaluate('(1 + 2) * 3', { data: {} })).toBe(9)
    expect(evaluate('10 / 4', { data: {} })).toBe(2.5)
  })

  it('字符串拼接', () => {
    expect(evaluate('"a" + "b"', { data: {} })).toBe('ab')
    expect(evaluate('"x" + 1', { data: {} })).toBe('x1')
  })

  it('比较与逻辑', () => {
    expect(evaluate('3 > 2', { data: {} })).toBe(true)
    expect(evaluate('true && false', { data: {} })).toBe(false)
    expect(evaluate('true || false', { data: {} })).toBe(true)
    expect(evaluate('!false', { data: {} })).toBe(true)
  })

  it('变量从 ctx.data 取值', () => {
    expect(evaluate('x * 2', { data: { x: 5 } })).toBe(10)
    expect(evaluate('a + b', { data: { a: 2, b: 3 } })).toBe(5)
  })

  it('过滤器（经 interpolate 解析 {{ }} 管道）', () => {
    expect(interpolate('{{name | upper}}', { data: { name: 'abc' } }).text).toBe('ABC')
    expect(interpolate('{{name | lower}}', { data: { name: 'ABC' } }).text).toBe('abc')
    expect(interpolate('{{v | number:0}}', { data: { v: 1234.5 } }).text).toBe('1,235')
    expect(interpolate('{{amount | currency}}', { data: { amount: 12800.5 } }).text).toContain('12,800.50')
    expect(interpolate('{{v | default:"无"}}', { data: { v: '' } }).text).toBe('无')
    expect(interpolate('{{n | padStart:3}}', { data: { n: 7 } }).text).toBe('007')
  })

  it('resolveBinding 按路径取值', () => {
    expect(resolveBinding('a.b', { data: { a: { b: 1 } } })).toBe(1)
  })

  // ★ 2026-11-16:纯标量根对象导入后字段路径就是裸键名,渲染时直接取 data.<key>
  it('resolveBinding 裸键名直接取根对象标量(根模式导入)', () => {
    const ctx = { data: { a: 1, b: 'x' } }
    expect(resolveBinding('a', ctx)).toBe(1)
    expect(resolveBinding('b', ctx)).toBe('x')
    expect(interpolate('{{a}}/{{b}}', ctx).text).toBe('1/x')
  })

  it('interpolate 替换 {{ }}', () => {
    expect(interpolate('{{x}}岁', { data: { x: 18 } }).text).toBe('18岁')
    expect(interpolate('单价{{price|currency}}', { data: { price: 9.9 } }).text).toContain('9.90')
    expect(interpolate('无占位', { data: {} }).text).toBe('无占位')
  })

  it('evaluateVisible 条件渲染', () => {
    expect(evaluateVisible('', { data: {} })).toBe(true)
    expect(evaluateVisible('  ', { data: {} })).toBe(true)
    expect(evaluateVisible('false', { data: {} })).toBe(false)
    expect(evaluateVisible('x > 3', { data: { x: 5 } })).toBe(true)
    expect(evaluateVisible('x > 3', { data: { x: 1 } })).toBe(false)
  })

  // —— 安全边界：绝不能执行任意 JS ——
  it('拒绝 eval / new Function / import 等代码注入', () => {
    expect(() => evaluate('eval("x")', { data: {} })).toThrow()
    expect(() => evaluate('new Function("return 1")', { data: {} })).toThrow()
    expect(() => evaluate('import("x")', { data: {} })).toThrow()
    expect(() => evaluate('window.location', { data: {} })).not.toThrow() // 读取未定义变量返回 undefined，而非执行
    expect(evaluate('window.location', { data: {} })).toBeUndefined()
  })

  it('语法错误抛出', () => {
    expect(() => evaluate('1 +', { data: {} })).toThrow()
    expect(() => evaluate('@#$', { data: {} })).toThrow()
  })
})

describe('expression 内置函数（函数调用语法）', () => {
  const ctx = {
    data: {
      items: [
        { qty: 2, price: 10, amount: 20 },
        { qty: 3, price: 10, amount: 30 },
        { qty: 5, price: 10, amount: 50 },
      ],
      total: 100,
    },
  }

  it('now() 返回 Date 且可经 | date 过滤器', () => {
    const r = interpolate('{{now() | date:"YYYY-MM-DD"}}', { data: {} })
    expect(r.errors).toHaveLength(0)
    expect(r.text).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('sum 对带 [] 的路径聚合数据数组', () => {
    expect(evaluate("sum('items[].amount')", ctx)).toBe(100)
    expect(evaluate("sum('items[].qty')", ctx)).toBe(10)
  })

  it('avg / count / min / max', () => {
    expect(evaluate("avg('items[].amount')", ctx)).toBeCloseTo(100 / 3)
    expect(evaluate("count('items[].qty')", ctx)).toBe(3)
    expect(evaluate("min('items[].amount')", ctx)).toBe(20)
    expect(evaluate("max('items[].amount')", ctx)).toBe(50)
  })

  it('len 取数组 / 字符串长度', () => {
    expect(evaluate('len(items)', ctx)).toBe(3)
    expect(evaluate('len("abc")', { data: {} })).toBe(3)
  })

  it('函数可嵌入 {{}} 与普通文本混排', () => {
    const r = interpolate('合计 ¥{{ sum(\'items[].amount\') | currency:"CNY" }}', ctx)
    expect(r.errors).toHaveLength(0)
    expect(r.text).toContain('¥')
    expect(r.text).toContain('100.00')
  })

  it('未知函数抛错（转 warning，不打断渲染）', () => {
    expect(() => evaluate('foo()', ctx)).toThrow(/未知函数/)
  })
})

describe('expression 逻辑函数（if / 非空 / 布尔）', () => {
  const ctx = {
    data: {
      amount: 200,
      status: 'paid',
      vip: true,
      order: { no: 'A1001', remark: '' },
      items: [{ name: '特价苹果' }, { name: '香蕉' }],
      productName: '特价礼盒',
      codes: ['promo', 'new'],
      emptyList: [] as unknown[],
    },
  }

  it('if 按条件二选一', () => {
    expect(evaluate("if(amount > 100, '大单', '小单')", ctx)).toBe('大单')
    expect(evaluate("if(amount > 999, '大单', '小单')", ctx)).toBe('小单')
  })

  it('notEmpty / isEmpty 空值判定', () => {
    expect(evaluate('notEmpty(order.no)', ctx)).toBe(true)
    expect(evaluate('notEmpty(order.remark)', ctx)).toBe(false)
    expect(evaluate('isEmpty(order.remark)', ctx)).toBe(true)
    expect(evaluate('isEmpty(order.no)', ctx)).toBe(false)
    expect(evaluate('isEmpty(emptyList)', ctx)).toBe(true)
    expect(evaluate('notEmpty(undefinedField)', ctx)).toBe(false)
  })

  it('eq 宽松相等', () => {
    expect(evaluate("eq(status, 'paid')", ctx)).toBe(true)
    expect(evaluate("eq(status, 'unpaid')", ctx)).toBe(false)
    expect(evaluate('eq(1, "1")', { data: {} })).toBe(true)
  })

  it('and / or / not 布尔组合', () => {
    expect(evaluate('and(amount > 0, notEmpty(order.no))', ctx)).toBe(true)
    expect(evaluate('and(amount > 999, notEmpty(order.no))', ctx)).toBe(false)
    expect(evaluate('or(vip === true, amount > 1000)', ctx)).toBe(true)
    expect(evaluate('or(vip === false, amount > 1000)', ctx)).toBe(false)
    expect(evaluate('not(isEmpty(order.no))', ctx)).toBe(true)
  })

  it('contains 文本子串 / 数组元素', () => {
    expect(evaluate("contains(productName, '特价')", ctx)).toBe(true)
    expect(evaluate("contains(productName, '缺货')", ctx)).toBe(false)
    expect(evaluate("contains(codes, 'promo')", ctx)).toBe(true)
    expect(evaluate("contains(codes, 'sold')", ctx)).toBe(false)
  })

  it('逻辑函数可嵌入 {{}} 并接过滤器', () => {
    const r = interpolate("{{if(notEmpty(order.no), order.no, '—')}}", ctx)
    expect(r.errors).toHaveLength(0)
    expect(r.text).toBe('A1001')
    const r2 = interpolate("{{if(notEmpty(order.remark), order.remark, '—')}}", ctx)
    expect(r2.text).toBe('—')
  })
})

// ★ 2026-10-16 第九轮:用户反馈数据源 taowa.json 的 ReportItems[].TestRecord[].X
//   嵌套数组路径在预览时拿不到值({{ReportItems[].TestRecord[].Operator}} 渲染为空)。
// 根因候选:parsePath 把 `[]` 完全丢弃 → ReportItems[].TestRecord[].Operator 被解析为
//   flat 段 ["ReportItems", "TestRecord", "Operator"] → evalNode 当成普通属性链
//   data.ReportItems.TestRecord.Operator,ReportItems 是数组不是对象 → undefined
describe('USER REPRO 2026-10-16 第九轮:嵌套数组路径 ReportItems[].TestRecord[].X 拿不到值', () => {
  const ctx = {
    data: {
      ReportItems: [
        {
          AnalysisItem: '外观',
          TestRecord: [
            { RecordNo: 'R001', Operator: '检验员A', EnvTemp: '25℃' },
            { RecordNo: 'R002', Operator: '检验员B', EnvTemp: '26℃' },
          ],
        },
        {
          AnalysisItem: '粘度',
          TestRecord: [
            { RecordNo: 'R003', Operator: '检验员C', EnvTemp: '25℃' },
          ],
        },
      ],
    },
  }

  it('★★★ 渲染层:ReportItems[].TestRecord[].Operator 应返回所有 Operator(扁平数组)', () => {
    // 不在 row 上下文(根 context),走 evaluate 全路径
    const r = evaluate('ReportItems[].TestRecord[].Operator', ctx)
    // 期望:['检验员A', '检验员B', '检验员C'](顺序与数据一致)
    expect(Array.isArray(r), '应返回数组').toBe(true)
    expect(r).toEqual(['检验员A', '检验员B', '检验员C'])
  })

  it('渲染层:ReportItems[].TestRecord[].RecordNo 也应扁平展开', () => {
    const r = evaluate('ReportItems[].TestRecord[].RecordNo', ctx)
    expect(r).toEqual(['R001', 'R002', 'R003'])
  })

  it('row 上下文:ReportItems[].TestRecord[].Operator 应保留数组语义', () => {
    // 在 row 上下文里(假装 row 是单个 ReportItems 项),仍应正确解析 TestRecord[].Operator
    const row = ctx.data.ReportItems[0]
    const r = resolveBinding('ReportItems[].TestRecord[].Operator', {
      data: ctx.data,
      row,
    })
    expect(Array.isArray(r) ? r : [r]).toEqual(['检验员A', '检验员B'])
  })

  it('单层数组路径 ReportItems[].AnalysisItem 仍要工作(零回归)', () => {
    const r = evaluate('ReportItems[].AnalysisItem', ctx)
    expect(r).toEqual(['外观', '粘度'])
  })
})

// ★ 2026-10-16 第十轮:用户反馈 v9 fix 让 TestRecord 字段被 join 到一个 cell,
//   实际期望 8 行(每个 TestRecord 一行),父级字段(AnalysisItem)sticky 重复。
// 根因:v9 只修路径解析返回 array,没修「行数随最深层数组扩张」。
// 设计决策(A1+B1+C1):dataSource 写到最深层、resolveBinding 在 row context 用 __parentRows 走路径。
describe('USER REPRO 2026-10-16 第十轮:嵌套数组行扩展 — resolveBinding 在 row context 用 parent chain', () => {
  const data = {
    ReportItems: [
      {
        AnalysisItem: '外观',
        TestStandard: '无色透明液体',
        TestRecord: [
          { RecordNo: 'R001', Operator: '检验员A' },
          { RecordNo: 'R002', Operator: '检验员A1' },
          { RecordNo: 'R003', Operator: '检验员A2' },
        ],
      },
      {
        AnalysisItem: '粘度',
        TestStandard: '12000~15000',
        TestRecord: [
          { RecordNo: 'R008', Operator: '检验员A2' },
          { RecordNo: 'R023', Operator: '检验员A' },
        ],
      },
      {
        AnalysisItem: '固含量',
        TestStandard: '≥98%',
        TestRecord: [
          { RecordNo: 'R004', Operator: '检验员B' },
          { RecordNo: 'R005', Operator: '检验员B1' },
          { RecordNo: 'R006', Operator: '检验员B2' },
        ],
      },
    ],
  }

  it('★★★ row=TestRecord[0][0] 时 ReportItems[].AnalysisItem 应 sticky 返回 "外观"', () => {
    const flatRow = data.ReportItems[0]!.TestRecord[0]!
    const ctx = {
      data,
      row: flatRow,
      __parentRows: [data.ReportItems[0]!],
    } as unknown as { data: typeof data; row: unknown; __parentRows: unknown[] }
    const r = resolveBinding('ReportItems[].AnalysisItem', ctx as never)
    expect(r).toBe('外观')
  })

  it('row=TestRecord[0][1] 时 ReportItems[].AnalysisItem 仍应 sticky 返回 "外观" (不是 "粘度")', () => {
    const ctx = {
      data,
      row: data.ReportItems[0]!.TestRecord[1]!,
      __parentRows: [data.ReportItems[0]!],
    } as never
    const r = resolveBinding('ReportItems[].AnalysisItem', ctx as never)
    expect(r).toBe('外观')
  })

  it('row=TestRecord[1][0] 时 ReportItems[].AnalysisItem 应返回 "粘度" (sticky 切父级)', () => {
    const ctx = {
      data,
      row: data.ReportItems[1]!.TestRecord[0]!,
      __parentRows: [data.ReportItems[1]!],
    } as never
    const r = resolveBinding('ReportItems[].AnalysisItem', ctx as never)
    expect(r).toBe('粘度')
  })

  it('row=TestRecord[0][0] 时 ReportItems[].TestRecord[].RecordNo 应返回 "R001" (本行 specific)', () => {
    const ctx = {
      data,
      row: data.ReportItems[0]!.TestRecord[0]!,
      __parentRows: [data.ReportItems[0]!],
    } as never
    const r = resolveBinding('ReportItems[].TestRecord[].RecordNo', ctx as never)
    expect(r).toBe('R001')
  })

  it('row=TestRecord[0][1] 时 ReportItems[].TestRecord[].RecordNo 应返回 "R002"', () => {
    const ctx = {
      data,
      row: data.ReportItems[0]!.TestRecord[1]!,
      __parentRows: [data.ReportItems[0]!],
    } as never
    const r = resolveBinding('ReportItems[].TestRecord[].RecordNo', ctx as never)
    expect(r).toBe('R002')
  })

  it('row=TestRecord[1][0] 时 ReportItems[].TestRecord[].Operator 应返回 "检验员A2"', () => {
    const ctx = {
      data,
      row: data.ReportItems[1]!.TestRecord[0]!,
      __parentRows: [data.ReportItems[1]!],
    } as never
    const r = resolveBinding('ReportItems[].TestRecord[].Operator', ctx as never)
    expect(r).toBe('检验员A2')
  })

  it('row=TestRecord[2][2] 时 ReportItems[].TestStandard 应返回 "≥98%" (sticky 切到第三个 ReportItem)', () => {
    const ctx = {
      data,
      row: data.ReportItems[2]!.TestRecord[2]!,
      __parentRows: [data.ReportItems[2]!],
    } as never
    const r = resolveBinding('ReportItems[].TestStandard', ctx as never)
    expect(r).toBe('≥98%')
  })

  it('row=null marker(中间层空数组)时 ReportItems[].AnalysisItem 仍应 sticky 返回 父级值', () => {
    // 模拟 ReportItems[1].TestRecord=[] 的场景:row=null,parentRows 仍有值
    const ctx = {
      data,
      row: null,
      __parentRows: [data.ReportItems[1]!],
    } as never
    const r = resolveBinding('ReportItems[].AnalysisItem', ctx as never)
    expect(r).toBe('粘度')
  })

  it('row=null marker 时 ReportItems[].TestRecord[].RecordNo 应返回 undefined (本行无值)', () => {
    const ctx = {
      data,
      row: null,
      __parentRows: [data.ReportItems[1]!],
    } as never
    const r = resolveBinding('ReportItems[].TestRecord[].RecordNo', ctx as never)
    expect(r).toBeUndefined()
  })

  it('path 深于 dataSource 时 (3 层 [] 在 2 层 row) 应返回 undefined', () => {
    // 模拟 dataSource=ReportItems[].TestRecord[] (rowDepth=2),但 col 写了 3 层
    const ctx = {
      data,
      row: data.ReportItems[0]!.TestRecord[0]!,
      __parentRows: [data.ReportItems[0]!],
    } as never
    const r = resolveBinding('ReportItems[].TestRecord[].SubRecord[].X', ctx as never)
    expect(r).toBeUndefined()
  })

  it('无 __parentRows 的 row context 走老回退(strip 前缀) — 零回归', () => {
    // 老代码路径:没有 __parentRows,沿用 v9 的 strip 前缀 + row resolveRoot 优先
    // resolveBinding 第一段:tail = 'AnalysisItem',evaluate('AnalysisItem', { row: ReportItem[0] })
    //   → resolveRoot('AnalysisItem', ctx) 命中 ctx.row.AnalysisItem = '外观'
    //   → 第一段就 return '外观'(单值,不是数组)
    const ctx = { data, row: data.ReportItems[0]! } as never
    const r = resolveBinding('ReportItems[].AnalysisItem', ctx)
    expect(r).toBe('外观')
  })

  it('3 层深度:row=SubRecord 时 parentRows=[ReportItem,TestRecord],path ReportItems[].TestRecord[].X 走 parentRows[1]', () => {
    // 模拟 dataSource=ReportItems[].TestRecord[].SubRecord[] 的 3 层场景
    const sub = { Y: 'valY' }
    const rec = { RecordNo: 'R001', SubRecord: [sub] }
    const item = { AnalysisItem: '外观', TestRecord: [rec] }
    const d3 = { ReportItems: [item] }
    const ctx = {
      data: d3,
      row: sub,
      __parentRows: [item, rec],
    } as never
    // path N=1 → parentRows[0] = item, 走 ['AnalysisItem'] = '外观'
    expect(resolveBinding('ReportItems[].AnalysisItem', ctx as never)).toBe('外观')
    // path N=2 → parentRows[1] = rec, 走 ['RecordNo'] = 'R001'
    expect(resolveBinding('ReportItems[].TestRecord[].RecordNo', ctx as never)).toBe('R001')
    // path N=3 → row = sub, 走 ['Y'] = 'valY'
    expect(resolveBinding('ReportItems[].TestRecord[].SubRecord[].Y', ctx as never)).toBe('valY')
  })
})
