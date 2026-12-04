/**
 * 预览调度器：抖动合并 / 取代取消 / 限流 / 缓存 / 超时。
 * 全部用注入渲染器（不碰 canvas），时序用真实短定时器。
 */
import { describe, expect, it } from 'vitest'
import { RenderError } from '../src/index'
import {
  PreviewService,
  previewCacheKey,
  type PreviewRenderInput,
  type PreviewRenderOutput,
} from '../src/server/preview-service'

const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms))

function makeOutput(overrides: Partial<PreviewRenderOutput> = {}): PreviewRenderOutput {
  return {
    bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]),
    mime: 'image/png',
    pageIndex: 0,
    pageNo: 1,
    pageCount: 1,
    widthPx: 100,
    heightPx: 100,
    layoutSpecVersion: '1.1',
    rendererVersion: '0.1.0',
    layoutMs: 1,
    renderMs: 1,
    ...overrides,
  }
}

function tagOf(input: PreviewRenderInput): string {
  return String((input.data as { tag?: unknown } | undefined)?.tag ?? '?')
}

describe('PreviewService 缓存', () => {
  it('相同模板+数据命中缓存，不同参数重新渲染', async () => {
    let calls = 0
    const service = new PreviewService({
      renderer: async () => {
        calls++
        return makeOutput()
      },
      debounceMs: 0,
    })
    try {
      const r1 = await service.submit('s1', { template: { a: 1 }, data: { x: 1 } }).result
      expect(r1.fromCache).toBe(false)
      const r2 = await service.submit('s1', { template: { a: 1 }, data: { x: 1 } }).result
      expect(r2.fromCache).toBe(true)
      expect(calls).toBe(1)

      await service.submit('s1', { template: { a: 1 }, data: { x: 1 }, dpi: 288 }).result
      expect(calls).toBe(2)
    } finally {
      service.dispose()
    }
  })

  it('缓存键与对象键顺序无关，与数据内容有关', () => {
    const k1 = previewCacheKey({ template: { b: 2, a: 1 } })
    const k2 = previewCacheKey({ template: { a: 1, b: 2 } })
    expect(k1).toBe(k2)
    expect(previewCacheKey({ template: { a: 1 }, data: { v: 1 } })).not.toBe(
      previewCacheKey({ template: { a: 1 }, data: { v: 2 } }),
    )
  })
})

describe('PreviewService 取代与取消', () => {
  it('同一会话新请求取代在途旧请求（旧 → SUPERSEDED）', async () => {
    const calls: string[] = []
    let releaseA!: () => void
    const gateA = new Promise<void>((r) => {
      releaseA = r
    })
    const service = new PreviewService({
      renderer: async (input) => {
        const tag = tagOf(input)
        calls.push(tag)
        if (tag === 'A') await gateA
        return makeOutput()
      },
      debounceMs: 0,
      timeoutMs: 3000,
    })
    try {
      const a = service.submit('s1', { template: {}, data: { tag: 'A' } })
      const aExpect = expect(a.result).rejects.toMatchObject({ code: 'SUPERSEDED' })
      await tick()
      const b = service.submit('s1', { template: {}, data: { tag: 'B' } })
      await aExpect
      releaseA()
      const out = await b.result
      expect(out.fromCache).toBe(false)
      expect(calls).toEqual(['A', 'B'])
    } finally {
      service.dispose()
    }
  })

  it('忙时抖动合并：中间请求被丢弃（B → SUPERSEDED），只执行最新 C', async () => {
    const calls: string[] = []
    let releaseA!: () => void
    const gateA = new Promise<void>((r) => {
      releaseA = r
    })
    const service = new PreviewService({
      renderer: async (input) => {
        const tag = tagOf(input)
        calls.push(tag)
        if (tag === 'A') await gateA
        return makeOutput()
      },
      debounceMs: 20,
      timeoutMs: 3000,
    })
    try {
      const a = service.submit('s1', { template: {}, data: { tag: 'A' } })
      const aExpect = expect(a.result).rejects.toMatchObject({ code: 'SUPERSEDED' })
      await tick()
      const b = service.submit('s1', { template: {}, data: { tag: 'B' } })
      const bExpect = expect(b.result).rejects.toMatchObject({ code: 'SUPERSEDED' })
      const c = service.submit('s1', { template: {}, data: { tag: 'C' } })
      await aExpect
      await bExpect
      releaseA()
      const out = await c.result
      expect(out.fromCache).toBe(false)
      expect(calls).toEqual(['A', 'C'])
    } finally {
      service.dispose()
    }
  })

  it('空闲会话的首个请求立即执行（不额外等待抖动）', async () => {
    const started = Date.now()
    const service = new PreviewService({
      renderer: async () => makeOutput(),
      debounceMs: 400,
      timeoutMs: 2000,
    })
    try {
      await service.submit('s1', { template: {} }).result
      expect(Date.now() - started).toBeLessThan(350)
    } finally {
      service.dispose()
    }
  })

  it('cancel() 只取消本次请求（CANCELLED）', async () => {
    const service = new PreviewService({
      renderer: () => new Promise<PreviewRenderOutput>(() => {}),
      debounceMs: 0,
      timeoutMs: 5000,
    })
    try {
      const sub = service.submit('s1', { template: {} })
      await tick()
      sub.cancel()
      await expect(sub.result).rejects.toMatchObject({ code: 'CANCELLED' })
    } finally {
      service.dispose()
    }
  })
})

describe('PreviewService 限流与超时', () => {
  it('跨会话共享并发上限（maxConcurrency=1 串行）', async () => {
    const order: string[] = []
    const service = new PreviewService({
      renderer: async (input) => {
        const tag = tagOf(input)
        order.push(`start:${tag}`)
        await tick(30)
        order.push(`end:${tag}`)
        return makeOutput()
      },
      debounceMs: 0,
      maxConcurrency: 1,
      timeoutMs: 3000,
    })
    try {
      const a = service.submit('s1', { template: {}, data: { tag: 'A' } })
      const b = service.submit('s2', { template: {}, data: { tag: 'B' } })
      await Promise.all([a.result, b.result])
      expect(order).toEqual(['start:A', 'end:A', 'start:B', 'end:B'])
    } finally {
      service.dispose()
    }
  })

  it('队列满 → BUSY', async () => {
    const service = new PreviewService({
      renderer: () => new Promise<PreviewRenderOutput>(() => {}),
      debounceMs: 0,
      timeoutMs: 5000,
      maxConcurrency: 1,
      maxQueue: 0,
    })
    try {
      const a = service.submit('s1', { template: {} })
      a.result.catch(() => {})
      await tick()
      const b = service.submit('s2', { template: {} })
      await expect(b.result).rejects.toMatchObject({ code: 'BUSY' })
    } finally {
      service.dispose()
    }
  })

  it('超时（含排队）→ TIMEOUT', async () => {
    const service = new PreviewService({
      renderer: () => new Promise<PreviewRenderOutput>(() => {}),
      debounceMs: 0,
      timeoutMs: 60,
    })
    try {
      const sub = service.submit('s1', { template: {} })
      await expect(sub.result).rejects.toMatchObject({ code: 'TIMEOUT' })
    } finally {
      service.dispose()
    }
  })

  it('渲染错误透传 renderCode', async () => {
    const service = new PreviewService({
      renderer: async () => {
        throw new RenderError('TEMPLATE_UNSUPPORTED', '富文本不支持')
      },
      debounceMs: 0,
    })
    try {
      await expect(service.submit('s1', { template: {} }).result).rejects.toMatchObject({
        code: 'RENDER_FAILED',
        renderCode: 'TEMPLATE_UNSUPPORTED',
      })
    } finally {
      service.dispose()
    }
  })
})
