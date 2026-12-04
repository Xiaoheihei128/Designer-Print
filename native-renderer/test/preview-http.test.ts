/**
 * 预览 HTTP 服务端到端：HMAC 必填 / kill switch / ETag / 缓存命中 / 错误映射 / 真实渲染。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RenderError } from '../src/index'
import { signHeaders } from '../src/server/auth'
import { createPreviewServer, type PreviewServer } from '../src/server/http'
import { minimalTemplate } from './fixtures/minimal'

const SECRET = 'http-test-secret-0123456789abcdef0123456789'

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

describe('预览 HTTP 服务', () => {
  let server: PreviewServer
  let base = ''
  let renderCalls = 0
  const request = makeClient(() => base)

  beforeAll(async () => {
    server = createPreviewServer({
      secret: SECRET,
      requireFonts: false,
      debounceMs: 0,
      timeoutMs: 2000,
      maxBodyBytes: 4096,
      renderer: async (input) => {
        renderCalls++
        if ((input.data as { fail?: string } | undefined)?.fail === 'unsupported') {
          throw new RenderError('TEMPLATE_UNSUPPORTED', '富文本不支持')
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
    })
    const addr = await server.listen(0, '127.0.0.1')
    base = `http://127.0.0.1:${addr.port}`
  })

  afterAll(async () => {
    await server.close()
  })

  it('无签名 → 401（无匿名端点）', async () => {
    const res = await request('/preview', {
      payload: { sessionId: 's1', template: {} },
      sign: false,
    })
    expect(res.status).toBe(401)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('AUTH_REQUIRED')
  })

  it('/healthz 也必须签名', async () => {
    const res = await request('/healthz', { sign: false })
    expect(res.status).toBe(401)
  })

  it('/healthz 签名后返回服务状态', async () => {
    const res = await request('/healthz')
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      ok: boolean
      enabled: boolean
      layoutSpecVersion: string
      preview: { running: number; queued: number }
    }
    expect(body.ok).toBe(true)
    expect(body.enabled).toBe(true)
    expect(body.layoutSpecVersion).toBeTruthy()
    expect(body.preview.running).toBe(0)
  })

  it('合法预览返回 PNG 字节 + 版本/缓存/分页头', async () => {
    const payload = { sessionId: 's1', template: { a: 1 }, pageIndex: 2, requestId: 'req-1' }
    const before = renderCalls
    const res = await request('/preview', { payload })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('etag')).toMatch(/^"[0-9a-f]{64}"$/)
    expect(res.headers.get('x-layout-spec-version')).toBe('1.1')
    expect(res.headers.get('x-renderer-version')).toBe('0.1.0')
    expect(res.headers.get('x-preview-cache')).toBe('miss')
    expect(res.headers.get('x-page-index')).toBe('2')
    expect(res.headers.get('x-page-no')).toBe('3')
    expect(res.headers.get('x-page-count')).toBe('3')
    expect(res.headers.get('x-request-id')).toBe('req-1')
    const bytes = Buffer.from(await res.arrayBuffer())
    expect(bytes.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    )
    expect(renderCalls).toBe(before + 1)

    const hit = await request('/preview', { payload })
    expect(hit.status).toBe(200)
    expect(hit.headers.get('x-preview-cache')).toBe('hit')
    expect(renderCalls).toBe(before + 1)
  })

  it('If-None-Match 命中 ETag → 304（不再渲染）', async () => {
    const payload = { sessionId: 's1', template: { etag: true } }
    const first = await request('/preview', { payload })
    const etag = first.headers.get('etag')
    expect(etag).toBeTruthy()
    const before = renderCalls
    const res = await request('/preview', {
      payload,
      extraHeaders: { 'If-None-Match': etag! },
    })
    expect(res.status).toBe(304)
    expect(res.headers.get('etag')).toBe(etag)
    expect(renderCalls).toBe(before)
  })

  it('nonce 重放 → 401 AUTH_REPLAY', async () => {
    const nonce = 'fixed-nonce-0001'
    const first = await request('/healthz', { nonce })
    expect(first.status).toBe(200)
    const second = await request('/healthz', { nonce })
    expect(second.status).toBe(401)
    expect(((await second.json()) as { error: { code: string } }).error.code).toBe('AUTH_REPLAY')
  })

  it('非法 JSON / 缺 sessionId → 400', async () => {
    const bad = await request('/preview', { rawBody: '{not json' })
    expect(bad.status).toBe(400)
    const noSession = await request('/preview', { payload: { template: {} } })
    expect(noSession.status).toBe(400)
    expect(((await noSession.json()) as { error: { code: string } }).error.code).toBe('BAD_REQUEST')
  })

  it('请求体超限 → 413', async () => {
    const res = await request('/preview', {
      payload: { sessionId: 's1', template: 'x'.repeat(5000) },
    })
    expect(res.status).toBe(413)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('BODY_TOO_LARGE')
  })

  it('渲染期能力拒绝 → 422 + 原错误码', async () => {
    const res = await request('/preview', {
      payload: { sessionId: 's1', template: {}, data: { fail: 'unsupported' } },
    })
    expect(res.status).toBe(422)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'TEMPLATE_UNSUPPORTED',
    )
  })

  it('未知端点 → 404', async () => {
    const res = await request('/nope')
    expect(res.status).toBe(404)
  })
})

describe('预览 HTTP 服务 kill switch', () => {
  let server: PreviewServer
  let base = ''
  const request = makeClient(() => base)

  beforeAll(async () => {
    server = createPreviewServer({
      secret: SECRET,
      enabled: false,
      requireFonts: false,
      renderer: async () => {
        throw new Error('不应被调用')
      },
    })
    const addr = await server.listen(0, '127.0.0.1')
    base = `http://127.0.0.1:${addr.port}`
  })

  afterAll(async () => {
    await server.close()
  })

  it('NATIVE_RENDERER_ENABLED=false → /preview 503，/healthz 仍可观测', async () => {
    const preview = await request('/preview', { payload: { sessionId: 's1', template: {} } })
    expect(preview.status).toBe(503)
    expect(((await preview.json()) as { error: { code: string } }).error.code).toBe('DISABLED')

    const health = await request('/healthz')
    expect(health.status).toBe(200)
    expect(((await health.json()) as { enabled: boolean }).enabled).toBe(false)
  })
})

describe('预览 HTTP 服务 + 真实原生渲染', () => {
  let server: PreviewServer
  let base = ''
  const request = makeClient(() => base)

  beforeAll(async () => {
    server = createPreviewServer({
      secret: SECRET,
      debounceMs: 0,
      timeoutMs: 10_000,
    })
    const addr = await server.listen(0, '127.0.0.1')
    base = `http://127.0.0.1:${addr.port}`
  })

  afterAll(async () => {
    await server.close()
  })

  it('合法模板 → 200 PNG，布局/绘制同一条无浏览器链路', async () => {
    const res = await request('/preview', {
      payload: { sessionId: 'real-session', template: minimalTemplate(), data: {}, dpi: 96 },
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('x-page-count')).toBe('1')
    const bytes = Buffer.from(await res.arrayBuffer())
    expect(bytes.length).toBeGreaterThan(1000)
    expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG')
  })
})
