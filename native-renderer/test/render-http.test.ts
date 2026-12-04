/**
 * APP/打印出图通道 POST /render：
 *   - 与 /preview 一样必须 HMAC 签名（无匿名端点）
 *   - 不需要 sessionId；每次请求独立，不抖动、不取代
 *   - 独立队列 / 独立缓存，响应头 X-Render-Channel=print
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RenderError } from '../src/index'
import { signHeaders } from '../src/server/auth'
import { createPreviewServer, type PreviewServer } from '../src/server/http'
import { minimalTemplate } from './fixtures/minimal'

const SECRET = 'render-http-secret-0123456789abcdef0123456789'

function pngBytes(): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('fake-png'),
  ])
}

interface RequestOptions {
  method?: 'GET' | 'POST'
  payload?: unknown
  rawBody?: string
  sign?: boolean
  nonce?: string
  extraHeaders?: Record<string, string>
}

function makeClient(getBase: () => string) {
  return async function request(path: string, opts: RequestOptions = {}): Promise<Response> {
    const method = opts.method ?? (opts.payload !== undefined || opts.rawBody !== undefined ? 'POST' : 'GET')
    const raw = opts.rawBody ?? (opts.payload !== undefined ? JSON.stringify(opts.payload) : '')
    const headers: Record<string, string> = {}
    if (method === 'POST') headers['Content-Type'] = 'application/json'
    if (opts.sign !== false) {
      Object.assign(headers, signHeaders(SECRET, raw, { nonce: opts.nonce }))
    }
    Object.assign(headers, opts.extraHeaders ?? {})
    return fetch(`${getBase()}${path}`, {
      method,
      headers,
      body: method === 'POST' ? raw : undefined,
    })
  }
}

describe('APP 出图通道 POST /render', () => {
  let server: PreviewServer
  let base = ''
  let renderCalls = 0
  const request = makeClient(() => base)

  beforeAll(async () => {
    server = createPreviewServer({
      secret: SECRET,
      requireFonts: false,
      timeoutMs: 2000,
      maxBodyBytes: 64 * 1024,
      renderer: async () => {
        throw new Error('预览通道的 renderer 不应被 /render 使用')
      },
      renderChannel: {
        timeoutMs: 3000,
        maxConcurrency: 1,
        maxQueue: 4,
        cacheTtlMs: 60_000,
        cacheMaxEntries: 16,
        renderer: async (input) => {
          renderCalls++
          const data = input.data as { fail?: string; delay?: number; n?: number } | undefined
          if (data?.fail === 'unsupported') {
            throw new RenderError('TEMPLATE_UNSUPPORTED', '富文本不支持')
          }
          if (data?.delay) {
            await new Promise((resolve) => setTimeout(resolve, data.delay))
          }
          const pageIndex = input.pageIndex ?? 0
          return {
            bytes: pngBytes(),
            mime: 'image/png',
            pageIndex,
            pageNo: pageIndex + 1,
            pageCount: 3,
            widthPx: 794,
            heightPx: 1123,
            layoutSpecVersion: '1.1',
            rendererVersion: '0.1.0',
            layoutMs: 2,
            renderMs: 3,
          }
        },
      },
    })
    const addr = await server.listen(0, '127.0.0.1')
    base = `http://127.0.0.1:${addr.port}`
  })

  afterAll(async () => {
    await server.close()
  })

  it('无签名 → 401（APP 出图同样不允许匿名）', async () => {
    const res = await request('/render', { payload: { template: {} }, sign: false })
    expect(res.status).toBe(401)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('AUTH_REQUIRED')
  })

  it('签名后无 sessionId 也能出图，返回 PNG + 打印通道响应头', async () => {
    const before = renderCalls
    const res = await request('/render', {
      payload: { template: { a: 1 }, data: { n: 1 }, requestId: 'app-req-1' },
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('etag')).toMatch(/^"[0-9a-f]{64}"$/)
    expect(res.headers.get('x-render-channel')).toBe('print')
    expect(res.headers.get('x-render-cache')).toBe('miss')
    expect(res.headers.get('x-preview-cache')).toBeNull()
    expect(res.headers.get('x-layout-spec-version')).toBe('1.1')
    expect(res.headers.get('x-renderer-version')).toBe('0.1.0')
    expect(res.headers.get('x-page-index')).toBe('0')
    expect(res.headers.get('x-page-no')).toBe('1')
    expect(res.headers.get('x-page-count')).toBe('3')
    expect(res.headers.get('x-request-id')).toBe('app-req-1')
    const bytes = Buffer.from(await res.arrayBuffer())
    expect(bytes.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    )
    expect(renderCalls).toBe(before + 1)
  })

  it('并发请求不会互相取代（每次都是独立任务）', async () => {
    const before = renderCalls
    const [a, b] = await Promise.all([
      request('/render', { payload: { template: { a: 1 }, data: { delay: 40, n: 2 } } }),
      request('/render', { payload: { template: { a: 1 }, data: { delay: 40, n: 3 } } }),
    ])
    expect(a.status).toBe(200)
    expect(b.status).toBe(200)
    expect(renderCalls).toBe(before + 2)
  })

  it('相同模板+数据命中打印缓存（X-Render-Cache: hit）', async () => {
    const payload = { template: { cache: 'print' }, data: { n: 4 } }
    const first = await request('/render', { payload })
    expect(first.status).toBe(200)
    expect(first.headers.get('x-render-cache')).toBe('miss')
    const before = renderCalls

    const hit = await request('/render', { payload })
    expect(hit.status).toBe(200)
    expect(hit.headers.get('x-render-cache')).toBe('hit')
    expect(renderCalls).toBe(before)
  })

  it('pageIndex 透传 + 分页头', async () => {
    const res = await request('/render', {
      payload: { template: { page: true }, data: { n: 5 }, pageIndex: 2 },
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('x-page-index')).toBe('2')
    expect(res.headers.get('x-page-no')).toBe('3')
    expect(res.headers.get('x-page-count')).toBe('3')
  })

  it('非法 data / 缺 template → 400', async () => {
    const arrayData = await request('/render', { payload: { template: {}, data: [] } })
    expect(arrayData.status).toBe(400)
    expect(((await arrayData.json()) as { error: { code: string } }).error.code).toBe('BAD_REQUEST')

    const noTemplate = await request('/render', { payload: { data: { n: 6 } } })
    expect(noTemplate.status).toBe(400)
  })

  it('渲染期能力拒绝 → 422 + 原错误码', async () => {
    const res = await request('/render', {
      payload: { template: {}, data: { fail: 'unsupported', n: 7 } },
    })
    expect(res.status).toBe(422)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'TEMPLATE_UNSUPPORTED',
    )
  })

  it('请求体超限 → 413', async () => {
    const res = await request('/render', {
      payload: { template: 'x'.repeat(70 * 1024), data: { n: 8 } },
    })
    expect(res.status).toBe(413)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('BODY_TOO_LARGE')
  })

  it('/healthz 同时报告预览与打印两条队列', async () => {
    const res = await request('/healthz')
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      preview: { running: number; queued: number; cacheEntries: number }
      render: { running: number; queued: number; cacheEntries: number }
    }
    expect(body.preview.running).toBe(0)
    expect(body.render.running).toBe(0)
    expect(body.render.cacheEntries).toBeGreaterThan(0)
  })

  it('/preview 仍然强制 sessionId（回归）', async () => {
    const res = await request('/preview', { payload: { template: {} } })
    expect(res.status).toBe(400)
  })
})

describe('APP 出图通道 kill switch', () => {
  let server: PreviewServer
  let base = ''
  const request = makeClient(() => base)

  beforeAll(async () => {
    server = createPreviewServer({
      secret: SECRET,
      enabled: false,
      requireFonts: false,
      renderChannel: {
        renderer: async () => {
          throw new Error('不应被调用')
        },
      },
    })
    const addr = await server.listen(0, '127.0.0.1')
    base = `http://127.0.0.1:${addr.port}`
  })

  afterAll(async () => {
    await server.close()
  })

  it('NATIVE_RENDERER_ENABLED=false → /render 503，/healthz 仍可观测', async () => {
    const render = await request('/render', { payload: { template: {} } })
    expect(render.status).toBe(503)
    expect(((await render.json()) as { error: { code: string } }).error.code).toBe('DISABLED')

    const health = await request('/healthz')
    expect(health.status).toBe(200)
    expect(((await health.json()) as { enabled: boolean }).enabled).toBe(false)
  })
})

describe('APP 出图通道 + 真实原生渲染', () => {
  let server: PreviewServer
  let base = ''
  const request = makeClient(() => base)

  beforeAll(async () => {
    server = createPreviewServer({
      secret: SECRET,
      renderChannel: { timeoutMs: 10_000 },
    })
    const addr = await server.listen(0, '127.0.0.1')
    base = `http://127.0.0.1:${addr.port}`
  })

  afterAll(async () => {
    await server.close()
  })

  it('合法模板 → 200 PNG（与打印/预览同一条无浏览器链路）', async () => {
    const res = await request('/render', {
      payload: { template: minimalTemplate(), data: {}, dpi: 96 },
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('x-render-channel')).toBe('print')
    expect(res.headers.get('x-page-count')).toBe('1')
    const bytes = Buffer.from(await res.arrayBuffer())
    expect(bytes.length).toBeGreaterThan(1000)
    expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG')
  })
})
