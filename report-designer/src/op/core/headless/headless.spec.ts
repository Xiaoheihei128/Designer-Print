import { describe, expect, it } from 'vitest'

import { createHeadless } from '@op/core/headless'
import { createDemoTemplate } from '@op/repository/mock/data/demo-template'
import { createCjkMeasurer } from '@op/core/__tests__/cjk-measurer'
import {
  createHeadless as headlessCreateHeadless,
  render,
  exportDocument,
  HttpClient,
  HttpError,
  createHttpRepository,
  createDataSourceHttp,
  loadFonts,
  findBestMatch,
} from '../../../lib-entry/headless'

function makeData(rows: number): Record<string, unknown> {
  const items = Array.from({ length: rows }, (_, i) => ({
    productCode: `P${i + 1}`,
    productName: `商品${i + 1}`,
    qty: (i % 5) + 1,
    price: 10,
    amount: ((i % 5) + 1) * 10,
  }))
  return { order: { orderNo: 'SO-001' }, items }
}

describe('createHeadless —— 无头静默模式', () => {
  const measurer = createCjkMeasurer()

  it('render 复用 sdk 产出多页 HTML（零 UI 残留）', async () => {
    const hl = createHeadless({ fonts: [] })
    const res = await hl.render({ template: createDemoTemplate(), data: makeData(40), layout: { measurer } })
    expect(res.pages).toBeGreaterThanOrEqual(2)
    hl.dispose()
  })

  it('buildRequest 未配置 repository 时抛错（契约边界）', async () => {
    const hl = createHeadless({ fonts: [] })
    await expect(hl.buildRequest('missing')).rejects.toThrow()
    hl.dispose()
  })
})

describe('report-designer-headless lib-entry —— 对外契约', () => {
  it('暴露框架无关的全部契约（render / export / repo / http / matcher）', () => {
    expect(typeof headlessCreateHeadless).toBe('function')
    expect(typeof render).toBe('function')
    expect(typeof exportDocument).toBe('function')
    expect(typeof HttpClient).toBe('function')
    expect(typeof HttpError).toBe('function')
    expect(typeof createHttpRepository).toBe('function')
    expect(typeof createDataSourceHttp).toBe('function')
    expect(typeof loadFonts).toBe('function')
    expect(typeof findBestMatch).toBe('function')
  })

  it('render 在 jsdom 下产出 HTML 字符串', async () => {
    const measurer = createCjkMeasurer()
    const res = await render({
      template: createDemoTemplate(),
      data: makeData(1),
      layout: { measurer },
    })
    expect(res.html.length).toBeGreaterThan(100)
    expect(res.pages).toBeGreaterThanOrEqual(1)
    expect(Array.isArray(res.warnings)).toBe(true)
  })
})
