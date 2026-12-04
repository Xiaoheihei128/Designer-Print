/**
 * 文本绘制 —— 行由 measurer.layout() 给出（与测量同一实现），本文件只负责画。
 * 规格：docs/native-renderer-spec.md §3.1（同一实现算行 + 画行）。
 */
import type { CanvasRenderingContext2D } from 'canvas'
import { MM_PER_PT } from '@op/core/units'
import { resolveFontFamily } from '../fonts'
import { graphemes } from '../text-layout'

export interface DrawTextOptions {
  fontPt: number
  lineHeight: number
  bold: boolean
  italic?: boolean
  family?: string
  color: string
  align: 'left' | 'center' | 'right'
  underline?: boolean
  /** pt */
  letterSpacing?: number
  /** 裁剪框（mm）：单元格 / 控件盒 */
  clip?: { x: number; y: number; w: number; h: number }
}

/**
 * 统一的字体串构造：字号用 mm（整张画布已 scale 到 mm 坐标系）。
 * 绘制端的字体解析必须和测量端（measurer.ts）完全一致。
 */
export function setFont(ctx: CanvasRenderingContext2D, o: DrawTextOptions): void {
  const style = o.italic ? 'italic ' : ''
  const weight = o.bold ? 'bold ' : ''
  const sizeMm = o.fontPt * MM_PER_PT
  ctx.font = `${style}${weight}${sizeMm}px ${resolveFontFamily(o.family)}`
}

/** 行盒基线：leading 均分到上下（等同 CSS 半行距） */
function lineMetrics(ctx: CanvasRenderingContext2D): { ascent: number; descent: number } {
  const m = ctx.measureText('中Ag')
  const ascent = m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent ?? 0
  const descent = m.fontBoundingBoxDescent ?? m.actualBoundingBoxDescent ?? 0
  if (ascent > 0 || descent > 0) return { ascent, descent }
  const sizeMm = Number.parseFloat(String(ctx.font).match(/([\d.]+)px/)?.[1] ?? '0') || 0
  return { ascent: sizeMm * 0.8, descent: sizeMm * 0.2 }
}

/** 画一行（含字间距逐字素推进）；x 为行左端，baselineY 为基线 */
function drawOneLine(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  baselineY: number,
  o: DrawTextOptions,
  lineWidthMm: number,
  boxWidthMm: number,
): void {
  let startX = x
  if (o.align === 'center') startX = x + (boxWidthMm - lineWidthMm) / 2
  else if (o.align === 'right') startX = x + boxWidthMm - lineWidthMm

  if (!o.letterSpacing) {
    ctx.fillText(text, startX, baselineY)
  } else {
    const spacing = o.letterSpacing * MM_PER_PT
    let cx = startX
    for (const g of graphemes(text)) {
      ctx.fillText(g, cx, baselineY)
      cx += ctx.measureText(g).width + spacing
    }
  }
  if (o.underline) {
    const th = Math.max(0.1, o.fontPt * MM_PER_PT * 0.06)
    ctx.fillRect(startX, baselineY + o.fontPt * MM_PER_PT * 0.12, lineWidthMm, th)
  }
}

/**
 * 画一段已排版文本。
 * @param lines 由 measurer.layout() 返回的行（widthPx 为 96dpi CSS px）
 * @param x/y 文本盒左上角（mm）
 * @param boxW/boxH 盒尺寸（mm）—— 用于对齐与裁剪
 * @param valign 仅在 boxH > 内容高时有意义（单元格）
 */
export function drawLines(
  ctx: CanvasRenderingContext2D,
  lines: Array<{ text: string; widthPx: number }>,
  x: number,
  y: number,
  boxW: number,
  boxH: number,
  o: DrawTextOptions,
  valign: 'top' | 'middle' | 'bottom' = 'top',
): void {
  setFont(ctx, o)
  const { ascent, descent } = lineMetrics(ctx)
  const fsMm = o.fontPt * MM_PER_PT
  const lineMm = fsMm * o.lineHeight
  const contentH = lines.length * lineMm
  const free = boxH - contentH
  const top = y + (valign === 'middle' ? free / 2 : valign === 'bottom' ? free : 0)

  ctx.save()
  if (o.clip) {
    ctx.beginPath()
    ctx.rect(o.clip.x, o.clip.y, o.clip.w, o.clip.h)
    ctx.clip()
  }
  ctx.fillStyle = o.color
  ctx.textBaseline = 'alphabetic'
  for (let i = 0; i < lines.length; i++) {
    const lineTop = top + i * lineMm
    const halfLeading = Math.max(0, (lineMm - (ascent + descent)) / 2)
    const baseline = lineTop + halfLeading + ascent
    drawOneLine(ctx, lines[i]!.text, x, baseline, o, lines[i]!.widthPx * (25.4 / 96), boxW)
  }
  ctx.restore()
}
