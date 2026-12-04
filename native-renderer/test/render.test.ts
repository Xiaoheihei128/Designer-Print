/**
 * 端到端渲染冒烟：合成模板（文本 + 合并单元格表格 + 条码 + 二维码 + 形状）。
 */
import { describe, expect, it } from 'vitest'
import type { AnyControl } from '@op/types/control'
import type { TemplateData } from '@op/types/template'
import { RenderError, renderTemplate } from '../src/index'
import { a4Page, minimalTemplate } from './fixtures/minimal'

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG_SIG = Buffer.from([0xff, 0xd8, 0xff])

describe('renderTemplate', () => {
  it('A4 @96dpi → 794×1123 PNG，含真实条码/二维码', async () => {
    const result = await renderTemplate({ template: minimalTemplate(), data: {}, dpi: 96 })
    expect(result.pages).toHaveLength(1)
    const page = result.pages[0]!
    expect(page.widthPx).toBe(794)
    expect(page.heightPx).toBe(1123)
    expect(page.mime).toBe('image/png')
    expect(page.bytes.subarray(0, 8).equals(PNG_SIG)).toBe(true)
    expect(page.bytes.length).toBeGreaterThan(5_000)
    expect(result.timings.layoutMs).toBeGreaterThanOrEqual(0)
    expect(result.timings.renderMs).toBeGreaterThan(0)
  })

  it('192dpi 尺寸翻倍', async () => {
    const result = await renderTemplate({ template: minimalTemplate(), data: {}, dpi: 192 })
    expect(result.pages[0]!.widthPx).toBe(1587)
    expect(result.pages[0]!.heightPx).toBe(2245)
  })

  it('含条码/二维码时 jpeg 请求被强制为 png', async () => {
    const result = await renderTemplate({
      template: minimalTemplate(),
      data: {},
      dpi: 96,
      format: 'jpeg',
    })
    expect(result.format).toBe('png')
    expect(result.pages[0]!.mime).toBe('image/png')
  })

  it('不含条码时 jpeg 正常输出', async () => {
    const t = minimalTemplate()
    const body = t.document.sections[0]!
    body.components = body.components.filter((c) => c.type !== 'barcode' && c.type !== 'qrcode')
    const result = await renderTemplate({ template: t, data: {}, dpi: 96, format: 'jpeg' })
    expect(result.format).toBe('jpeg')
    expect(result.pages[0]!.mime).toBe('image/jpeg')
    expect(result.pages[0]!.bytes.subarray(0, 3).equals(JPEG_SIG)).toBe(true)
  })

  it('invalid 模板 → TEMPLATE_INVALID', async () => {
    await expect(renderTemplate({ template: 'not json', data: {} })).rejects.toMatchObject({
      code: 'TEMPLATE_INVALID',
    })
  })

  it('能力矩阵外（富文本控件）→ TEMPLATE_UNSUPPORTED', async () => {
    const t = minimalTemplate()
    t.document.sections[0]!.components.push({
      id: 'rt',
      type: 'richtext',
      left: 0,
      top: 0,
      width: 10,
      height: 10,
      value: '<b>x</b>',
    } as AnyControl)
    await expect(renderTemplate({ template: t, data: {} })).rejects.toBeInstanceOf(RenderError)
    await expect(renderTemplate({ template: t, data: {} })).rejects.toMatchObject({
      code: 'TEMPLATE_UNSUPPORTED',
    })
  })

  it('超出面积上限 → RENDER_TOO_LARGE', async () => {
    const t = minimalTemplate()
    t.document.page = {
      ...a4Page(),
      width: 5000,
      height: 5000,
      unit: 'mm',
    } as TemplateData<AnyControl>['document']['page']
    await expect(renderTemplate({ template: t, data: {}, dpi: 96 })).rejects.toMatchObject({
      code: 'RENDER_TOO_LARGE',
    })
  })

  it('不支持的 dpi → RENDER_FAILED', async () => {
    await expect(
      renderTemplate({ template: minimalTemplate(), data: {}, dpi: 100 }),
    ).rejects.toMatchObject({ code: 'RENDER_FAILED' })
  })

  it('includeLayout 返回布局结果', async () => {
    const result = await renderTemplate({
      template: minimalTemplate(),
      data: {},
      dpi: 96,
      includeLayout: true,
    })
    expect(result.layout?.pages).toHaveLength(1)
    expect(result.layout?.layoutSpecVersion).toBe(result.layoutSpecVersion)
  })
})
