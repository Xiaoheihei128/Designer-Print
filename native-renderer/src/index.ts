/**
 * openprint-native-renderer 公共 API。
 *
 *   template + data → layout()（与浏览器预览同一引擎，TextMeasurer 换成 CanvasMeasurer）
 *                   → LayoutResult（mm）
 *                   → node-canvas → PNG / JPEG 字节流
 *
 * 契约：docs/native-renderer-spec.md（冻结 v1）。
 * 硬约束：不拉起任何浏览器 / WebView；失败即失败（无浏览器 worker 回退）。
 */
import type { AnyControl } from '@op/types/control'
import type { TemplateData } from '@op/types/template'
import type { LayoutResult, PlacedNode } from '@op/core/layout-engine/types'
import { LAYOUT_SPEC_VERSION } from '@op/core/layout-engine/types'
import { throwIfAborted } from './abort'
import { validateTemplate, type ValidationReport } from './capability/validate'
import { assertFontsAvailable } from './fonts'
import { layoutTemplate, type LayoutOptions } from './layout'
import { encodePage, renderLayout, type ImageFormat } from './render/page'

/** 与 package.json version 同步（构建产物是自包含 ESM，不读 package.json） */
export const NATIVE_RENDERER_VERSION = '0.1.0'

export { LAYOUT_SPEC_VERSION }
export { validateTemplate }
export type { ValidationReport, ValidationIssue } from './capability/validate'
export { fontCapabilities, fontRegistrations, classifyFontFamily, resolveFontFamily, FONT_DIR } from './fonts'
export type { FontCapabilities, FontRegistration, FontClass, NativeFontFamily } from './fonts'
export { getDefaultMeasurer, CanvasMeasurer, disposeDefaultMeasurer, rawMeasure } from './measurer'
export { layoutTemplate, type LayoutOptions } from './layout'
export { renderLayout, encodePage } from './render/page'
export type { RenderedPage, RenderOptions } from './render/page'
export { clearImageCache } from './render/images'
export { layoutText, graphemes } from './text-layout'
export type { TextLayout, TextLine, TextLayoutOptions } from './text-layout'
export type { ImageFormat } from './render/page'
export { AbortError, throwIfAborted } from './abort'

export type RenderErrorCode =
  | 'TEMPLATE_UNSUPPORTED'
  | 'TEMPLATE_INVALID'
  | 'RENDER_FAILED'
  | 'PAGE_OVERFLOW'
  | 'RENDER_TOO_LARGE'

export class RenderError extends Error {
  constructor(
    readonly code: RenderErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'RenderError'
  }
}

export interface RenderRequest {
  template: TemplateData<AnyControl> | string
  data?: Record<string, unknown>
  /** 96 / 144 / 192 / 288 / 384；默认 192 */
  dpi?: number
  /** png（默认）| jpeg；页面含条码/二维码时强制 PNG（规格 §5） */
  format?: ImageFormat
  /** JPEG 质量，默认 0.92 */
  quality?: number
  /** 只渲染指定页（0-based）；缺省全部 */
  pageIndex?: number
  maxPages?: number
  /** 发布期结构校验，默认 true（能力矩阵外直接拒绝） */
  validate?: boolean
  /** 是否把 LayoutResult 一并返回（预览服务做缓存/调试时有用），默认 false */
  includeLayout?: boolean
  /** 取消信号：在布局/分页/逐页绘制边界检查，预览服务用于取代与超时 */
  signal?: AbortSignal
}

export interface RenderedImage {
  index: number
  pageNo: number
  mime: 'image/png' | 'image/jpeg'
  bytes: Buffer
  widthPx: number
  heightPx: number
}

export interface RenderResult {
  pages: RenderedImage[]
  warnings: LayoutResult['warnings']
  layoutSpecVersion: string
  rendererVersion: string
  /** 实际输出格式（可能与请求不同：含条码时强制 png） */
  format: ImageFormat
  /** 布局总页数（按 pageIndex 过滤后仍返回全量页数） */
  pageCount: number
  timings: { layoutMs: number; renderMs: number }
  layout?: LayoutResult
}

const SUPPORTED_DPI = [96, 144, 192, 288, 384]
const MAX_SIDE_PX = 32_767
const MAX_AREA_PX = 250_000_000
const MAX_BYTES = 20 * 1024 * 1024
const MAX_PAGES = 50

/** 页面上是否有条码/二维码（content.kind==='svg'，含单元格段级） */
function layoutHasCodes(result: LayoutResult): boolean {
  const has = (n: PlacedNode): boolean => {
    if (n.kind === 'table') {
      const rows = [...n.headerRows, ...n.rows, ...n.footerRows]
      return rows.some((r) => r.cells.some((c) => (c.parts ?? []).some((p) => p.kind === 'svg')))
    }
    return n.content.kind === 'svg'
  }
  return result.pages.some(
    (p) => p.header.some(has) || p.body.some(has) || p.footer.some(has),
  )
}

function assertOutputBudget(result: LayoutResult, dpi: number, pageCount: number): void {
  if (pageCount > MAX_PAGES) {
    throw new RenderError('RENDER_TOO_LARGE', `页数 ${pageCount} 超过上限 ${MAX_PAGES}`)
  }
  const pxPerMm = dpi / 25.4
  const w = Math.round(result.metrics.pageWidth * pxPerMm)
  const h = Math.round(result.metrics.pageHeight * pxPerMm)
  if (w > MAX_SIDE_PX || h > MAX_SIDE_PX) {
    throw new RenderError(
      'RENDER_TOO_LARGE',
      `页面 ${w}×${h}px 超过单边上限 ${MAX_SIDE_PX}（dpi=${dpi}）`,
    )
  }
  if (w * h > MAX_AREA_PX) {
    throw new RenderError(
      'RENDER_TOO_LARGE',
      `页面 ${w}×${h}px 超过面积上限 250MPx（dpi=${dpi}）`,
    )
  }
}

/**
 * 模板 + 数据 → 位图字节流。单页 A4 / 192dpi 的典型耗时：layout <30ms、render <80ms。
 */
export async function renderTemplate(req: RenderRequest): Promise<RenderResult> {
  throwIfAborted(req.signal)
  assertFontsAvailable()

  let template: TemplateData<AnyControl>
  try {
    template = (typeof req.template === 'string' ? JSON.parse(req.template) : req.template) as TemplateData<AnyControl>
  } catch (e) {
    throw new RenderError('TEMPLATE_INVALID', `模板 JSON 解析失败: ${(e as Error).message}`)
  }

  if (req.validate !== false) {
    const report = validateTemplate(template)
    if (!report.ok) {
      const first = report.issues[0]!
      const code: RenderErrorCode =
        first.code === 'TEMPLATE_INVALID' ? 'TEMPLATE_INVALID' : 'TEMPLATE_UNSUPPORTED'
      throw new RenderError(
        code,
        `${report.issues.length} 项不支持：${first.path ? `${first.path}: ` : ''}${first.message}`,
      )
    }
  }

  const dpi = req.dpi ?? 192
  if (!SUPPORTED_DPI.includes(dpi)) {
    throw new RenderError(
      'RENDER_FAILED',
      `不支持的 dpi=${dpi}（可选 ${SUPPORTED_DPI.join(' / ')}）`,
    )
  }

  throwIfAborted(req.signal)
  const t0 = Date.now()
  const layout = await layoutTemplate(template, req.data ?? {}, { maxPages: req.maxPages })
  const layoutMs = Date.now() - t0
  throwIfAborted(req.signal)

  assertOutputBudget(layout, dpi, layout.pages.length)

  const requested: ImageFormat = req.format ?? 'png'
  const format: ImageFormat =
    requested === 'jpeg' && layoutHasCodes(layout) ? 'png' : requested

  const t1 = Date.now()
  const rendered = await renderLayout(layout, {
    dpi,
    pageIndex: req.pageIndex,
    signal: req.signal,
  })
  const pages: RenderedImage[] = []
  for (const p of rendered) {
    throwIfAborted(req.signal)
    const bytes = encodePage(p, format, req.quality ?? 0.92)
    if (bytes.length > MAX_BYTES) {
      throw new RenderError(
        'RENDER_TOO_LARGE',
        `第 ${p.pageNo} 页 ${(bytes.length / 1024 / 1024).toFixed(1)}MB 超过字节上限 20MB`,
      )
    }
    pages.push({
      index: p.index,
      pageNo: p.pageNo,
      mime: format === 'jpeg' ? 'image/jpeg' : 'image/png',
      bytes,
      widthPx: p.widthPx,
      heightPx: p.heightPx,
    })
  }
  const renderMs = Date.now() - t1

  return {
    pages,
    warnings: layout.warnings,
    layoutSpecVersion: layout.layoutSpecVersion ?? LAYOUT_SPEC_VERSION,
    rendererVersion: NATIVE_RENDERER_VERSION,
    format,
    pageCount: layout.pages.length,
    timings: { layoutMs, renderMs },
    ...(req.includeLayout ? { layout } : {}),
  }
}
