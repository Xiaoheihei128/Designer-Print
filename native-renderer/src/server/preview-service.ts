/**
 * 原生预览调度器 —— 抖动合并 / 取代取消 / 限流 / 缓存。
 *
 * 语义（与 BFF 的约定）：
 * - **按会话串行**：同一 sessionId 同时最多一个渲染，新请求取代旧请求（旧请求 409 SUPERSEDED）。
 * - **抖动合并**：会话忙时的后续请求进入待执行位，等待 PREVIEW_DEBOUNCE_MS 内的最新一次，
 *   中间状态被丢弃；空闲会话的第一个请求立即执行（不加延迟）。
 * - **可取消**：客户端断开 → HTTP 层调用 submission.cancel()，渲染链路经 AbortSignal 退出。
 * - **超时**：从进入队列起算 PREVIEW_TIMEOUT_MS（含排队），超时中止渲染并 504。
 * - **缓存**：键 = 模板快照 + 数据 + 输出参数 + renderer/spec 版本，TTL + LRU，命中直接返回。
 * - **独立队列**：本调度器只服务预览；打印出图走 renderTemplate/打印服务进程，不共享队列。
 */
import crypto from 'node:crypto'
import { throwIfAborted, isAbortError } from '../abort'
import {
  LAYOUT_SPEC_VERSION,
  NATIVE_RENDERER_VERSION,
  RenderError,
  renderTemplate,
  type RenderErrorCode,
} from '../index'
import { TtlLruCache } from './cache'

export interface PreviewRenderInput {
  template: unknown
  data?: Record<string, unknown>
  dpi?: number
  format?: 'png' | 'jpeg'
  quality?: number
  /** 0-based */
  pageIndex?: number
  signal?: AbortSignal
}

export interface PreviewRenderOutput {
  bytes: Buffer
  mime: 'image/png' | 'image/jpeg'
  /** 实际渲染的页（0-based）与页码（1-based） */
  pageIndex: number
  pageNo: number
  /** 布局总页数 */
  pageCount: number
  widthPx: number
  heightPx: number
  layoutSpecVersion: string
  rendererVersion: string
  layoutMs: number
  renderMs: number
  /** 是否来自缓存（由调度器填写） */
  fromCache?: boolean
}

export type PreviewRenderer = (input: PreviewRenderInput) => Promise<PreviewRenderOutput>

export type PreviewRequestErrorCode =
  | 'SUPERSEDED'
  | 'CANCELLED'
  | 'TIMEOUT'
  | 'BUSY'
  | 'RENDER_FAILED'

export class PreviewRequestError extends Error {
  constructor(
    readonly code: PreviewRequestErrorCode,
    message: string,
    /** 透传渲染错误码（TEMPLATE_UNSUPPORTED 等） */
    readonly renderCode?: RenderErrorCode,
  ) {
    super(message)
    this.name = 'PreviewRequestError'
  }
}

export interface PreviewSubmission {
  result: Promise<PreviewRenderOutput>
  /** 取消本次请求（仅影响本次，不影响会话内更新的请求） */
  cancel: () => void
}

export interface PreviewServiceOptions {
  /** 注入渲染实现（测试/宿主复用时使用）；默认 renderTemplate */
  renderer?: PreviewRenderer
  /** 会话忙时的合并窗口，默认 350ms（建议 300–500） */
  debounceMs?: number
  /** 总超时（含排队），默认 5000ms（建议 3000–5000） */
  timeoutMs?: number
  cacheTtlMs?: number
  cacheMaxEntries?: number
  /** 全局并发；默认 1（渲染是同步 CPU 工作） */
  maxConcurrency?: number
  /** 全局排队上限（不含执行中），超过 → BUSY；默认 64 */
  maxQueue?: number
  now?: () => number
}

interface Pending {
  sessionId: string
  input: PreviewRenderInput
  key: string
  controller: AbortController
  deadline: number
  readyAt: number
  started: boolean
  settled: boolean
  cancelReason?: 'SUPERSEDED' | 'CANCELLED'
  resolve: (v: PreviewRenderOutput) => void
  reject: (e: unknown) => void
  timeoutTimer?: NodeJS.Timeout
  readyTimer?: NodeJS.Timeout
}

interface SessionState {
  current?: Pending
}

const DEFAULT_DEBOUNCE_MS = 350
const DEFAULT_TIMEOUT_MS = 5_000

/** 稳定序列化：对象键排序，保证同一模板/数据得到同一缓存键 */
export function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  const t = typeof value
  if (t === 'number' || t === 'boolean' || t === 'string') return JSON.stringify(value)
  if (t !== 'object') return JSON.stringify(String(value))
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).sort()
  return `{${keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',')}}`
}

function normalizeTemplate(template: unknown): unknown {
  if (typeof template !== 'string') return template
  try {
    return JSON.parse(template) as unknown
  } catch {
    return template
  }
}

/** 缓存键 / ETag：模板快照 + 数据 + 输出参数 + 版本 */
export function previewCacheKey(input: PreviewRenderInput): string {
  return crypto
    .createHash('sha256')
    .update(
      stableStringify({
        v: NATIVE_RENDERER_VERSION,
        spec: LAYOUT_SPEC_VERSION,
        template: normalizeTemplate(input.template),
        data: input.data ?? {},
        dpi: input.dpi ?? 192,
        format: input.format ?? 'png',
        quality: input.quality ?? 0.92,
        pageIndex: input.pageIndex ?? null,
      }),
    )
    .digest('hex')
}

/** 默认渲染实现：与打印链路同一个 renderTemplate（无浏览器） */
async function nativeRenderer(input: PreviewRenderInput): Promise<PreviewRenderOutput> {
  const result = await renderTemplate({
    template: input.template as never,
    data: input.data,
    dpi: input.dpi,
    format: input.format,
    quality: input.quality,
    pageIndex: input.pageIndex,
    signal: input.signal,
  })
  const page = result.pages[0]
  if (!page) {
    throw new RenderError('RENDER_FAILED', `页不存在（pageIndex=${input.pageIndex ?? 0}，共 ${result.pageCount} 页）`)
  }
  return {
    bytes: page.bytes,
    mime: page.mime,
    pageIndex: page.index,
    pageNo: page.pageNo,
    pageCount: result.pageCount,
    widthPx: page.widthPx,
    heightPx: page.heightPx,
    layoutSpecVersion: result.layoutSpecVersion,
    rendererVersion: result.rendererVersion,
    layoutMs: result.timings.layoutMs,
    renderMs: result.timings.renderMs,
  }
}

function toPreviewError(e: unknown): PreviewRequestError {
  if (e instanceof RenderError) {
    return new PreviewRequestError('RENDER_FAILED', e.message, e.code)
  }
  return new PreviewRequestError('RENDER_FAILED', e instanceof Error ? e.message : String(e))
}

export class PreviewService {
  private readonly renderer: PreviewRenderer
  private readonly debounceMs: number
  private readonly timeoutMs: number
  private readonly maxConcurrency: number
  private readonly maxQueue: number
  private readonly now: () => number
  private readonly cache: TtlLruCache<PreviewRenderOutput>
  private readonly sessions = new Map<string, SessionState>()
  private readonly queue: Pending[] = []
  private running = 0
  private disposed = false

  constructor(opts: PreviewServiceOptions = {}) {
    this.renderer = opts.renderer ?? nativeRenderer
    this.debounceMs = Math.max(0, Math.min(opts.debounceMs ?? DEFAULT_DEBOUNCE_MS, 5_000))
    this.timeoutMs = Math.max(1, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    this.maxConcurrency = Math.max(1, opts.maxConcurrency ?? 1)
    this.maxQueue = Math.max(0, opts.maxQueue ?? 64)
    this.now = opts.now ?? Date.now
    this.cache = new TtlLruCache<PreviewRenderOutput>(
      opts.cacheMaxEntries ?? 64,
      opts.cacheTtlMs ?? 60_000,
      this.now,
    )
  }

  stats(): { running: number; queued: number; sessions: number; cacheEntries: number } {
    return {
      running: this.running,
      queued: this.queue.length,
      sessions: this.sessions.size,
      cacheEntries: this.cache.size,
    }
  }

  /** 提交一次预览；同一 sessionId 的新提交会取代尚未完成的旧提交 */
  submit(sessionId: string, input: PreviewRenderInput): PreviewSubmission {
    if (this.disposed) {
      return {
        result: Promise.reject(new PreviewRequestError('CANCELLED', '预览服务已关闭')),
        cancel: () => {},
      }
    }

    this.submitSessionGuard(sessionId)
    this.supersede(sessionId, 'SUPERSEDED')

    const key = previewCacheKey(input)
    const cached = this.cache.get(key)
    if (cached) {
      return {
        result: Promise.resolve({ ...cached, fromCache: true }),
        cancel: () => {},
      }
    }

    if (this.queue.length >= this.maxQueue) {
      return {
        result: Promise.reject(
          new PreviewRequestError('BUSY', `预览队列已满（${this.maxQueue}），请稍后重试`),
        ),
        cancel: () => {},
      }
    }

    let resolve!: (v: PreviewRenderOutput) => void
    let reject!: (e: unknown) => void
    const result = new Promise<PreviewRenderOutput>((res, rej) => {
      resolve = res
      reject = rej
    })

    const now = this.now()
    const controller = new AbortController()
    const sessionBusy = this.sessionBusy(sessionId)
    const pending: Pending = {
      sessionId,
      input,
      key,
      controller,
      deadline: now + this.timeoutMs,
      readyAt: sessionBusy && this.debounceMs > 0 ? now + this.debounceMs : now,
      started: false,
      settled: false,
      resolve,
      reject,
    }

    pending.timeoutTimer = setTimeout(() => this.onTimeout(pending), this.timeoutMs)
    pending.timeoutTimer.unref?.()
    this.queue.push(pending)
    if (pending.readyAt > now) {
      pending.readyTimer = setTimeout(() => this.drain(), pending.readyAt - this.now())
      pending.readyTimer.unref?.()
    }
    this.drain()

    return {
      result,
      cancel: () => this.cancelPending(pending),
    }
  }

  /** 客户端断开时只取消“这一次”请求；被更新请求取代过的旧请求会自动 no-op */
  private cancelPending(pending: Pending): void {
    if (pending.settled) return
    pending.cancelReason = 'CANCELLED'
    this.removeFromQueue(pending)
    pending.controller.abort()
    this.settleError(
      pending,
      new PreviewRequestError('CANCELLED', '请求已取消'),
    )
  }

  /** 会话内全部取消（服务关闭用） */
  cancelSession(sessionId: string): void {
    this.supersede(sessionId, 'CANCELLED')
  }

  dispose(): void {
    this.disposed = true
    for (const sessionId of [...this.sessions.keys()]) this.cancelSession(sessionId)
    for (const pending of [...this.queue]) this.cancelPending(pending)
    this.queue.length = 0
    this.cache.clear()
  }

  private submitSessionGuard(sessionId: string): void {
    if (this.sessions.size < 512) return
    for (const [id, state] of this.sessions) {
      if (state.current) continue
      if (this.queue.some((p) => p.sessionId === id)) continue
      this.sessions.delete(id)
    }
  }

  private sessionBusy(sessionId: string): boolean {
    if (this.sessions.get(sessionId)?.current) return true
    return this.queue.some((p) => p.sessionId === sessionId && !p.settled)
  }

  private supersede(sessionId: string, reason: 'SUPERSEDED' | 'CANCELLED'): void {
    const state = this.sessions.get(sessionId)

    if (state?.current && !state.current.settled) {
      const pending = state.current
      pending.cancelReason = reason
      pending.controller.abort()
      this.settleError(
        pending,
        new PreviewRequestError(
          reason,
          reason === 'CANCELLED' ? '请求已取消' : '请求已被更新的预览取代',
        ),
      )
    }

    for (const pending of [...this.queue]) {
      if (pending.sessionId !== sessionId || pending.settled) continue
      pending.cancelReason = reason
      this.removeFromQueue(pending)
      pending.controller.abort()
      this.settleError(
        pending,
        new PreviewRequestError(
          reason,
          reason === 'CANCELLED' ? '请求已取消' : '请求已被更新的预览取代',
        ),
      )
    }
  }

  private drain(): void {
    if (this.disposed) return
    while (this.running < this.maxConcurrency) {
      const now = this.now()
      const idx = this.queue.findIndex(
        (p) =>
          !p.settled &&
          p.readyAt <= now &&
          this.sessions.get(p.sessionId)?.current === undefined,
      )
      if (idx < 0) break
      const [pending] = this.queue.splice(idx, 1)
      if (!pending) break
      if (pending.readyTimer) {
        clearTimeout(pending.readyTimer)
        pending.readyTimer = undefined
      }
      void this.run(pending)
    }
  }

  private async run(pending: Pending): Promise<void> {
    if (pending.settled) return
    if (this.now() >= pending.deadline) {
      this.onTimeout(pending)
      return
    }

    const state = this.sessions.get(pending.sessionId) ?? {}
    this.sessions.set(pending.sessionId, state)
    state.current = pending
    pending.started = true
    this.running++

    try {
      throwIfAborted(pending.controller.signal)
      const output = await this.renderer({ ...pending.input, signal: pending.controller.signal })
      if (!pending.settled) {
        const cacheable: PreviewRenderOutput = { ...output }
        delete cacheable.fromCache
        this.cache.set(pending.key, cacheable)
        this.settleOk(pending, { ...cacheable, fromCache: false })
      }
    } catch (e) {
      if (!pending.settled) {
        if (isAbortError(e) || pending.controller.signal.aborted) {
          const reason = pending.cancelReason ?? 'CANCELLED'
          this.settleError(
            pending,
            new PreviewRequestError(
              reason,
              reason === 'CANCELLED' ? '请求已取消' : '请求已被更新的预览取代',
            ),
          )
        } else {
          this.settleError(pending, toPreviewError(e))
        }
      }
    } finally {
      if (pending.timeoutTimer) {
        clearTimeout(pending.timeoutTimer)
        pending.timeoutTimer = undefined
      }
      this.running--
      if (state.current === pending) state.current = undefined
      this.drain()
    }
  }

  private onTimeout(pending: Pending): void {
    if (pending.settled) return
    this.removeFromQueue(pending)
    pending.controller.abort()
    this.settleError(
      pending,
      new PreviewRequestError('TIMEOUT', `预览超时（${this.timeoutMs}ms）`),
    )
  }

  private settleOk(pending: Pending, value: PreviewRenderOutput): void {
    if (pending.settled) return
    pending.settled = true
    if (pending.timeoutTimer) clearTimeout(pending.timeoutTimer)
    pending.resolve(value)
  }

  private settleError(pending: Pending, error: PreviewRequestError): void {
    if (pending.settled) return
    pending.settled = true
    if (pending.timeoutTimer) clearTimeout(pending.timeoutTimer)
    pending.reject(error)
  }

  private removeFromQueue(pending: Pending): void {
    const idx = this.queue.indexOf(pending)
    if (idx >= 0) this.queue.splice(idx, 1)
    if (pending.readyTimer) {
      clearTimeout(pending.readyTimer)
      pending.readyTimer = undefined
    }
  }
}
