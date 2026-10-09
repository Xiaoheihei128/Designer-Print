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
 */
import { describe, expect, it } from 'vitest'
import { normalizeJsonRecords } from './data-import'

// 由于 normalizeJsonRecords 未导出,这里用 parseDataFile 间接验证
// (改 export 后再细化)。先用最小复现:File 构造 + parseDataFile 走完整 JSON 路径。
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

  it('空对象 {} → 抛 "文件中没有可解析的数据行"', async () => {
    const f = makeFile('a.json', '{}')
    await expect(parseDataFile(f)).rejects.toThrow(/没有可解析的数据行/)
  })

  it('只有 Header 没有明细 → 抛错(无任何 object 数组)', async () => {
    const f = makeFile(
      'a.json',
      JSON.stringify({ Header: { id: 1 }, Footer: { sum: 0 } }),
    )
    await expect(parseDataFile(f)).rejects.toThrow(/没有可解析的数据行/)
  })
})
