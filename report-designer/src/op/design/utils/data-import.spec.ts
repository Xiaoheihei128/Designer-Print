/**
 * data-import 单测 —— JSON 业务信封解析(2026-10-08 用户反馈回归测试)
 *
 * 覆盖 normalizeJsonRecords 3 种结构:
 * 1. 顶层数组
 * 2. 显式信封 {records|data|items:[]}
 * 3. 业务数据信封 {Header, ReportItems[], Footer}(2026-10-08 新增)
 *
 * 真实文件 raw-material.json 在 src/services/mockData/,结构 = 检验报告 canonical:
 *   Header(主表) + ReportItems[](明细) + Footer(汇总)
 *
 * 【2026-10-21】新增 detailKey / columnBinding 覆盖 —— 前缀写死 'ReportItems[].'
 *   导致明细数组真叫 dataSource / listData 的文件列改名全部静默失效。
 */
import { describe, expect, it } from 'vitest'
// normalizeJsonRecords 未导出,所以全部用 parseDataFile 走完整 JSON 路径间接验证。
import { parseDataFile } from './data-import'

function makeFile(name: string, content: string): File {
  return new File([new Blob([content], { type: 'application/json' })], name, {
    type: 'application/json',
  })
}

describe('parseDataFile —— JSON 业务信封', () => {
  it('顶层数组 → 直接当记录集', async () => {
    const f = makeFile(
      'a.json',
      JSON.stringify([
        { Item: '外观', Result: '合格' },
        { Item: '香气', Result: '符合规定' },
      ]),
    )
    const res = await parseDataFile(f)
    expect(res.rows.length).toBe(2)
    expect(res.columns.map((c) => c.key).sort()).toEqual(['Item', 'Result'])
  })

  it('显式信封 {records:[]} → 取 records 数组', async () => {
    const f = makeFile(
      'a.json',
      JSON.stringify({
        records: [{ a: 1 }, { a: 2 }],
        meta: { author: 'foo' },
      }),
    )
    const res = await parseDataFile(f)
    expect(res.rows.length).toBe(2)
  })

  it('业务数据信封 raw-material 结构 → 取 ReportItems 明细数组(回归测试)', async () => {
    // 真实 raw-material.json 缩略版,覆盖核心场景
    const json = JSON.stringify({
      Header: {
        ReportNo: 'RM-2026-00123',
        MaterialName: '香叶醇',
        Photo1: '/qqgroup.jpg',
      },
      ReportItems: [
        {
          Item: '外观',
          Specification: '无色至淡黄色透明液体',
          Result: '符合规定',
          Price: 100,
        },
        {
          Item: '香气',
          Specification: '具有玫瑰花香',
          Result: '具有玫瑰花香',
          Price: 13,
        },
        {
          Item: '折光指数',
          Specification: '1.460-1.485',
          Result: '1.472',
          Price: 13,
        },
      ],
      Footer: {
        TotalItems: 3,
        Conclusion: '合格',
      },
    })
    const f = makeFile('raw-material.json', json)
    const res = await parseDataFile(f)
    expect(res.rows.length).toBe(3)
    // 列必须包含 ReportItems 的所有 key;Header/Footer 的 key 不混入
    const keys = res.columns.map((c) => c.key).sort()
    expect(keys).toEqual(['Item', 'Price', 'Result', 'Specification'])
    expect(keys).not.toContain('ReportNo')
    expect(keys).not.toContain('Conclusion')
  })

  it('业务数据信封 Details/Rows 变体', async () => {
    const f = makeFile(
      'a.json',
      JSON.stringify({
        Header: { id: 'X' },
        Details: [{ a: 1 }, { a: 2 }, { a: 3 }],
        Footer: { sum: 3 },
      }),
    )
    const res = await parseDataFile(f)
    expect(res.rows.length).toBe(3)
  })

  it('业务数据信封 + records 字段同时存在 → 优先 records(显式信封胜出)', async () => {
    const f = makeFile(
      'a.json',
      JSON.stringify({
        records: [{ x: 1 }],
        ReportItems: [{ y: 2 }, { y: 3 }],
      }),
    )
    const res = await parseDataFile(f)
    expect(res.rows.length).toBe(1)
    expect(res.columns.map((c) => c.key)).toEqual(['x'])
  })

  it('兜底:扫所有顶层字段取第一个 object 数组(非 records/data/items 命名)', async () => {
    const f = makeFile(
      'a.json',
      JSON.stringify({
        header: { id: 1 },
        payload: [{ k: 'a' }, { k: 'b' }],
        footer: { done: true },
      }),
    )
    const res = await parseDataFile(f)
    expect(res.rows.length).toBe(2)
    expect(res.columns.map((c) => c.key)).toEqual(['k'])
  })

  it('空对象 {} → 抛「文件内容为空」', async () => {
    const f = makeFile('a.json', '{}')
    await expect(parseDataFile(f)).rejects.toThrow(/文件内容为空/)
  })

  it('只有标量没有对象 → 抛「没有任何对象型字段」(2026-10-21 新消息)', async () => {
    const f = makeFile('a.json', JSON.stringify({ version: 1, tags: ['a', 'b'] }))
    await expect(parseDataFile(f)).rejects.toThrow(/没有任何对象型字段/)
  })

  // ★ 2026-10-21 行为反转:单实体单据(秤具标识卡)是合法形态,以前这里抛
  //   「没有可解析的数据行」把整份文件挡在门外 —— 那份 JSON 有 29 个字段。
  it('只有 Header 没有明细 → 不抛错,按表头字段导入(行为反转回归)', async () => {
    const f = makeFile(
      'a.json',
      JSON.stringify({ Header: { id: 1 }, Footer: { sum: 0 } }),
    )
    const res = await parseDataFile(f)
    expect(res.rows).toEqual([])
    expect(res.detailKey).toBeNull()
    expect(res.columnBinding).toEqual({ tableId: 'Header', pathPrefix: 'Header.' })
    // 列 key 是**相对 Header 的叶子路径**,拼上 pathPrefix 才是字段路径
    expect(res.columns.map((c) => c.key)).toEqual(['id'])
    // 信封原样保留(不造 ReportItems),Header/Footer 都进字段内省
    expect(res.envelope).toEqual({ Header: { id: 1 }, Footer: { sum: 0 } })
  })
})

describe('parseDataFile —— detailKey / columnBinding(2026-10-21)', () => {
  it('明细数组叫 dataSource → 前缀跟着它走,不是写死的 ReportItems[].', async () => {
    const f = makeFile(
      'd.json',
      JSON.stringify({
        Header: { code: 'J-W05021' },
        dataSource: [{ a: 1 }, { a: 2, b: 3 }],
      }),
    )
    const res = await parseDataFile(f)
    expect(res.detailKey).toBe('dataSource')
    expect(res.columnBinding).toEqual({
      tableId: 'dataSource',
      pathPrefix: 'dataSource[].',
    })
    expect(res.columns.map((c) => c.key).sort()).toEqual(['a', 'b'])
  })

  it('明细数组叫 listData → 同上', async () => {
    const f = makeFile('l.json', JSON.stringify({ listData: [{ x: 1 }] }))
    const res = await parseDataFile(f)
    expect(res.detailKey).toBe('listData')
    expect(res.columnBinding.pathPrefix).toBe('listData[].')
  })

  it('顶层数组 / CSV / Excel → 兜底成 ReportItems[].', async () => {
    const f = makeFile('t.json', JSON.stringify([{ a: 1 }]))
    const res = await parseDataFile(f)
    expect(res.detailKey).toBe('ReportItems')
    expect(res.columnBinding.pathPrefix).toBe('ReportItems[].')
  })

  it('表头嵌套对象 / 嵌套对象数组 → 列 key 带相对路径,与 introspect-json 对齐', async () => {
    const f = makeFile(
      'n.json',
      JSON.stringify({
        Header: {
          code: 'J-W05021',
          nested: { deep: 2 },
          list: [{ c: 3 }],
          scalars: ['x', 'y'],
        },
      }),
    )
    const res = await parseDataFile(f)
    expect(res.detailKey).toBeNull()
    expect(res.columns.map((c) => c.key)).toEqual([
      'code',
      'nested.deep',
      'list[].c',
      'scalars',
    ])
    // 拼上前缀后必须与 introspect-json 产出的 FieldDef.path 逐字相同
    const paths = res.columns.map((c) => res.columnBinding.pathPrefix + c.key)
    expect(paths).toEqual([
      'Header.code',
      'Header.nested.deep',
      'Header.list[].c',
      'Header.scalars',
    ])
  })
})
