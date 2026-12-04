/**
 * table-design-render —— 设计期表格 HTML 渲染（方案 A：与运行期共用渲染语义）
 *
 * 设计期表格以 HTML overlay 呈现（绝对定位、transform 同步 Fabric 节点 + 视口），
 * 由本模块产出的 HTML 与运行期 html-renderer 使用同一套样式类 / 内联样式键，
 * 从而做到"设计即打印"的真·所见即所得；双击单元格即可原生 contenteditable 编辑。
 *
 * 所有几何以 mm 表达（CSS 原生支持 mm 单位），由调用方统一做 zoom/scale 变换。
 */
import type { TableCell, TableControl, TableColumn } from '@op/types/control'
import {
  buildDesignGrid,
  computeSpanLayout,
  designRowHeights,
  resolveCellStyleFor,
  NATURAL_H,
  compactCellStyle,
  type DesignRowKind,
} from '@op/core/layout-engine/table-cells'
import { isAggToken, parseAggToken, type AggKind } from '@op/core/layout-engine/aggregate'
import { hasSummaryRow, summaryLabel } from '@op/core/layout-engine/group-engine'
import { normalizeColumnWidths } from '@op/core/layout-engine/table-engine'
import { segmentsToText } from '@op/design/text-segments'
import { diagonalBackground, mmv } from '@op/core/renderer-html/css-generator'

const PLACEHOLDER = '#9aa0a6'

/**
 * Bug:设计画布只读 cell.text,丢失 v2 模型下写在 cell.segments 里的聚合 token(用户点击
 * ContentValueEditor「聚合」chip 走的就是 segments 单 text 段路径),导致数据样本行回退
 * 到 col.field 占位符(如 {{item.Header.ReportNo}}),而非显示 {{#totalCount}}。
 * 与运行期 table-engine.parseAggTokenFromCell 对齐:先 text、再 segments(单 text 段)。
 */
function cellAggToken(cell: TableCell): AggKind | null {
  return parseAggToken(cell.text) ?? parseAggTokenFromSegments(cell.segments)
}

function parseAggTokenFromSegments(segments: TableCell['segments']): AggKind | null {
  if (!segments || segments.length !== 1) return null
  const seg = segments[0]!
  if (seg.kind !== 'text') return null
  return parseAggToken(seg.value)
}

/**
 * 各可视行的行高（mm），与渲染、命中测试共用。
 * 实现下沉到 core（designRowHeights），**运行期布局网格用的是同一份算法** —— 这样
 * 空白表格在画布上什么样，打印出来就是什么样。
 */
export function gridRowHeights(control: TableControl): number[] {
  return designRowHeights(control)
}

/** 列累计 x（mm，长度 colCount+1，末值 = 表格宽） */
export function gridColXs(control: TableControl): number[] {
  const widths = normalizeColumnWidths(control.columns, control.width)
  const xs = [0]
  for (const w of widths) xs.push(xs[xs.length - 1]! + w)
  return xs
}

export interface GridLayout {
  colXs: number[]
  rowYs: number[]
  rowCount: number
  colCount: number
}

/** 设计期网格布局（mm），供渲染与双击命中测试共用 */
export function computeGridLayout(control: TableControl): GridLayout {
  const grid = buildDesignGrid(control)
  const colXs = gridColXs(control)
  const rowHs = gridRowHeights(control)
  const rowYs = [0]
  for (const h of rowHs) rowYs.push(rowYs[rowYs.length - 1]! + h)
  return { colXs, rowYs, rowCount: grid.rowCount, colCount: grid.colCount }
}

/** 计算双击点命中的单元格（fraction ∈ [0,1]） */
export function hitTestCell(
  layout: GridLayout,
  fracX: number,
  fracY: number,
): { row: number; col: number } | null {
  if (fracX < 0 || fracX > 1 || fracY < 0 || fracY > 1) return null
  const x = fracX * layout.colXs[layout.colXs.length - 1]!
  const y = fracY * layout.rowYs[layout.rowYs.length - 1]!
  let col = 0
  for (let c = 1; c < layout.colXs.length; c++) {
    if (x <= layout.colXs[c]!) { col = c - 1; break }
    col = c - 1
  }
  let row = 0
  for (let r = 1; r < layout.rowYs.length; r++) {
    if (y <= layout.rowYs[r]!) { row = r - 1; break }
    row = r - 1
  }
  return { row, col }
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * tr inline style：固定行高压到 naturalH 以下时追加 CSS 变量下发缩放后的
 * 字号/行高/内边距（td 经自定义属性继承拿到），rh ≥ NATURAL_H 时零输出（= 旧行为）。
 * 与 html-renderer.ts 的 rowStyleAttr 同一套取舍，保证画布所见 = 打印所得。
 */
function trStyleAttr(rh: number): string {
  if (rh < NATURAL_H) {
    const c = compactCellStyle(rh)
    return (
      `height:${rh}mm;` +
      `--op-cell-font:${c.fontPt}pt;` +
      `--op-cell-lh:${c.lineHeight};` +
      `--op-cell-pad-y:${mmv(c.padY)};` +
      `--op-cell-pad-x:${mmv(c.padX)}`
    )
  }
  return `height:${rh}mm`
}

/**
 * 字段 → 占位符显示：含数组标记（items[].name）直接用路径，避免 {{item.items[].name}} 冗余前缀 */
function fieldPlaceholder(field: string): string {
  return field.includes('[]') ? `{{${field}}}` : `{{item.${field}}}`
}

function placeholderOf(cell: TableCell, col: TableColumn | undefined): string {
  // 聚合 token 优先于 col.field 兜底：即便 cell.text 写了 {{#totalCount}} 也会被数据行
  // isBoundCell=true 拉到这里,如果不先识别就回退到 col.field,显示成 {{item.Header.ReportNo}}
  const tk = cellAggToken(cell)
  if (tk) return `{{#${tk}}}`
  // ★ segments 优先：与 dataCellText / staticCellText 对齐。画布上显示 segmentsToText
  //   的文本（即 {{Header.ReportNo}} 而非 {{item.Header.ReportNo}}）—— 与右侧 ContentValueEditor
  //   textarea 完全一致；用户已绑定字段后再删除 textarea 内容时，画布也能跟着清空，
  //   而不是继续读 cell.field 老字段显示成 {{item.X}}。
  if (cell.segments && cell.segments.length) {
    return segmentsToText(cell.segments)
  }
  // ★ 老 schema 兜底：仅在 segments 缺失时走（兼容旧模板）
  const mode = cell.contentType
  if (mode === 'expression') return cell.expression ?? ''
  if (mode === 'variable') return cell.field ? fieldPlaceholder(cell.field) : ''
  if (mode === 'fixed') return ''
  if (cell.expression) return cell.expression
  if (cell.field) return fieldPlaceholder(cell.field)
  if (col?.expression) return col.expression
  if (col?.field) return fieldPlaceholder(col.field)
  return ''
}

/** 单元格是否按"绑定占位"显示（variable / expression 显式模式，或老模板启发式命中字段）
 *
 * ★ Plan B 关键修复：把「有非空 segments」也视为 bound。
 *   背景：用户场景"画布上键入文字 → commitTd 写入 segments + 清空 cell.text"。
 *   老逻辑里 cell.text 是显示权威，patchCellText 清掉它后渲染只剩空字符串。
 *   现在 segments 是 v2 单源——只要 cell.segments 有非空段，渲染就走 placeholderOf
 *   读 segmentsToText(cell.segments)，与右侧 ContentValueEditor 完全一致。
 *   没有 segments 时回退到 cell.text（兼容老模板）。
 */
function isBoundCell(cell: TableCell, col: TableColumn | undefined, isDataRow: boolean): boolean {
  const mode = cell.contentType
  if (mode === 'variable' || mode === 'expression') return true
  if (mode === 'fixed') return false
  return Boolean(
    cell.field ||
      cell.expression ||
      (cell.segments && cell.segments.length > 0) ||
      (isDataRow && col?.field) ||
      (isDataRow && col?.expression),
  )
}

/**
 * 单元格内联样式。
 * 只输出**显式设置过**的属性，未设置的交给 css-generator 的 `.op-table` 类规则兜底
 * （例如表头加粗、va-* 垂直对齐），保证设计期与运行期视觉一致。
 */
function cellStyle(
  control: TableControl,
  cell: TableCell,
  col: TableColumn | undefined,
  placeholder: boolean,
  kind: DesignRowKind,
): string {
  const s = resolveCellStyleFor(control, col, cell, kind)
  const parts: string[] = []
  if (s.fontSize) parts.push(`font-size:${s.fontSize}pt`)
  if (s.fontFamily) parts.push(`font-family:${s.fontFamily}`)
  if (s.bold !== undefined) parts.push(`font-weight:${s.bold ? 'bold' : 'normal'}`)
  if (s.italic !== undefined) parts.push(`font-style:${s.italic ? 'italic' : 'normal'}`)
  if (s.underline !== undefined) parts.push(`text-decoration:${s.underline ? 'underline' : 'none'}`)
  if (s.align) parts.push(`text-align:${s.align}`)
  if (s.valign) parts.push(`vertical-align:${s.valign}`)
  if (s.backgroundColor) parts.push(`background-color:${s.backgroundColor}`)
  if (s.diagonal) parts.push(diagonalBackground(s.diagonal))
  // 占位符（字段绑定 / 聚合 token）强制单行：长文本（如 {{item.productCode}}）换行会把
  // 画布行高撑得比 designRowHeights 的单行估算高，导致表格实际总高 > 包围盒，
  // 末尾的「大写金额」等行被 overlay 的 overflow:hidden 裁掉（看不见、拉大才出现）。
  // 超出部分省略号截断，仅提示绑定关系；运行期按真实数据换行不受影响。
  if (placeholder) parts.push(`color:${PLACEHOLDER}`, 'white-space:nowrap', 'overflow:hidden', 'text-overflow:ellipsis')
  else if (s.color) parts.push(`color:${s.color}`)
  return parts.join(';')
}

/**
 * 渲染设计期表格 HTML（表头 / 数据样例行 / 静态尾行）。
 *
 * 类名与运行期 html-renderer 完全一致（op-table / b-* / va-* / is-header / is-data），
 * 因此同一份 CSS 即可驱动两端 —— 这正是"设计即打印"的根。
 * 每个 td 带 `data-row` / `data-col`，供 overlay 做 DOM 级单元格定位与编辑写回。
 */
export function renderTableGridHtml(control: TableControl): string {
  const grid = buildDesignGrid(control)
  const opts = control.options ?? {}
  const borders = opts.borders ?? 'all'
  const va = opts.verticalAlign ?? 'middle'
  const colXs = gridColXs(control)
  const colWs = colXs.slice(1).map((_, i) => colXs[i + 1]! - colXs[i]!)
  const rowHs = gridRowHeights(control)
  // 合并布局（colSpan + rowSpan 一起算），与设计期渲染、运行期引擎共用同一份结果
  const spanLayout = computeSpanLayout(grid.cells, grid.rowCount, grid.colCount)

  const cols = colWs.map((w) => `<col style="width:${w}mm">`).join('')
  const rows: string[] = []

  for (let r = 0; r < grid.rowCount; r++) {
    const isHeaderRow = r < grid.headerRows
    const isDataRow = grid.isData && r === grid.headerRows
    const kind: DesignRowKind = isHeaderRow ? 'header' : isDataRow ? 'data' : 'static'
    const spanRow = spanLayout[r]!
    const cells: string[] = []
    let c = 0
    while (c < grid.colCount) {
      if (spanRow[c]!.skip) {
        c++
        continue
      }
      const cell = grid.cells[r]?.[c] ?? {}
      const col = control.columns[c]
      const span = spanRow[c]!.colSpan
      const rspan = spanRow[c]!.rowSpan
      // ★ 同时识别 cell.text 老路径与 cell.segments 单 text 段 v2 路径，
      //   否则 v2 模型下聚合 token 会被数据行 isBoundCell=true 拉到 col.field 兜底
      const tk = cellAggToken(cell)
      const isAgg = tk !== null
      const bound = isBoundCell(cell, col, isDataRow)
      // 聚合 token（{{#totalSum}} 等）按占位符着色显示，提示用户这是动态计算单元格
      const placeholder = bound || isAgg
      // 聚合 token 永远按字面 token 显示占位符，避免被 col.field 兜底吞掉
      const text = tk
        ? `{{#${tk}}}`
        : bound
          ? placeholderOf(cell, col)
          : (cell.text ?? '')
      const styleBase = cellStyle(control, cell, col, placeholder, kind)
      // ★ 固定行高 + textOverflow='shrink'：与运行期一致禁止自动折行
      //   （引擎按「单行放下」缩小字号；设计期无真实数据，长文本按单行裁切预览）
      const style =
        (opts.rowHeightMode ?? 'auto') === 'fixed' && cell.textOverflow === 'shrink'
          ? `${styleBase}${styleBase ? ';' : ''}white-space:pre;overflow:hidden`
          : styleBase
      const spanAttr = span > 1 ? ` colspan="${span}"` : ''
      const rspanAttr = rspan > 1 ? ` rowspan="${rspan}"` : ''
      // ★ 合并组延伸到表格末行：与运行期一致补 is-rowspan-end（末行下边框）。
      //   合并组在表中间结束时下一行同列 td 的 border-top 已画出横线，
      //   锚点再补 border-bottom 会叠成 0.4mm 粗黑边。
      const spanEnd = rspan > 1 && r + rspan >= grid.rowCount
      // ★ 只有真正压到表格右边缘的格补 is-edge-right（替代 td:last-child）：
      //   右侧列被 rowspan 覆盖时，被覆盖行的末格在表格内部，补右边框会与锚点左边框叠成粗线
      const edgeRight = c + span >= grid.colCount
      // M3 P0-1：启用 vMerge 的列加 is-vmerge-col 类，画布上提示用户该列运行期会去重合并
      const vMergeOn = Boolean(col?.id && opts.vMerge?.columns?.includes(col.id))
      const tdClass = `${isAgg ? 'is-agg ' : ''}${vMergeOn ? 'is-vmerge-col ' : ''}${spanEnd ? 'is-rowspan-end ' : ''}${edgeRight ? 'is-edge-right' : ''}`.trim()
      const styleAttr = style ? ` style="${style}"` : ''
      // ★ textOverflow='clip'：与运行期一致，按行高（rowSpan 用合并组高）裁切内容
      let inner = esc(text) || '<br>'
      if (cell.textOverflow === 'clip') {
        const clipH =
          rspan > 1
            ? rowHs.slice(r, r + rspan).reduce((a, b) => a + b, 0)
            : (rowHs[r] ?? 0)
        const padY = clipH < NATURAL_H ? compactCellStyle(clipH).padY : 1.2
        const avail = Math.max(0.5, clipH - padY * 2 - 0.4)
        inner = `<div class="op-cell-clip" style="height:${avail}mm">${inner}</div>`
      }
      cells.push(
        `<td data-row="${r}" data-col="${c}"${spanAttr}${rspanAttr}${tdClass ? ` class="${tdClass}"` : ''}${styleAttr}>${inner}</td>`,
      )
      c += span
    }
    const rh = rowHs[r]
    let cls = isDataRow ? 'is-data is-template' : isHeaderRow ? 'is-header' : 'is-static'
    // 聚合尾行（本页合计/总计/大写金额）对齐运行期 is-subtotal/is-summary 类，保证样式预设两端一致
    if (!isHeaderRow && !isDataRow) {
      const tokens = (grid.cells[r] ?? []).map((c) => cellAggToken(c))
      if (tokens.some((t) => t === 'pageSum' || t === 'pageAvg' || t === 'pageCount')) cls = 'is-subtotal'
      else if (tokens.some((t) => t === 'totalSum' || t === 'totalAvg' || t === 'totalCount' || t === 'pageCap' || t === 'totalCap')) cls = 'is-summary'
    }
    rows.push(`<tr class="${cls}" style="${esc(trStyleAttr(rh))}">${cells.join('')}</tr>`)
  }

  // 合计行（options.summaryRow）：不在 control.cells 里，渲染期单独追加虚拟行
  // 修复"右栏合计标签改了画布不体现"——之前设计画布只读 cells，summaryRow 不进 cells 所以空白
  // 真实合计值由运行期 buildSummaryPlan 算出，此处只展示行存在 + 标签 + 占位符
  if (hasSummaryRow(control)) {
    const label = summaryLabel(control)
    const sr = control.options?.summaryRow
    // 行高 = 当前数据行高（auto 模式下 grid.rowCount = header+1，无数据行可参考；用 MIN_ROW_HEIGHT 兜底）
    const dataRowH = rowHs[grid.headerRows] ?? rowHs[rowHs.length - 1] ?? 8
    const fields = sr?.fields ?? []
    const cols = control.columns ?? []
    const placeholderCell = (col: TableColumn | undefined): string => {
      const f = col?.field
      const key = f && f.includes('[].') ? f.slice(f.indexOf('[].') + 3) : f
      const inAgg = key !== undefined && fields.includes(key)
      const text = inAgg ? '字段聚合' : '' // 占位提示，提示用户该列将参与合计
      const align = col?.align ?? 'right'
      const style = `font-weight:bold;text-align:${align};color:${PLACEHOLDER};white-space:nowrap;overflow:hidden;text-overflow:ellipsis`
      return `<td class="is-agg" style="${style}">${esc(text) || '<br>'}</td>`
    }
    const labelCell = `<td style="font-weight:bold;text-align:left">${esc(label)}</td>`
    const summaryCells = cols.map((c, i) => (i === 0 ? labelCell : placeholderCell(c)))
    rows.push(`<tr class="is-summary" style="${esc(trStyleAttr(dataRowH))}">${summaryCells.join('')}</tr>`)
  }

  const tableStyle = opts.tableStyle ?? 'none'
  return (
    `<table class="op-node op-table b-${borders} va-${va} ts-${tableStyle}" ` +
    `style="width:${control.width}mm;height:${control.height}mm;table-layout:fixed">` +
    `<colgroup>${cols}</colgroup><tbody>${rows.join('')}</tbody></table>`
  )
}
