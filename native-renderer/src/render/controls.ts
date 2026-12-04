/**
 * 非表格控件的绘制入口（文本 / 图片 / 条码二维码 / 形状 / 占位符）。
 */
import type { CanvasRenderingContext2D } from 'canvas'
import type { PlacedControl, PlacedNode } from '@op/core/layout-engine/types'
import type { ImageControl, TextControl } from '@op/types/control'
import {
  TEXT_DEFAULT_COLOR,
  TEXT_DEFAULT_FONT_SIZE,
  TEXT_DEFAULT_LINE_HEIGHT,
} from '@op/core/renderer-html/css-generator'
import { getDefaultMeasurer } from '../measurer'
import { drawImageInBox } from './images'
import { drawShape } from './shape'
import { drawLines } from './text-draw'

/** 文本控件默认字体链（与 html-renderer 一致；最终由 resolveFontFamily 兜底） */
const FONT_STACK_TEXT = '"Source Han Sans CN", "PingFang SC", sans-serif'

function color(v: string | undefined, fallback: string): string {
  return v && v.trim() ? v : fallback
}

function textControlLines(control: TextControl, content: string, widthMm: number) {
  const s = control.style ?? {}
  return getDefaultMeasurer().layout(content, {
    fontSize: s.fontSize ?? TEXT_DEFAULT_FONT_SIZE,
    fontFamily: s.fontFamily ?? FONT_STACK_TEXT,
    fontWeight: s.fontWeight === 'bold' ? 'bold' : 'normal',
    lineHeight: s.lineHeight ?? TEXT_DEFAULT_LINE_HEIGHT,
    letterSpacing: s.letterSpacing,
    widthMm: Math.max(0.1, widthMm),
  })
}

export function drawPlaceholder(
  ctx: CanvasRenderingContext2D,
  node: Pick<PlacedNode, 'left' | 'top' | 'width' | 'height'>,
  label: string,
): void {
  ctx.save()
  ctx.strokeStyle = '#c0c4cc'
  ctx.lineWidth = 0.2
  ctx.setLineDash([1, 1])
  ctx.strokeRect(node.left, node.top, node.width, node.height)
  ctx.restore()
  drawLines(
    ctx,
    [{ text: label, widthPx: getDefaultMeasurer().measureLine(label, 9, 'normal') }],
    node.left + 1,
    node.top + 1,
    node.width - 2,
    node.height - 2,
    {
      fontPt: 9,
      lineHeight: 1.35,
      bold: false,
      color: '#909399',
      align: 'center',
      clip: { x: node.left, y: node.top, w: node.width, h: node.height },
    },
    'middle',
  )
}

export async function renderControl(
  ctx: CanvasRenderingContext2D,
  node: PlacedControl,
): Promise<void> {
  const c = node.control
  const angle = node.angle ?? 0

  ctx.save()
  if (angle) {
    ctx.translate(node.left, node.top)
    ctx.rotate((angle * Math.PI) / 180)
    ctx.translate(-node.left, -node.top)
  }

  const { content } = node
  if (content.kind === 'text') {
    const tc = c as TextControl
    const s = tc.style ?? {}
    const layout = textControlLines(tc, content.text, node.width)
    drawLines(ctx, layout.lines, node.left, node.top, node.width, node.height, {
      fontPt: s.fontSize ?? TEXT_DEFAULT_FONT_SIZE,
      lineHeight: s.lineHeight ?? TEXT_DEFAULT_LINE_HEIGHT,
      bold: s.fontWeight === 'bold',
      italic: s.fontStyle === 'italic',
      family: s.fontFamily,
      color: color(s.fill, TEXT_DEFAULT_COLOR),
      align: s.textAlign ?? 'left',
      underline: s.textDecoration === 'underline',
      letterSpacing: s.letterSpacing,
      clip: { x: node.left, y: node.top, w: node.width, h: node.height },
    })
  } else if (content.kind === 'image') {
    const ic = c as ImageControl
    const ok = await drawImageInBox(
      ctx,
      content.src,
      node.left,
      node.top,
      node.width,
      node.height,
      ic.fit ?? 'contain',
    )
    if (!ok) drawPlaceholder(ctx, node, '图片')
  } else if (content.kind === 'svg') {
    const ok = await drawImageInBox(ctx, content.svg, node.left, node.top, node.width, node.height, 'contain')
    if (!ok) drawPlaceholder(ctx, node, '条码')
  } else if (content.kind === 'shape') {
    drawShape(ctx, node)
  } else if (content.kind === 'placeholder') {
    drawPlaceholder(ctx, node, content.label)
  } else if (content.kind === 'html') {
    // CapabilitySpec：富文本不在原生渲染范围（发布期已拒绝，这里只是兜底）
    drawPlaceholder(ctx, node, '富文本不支持')
  }
  ctx.restore()
}
