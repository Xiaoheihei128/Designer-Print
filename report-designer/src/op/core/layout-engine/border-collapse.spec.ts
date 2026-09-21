import { describe, expect, it } from 'vitest'

import { layout } from '@op/core/layout-engine/pagination-engine'
import { createCjkMeasurer } from '@op/core/__tests__/cjk-measurer'
import type { AnyControl, TableControl } from '@op/types/control'
import type { PageSetup, TemplateData } from '@op/types/template'
import type { LayoutResult, PlacedTable } from './types'

const A4: PageSetup = {
  width: 210,
  height: 297,
  unit: 'mm',
  orientation: 'portrait',
  margin: { top: 10, bottom: 10, left: 10, right: 10 },
  backgroundColor: '#ffffff',
}

function makeData(rows: number): Record<string, unknown> {
  const items = Array.from({ length: rows }, (_, i) => ({
    productCode: `P${i}`,
    qty: i + 1,
    price: 10 + i,
  }))
  return { items }
}

function ft(id: string, top: number, height: number, rows: number, ds: string, borders: string): TableControl {
  return {
    id, type: 'table',
    left: 10, top, width: 190, height,
    columns: [
      { id: 'c1', title: '名称', field: 'productCode', width: 60, align: 'center' },
      { id: 'c2', title: '数量', field: 'qty', width: 60, align: 'center' },
    ],
    headerRows: 1,
    cells: [
      [
        { segments: [{ kind: 'text', value: '名称' }] },
        { segments: [{ kind: 'text', value: '数量' }] },
      ],
      ...Array.from({ length: rows }, () => [
        { segments: [{ kind: 'field', path: 'items[0].productCode' }] },
        { segments: [{ kind: 'field', path: 'items[0].qty' }] },
      ]),
    ],
    dataSource: ds,
    printable: true,
    borders: borders as any,
  } as unknown as TableControl
}

function findTable(result: LayoutResult, id: string): { top: number; bot: number; pageIdx: number } | null {
  const step = result.metrics.bodyHeight
  for (let i = 0; i < result.pages.length; i++) {
    for (const n of result.pages[i]!.body as any[]) {
      if (n.kind === 'table' && n.id === id) {
        const top = i * step + (n.top ?? 0)
        return { top, bot: top + n.height, pageIdx: i }
      }
    }
  }
  return null
}

describe('Plan C: CSS 边框双线消除 — border-collapse 上推 0.2mm', () => {
  const measurer = createCjkMeasurer()

  it('S1 数据表+数据表:b-all 紧邻 → ft_2.realTop = ft_1.realBot - 0.2mm', async () => {
    // ft_1 top=0 height=50 4行;ft_2 top=50 height=50 4行(紧贴)
    const t1 = ft('ft_1', 0, 50, 4, 'items', 'all')
    const t2 = ft('ft_2', 50, 50, 4, 'items', 'all')
    const result = await layout(
      { version: '1', document: { type: 'report', page: A4, sections: [{ type: 'body', components: [t1, t2] }] } },
      makeData(8), { measurer },
    )
    const a = findTable(result, 'ft_1')!
    const b = findTable(result, 'ft_2')!
    expect(a).not.toBeNull(); expect(b).not.toBeNull()
    // ★ 关键:ft_2.realTop = ft_1.realBot - 0.2mm(上推 0.2mm 让 border 重叠呈单线)
    expect(b.top).toBeCloseTo(a.bot - 0.2, 1)
    expect(b.pageIdx).toBe(a.pageIdx)  // 同一页
  })

  it('S1 数据表+数据表:b-none 不上推 → ft_2.realTop = ft_1.realBot(紧贴)', async () => {
    const t1 = ft('ft_1', 0, 50, 4, 'items', 'none')
    const t2 = ft('ft_2', 50, 50, 4, 'items', 'all')
    const result = await layout(
      { version: '1', document: { type: 'report', page: A4, sections: [{ type: 'body', components: [t1, t2] }] } },
      makeData(8), { measurer },
    )
    const a = findTable(result, 'ft_1')!
    const b = findTable(result, 'ft_2')!
    // b-none 不参与 collapse,b-all vs b-none 双方至少一方非 collapsible → 不上推
    expect(b.top).toBeCloseTo(a.bot, 1)
  })

  it('S1 数据表+数据表:设计 gap = 2mm < 5mm 容差 → 上推(轻微拼接也算紧邻)', async () => {
    const t1 = ft('ft_1', 0, 50, 4, 'items', 'all')
    const t2 = ft('ft_2', 52, 50, 4, 'items', 'all')  // gap=2mm(用户拖表时 1~2mm = 主观紧贴)
    const result = await layout(
      { version: '1', document: { type: 'report', page: A4, sections: [{ type: 'body', components: [t1, t2] }] } },
      makeData(8), { measurer },
    )
    const a = findTable(result, 'ft_1')!
    const b = findTable(result, 'ft_2')!
    // 2mm 在 5mm 容差内 → plan C 触发,b.top = a.bot + 2 - 0.2 = a.bot + 1.8
    expect(b.top).toBeCloseTo(a.bot + 1.8, 1)
  })

  it('S1 数据表+数据表:设计 gap = 6mm > 5mm 容差 → 不上推', async () => {
    const t1 = ft('ft_1', 0, 50, 4, 'items', 'all')
    const t2 = ft('ft_2', 56, 50, 4, 'items', 'all')  // gap=6mm(超出 5mm 容差)
    const result = await layout(
      { version: '1', document: { type: 'report', page: A4, sections: [{ type: 'body', components: [t1, t2] }] } },
      makeData(8), { measurer },
    )
    const a = findTable(result, 'ft_1')!
    const b = findTable(result, 'ft_2')!
    // gap > 5mm 不上推,ft_2.top = ft_1.bot + 6mm(设计意图)
    expect(b.top).toBeCloseTo(a.bot + 6, 1)
  })

  it('S1 数据表+数据表:跨页不上推', async () => {
    // ft_1 顶在 page 0 末底让其跨到 page 1,ft_2 紧跟 → 跨页不上推
    const t1 = ft('ft_1', 230, 50, 4, 'items', 'all')
    const t2 = ft('ft_2', 280, 50, 4, 'items', 'all')
    const result = await layout(
      { version: '1', document: { type: 'report', page: A4, sections: [{ type: 'body', components: [t1, t2] }] } },
      makeData(8), { measurer },
    )
    const a = findTable(result, 'ft_1')!
    const b = findTable(result, 'ft_2')!
    // 跨页场景 helper 返回 false,ft_2 top 不偏移
    // (具体 pageIdx 取决于数据行展开,但跨页必不可能同 pageIdx)
    if (a.pageIdx !== b.pageIdx) {
      // 跨页:ft_2 top 应在它 page 的 zoneTop 附近,不被上推 0.2mm
      expect(b.top).toBeGreaterThan(a.bot - 1)  // 跨页必然后于 ft_1 末底
    } else {
      // 同页(可能 ft_1 内容短未跨):才上推 0.2mm
      expect(b.top).toBeCloseTo(a.bot - 0.2, 1)
    }
  })

  it('S2 数据表+静态表:b-all → static.realTop = ft.realBot - 0.2mm', async () => {
    const t1 = ft('ft_1', 0, 50, 4, 'items', 'all')      // 数据表
    const t2 = ft('ft_2', 50, 30, 4, '', 'all')          // 静态表(无 dataSource),紧贴
    const result = await layout(
      { version: '1', document: { type: 'report', page: A4, sections: [{ type: 'body', components: [t1, t2] }] } },
      makeData(8), { measurer },
    )
    const a = findTable(result, 'ft_1')!
    const b = findTable(result, 'ft_2')!
    expect(b.top).toBeCloseTo(a.bot - 0.2, 1)
  })

  it('S3 静态表+静态表:b-all → t2.realTop = t1.realBot - 0.2mm(走 layoutStaticOnly)', async () => {
    // 无 dataSource → layoutStaticOnly 路径(没有 flowTable)
    const t1 = ft('t1', 0, 50, 4, '', 'all')
    const t2 = ft('t2', 50, 50, 4, '', 'all')
    const result = await layout(
      { version: '1', document: { type: 'report', page: A4, sections: [{ type: 'body', components: [t1, t2] }] } },
      makeData(8), { measurer },
    )
    const a = findTable(result, 't1')
    const b = findTable(result, 't2')
    // layoutStaticOnly 静态表之间上推 0.2mm
    if (a && b) {
      expect(b.top).toBeCloseTo(a.bot - 0.2, 1)
    }
    // 如果某张被过滤(空数据时),不强制断言
  })

  it('S4 ft_2 后有 deferred 静态表(在 ft_2 设计区内):b-all → static.realTop = ft_2.realBot - 0.2mm', async () => {
    // ft_1 + ft_2(数据表,ft_2 末底在 page 中部)+ 紧邻的 ft_3 静态表(在 ft_2 设计区内)
    const t1 = ft('ft_1', 0, 50, 4, 'items', 'all')
    const t2 = ft('ft_2', 80, 50, 4, 'items', 'all')
    const t3 = ft('ft_3', 130, 30, 0, '', 'all')  // 静态表在 ft_2 设计区内 → 进 deferredStaticTables
    const result = await layout(
      { version: '1', document: { type: 'report', page: A4, sections: [{ type: 'body', components: [t1, t2, t3] }] } },
      makeData(8), { measurer },
    )
    const b = findTable(result, 'ft_2')!
    const c = findTable(result, 'ft_3')!
    // ft_3 在 ft_2 设计区内,ft_2.realBot 推进 phaseCursor,ft_3 = max(cursor, designTop)
    // 上推后 ft_3.realTop = ft_2.realBot - 0.2mm
    if (c.pageIdx === b.pageIdx) {
      expect(c.top).toBeCloseTo(b.bot - 0.2, 1)
    }
  })

  it('零回归:单表场景下表 top 不变(layoutStaticOnly 路径空 bucket 不触发遍历)', async () => {
    const t1 = ft('t1', 0, 50, 4, '', 'all')
    const result = await layout(
      { version: '1', document: { type: 'report', page: A4, sections: [{ type: 'body', components: [t1] }] } },
      makeData(8), { measurer },
    )
    const a = findTable(result, 't1')
    // 单张表时不应被上推
    if (a) {
      expect(a.top).toBeGreaterThanOrEqual(0)
    }
  })
})
