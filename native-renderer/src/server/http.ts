/**
 * 原生渲染 HTTP 服务（BFF 内网调用）。
 *
 *   POST /preview    → 设计器预览：PNG/JPEG 字节流（会话串行/抖动合并/取代）
 *   POST /render     → APP/打印出图：PNG/JPEG 字节流（独立队列，无会话概念）
 *   GET  /healthz    → 服务/字体/两条队列状态
 *
 * 安全：
 * - **无匿名端点**：所有请求必须携带 BFF 的 HMAC 签名（见 auth.ts）。
 * - 默认只监听 127.0.0.1；对外暴露由 BFF 负责（设计器/APP 鉴权在 BFF）。
 * - kill switch：NATIVE_RENDERER_ENABLED=false → /preview 与 /render 一律 503。
 */
import { randomUUID } from 'node:crypto'
import http from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  LAYOUT_SPEC_VERSION,
  NATIVE_RENDERER_VERSION,
  RenderError,
} from '../index'
import { assertFontsAvailable, fontCapabilities } from '../fonts'
import { RequestAuthenticator } from './auth'
import {
  PreviewRequestError,
  PreviewService,
  previewCacheKey,
  type PreviewRenderInput,
  type PreviewRenderer,
  type PreviewRenderOutput,
  type PreviewServiceOptions,
} from './preview-service'

/**
 * APP/打印出图通道（POST /render）的调度参数。
 *
 * 与预览的差别：无 sessionId、无抖动合并、无「新请求取代旧请求」——
 * 每次调用都是独立任务，共用本服务的独立队列（不占用预览队列）。
 */
export interface RenderChannelOptions {
  timeoutMs?: number
  maxConcurrency?: number
  maxQueue?: number
  cacheTtlMs?: number
  cacheMaxEntries?: number
  renderer?: PreviewRenderer
}

export interface PreviewServerOptions extends PreviewServiceOptions {
  /** HMAC 共享密钥（≥32 字符），必填；没有密钥不允许启动 */
  secret: string
  /** kill switch：false → /preview 与 /render 均 503 */
  enabled?: boolean
  defaultHost?: string
  defaultPort?: number
  /** 启动时校验必需字体（默认 true；测试可关） */
  requireFonts?: boolean
  /** 请求体上限，默认 8MB */
  maxBodyBytes?: number
  authMaxSkewMs?: number
  log?: (level: 'info' | 'error', message: string) => void
  /** APP 出图通道（POST /render）；省略时用打印安全默认值 */
  renderChannel?: RenderChannelOptions
}

export interface PreviewServer {
  readonly service: PreviewService
  /** APP/打印出图通道的独立队列（POST /render） */
  readonly renderService: PreviewService
  listen(port?: number, host?: string): Promise<{ host: string; port: number }>
  address(): { host: string; port: number } | null
  close(): Promise<void>
}

class BodyTooLargeError extends Error {}
class BadRequestError extends Error {}

const DEFAULT_MAX_BODY_BYTES = 8 * 1024 * 1024
const MAX_SESSION_ID_LENGTH = 128
const MAX_REQUEST_ID_LENGTH = 128

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
    size += buf.length
    if (size > limit) throw new BodyTooLargeError(`请求体超过 ${limit} 字节`)
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  const body = Buffer.from(JSON.stringify(payload))
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  })
  res.end(body)
}

function sendError(
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
  extraHeaders: Record<string, string> = {},
): void {
  if (res.writableEnded) return
  sendJson(res, status, { error: { code, message } }, extraHeaders)
}

function etagMatches(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false
  return ifNoneMatch
    .split(',')
    .map((v) => v.trim().replace(/^W\//, '').replace(/^"|"$/g, ''))
    .some((v) => v === etag.replace(/^"|"$/g, ''))
}

interface CommonPayload {
  requestId?: string
  template: unknown
  data?: Record<string, unknown>
  dpi?: number
  format?: 'png' | 'jpeg'
  quality?: number
  pageIndex?: number
}

interface PreviewPayload extends CommonPayload {
  sessionId: string
}

function parseJsonObject(raw: string): Record<string, unknown> {
  let obj: unknown
  try {
    obj = JSON.parse(raw)
  } catch (e) {
    throw new BadRequestError(`请求体不是合法 JSON: ${(e as Error).message}`)
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new BadRequestError('请求体必须是 JSON 对象')
  }
  return obj as Record<string, unknown>
}

function parseCommonPayload(p: Record<string, unknown>): CommonPayload {
  if (p.requestId !== undefined) {
    if (typeof p.requestId !== 'string' || p.requestId.length > MAX_REQUEST_ID_LENGTH) {
      throw new BadRequestError(`requestId 非法（≤${MAX_REQUEST_ID_LENGTH} 字符）`)
    }
  }

  if (p.template === undefined || p.template === null) {
    throw new BadRequestError('template 必填（TemplateData 对象或 JSON 字符串）')
  }
  if (typeof p.template !== 'string' && (typeof p.template !== 'object' || Array.isArray(p.template))) {
    throw new BadRequestError('template 必须是对象或 JSON 字符串')
  }

  if (p.data !== undefined && (!p.data || typeof p.data !== 'object' || Array.isArray(p.data))) {
    throw new BadRequestError('data 必须是对象')
  }

  if (p.dpi !== undefined && (typeof p.dpi !== 'number' || !Number.isFinite(p.dpi))) {
    throw new BadRequestError('dpi 必须是数字')
  }

  if (p.format !== undefined && p.format !== 'png' && p.format !== 'jpeg') {
    throw new BadRequestError("format 只能是 'png' / 'jpeg'")
  }

  if (
    p.quality !== undefined &&
    (typeof p.quality !== 'number' || !Number.isFinite(p.quality) || p.quality < 0 || p.quality > 1)
  ) {
    throw new BadRequestError('quality 必须在 [0,1]')
  }

  if (p.pageIndex !== undefined) {
    if (typeof p.pageIndex !== 'number' || !Number.isInteger(p.pageIndex) || p.pageIndex < 0) {
      throw new BadRequestError('pageIndex 必须是非负整数（0-based）')
    }
  }

  return {
    requestId: p.requestId as string | undefined,
    template: p.template,
    data: p.data as Record<string, unknown> | undefined,
    dpi: p.dpi as number | undefined,
    format: p.format as 'png' | 'jpeg' | undefined,
    quality: p.quality as number | undefined,
    pageIndex: p.pageIndex as number | undefined,
  }
}

function parsePayload(raw: string): PreviewPayload {
  const p = parseJsonObject(raw)

  const sessionId = p.sessionId
  if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > MAX_SESSION_ID_LENGTH) {
    throw new BadRequestError(`sessionId 必填（1..${MAX_SESSION_ID_LENGTH} 字符）`)
  }

  return { sessionId, ...parseCommonPayload(p) }
}

/** APP 出图通道：不需要 sessionId；每次请求都是独立任务 */
function parseRenderPayload(raw: string): CommonPayload {
  return parseCommonPayload(parseJsonObject(raw))
}

function mapPreviewError(e: unknown): { status: number; code: string; message: string; retryAfter?: number } {
  if (e instanceof PreviewRequestError) {
    switch (e.code) {
      case 'SUPERSEDED':
      case 'CANCELLED':
        return { status: 409, code: e.code, message: e.message }
      case 'TIMEOUT':
        return { status: 504, code: e.code, message: e.message }
      case 'BUSY':
        return { status: 429, code: e.code, message: e.message, retryAfter: 1 }
      case 'RENDER_FAILED':
        if (e.renderCode === 'TEMPLATE_UNSUPPORTED' || e.renderCode === 'TEMPLATE_INVALID') {
          return { status: 422, code: e.renderCode, message: e.message }
        }
        if (e.renderCode === 'RENDER_TOO_LARGE') {
          return { status: 413, code: e.renderCode, message: e.message }
        }
        return { status: 500, code: e.renderCode ?? 'RENDER_FAILED', message: e.message }
    }
  }
  if (e instanceof RenderError) {
    return { status: 500, code: e.code, message: e.message }
  }
  return {
    status: 500,
    code: 'RENDER_FAILED',
    message: e instanceof Error ? e.message : String(e),
  }
}

function imageHeaders(
  output: PreviewRenderOutput,
  etag: string,
  channel: 'preview' | 'print',
): Record<string, string | number> {
  const headers: Record<string, string | number> = {
    'Content-Type': output.mime,
    'Content-Length': output.bytes.length,
    ETag: etag,
    'Cache-Control': 'private, no-cache',
    'X-Renderer-Version': output.rendererVersion,
    'X-Layout-Spec-Version': output.layoutSpecVersion,
    'X-Page-Index': output.pageIndex,
    'X-Page-No': output.pageNo,
    'X-Page-Count': output.pageCount,
    'X-Render-Ms': output.layoutMs + output.renderMs,
  }
  if (channel === 'preview') {
    headers['X-Preview-Cache'] = output.fromCache ? 'hit' : 'miss'
  } else {
    headers['X-Render-Channel'] = 'print'
    headers['X-Render-Cache'] = output.fromCache ? 'hit' : 'miss'
  }
  return headers
}

export function createPreviewServer(opts: PreviewServerOptions): PreviewServer {
  const enabled = opts.enabled !== false
  const maxBodyBytes = opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const log = opts.log ?? (() => {})
  const authenticator = new RequestAuthenticator({ secret: opts.secret, maxSkewMs: opts.authMaxSkewMs })
  const service = new PreviewService(opts)
  // APP/打印出图通道：与预览完全独立的队列；无 sessionId、无抖动、无取代。
  // 默认超时更长（APP 打印允许排队），并发略高但仍是 CPU 串行友好的小值。
  const renderService = new PreviewService({
    debounceMs: 0,
    timeoutMs: opts.renderChannel?.timeoutMs ?? 15_000,
    maxConcurrency: opts.renderChannel?.maxConcurrency ?? 2,
    maxQueue: opts.renderChannel?.maxQueue ?? 64,
    cacheTtlMs: opts.renderChannel?.cacheTtlMs ?? 300_000,
    cacheMaxEntries: opts.renderChannel?.cacheMaxEntries ?? 128,
    renderer: opts.renderChannel?.renderer ?? opts.renderer,
  })

  if (enabled && opts.requireFonts !== false) assertFontsAvailable()

  const defaultHost = opts.defaultHost ?? '127.0.0.1'
  const defaultPort = opts.defaultPort ?? 18_500
  let bound: { host: string; port: number } | null = null

  async function handlePreview(req: IncomingMessage, res: ServerResponse, rawBody: Buffer): Promise<void> {
    if (!enabled) {
      sendError(res, 503, 'DISABLED', '原生预览已停用（NATIVE_RENDERER_ENABLED=false）')
      return
    }

    let payload: PreviewPayload
    try {
      payload = parsePayload(rawBody.toString('utf8'))
    } catch (e) {
      if (e instanceof BadRequestError) {
        sendError(res, 400, 'BAD_REQUEST', e.message)
        return
      }
      throw e
    }

    const input: PreviewRenderInput = {
      template: payload.template,
      data: payload.data,
      dpi: payload.dpi,
      format: payload.format,
      quality: payload.quality,
      pageIndex: payload.pageIndex,
    }

    const key = previewCacheKey(input)
    const etag = `"${key}"`
    if (etagMatches(req.headers['if-none-match'], etag)) {
      res.writeHead(304, {
        ETag: etag,
        'X-Renderer-Version': NATIVE_RENDERER_VERSION,
        'X-Layout-Spec-Version': LAYOUT_SPEC_VERSION,
        'X-Preview-Cache': 'hit',
      })
      res.end()
      return
    }

    const submission = service.submit(payload.sessionId, input)

    const onClose = (): void => {
      if (!res.writableEnded) submission.cancel()
    }
    res.on('close', onClose)

    let output: PreviewRenderOutput
    try {
      output = await submission.result
    } catch (e) {
      const err = mapPreviewError(e)
      const headers: Record<string, string> = {}
      if (err.retryAfter !== undefined) headers['Retry-After'] = String(err.retryAfter)
      if (payload.requestId) headers['X-Request-Id'] = payload.requestId
      sendError(res, err.status, err.code, err.message, headers)
      if (err.status >= 500) log('error', `preview ${err.code}: ${err.message}`)
      return
    } finally {
      res.off('close', onClose)
    }

    const headers = imageHeaders(output, etag, 'preview')
    if (payload.requestId) headers['X-Request-Id'] = payload.requestId
    res.writeHead(200, headers)
    res.end(output.bytes)
  }

  /**
   * APP/打印出图：与预览同一渲染链路，但没有会话概念。
   * 每次请求生成一次性 sessionId（仅用于调度器内部记账），因此不会被其它请求取代。
   */
  async function handleRender(req: IncomingMessage, res: ServerResponse, rawBody: Buffer): Promise<void> {
    if (!enabled) {
      sendError(res, 503, 'DISABLED', '原生出图已停用（NATIVE_RENDERER_ENABLED=false）')
      return
    }

    let payload: CommonPayload
    try {
      payload = parseRenderPayload(rawBody.toString('utf8'))
    } catch (e) {
      if (e instanceof BadRequestError) {
        sendError(res, 400, 'BAD_REQUEST', e.message)
        return
      }
      throw e
    }

    const input: PreviewRenderInput = {
      template: payload.template,
      data: payload.data,
      dpi: payload.dpi,
      format: payload.format,
      quality: payload.quality,
      pageIndex: payload.pageIndex,
    }

    const key = previewCacheKey(input)
    const etag = `"${key}"`
    if (etagMatches(req.headers['if-none-match'], etag)) {
      res.writeHead(304, {
        ETag: etag,
        'X-Renderer-Version': NATIVE_RENDERER_VERSION,
        'X-Layout-Spec-Version': LAYOUT_SPEC_VERSION,
        'X-Render-Channel': 'print',
        'X-Render-Cache': 'hit',
      })
      res.end()
      return
    }

    const submission = renderService.submit(`print:${randomUUID()}`, input)

    const onClose = (): void => {
      if (!res.writableEnded) submission.cancel()
    }
    res.on('close', onClose)

    let output: PreviewRenderOutput
    try {
      output = await submission.result
    } catch (e) {
      const err = mapPreviewError(e)
      const headers: Record<string, string> = {}
      if (err.retryAfter !== undefined) headers['Retry-After'] = String(err.retryAfter)
      if (payload.requestId) headers['X-Request-Id'] = payload.requestId
      sendError(res, err.status, err.code, err.message, headers)
      if (err.status >= 500) log('error', `render ${err.code}: ${err.message}`)
      return
    } finally {
      res.off('close', onClose)
    }

    const headers = imageHeaders(output, etag, 'print')
    if (payload.requestId) headers['X-Request-Id'] = payload.requestId
    res.writeHead(200, headers)
    res.end(output.bytes)
  }

  function handleHealthz(res: ServerResponse): void {
    const caps = fontCapabilities()
    sendJson(res, 200, {
      ok: caps.missingRequired.length === 0 || !enabled,
      enabled,
      rendererVersion: NATIVE_RENDERER_VERSION,
      layoutSpecVersion: LAYOUT_SPEC_VERSION,
      fonts: {
        fontDir: caps.fontDir,
        missingRequired: caps.missingRequired,
      },
      preview: service.stats(),
      render: renderService.stats(),
    })
  }

  const server = http.createServer((req, res) => {
    const started = Date.now()
    const url = new URL(req.url ?? '/', 'http://localhost')
    const pathname = url.pathname

    res.on('finish', () => {
      log('info', `${req.method ?? '?'} ${pathname} ${res.statusCode} ${Date.now() - started}ms`)
    })

    void (async () => {
      let body: Buffer
      try {
        body = await readBody(req, maxBodyBytes)
      } catch (e) {
        if (e instanceof BodyTooLargeError) {
          sendError(res, 413, 'BODY_TOO_LARGE', e.message)
        } else {
          sendError(res, 400, 'BAD_REQUEST', '读取请求体失败')
        }
        return
      }

      const auth = authenticator.verify(req.headers, body)
      if (!auth.ok) {
        sendError(res, 401, auth.code, auth.message, { 'WWW-Authenticate': 'HMAC' })
        return
      }

      if (pathname === '/healthz' && req.method === 'GET') {
        handleHealthz(res)
        return
      }

      if (pathname === '/preview' && req.method === 'POST') {
        await handlePreview(req, res, body)
        return
      }

      if (pathname === '/render' && req.method === 'POST') {
        await handleRender(req, res, body)
        return
      }

      sendError(res, 404, 'NOT_FOUND', `未知端点: ${req.method ?? '?'} ${pathname}`)
    })().catch((e: unknown) => {
      log('error', `unhandled: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`)
      sendError(res, 500, 'INTERNAL', '服务内部错误')
    })
  })

  return {
    service,
    renderService,
    listen(port = defaultPort, host = defaultHost) {
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          server.off('error', reject)
          const addr = server.address()
          if (addr && typeof addr === 'object') {
            bound = { host: addr.address, port: addr.port }
          } else {
            bound = { host, port }
          }
          resolve(bound)
        })
      })
    },
    address() {
      return bound
    },
    close() {
      return new Promise((resolve) => {
        service.dispose()
        renderService.dispose()
        server.closeAllConnections?.()
        server.close(() => resolve())
        bound = null
      })
    },
  }
}
