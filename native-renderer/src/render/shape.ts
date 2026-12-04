/**
 * 形状绘制（rect / line）—— 与 html-renderer.renderShape 对齐。
 * 规格：docs/native-renderer-spec.md §3.4。
 *
 * 关键语义：
 * - strokeWidth / cornerRadius / strokeDashArray 单位是 **px**（不是 mm），必须换算
 * - `box-sizing: border-box`：边框画在盒子内侧（描边中心线内缩 sw/2）
 * - shape:'circle' → 椭圆（等价 CSS border-radius:50%）
 * - type:'line' → 宽≥高为水平线，否则垂直线，画在框中心
 * - fill:'transparent' 不填充（不是黑色）
 */
import type { CanvasRenderingContext2D } from 'canvas'
import type { PlacedControl } from '@op/core/layout-engine/types'

const PX_TO_MM = 25.4 / 96

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.lineTo(x + w - rr, y)
  ctx.arcTo(x + w, y, x + w, y + rr, rr)
  ctx.lineTo(x + w, y + h - rr)
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr)
  ctx.lineTo(x + rr, y + h)
  ctx.arcTo(x, y + h, x, y + h - rr, rr)
  ctx.lineTo(x, y + rr)
  ctx.arcTo(x, y, x + rr, y, rr)
  ctx.closePath()
}

export function drawShape(ctx: CanvasRenderingContext2D, node: PlacedControl): void {
  const c = node.control as unknown as {
    type?: string
    shape?: 'rect' | 'circle'
    fill?: string
    stroke?: string
    strokeWidth?: number
    strokeDashArray?: number[]
    cornerRadius?: number
    cornerRadiusTL?: number
    cornerRadiusTR?: number
    cornerRadiusBR?: number
    cornerRadiusBL?: number
  }
  const { left: x, top: y, width: w, height: h } = node
  const sw = Math.max(0, c.strokeWidth ?? 1) * PX_TO_MM
  const stroke = c.stroke && c.stroke !== 'transparent' ? c.stroke : null
  const fill = c.fill && c.fill !== 'transparent' ? c.fill : null
  const dash = c.strokeDashArray?.length ? c.strokeDashArray.map((d) => d * PX_TO_MM) : null

  if (c.type === 'line') {
    if (!stroke || sw <= 0) return
    ctx.save()
    ctx.strokeStyle = stroke
    ctx.lineWidth = sw
    if (dash) ctx.setLineDash(dash)
    ctx.beginPath()
    if (h <= w) {
      ctx.moveTo(x, y + h / 2)
      ctx.lineTo(x + w, y + h / 2)
    } else {
      ctx.moveTo(x + w / 2, y)
      ctx.lineTo(x + w / 2, y + h)
    }
    ctx.stroke()
    ctx.restore()
    return
  }

  const isCircle = c.shape === 'circle'
  const hasPerCorner =
    c.cornerRadiusTL != null ||
    c.cornerRadiusTR != null ||
    c.cornerRadiusBR != null ||
    c.cornerRadiusBL != null
  const cr = c.cornerRadius ?? 0
  const radius = hasPerCorner
    ? Math.max(
        c.cornerRadiusTL ?? cr,
        c.cornerRadiusTR ?? cr,
        c.cornerRadiusBR ?? cr,
        c.cornerRadiusBL ?? cr,
      ) * PX_TO_MM
    : cr * PX_TO_MM

  ctx.save()
  if (fill) {
    ctx.fillStyle = fill
    if (isCircle) {
      ctx.beginPath()
      ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2)
      ctx.fill()
    } else if (radius > 0) {
      roundRectPath(ctx, x, y, w, h, radius)
      ctx.fill()
    } else {
      ctx.fillRect(x, y, w, h)
    }
  }
  if (stroke && sw > 0) {
    ctx.strokeStyle = stroke
    ctx.lineWidth = sw
    if (dash) ctx.setLineDash(dash)
    if (isCircle) {
      // 外沿 = 外接框，边框向内：描边中心线半径 = (尺寸 − 边框宽) / 2
      const rx = Math.max(0, (w - sw) / 2)
      const ry = Math.max(0, (h - sw) / 2)
      ctx.beginPath()
      ctx.ellipse(x + w / 2, y + h / 2, rx, ry, 0, 0, Math.PI * 2)
      ctx.stroke()
    } else if (radius > 0) {
      roundRectPath(
        ctx,
        x + sw / 2,
        y + sw / 2,
        Math.max(0, w - sw),
        Math.max(0, h - sw),
        Math.max(0, radius - sw / 2),
      )
      ctx.stroke()
    } else {
      ctx.strokeRect(x + sw / 2, y + sw / 2, Math.max(0, w - sw), Math.max(0, h - sw))
    }
  }
  ctx.restore()
}
