/**
 * 页面合成 —— LayoutResult → 每页一张 canvas。
 *
 * 坐标：LayoutResult 全部 mm，节点坐标相对**物理页左上角**
 * （与 html-renderer 一致：页眉在 0，页脚在 pageHeight − footerHeight）。
 * 一次 ctx.scale(pxPerMm, pxPerMm) 之后所有绘制都用 mm。
 *
 * 规格：docs/native-renderer-spec.md §1.1、§5。
 */
import { createCanvas, type Canvas, type CanvasRenderingContext2D } from 'canvas'
import type {
  GridLine,
  LayoutPage,
  LayoutResult,
  PageMetrics,
  PlacedNode,
} from '@op/core/layout-engine/types'
import type { PageSetup, WatermarkConfig } from '@op/types/template'
import { throwIfAborted } from '../abort'
import { resolveFontFamily } from '../fonts'
import { renderControl } from './controls'
import { renderTable } from './table'

export type ImageFormat = 'png' | 'jpeg'

export interface RenderOptions {
  /** 输出分辨率（默认 192，APP 出图默认值） */
  dpi?: number
  /** 只渲染指定页（0-based）；缺省全部 */
  pageIndex?: number
  /** 取消信号：逐页/逐节点检查 */
  signal?: AbortSignal
}

export interface RenderedPage {
  index: number
  pageNo: number
  canvas: Canvas
  widthPx: number
  heightPx: number
  layoutSpecVersion?: string
}

const FONT_STACK_TEXT = '"Source Han Sans CN", "PingFang SC", sans-serif'

function drawGridLines(ctx: CanvasRenderingContext2D, lines: GridLine[]): void {
  ctx.save()
  ctx.lineWidth = 25.4 / 96
  for (const l of lines) {
    ctx.strokeStyle = l.solid ? 'rgba(37,99,235,0.55)' : 'rgba(37,99,235,0.5)'
    ctx.setLineDash(l.solid ? [] : [1.5, 1.5])
    ctx.strokeRect(l.left, l.top, l.width, l.height)
  }
  ctx.restore()
}

function drawWatermark(
  ctx: CanvasRenderingContext2D,
  wm: WatermarkConfig,
  w: number,
  h: number,
): void {
  if (!wm.enabled || !wm.text) return
  const fsMm = Math.max(1, wm.fontSize)
  ctx.save()
  ctx.globalAlpha = 0.9
  ctx.fillStyle = wm.color || '#cccccc'
  ctx.font = `bold ${fsMm}px ${resolveFontFamily(FONT_STACK_TEXT)}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  if (!wm.tile) {
    ctx.translate(w / 2, h / 2)
    ctx.rotate((wm.rotation * Math.PI) / 180)
    ctx.fillText(wm.text, 0, 0)
  } else {
    const spacing = Math.max(fsMm * 2.6, 14)
    for (let y = spacing / 2; y < h; y += spacing) {
      for (let x = spacing / 2; x < w; x += spacing) {
        ctx.save()
        ctx.translate(x, y)
        ctx.rotate((wm.rotation * Math.PI) / 180)
        ctx.fillText(wm.text, 0, 0)
        ctx.restore()
      }
    }
  }
  ctx.restore()
}

async function renderSection(
  ctx: CanvasRenderingContext2D,
  nodes: PlacedNode[],
  yOffset: number,
  signal?: AbortSignal,
): Promise<void> {
  for (const node of nodes) {
    throwIfAborted(signal)
    const shifted = yOffset === 0 ? node : { ...node, top: node.top + yOffset }
    if (shifted.kind === 'table') await renderTable(ctx, shifted)
    else await renderControl(ctx, shifted)
  }
}

async function renderOnePage(
  page: LayoutPage,
  metrics: PageMetrics,
  setup: PageSetup,
  dpi: number,
  layoutSpecVersion?: string,
  signal?: AbortSignal,
): Promise<RenderedPage> {
  throwIfAborted(signal)
  const pxPerMm = dpi / 25.4
  const widthPx = Math.round(metrics.pageWidth * pxPerMm)
  const heightPx = Math.round(metrics.pageHeight * pxPerMm)
  const canvas = createCanvas(widthPx, heightPx)
  const ctx = canvas.getContext('2d')

  ctx.scale(pxPerMm, pxPerMm)
  ctx.fillStyle = setup.backgroundColor ?? '#ffffff'
  ctx.fillRect(0, 0, metrics.pageWidth, metrics.pageHeight)

  if (setup.watermark?.enabled) {
    drawWatermark(ctx, setup.watermark, metrics.pageWidth, metrics.pageHeight)
  }

  // 页眉：页面顶部；页脚：pageHeight − footerHeight
  await renderSection(ctx, page.header, 0, signal)
  await renderSection(ctx, page.body, 0, signal)
  if (page.gridLines?.length) drawGridLines(ctx, page.gridLines)
  const footerOffset = metrics.pageHeight - metrics.footerHeight
  await renderSection(ctx, page.footer, footerOffset, signal)

  return {
    index: page.index,
    pageNo: page.pageNo,
    canvas,
    widthPx,
    heightPx,
    layoutSpecVersion,
  }
}

/** LayoutResult → 每页一张 canvas */
export async function renderLayout(
  result: LayoutResult,
  opts: RenderOptions = {},
): Promise<RenderedPage[]> {
  const dpi = opts.dpi ?? 192
  const pages =
    opts.pageIndex === undefined
      ? result.pages
      : result.pages.filter((p) => p.index === opts.pageIndex)
  const out: RenderedPage[] = []
  for (const p of pages) {
    throwIfAborted(opts.signal)
    out.push(
      await renderOnePage(p, result.metrics, result.page, dpi, result.layoutSpecVersion, opts.signal),
    )
  }
  return out
}

/** canvas → 字节流（不落盘） */
export function encodePage(
  page: RenderedPage,
  format: ImageFormat = 'png',
  quality = 0.92,
): Buffer {
  return format === 'jpeg'
    ? page.canvas.toBuffer('image/jpeg', { quality })
    : page.canvas.toBuffer('image/png')
}
