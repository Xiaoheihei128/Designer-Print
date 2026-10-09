/**
 * designer.importAsFieldSource 单测 —— 2026-10-08 改成 clientDb 模式的回归
 *
 * 旧 importTable() 行为:画布上自动生成 TableControl,每列 field 预绑到
 * ReportItems[].key(违背数据/模板解耦心智,用户反馈"导入就直接匹配了模板")。
 *
 * 新 importAsFieldSource() 行为:
 * 1. records 包装为 { ReportItems: records } 走 introspectJson 推导字段
 * 2. 通过 fieldCatalog.injectFromJson 注入(activeSourceId 切到新 source)
 * 3. 同一份包装对象喂给 businessData(预览用)
 * 4. 列标题改名 → 透传为字段 label
 * 5. 画布 / history 都不动
 *
 * 覆盖:
 * - 注入后 activeSourceId / activeSource / activeFields 都指向新数据源
 * - 字段 path 形如 ReportItems[].xxx
 * - 列标题改名 → label 透传
 * - businessData.data = 包装对象,可解析 ReportItems[].xxx
 * - controls 数组无变化(画布未污染)
 * - 空 records → 抛错
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useDesignerStore } from './designer'
import { useFieldCatalogStore } from './fieldCatalog'
import { useBusinessDataStore } from './businessData'

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('importAsFieldSource —— clientDb 模式', () => {
  it('基础流:records → 注入字段树 + businessData 同步', () => {
    const store = useDesignerStore()
    const catalog = useFieldCatalogStore()
    const biz = useBusinessDataStore()

    const records = [
      { Item: '外观', Result: '合格', Price: 100 },
      { Item: '香气', Result: '符合规定', Price: 13 },
    ]
    const beforeControlCount = store.controls.length

    const ret = store.importAsFieldSource({
      columns: [
        { key: 'Item', title: '检验项目' },
        { key: 'Result', title: '结果' },
        { key: 'Price', title: '单价' },
      ],
      records,
      sourceName: 'raw-material.json',
    })

    // 1) 返回值:sourceId 形如 imported-<ts>,fieldCount 正确
    expect(ret.sourceId).toMatch(/^imported-\d+$/)
    expect(ret.fieldCount).toBe(3)
    expect(ret.recordCount).toBe(2)

    // 2) activeSourceId 切到新 source
    expect(catalog.activeSourceId).toBe(ret.sourceId)

    // 3) activeSource.meta 名称去后缀
    const meta = catalog.activeSource
    expect(meta?.name).toBe('raw-material')

    // 4) activeFields:ReportItems 表 + 3 个叶子,label 透传列标题
    const fields = catalog.activeFields
    expect(fields.map((f) => f.path).sort()).toEqual([
      'ReportItems[].Item',
      'ReportItems[].Price',
      'ReportItems[].Result',
    ])
    const itemField = fields.find((f) => f.path === 'ReportItems[].Item')!
    expect(itemField.label).toBe('检验项目')
    expect(itemField.tableId).toBe('ReportItems')

    // 5) businessData.data 是包装对象
    expect(biz.data).toStrictEqual({ ReportItems: records })
    expect(biz.source).toBe('matcher') // setFromMatcher 副作用,语义视为"用户注入"

    // 6) 画布零污染
    expect(store.controls.length).toBe(beforeControlCount)
  })

  it('列标题为空时 fallback 到 key', () => {
    const store = useDesignerStore()
    const catalog = useFieldCatalogStore()

    store.importAsFieldSource({
      columns: [{ key: 'Item', title: '' }], // 空标题 → 用 key
      records: [{ Item: 'x' }],
      sourceName: 'a.json',
    })

    const f = catalog.activeFields.find((f) => f.path === 'ReportItems[].Item')!
    expect(f.label).toBe('Item')
  })

  it('多次导入互不干扰:每次独立 sourceId,后注入的覆盖 activeSource', async () => {
    const store = useDesignerStore()
    const catalog = useFieldCatalogStore()

    const r1 = store.importAsFieldSource({
      columns: [{ key: 'A' }],
      records: [{ A: 1 }],
      sourceName: 'first.json',
    })
    // 跨 ms 边界,避免 sourceId 撞同时间戳
    await new Promise((resolve) => setTimeout(resolve, 5))
    const r2 = store.importAsFieldSource({
      columns: [{ key: 'B' }],
      records: [{ B: 2 }],
      sourceName: 'second.json',
    })

    expect(r1.sourceId).not.toBe(r2.sourceId)
    // 后导入的切到 active
    expect(catalog.activeSourceId).toBe(r2.sourceId)
    expect(catalog.activeSource?.name).toBe('second')
    // 第一次注入的字段还在覆盖层(只是不 active)
    expect(catalog.activeFields.map((f) => f.path)).toEqual(['ReportItems[].B'])
  })

  it('空 records 抛错', () => {
    const store = useDesignerStore()
    expect(() =>
      store.importAsFieldSource({
        columns: [{ key: 'A', title: 'A' }],
        records: [],
        sourceName: 'empty.json',
      }),
    ).toThrow(/没有可导入的数据行/)
  })

  it('records 含中文 key 也能正常内省', () => {
    const store = useDesignerStore()
    const catalog = useFieldCatalogStore()
    store.importAsFieldSource({
      columns: [
        { key: '项目', title: '项目名' },
        { key: '数量', title: '数量' },
      ],
      records: [{ 项目: 'A', 数量: 5 }],
      sourceName: 'cn.csv',
    })
    const paths = catalog.activeFields.map((f) => f.path)
    // 不依赖 sort:用 Set 比对顺序无关
    expect(new Set(paths)).toEqual(new Set(['ReportItems[].项目', 'ReportItems[].数量']))
  })
})
