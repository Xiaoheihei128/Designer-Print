/**
 * 表格绘制 —— 按 HTML 表格布局语义还原 rowSpan / colSpan / consumed，
 * 五种边框模式（b-all / b-horizontal / b-outline / b-none / b-three-line），
 * 行高低于 NATURAL_H 时套 compactCellStyle（与测量同一套压缩参数）。
 *
 * 规格：docs/native-renderer-spec.md §1.2–§1.5、§2.5。
 */
import type { CanvasRenderingContext2D } from 'canvas'
import type {
  PlacedNode,
  PlacedTable,
  RenderCell,
  RenderRow,
} from '@op/core/layout-engine/types'
import type { TableColumn, TableOptions, TableStylePreset } from '@op/types/control'
import { MM_PER_PT } from '@op/core/units'
import { compactCellStyle, NATURAL_H } from '@op/core/layout-engine/table-cells'
import {
  CELL_PADDING_Y,
  DEFAULT_CELL_PADDING,
  TABLE_FONT_SIZE,
} from '@op/core/layout-engine/table-engine'
import { DEFAULT_FONT_FAMILY, DEFAULT_LINE_HEIGHT } from '@op/core/layout-engine/measure'
import {
  TABLE_BORDER_COLOR,
  TABLE_HEADER_BG,
  TABLE_HEADER_GREEN,
  TABLE_STRIPE_BG,
  TABLE_TEXT_COLOR,
  TS_BANDED_BG,
  TS_ZEBRA_BLUE_BG,
  TS_ZEBRA_GRAY_BG,
} from '@op/core/renderer-html/css-generator'
import { getDefaultMeasurer } from '../measurer'
import { drawPlaceholder } from './controls'
import { drawImageInBox, svgPartBox } from './images'
import { drawLines } from './text-draw'

const BORDER_MM = 0.2

function color(v: string | undefined, fallback: string): string {
  return v && v.trim() ? v : fallback
}

interface PlacedCell {
  cell: RenderCell
  row: RenderRow
  rowIndex: number
  col: number
  span: number
  rowSpan: number
  rect: { x: number; y: number; w: number; h: number }
}

interface TableStyleCtx {
  options: TableOptions
  tableStyle: TableStylePreset
  borders: NonNullable<TableOptions['borders']>
  striped: boolean
  tbodyIndex: number
}

/** 行底色：tableStyle + 行类型（对应 tableCss 的类规则） */
function rowBackground(t: TableStyleCtx, row: RenderRow): string | null {
  const st = t.tableStyle
  if (row.kind === 'header') {
    if (st === 'header-dark') return '#2F54EB'
    if (st === 'header-green') return TABLE_HEADER_GREEN
    if (
      st === 'header' ||
      st === 'zebra' ||
      st === 'zebra-blue' ||
      st === 'zebra-gray' ||
      st === 'timetable'
    ) {
      return TABLE_HEADER_BG
    }
    if (st === 'three-segment') return TABLE_HEADER_BG
    return null
  }
  if (row.kind === 'group') return TABLE_HEADER_BG
  if (st === 'three-segment' && (row.kind === 'subtotal' || row.kind === 'summary')) return '#EBF2FF'
  if (t.striped && row.kind === 'data' && (row.dataIndex ?? 0) % 2 === 1) return TABLE_STRIPE_BG
  if (row.kind === 'data') {
    // CSS: tbody tr:not(.is-header):nth-child(even) —— nth-child 按 tbody 中全部 tr 计
    const even = t.tbodyIndex % 2 === 0 // tbodyIndex 是 1-based
    if (st === 'zebra' && even) return TABLE_STRIPE_BG
    if (st === 'zebra-blue' && even) return TS_ZEBRA_BLUE_BG
    if (st === 'zebra-gray' && even) return TS_ZEBRA_GRAY_BG
  }
  return null
}

function rowBold(t: TableStyleCtx, row: RenderRow): boolean {
  return (
    row.kind === 'header' ||
    row.kind === 'group' ||
    row.kind === 'subtotal' ||
    row.kind === 'summary'
  )
}

function rowTextColor(t: TableStyleCtx, row: RenderRow): string {
  if (row.kind === 'header' && (t.tableStyle === 'header-green' || t.tableStyle === 'header-dark')) {
    return '#ffffff'
  }
  return TABLE_TEXT_COLOR
}

function cellBackground(
  t: TableStyleCtx,
  row: RenderRow,
  cell: RenderCell,
  col: number,
): string | null {
  if (cell.background) return cell.background
  if (t.tableStyle === 'banded-cols' && col % 2 === 1) return TS_BANDED_BG
  return rowBackground(t, row)
}

/** 把表格行还原成 HTML 表格布局（rowspan 占位 / consumed 跳过 / colSpan 合并） */
function placeTableCells(table: PlacedTable, rowHeights: number[]): PlacedCell[] {
  const n = table.columnWidths.length
  const widths = table.columnWidths
  const colX: number[] = []
  let acc = 0
  for (let i = 0; i < n; i++) {
    colX.push(acc)
    acc += widths[i] ?? 0
  }
  const rowY: number[] = []
  let y = 0
  for (let i = 0; i < rowHeights.length; i++) {
    rowY.push(y)
    y += rowHeights[i] ?? 0
  }

  const out: PlacedCell[] = []
  const carry = new Array<number>(n).fill(0)
  const allRows = [...table.headerRows, ...table.rows, ...table.footerRows]

  for (let r = 0; r < allRows.length; r++) {
    const row = allRows[r]!
    let col = 0
    for (const cell of row.cells) {
      if (cell.consumed) continue
      while (col < n && carry[col]! > 0) col++
      if (col >= n) break
      const span = Math.min(Math.max(1, Math.floor(cell.colSpan ?? 1)), n - col)
      const rowSpan = Math.min(Math.max(1, Math.floor(cell.rowSpan ?? 1)), allRows.length - r)
      // CSS 无 rowspan 时 border 在行高内；跨行锚点占高度和
      let h = 0
      for (let k = 0; k < rowSpan; k++) h += rowHeights[r + k] ?? 0
      const x = table.left + (colX[col] ?? 0)
      let w = 0
      for (let k = 0; k < span; k++) w += widths[col + k] ?? 0
      out.push({
        cell,
        row,
        rowIndex: r,
        col,
        span,
        rowSpan,
        rect: { x, y: table.top + (rowY[r] ?? 0), w, h },
      })
      for (let k = 0; k < span; k++) carry[col + k] = Math.max(carry[col + k]!, rowSpan)
      col += span
    }
    for (let c = 0; c < n; c++) if (carry[c]! > 0) carry[c]!--
  }
  return out
}

function strokeBorderRect(
  ctx: CanvasRenderingContext2D,
  r: { x: number; y: number; w: number; h: number },
  mode: 'all' | 'horizontal' | 'top' | 'bottom' | 'outline' | 'three-line' | 'none',
): void {
  if (mode === 'none') return
  ctx.fillStyle = TABLE_BORDER_COLOR
  const t = BORDER_MM
  const { x, y, w, h } = r
  if (
    mode === 'all' ||
    mode === 'outline' ||
    mode === 'three-line' ||
    mode === 'horizontal' ||
    mode === 'top'
  ) {
    ctx.fillRect(x, y, w, t)
  }
  if (mode === 'all' || mode === 'outline' || mode === 'bottom' || mode === 'three-line') {
    ctx.fillRect(x, y + h - t, w, t)
  }
  if (mode === 'all' || mode === 'outline') {
    ctx.fillRect(x, y, t, h)
    ctx.fillRect(x + w - t, y, t, h)
  }
}

/**
 * 段级 svg / image：现按「文本块下方垂直堆叠、水平居中」近似
 * （真实模板审计 0/313 命中混排；命中时的浏览器 inline-block line-box 规则见规格 §7）。
 */
async function renderCellVisuals(
  ctx: CanvasRenderingContext2D,
  cell: RenderCell,
  rect: { x: number; y: number; w: number; h: number },
  padX: number,
  padY: number,
  startY: number,
): Promise<void> {
  const innerW = Math.max(0.1, rect.w - padX * 2)
  let cy = startY
  for (const p of cell.parts ?? []) {
    if (p.kind === 'text') continue
    const bottom = rect.y + rect.h - padY
    if (cy >= bottom) break
    if (p.kind === 'svg') {
      const { w, h } = svgPartBox(p, innerW, bottom - cy)
      const x = rect.x + padX + (innerW - w) / 2
      const drawH = Math.min(h, bottom - cy)
      const ok = await drawImageInBox(ctx, p.svg, x, cy, w, drawH)
      if (!ok) {
        drawPlaceholder(
          ctx,
          { left: x, top: cy, width: w, height: h } as PlacedNode,
          '条码',
        )
      }
      cy += h
    } else if (p.kind === 'image') {
      const dw = p.meta?.clampedW ?? p.meta?.display?.widthMm ?? p.meta?.computedW ?? innerW
      const w = Math.min(dw, innerW)
      const h = p.meta?.clampedH ?? p.meta?.display?.heightMm ?? p.meta?.computedH ?? (bottom - cy)
      const x = rect.x + padX + (innerW - w) / 2
      await drawImageInBox(ctx, p.src, x, cy, w, Math.min(h, bottom - cy), p.meta?.fit ?? 'contain')
      cy += h
    }
  }
}

export async function renderTable(ctx: CanvasRenderingContext2D, table: PlacedTable): Promise<void> {
  const measurer = getDefaultMeasurer()
  const options = table.control.options ?? {}
  const borders = options.borders ?? 'all'
  const tableStyle = options.tableStyle ?? 'none'
  const allRows = [...table.headerRows, ...table.rows, ...table.footerRows]
  const rowHeights = allRows.map((r) => r.height)
  const totalH = rowHeights.reduce((s, h) => s + h, 0)
  const tableRect = { x: table.left, y: table.top, w: table.width, h: totalH }

  // 单元格几何只算一次（HTML 表格语义：rowspan 占位、consumed 跳过）
  const placed = placeTableCells(table, rowHeights)

  // 底色
  for (const p of placed) {
    const t: TableStyleCtx = {
      options,
      tableStyle,
      borders,
      striped: options.striped ?? false,
      tbodyIndex: p.rowIndex + 1,
    }
    const bg = cellBackground(t, p.row, p.cell, p.col)
    if (bg) {
      ctx.fillStyle = bg
      ctx.fillRect(p.rect.x, p.rect.y, p.rect.w, p.rect.h)
    }
  }

  // 单元格内容 + 单元格级边框
  const defaultVAlign = options.verticalAlign ?? 'middle'
  for (const p of placed) {
    const row = p.row
    const t: TableStyleCtx = {
      options,
      tableStyle,
      borders,
      striped: options.striped ?? false,
      tbodyIndex: p.rowIndex + 1,
    }
    const compact = row.height < NATURAL_H ? compactCellStyle(row.height) : null
    const colDef: TableColumn | undefined = table.columns[p.col]
    const padX = compact ? compact.padX : (colDef?.cellPadding ?? DEFAULT_CELL_PADDING)
    const padY = compact ? compact.padY : CELL_PADDING_Y
    const fontPt = p.cell.fontSize ?? (compact ? compact.fontPt : TABLE_FONT_SIZE)
    const lh = compact ? compact.lineHeight : DEFAULT_LINE_HEIGHT
    const bold = p.cell.bold ?? rowBold(t, row)

    // 文字（cell.text 已包含全部 text part）
    const textW = Math.max(0.1, p.rect.w - padX * 2)
    // ★ 固定行高 + textOverflow='shrink'：与 HTML 端 white-space:pre 对齐 —— 单行不折行，
    //   引擎已按「单行放下」缩小字号；超出单元格宽度的部分由下方 clip 矩形水平裁切。
    const shrinkSingleLine =
      (options.rowHeightMode ?? 'auto') === 'fixed' && p.cell.textOverflow === 'shrink'
    const layout = measurer.layout(p.cell.text ?? '', {
      fontSize: fontPt,
      fontFamily: p.cell.fontFamily ?? DEFAULT_FONT_FAMILY,
      fontWeight: bold ? 'bold' : 'normal',
      lineHeight: lh,
      widthMm: textW,
      wrap: !shrinkSingleLine,
    })
    drawLines(
      ctx,
      layout.lines,
      p.rect.x + padX,
      p.rect.y + padY,
      textW,
      Math.max(0.1, p.rect.h - padY * 2),
      {
        fontPt,
        lineHeight: lh,
        bold,
        italic: p.cell.italic,
        family: p.cell.fontFamily,
        color: color(p.cell.color, rowTextColor(t, row)),
        align: p.cell.align ?? 'left',
        underline: p.cell.underline,
        clip: { x: p.rect.x, y: p.rect.y, w: p.rect.w, h: p.rect.h },
      },
      p.cell.valign ?? defaultVAlign,
    )

    // 段级 svg / image：文本块下方垂直堆叠
    const hasVisual = (p.cell.parts ?? []).some((x) => x.kind !== 'text')
    if (hasVisual) {
      const textH = layout.lines.length * fontPt * MM_PER_PT * lh
      await renderCellVisuals(ctx, p.cell, p.rect, padX, padY, p.rect.y + padY + textH)
    }

    // 斜线
    if (p.cell.diagonal && p.cell.diagonal !== 'none') {
      ctx.save()
      ctx.strokeStyle = TABLE_BORDER_COLOR
      ctx.lineWidth = BORDER_MM
      ctx.beginPath()
      if (p.cell.diagonal === 'down') {
        ctx.moveTo(p.rect.x, p.rect.y)
        ctx.lineTo(p.rect.x + p.rect.w, p.rect.y + p.rect.h)
      } else {
        ctx.moveTo(p.rect.x, p.rect.y + p.rect.h)
        ctx.lineTo(p.rect.x + p.rect.w, p.rect.y)
      }
      ctx.stroke()
      ctx.restore()
    }

    // 单元格边框（按模式）
    const isLastRow = p.rowIndex === allRows.length - 1
    if (borders === 'all') {
      strokeBorderRect(ctx, p.rect, 'all')
    } else if (borders === 'horizontal') {
      strokeBorderRect(ctx, p.rect, 'top')
      if (isLastRow || p.rowSpan > 1) strokeBorderRect(ctx, p.rect, 'bottom')
    }
  }

  if (borders === 'outline') strokeBorderRect(ctx, tableRect, 'outline')
  if (borders === 'three-line') {
    strokeBorderRect(ctx, tableRect, 'top')
    strokeBorderRect(ctx, tableRect, 'bottom')
    // 表头底线
    const headerH = table.headerRows.reduce((s, r) => s + r.height, 0)
    if (headerH > 0) {
      ctx.fillStyle = TABLE_BORDER_COLOR
      ctx.fillRect(table.left, table.top + headerH - BORDER_MM, table.width, BORDER_MM)
    }
  }
}
