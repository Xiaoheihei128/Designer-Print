/**
 * designer.importAsFieldSource 单测 —— 2026-10-08 改成 clientDb 模式的回归
 *
 * 旧 importTable() 行为:画布上自动生成 TableControl,每列 field 预绑到
 * ReportItems[].key(违背数据/模板解耦心智,用户反馈"导入就直接匹配了模板")。
 *
 * 新 importAsFieldSource() 行为:
 * 1. parseDataFile 保留 envelope(业务信封场景保留原始 {Header, ReportItems, Footer})
 * 2. introspectJson 走 envelope 推导,Header/Footer 字段也进字段树
 * 3. 通过 fieldCatalog.injectFromJson 注入(activeSourceId 切到新 source)
 * 4. 同一份 envelope 喂给 businessData(预览可解析 ReportItems[].xxx / Header.xxx)
 * 5. 列标题改名 → 透传为字段 label
 * 6. 画布 / history 都不动
 *
 * 覆盖:
 * - 注入后 activeSourceId / activeSource / activeFields 都指向新数据源
 * - 字段 path 形如 ReportItems[].xxx
 * - 业务信封场景 Header/Footer 字段也出现在 activeFields(2026-10-09 用户反馈)
 * - 列标题改名 → label 透传
 * - businessData.data = envelope,可解析 ReportItems[].xxx + Header.xxx
 * - controls 数组无变化(画布未污染)
 * - 空 records → 抛错
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useDesignerStore } from './designer'
import { useFieldCatalogStore } from './fieldCatalog'
import { useBusinessDataStore } from './businessData'
import { parseDataFile } from '@op/design/utils/data-import'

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
    const envelope = { ReportItems: records }
    const beforeControlCount = store.controls.length

    const ret = store.importAsFieldSource({
      columns: [
        { key: 'Item', title: '检验项目' },
        { key: 'Result', title: '结果' },
        { key: 'Price', title: '单价' },
      ],
      records,
      envelope,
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

    // 5) businessData.data 是 envelope
    expect(biz.data).toStrictEqual(envelope)
    expect(biz.source).toBe('matcher')

    // 6) 画布零污染
    expect(store.controls.length).toBe(beforeControlCount)
  })

  it('业务信封:Header/Footer/ReportItems 全部进字段树(2026-10-09 用户反馈)', () => {
    const store = useDesignerStore()
    const catalog = useFieldCatalogStore()
    const biz = useBusinessDataStore()

    const envelope = {
      Header: {
        ReportNo: 'RM-2026-00123',
        MaterialName: '香叶醇',
        Quantity: 50,
      },
      ReportItems: [
        { Item: '外观', Result: '合格', Price: 100 },
        { Item: '香气', Result: '符合规定', Price: 13 },
      ],
      Footer: {
        TotalItems: 2,
        Conclusion: '合格',
      },
    }
    const records = envelope.ReportItems

    const ret = store.importAsFieldSource({
      columns: [
        { key: 'Item', title: '检验项目' },
        { key: 'Result', title: '结果' },
        { key: 'Price', title: '单价' },
      ],
      records,
      envelope,
      sourceName: 'raw-material.json',
    })

    // 3 + 3 + 2 = 8 字段(Header 3 + ReportItems 3 + Footer 2)
    expect(ret.fieldCount).toBe(8)

    const paths = new Set(catalog.activeFields.map((f) => f.path))
    expect(paths).toContain('Header.ReportNo')
    expect(paths).toContain('Header.MaterialName')
    expect(paths).toContain('Header.Quantity')
    expect(paths).toContain('ReportItems[].Item')
    expect(paths).toContain('ReportItems[].Result')
    expect(paths).toContain('ReportItems[].Price')
    expect(paths).toContain('Footer.TotalItems')
    expect(paths).toContain('Footer.Conclusion')

    // 表分组:Header(main) + ReportItems(detail) + Footer(main)
    const tables = catalog.activeSource?.tables ?? []
    const tableIds = tables.map((t) => t.id).sort()
    expect(tableIds).toEqual(['Footer', 'Header', 'ReportItems'])

    // businessData 持有完整 envelope,可解析 Header.ReportNo 与 ReportItems[].Item
    expect(biz.data).toStrictEqual(envelope)

    // 列改名只对 ReportItems 生效,Header/Footer 沿用 introspectJson 默认(label = key)
    const itemField = catalog.activeFields.find((f) => f.path === 'ReportItems[].Item')!
    expect(itemField.label).toBe('检验项目')
    const reportNoField = catalog.activeFields.find((f) => f.path === 'Header.ReportNo')!
    expect(reportNoField.label).toBe('ReportNo')
  })

  it('列标题为空时 fallback 到 key', () => {
    const store = useDesignerStore()
    const catalog = useFieldCatalogStore()

    store.importAsFieldSource({
      columns: [{ key: 'Item', title: '' }],
      records: [{ Item: 'x' }],
      envelope: { ReportItems: [{ Item: 'x' }] },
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
      envelope: { ReportItems: [{ A: 1 }] },
      sourceName: 'first.json',
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    const r2 = store.importAsFieldSource({
      columns: [{ key: 'B' }],
      records: [{ B: 2 }],
      envelope: { ReportItems: [{ B: 2 }] },
      sourceName: 'second.json',
    })

    expect(r1.sourceId).not.toBe(r2.sourceId)
    expect(catalog.activeSourceId).toBe(r2.sourceId)
    expect(catalog.activeSource?.name).toBe('second')
    expect(catalog.activeFields.map((f) => f.path)).toEqual(['ReportItems[].B'])
  })

  it('空 records 抛错', () => {
    const store = useDesignerStore()
    expect(() =>
      store.importAsFieldSource({
        columns: [{ key: 'A', title: 'A' }],
        records: [],
        envelope: { ReportItems: [] },
        sourceName: 'empty.json',
      }),
    ).toThrow(/没有可导入的数据行/)
  })

  // ── 以下 4 条是 2026-10-21 两步修复的回归锁 ──────────────────────────────

  it('单实体单据(无明细行)不再抛错:records=[] + envelope 有对象 → 字段树出 Header.*', () => {
    const store = useDesignerStore()
    const catalog = useFieldCatalogStore()
    const envelope = {
      Header: { code: 'J-W05021', precisionError: 0.01, scaleUnit: 'g' },
    }

    // 旧行为:这里 throw「没有可导入的数据行」,整份文件根本进不来
    const ret = store.importAsFieldSource({
      columns: [
        { key: 'code', title: 'code' },
        { key: 'precisionError', title: 'precisionError' },
        { key: 'scaleUnit', title: 'scaleUnit' },
      ],
      records: [],
      envelope,
      sourceName: 'material-card-single.json',
      columnBinding: { tableId: 'Header', pathPrefix: 'Header.' },
    })

    expect(ret.recordCount).toBe(0)
    expect(ret.fieldCount).toBe(3)
    expect(catalog.activeFields.map((f) => f.path)).toEqual([
      'Header.code',
      'Header.precisionError',
      'Header.scaleUnit',
    ])
  })

  it('表头字段改名 → label 落到 Header.*(前缀不写死 ReportItems)', () => {
    const store = useDesignerStore()
    const catalog = useFieldCatalogStore()

    store.importAsFieldSource({
      columns: [
        { key: 'code', title: '称量设备标识' },
        { key: 'precisionError', title: '称量误差' },
      ],
      records: [],
      envelope: { Header: { code: 'J-W05021', precisionError: 0.01 } },
      sourceName: 'card.json',
      columnBinding: { tableId: 'Header', pathPrefix: 'Header.' },
    })

    // 写死 'ReportItems[].' 时这两个 label 都会静默回落成 key —— 这就是回归点
    const code = catalog.activeFields.find((f) => f.path === 'Header.code')!
    expect(code.label).toBe('称量设备标识')
    const err = catalog.activeFields.find((f) => f.path === 'Header.precisionError')!
    expect(err.label).toBe('称量误差')
  })

  // ── 2026-11-16:纯标量根对象 {a:1,b:'x'} 直接按根记录导入 ──────────────────

  it('纯标量根对象:records=[] + 无表头对象 → 字段 path 是裸键名,改名生效', () => {
    const store = useDesignerStore()
    const catalog = useFieldCatalogStore()
    const biz = useBusinessDataStore()
    const envelope = { a: 1, b: 'x' }
    const beforeControlCount = store.controls.length

    const ret = store.importAsFieldSource({
      columns: [
        { key: 'a', title: '编号' },
        { key: 'b', title: '名称' },
      ],
      records: [],
      envelope,
      sourceName: 'root.json',
      columnBinding: { tableId: '__root__', pathPrefix: '' },
    })

    expect(ret.recordCount).toBe(0)
    expect(ret.fieldCount).toBe(2)

    // 路径是裸键名 —— 前缀空串拼 key 后与 introspectJson 的 __root__ 表逐字对齐
    const fields = catalog.activeFields
    expect(fields.map((f) => f.path).sort()).toEqual(['a', 'b'])
    expect(fields.every((f) => f.tableId === '__root__')).toBe(true)
    expect(fields.find((f) => f.path === 'a')!.label).toBe('编号')
    expect(fields.find((f) => f.path === 'b')!.label).toBe('名称')

    // 表分组:根对象
    const tables = catalog.activeSource?.tables ?? []
    expect(tables.map((t) => t.id)).toEqual(['__root__'])
    expect(tables[0].name).toBe('根对象')

    // businessData 持有根对象本身,渲染时 {{a}} / {{b}} 直接取 data.a / data.b
    expect(biz.data).toStrictEqual(envelope)
    expect(store.controls.length).toBe(beforeControlCount)
  })

  it('纯标量根对象:空数组信封仍按「删光了」报错', () => {
    const store = useDesignerStore()
    expect(() =>
      store.importAsFieldSource({
        columns: [{ key: 'a', title: 'a' }],
        records: [],
        envelope: { a: [] },
        sourceName: 'empty-root.json',
        columnBinding: { tableId: '__root__', pathPrefix: '' },
      }),
    ).toThrow(/没有可导入的数据行/)
  })

  it('端到端:parseDataFile({a,b}) → importAsFieldSource → 裸键名字段可直接绑定', async () => {
    const store = useDesignerStore()
    const catalog = useFieldCatalogStore()
    const content = JSON.stringify({ a: 1, b: 'x' })
    const file = new File([new Blob([content], { type: 'application/json' })], 'root.json', {
      type: 'application/json',
    })

    const parsed = await parseDataFile(file)
    const ret = store.importAsFieldSource({
      columns: parsed.columns,
      records: parsed.rows,
      envelope: parsed.envelope,
      sourceName: parsed.sourceName,
      // ★ 必须透传 —— 省略会退回 'ReportItems[].' ,改名静默失效
      columnBinding: parsed.columnBinding,
    })

    expect(ret.fieldCount).toBe(2)
    expect(ret.recordCount).toBe(0)
    expect(catalog.activeFields.map((f) => f.path).sort()).toEqual(['a', 'b'])
  })

  it('columnBinding 前缀跟着明细数组的真实键名走(Details → Details[].a)', () => {
    const store = useDesignerStore()
    const catalog = useFieldCatalogStore()

    store.importAsFieldSource({
      columns: [{ key: 'a', title: '改名后的 A' }],
      records: [{ a: 1 }],
      envelope: { Details: [{ a: 1 }] },
      sourceName: 'd.json',
      columnBinding: { tableId: 'Details', pathPrefix: 'Details[].' },
    })

    const f = catalog.activeFields.find((f) => f.path === 'Details[].a')!
    expect(f).toBeDefined()
    expect(f.label).toBe('改名后的 A')
    expect(f.tableId).toBe('Details')
  })

  it('P0 回归:连续两次导入,第二次的改名不能被上一个数据源的字段吞掉', async () => {
    const store = useDesignerStore()
    const catalog = useFieldCatalogStore()

    store.importAsFieldSource({
      columns: [{ key: 'a', title: '第一次改名' }],
      records: [{ a: 1 }],
      envelope: { ReportItems: [{ a: 1 }] },
      sourceName: 'first.json',
    })
    expect(
      catalog.activeFields.find((f) => f.path === 'ReportItems[].a')!.label,
    ).toBe('第一次改名')

    // sourceId = `imported-${Date.now()}`,同一毫秒内两次导入会撞成同一个 id,
    // 那时第二次又会退化成「读到上一次的字段」。等 5ms 让 id 真正错开
    // (与上面「多次导入互不干扰」用同一手法)。
    await new Promise((resolve) => setTimeout(resolve, 5))

    // injectFromJson 原来读 activeFields.value,而 activeSourceId 此刻才切到新 id
    // → existing 恒为「上一个数据源的字段」→ 本次 existingFields 被整批吞掉
    const ret2 = store.importAsFieldSource({
      columns: [{ key: 'b', title: '第二次改名' }],
      records: [{ b: 2 }],
      envelope: { ReportItems: [{ b: 2 }] },
      sourceName: 'second.json',
    })

    expect(catalog.activeSourceId).toBe(ret2.sourceId)
    expect(catalog.activeFields.map((f) => f.path)).toEqual(['ReportItems[].b'])
    expect(catalog.activeFields[0].label).toBe('第二次改名')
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
      envelope: { ReportItems: [{ 项目: 'A', 数量: 5 }] },
      sourceName: 'cn.csv',
    })
    const paths = catalog.activeFields.map((f) => f.path)
    expect(new Set(paths)).toEqual(new Set(['ReportItems[].项目', 'ReportItems[].数量']))
  })

  it('缺 envelope 参数 → 抛错', () => {
    const store = useDesignerStore()
    expect(() =>
      // @ts-expect-error 故意缺 envelope
      store.importAsFieldSource({
        columns: [{ key: 'A', title: 'A' }],
        records: [{ A: 1 }],
        sourceName: 'no-env.json',
      }),
    ).toThrow(/envelope 缺失/)
  })
})
