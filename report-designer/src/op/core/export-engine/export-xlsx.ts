/**
 * XLSX 可编辑工作副本导出 —— 单 Sheet、数据/格式可改
 *
 * 定位（与 PDF/JPG/SVG 的区别）：
 * - PDF/JPG/SVG 是「所见即所得」的打印产物；
 * - XLSX 是「Excel 原生工作副本」：表格、文字、合并、边框、列宽行高、合计公式
 *   都是真的 Excel 对象，用户可以在 Excel 里改数据、加行、调格式、重新打印。
 *
 * 因此这里刻意不追求像素级复刻：
 * - 表格 → 原生单元格 + 合并单元格（列宽/行高按 mm 换算）
 * - 合计行 → Excel 公式（SUM / AVERAGE / COUNTA），改数据自动重算
 * - 文本/标签 → 合并单元格文本
 * - 图片/条码/二维码/图表/签名 → 嵌入图片（SVG 先栅格化成 PNG）
 * - 线条/矩形 → 单元格边框/底色近似
 *
 * 版式（绝对定位、任意旋转、自由拖拽）不在本导出器职责内：
 * XLSX 是「文档流」重排（表头 → 正文 → 表尾），列位置仍尽量按设计稿的 x 区间落位。
 */
import { mmToPx } from '@op/core/units'
import type {
  LayoutResult,
  PlacedControl,
  PlacedTable,
  RenderCell,
  RenderRow,
} from '@op/core/layout-engine/types'
import type { TableOptions, TextControl } from '@op/types/control'
import { svgToCanvas } from './rasterize'

export interface XlsxOptions {
  /** Sheet 名（默认「文档」） */
  sheetName?: string
  /** true = 数据行留空（空表单），保留表头/合计公式 */
  blankData?: boolean
}

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const MAX_ROW_HEIGHT_PT = 409
const MAX_COL_WIDTH = 255
const DEFAULT_COL_COUNT = 12
const MIN_ROW_HEIGHT_PT = 15
const HEADER_BG = 'FFF2F2F2'
const STRIPE_BG = 'FFF7F9FC'

type ExcelJSNS = typeof import('exceljs')
type WorkbookT = InstanceType<ExcelJSNS['Workbook']>
type WorksheetT = ReturnType<WorkbookT['addWorksheet']>
type CellT = ReturnType<WorksheetT['getCell']>

type ExcelCellValue = string | number | { formula: string }

/* ------------------------------- 入口 -------------------------------- */

export async function documentToXlsx(
  result: LayoutResult,
  opts: XlsxOptions = {},
): Promise<Blob> {
  const ExcelJS = await loadExcelJS()
  const wb = new ExcelJS.Workbook()
  wb.creator = 'OpenPrint'
  wb.created = new Date()

  const ws = wb.addWorksheet(sanitizeSheetName(opts.sheetName ?? '文档'))
  const items = collectFlowItems(result)
  const tables = items
    .filter((i) => i.kind === 'table')
    .flatMap((i) => i.slices ?? [])
  const grid = buildGrid(result, tables)
  applyColumns(ws, grid)

  let cursor = 1
  /** 最后一个有内容的 Excel 行：printArea 不把表格后的空行算进去 */
  let lastContentRow = 1
  let printTitlesRow: string | undefined

  for (const item of items) {
    if (item.kind === 'table' && item.slices?.length) {
      const written = await writeTable(ws, wb, grid, item.slices, cursor, opts)
      cursor = written.nextRow
      lastContentRow = Math.max(lastContentRow, written.lastRow)
      if (written.headerRowStart && !printTitlesRow) {
        const end = written.headerRowEnd ?? written.headerRowStart
        printTitlesRow = `${written.headerRowStart}:${end}`
      }
    } else if (item.control) {
      const next = await writeControl(ws, wb, grid, item.control, cursor)
      if (next > cursor) lastContentRow = Math.max(lastContentRow, next - 1)
      cursor = next
    }
  }

  if (cursor === 1) {
    ws.getCell(1, 1).value = '（空文档）'
    cursor = 2
    lastContentRow = 1
  }

  applyPageSetup(ws, result, lastContentRow, grid.widths.length, printTitlesRow)
  const buffer = await wb.xlsx.writeBuffer()
  return new Blob([buffer as unknown as BlobPart], { type: XLSX_MIME })
}

/* --------------------------- ExcelJS 懒加载 --------------------------- */

async function loadExcelJS(): Promise<ExcelJSNS> {
  const mod = await import('exceljs')
  // Vite 对 CJS 的 interop 可能把命名空间挂在 default 上；两种形态都兼容。
  return ((mod as unknown as { default?: ExcelJSNS }).default ?? mod) as ExcelJSNS
}

/* ------------------------------- 网格 -------------------------------- */

interface Grid {
  /** 网格左边界（mm，页面坐标） */
  left: number
  /** 每列宽度（mm） */
  widths: number[]
  /** 累积边界：boundaries[0] = 0，boundaries[n] = totalWidth */
  boundaries: number[]
  totalWidth: number
}

function buildGrid(result: LayoutResult, tables: PlacedTable[]): Grid {
  const withCols = tables.filter((t) => t.columnWidths?.length > 0)
  const primary = withCols[0]

  if (primary) {
    // 单表：优先用该表的列宽作为整张 Sheet 的列网格（保持既有列语义）。
    if (withCols.length === 1) {
      const widths = primary.columnWidths.map((w) => Math.max(1, w))
      return { left: primary.left, widths, boundaries: cumulative(widths), totalWidth: sum(widths) }
    }

    // 多表：取所有表列边界的并集。
    // 不同表的列宽不同（如 meta 5 列 + 动态列 8 列），若只用第一张表的网格，
    // 相邻单元格可能映射到交叠的列区间 → ExcelJS "Cannot merge already merged cells"。
    // 注意：边界不能四舍五入。cell 的 x 坐标来自未舍入的 columnWidths，
    // 边界舍入会让 colRange 的 0.0001 容差把边缘判断错一列（实测动态列 156/7 会被错配）。
    const left = Math.min(...withCols.map((t) => t.left))
    const right = Math.max(...withCols.map((t) => t.left + t.width))
    const points = new Set<number>([0, right - left])
    for (const t of withCols) {
      const bounds = cumulative(t.columnWidths.map((w) => Math.max(1, w)))
      for (const b of bounds) points.add(t.left - left + b)
    }
    const sorted = [...points].sort((a, b) => a - b)
    const boundaries: number[] = []
    for (const p of sorted) {
      // 只去重浮点噪声级的重复点；真实不同表的近邻边界都保留，
      // 保证每张表的每一条列边界都存在于网格里（否则又会映射错列）。
      if (!boundaries.length || p - boundaries[boundaries.length - 1]! > 0.001) {
        boundaries.push(p)
      }
    }
    if (boundaries[0] !== 0) boundaries.unshift(0)
    const widths = boundaries.slice(1).map((b, i) => b - boundaries[i]!)
    const totalWidth = boundaries[boundaries.length - 1] ?? 0
    return { left, widths, boundaries, totalWidth }
  }

  const contentWidth = Math.max(
    10,
    result.metrics.pageWidth - result.metrics.margin.left - result.metrics.margin.right,
  )
  const widths = Array.from({ length: DEFAULT_COL_COUNT }, () => contentWidth / DEFAULT_COL_COUNT)
  return {
    left: result.metrics.margin.left,
    widths,
    boundaries: cumulative(widths),
    totalWidth: contentWidth,
  }
}

function applyColumns(ws: WorksheetT, grid: Grid): void {
  for (let i = 0; i < grid.widths.length; i++) {
    ws.getColumn(i + 1).width = mmToColWidth(grid.widths[i]!)
  }
}

function cumulative(widths: number[]): number[] {
  const out = [0]
  for (const w of widths) out.push(out[out.length - 1]! + w)
  return out
}

/** 页面 x 坐标 → 1-based 列号（start = 覆盖左边界点的列，end = 右边界所在的列） */
function colRange(grid: Grid, x1Mm: number, x2Mm: number): [number, number] {
  const n = grid.widths.length
  const clampX = (x: number) => Math.min(grid.totalWidth, Math.max(0, x - grid.left))
  const x1 = clampX(x1Mm)
  const x2 = Math.max(x1, clampX(x2Mm))

  let start = grid.boundaries.findIndex((b) => b > x1 + 0.0001)
  if (start < 0) start = n
  start = Math.min(n, Math.max(1, start))

  let end = grid.boundaries.findIndex((b) => b >= x2 - 0.0001)
  if (end < 0) end = n
  end = Math.min(n, Math.max(start, end))
  return [start, end]
}

/* ----------------------------- 文档流 ------------------------------- */

type Section = 'header' | 'body' | 'footer'

interface FlowItem {
  pageIndex: number
  section: Section
  top: number
  left: number
  kind: 'control' | 'table'
  control?: PlacedControl
  tableId?: string
  slices?: PlacedTable[]
}

/**
 * 把多页 LayoutResult 摊平成「单 Sheet 文档流」：
 * - header 取第一页，footer 取第一页（没有则末页）；
 * - body 控件按首次出现去重（页眉/页脚/水印等重复控件只写一次）；
 * - 同一个表格跨页的多个 PlacedTable 切片合并成一条连续表。
 */
function collectFlowItems(result: LayoutResult): FlowItem[] {
  const out: FlowItem[] = []
  const seenControls = new Set<string>()
  const tableMap = new Map<
    string,
    { pageIndex: number; top: number; left: number; slices: PlacedTable[] }
  >()

  const first = result.pages[0]
  if (first) {
    for (const c of sortByPos(first.header)) {
      if (!isPrintable(c)) continue
      out.push({
        pageIndex: 0,
        section: 'header',
        top: c.top,
        left: c.left,
        kind: 'control',
        control: c,
      })
    }
  }

  result.pages.forEach((page, pi) => {
    for (const node of sortByPos(page.body)) {
      if (!isPrintable(node)) continue
      if (node.kind === 'table') {
        let entry = tableMap.get(node.id)
        if (!entry) {
          entry = { pageIndex: pi, top: node.top, left: node.left, slices: [] }
          tableMap.set(node.id, entry)
          out.push({
            pageIndex: pi,
            section: 'body',
            top: node.top,
            left: node.left,
            kind: 'table',
            tableId: node.id,
            slices: entry.slices,
          })
        }
        entry.slices.push(node)
        continue
      }
      if (seenControls.has(node.id)) continue
      seenControls.add(node.id)
      out.push({
        pageIndex: pi,
        section: 'body',
        top: node.top,
        left: node.left,
        kind: 'control',
        control: node,
      })
    }
  })

  const footerPage = first ?? result.pages[result.pages.length - 1]
  if (footerPage) {
    for (const c of sortByPos(footerPage.footer)) {
      if (!isPrintable(c) || seenControls.has(c.id)) continue
      seenControls.add(c.id)
      out.push({
        pageIndex: footerPage.index,
        section: 'footer',
        top: c.top,
        left: c.left,
        kind: 'control',
        control: c,
      })
    }
  }

  return out
}

function isPrintable(node: { control: { printable?: boolean } }): boolean {
  return node.control.printable !== false
}

function sortByPos<T extends { top: number; left: number }>(nodes: T[]): T[] {
  return [...nodes].sort((a, b) => a.top - b.top || a.left - b.left)
}

/* ------------------------------ 表格 -------------------------------- */

interface WrittenTable {
  nextRow: number
  /** 表格最后一行有内容的 Excel 行号 */
  lastRow: number
  headerRowStart?: number
  headerRowEnd?: number
}

interface ImageTask {
  col: number
  row: number
  svg?: string
  src?: string
  widthMm: number
  heightMm: number
}

/** 表格边框需要的几何上下文（用于 outline / three-line 收口） */
interface TableBoxMeta {
  gridStart: number
  gridEnd: number
  rowCount: number
  /** 表头最后一行的 0-based 行位；无表头为 -1 */
  headerEndPos: number
}

async function writeTable(
  ws: WorksheetT,
  wb: WorkbookT,
  grid: Grid,
  slices: PlacedTable[],
  startRow: number,
  opts: XlsxOptions,
): Promise<WrittenTable> {
  const first = slices[0]!
  const last = slices[slices.length - 1]!
  const multiSlice = slices.length > 1

  const headerRows = first.headerRows
  const dataRows = slices.flatMap((s) => s.rows).filter((r) => r.kind !== 'blank')
  // 跨页连续表：页小计不再保留（Excel 里它会打断连续数据）；
  // 总计/大写/静态尾行取最后一片的一份。
  const footerRows = last.footerRows.filter((r) => {
    if (r.kind === 'blank') return false
    if (multiSlice && r.footerKind === 'pageSubtotal') return false
    return true
  })

  const rowCount = headerRows.length + dataRows.length + footerRows.length
  const [gridStart, gridEnd] = colRange(grid, first.left, first.left + first.width)
  const meta: TableBoxMeta = {
    gridStart,
    gridEnd,
    rowCount,
    headerEndPos: headerRows.length - 1,
  }

  // 先把所有要写的行排好，才能预知合计公式要引用的数据行号
  const dataStartRow = startRow + headerRows.length
  const dataRuns: Array<[number, number]> = []
  dataRows.forEach((r, i) => {
    if (r.kind !== 'data') return
    const excelRow = dataStartRow + i
    const prev = dataRuns[dataRuns.length - 1]
    if (prev && prev[1] === excelRow - 1) prev[1] = excelRow
    else dataRuns.push([excelRow, excelRow])
  })

  const imageTasks: ImageTask[] = []
  let row = startRow
  let rowPos = 0

  for (const r of headerRows) {
    row = writeRenderRow(ws, grid, first, r, row, opts, meta, rowPos++, imageTasks)
  }
  const headerRowStart = headerRows.length ? startRow : undefined
  const headerRowEnd = headerRows.length ? row - 1 : undefined

  for (const r of dataRows) {
    row = writeRenderRow(
      ws,
      grid,
      first,
      r,
      row,
      opts,
      meta,
      rowPos++,
      imageTasks,
      dataRuns,
      multiSlice,
    )
  }
  for (const r of footerRows) {
    row = writeRenderRow(
      ws,
      grid,
      first,
      r,
      row,
      opts,
      meta,
      rowPos++,
      imageTasks,
      dataRuns,
      multiSlice,
    )
  }

  for (const task of imageTasks) {
    await addImageFromContent(ws, wb, task)
  }

  const lastRow = row - 1
  // 表格后续内容与表体之间留一行空隙（尾部控件往往紧贴表格）
  row += 1
  return { nextRow: row, lastRow, headerRowStart, headerRowEnd }
}

function writeRenderRow(
  ws: WorksheetT,
  grid: Grid,
  table: PlacedTable,
  row: RenderRow,
  excelRow: number,
  opts: XlsxOptions,
  meta: TableBoxMeta,
  rowPos: number,
  imageTasks: ImageTask[],
  dataRuns?: Array<[number, number]>,
  multiSlice = false,
): number {
  const tableBounds = cumulative(table.columnWidths)
  let tableCol = 0
  let maxImageHeight = 0

  for (const cell of row.cells) {
    const span = Math.max(1, cell.colSpan ?? 1)
    if (cell.consumed) {
      tableCol += span
      continue
    }

    const x1 = table.left + (tableBounds[tableCol] ?? 0)
    const x2 = table.left + (tableBounds[tableCol + span] ?? table.width)
    const [c1, c2] = colRange(grid, x1, x2)
    const master = ws.getCell(excelRow, c1)

    const value = cellValue(cell, row, table, tableCol, opts, dataRuns, c1, multiSlice)
    if (value !== undefined) master.value = value as CellT['value']
    applyTableStyle(master, cell, row, table, c1, c2, rowPos, meta)

    const rowSpan = Math.max(1, cell.rowSpan ?? 1)
    if (c2 > c1 || rowSpan > 1) {
      ws.mergeCells(excelRow, c1, excelRow + rowSpan - 1, c2)
    }

    // 单元格内的条码/图片：Excel 不能把图片放进 cell，用锚定图片覆盖该 cell。
    const imagePart = cell.parts?.find((p) => p.kind === 'svg' || p.kind === 'image')
    if (imagePart) {
      const widthMm = imagePart.meta?.computedW ?? Math.max(4, x2 - x1 - 2)
      const heightMm = imagePart.meta?.computedH ?? Math.max(4, row.height - 2)
      maxImageHeight = Math.max(maxImageHeight, heightMm)
      imageTasks.push({
        col: c1 - 1,
        row: excelRow - 1,
        svg: imagePart.kind === 'svg' ? imagePart.svg : undefined,
        src: imagePart.kind === 'image' ? imagePart.src : undefined,
        widthMm,
        heightMm,
      })
    }

    tableCol += span
  }

  const heightMm = Math.max(row.height, maxImageHeight)
  ws.getRow(excelRow).height = clamp(mmToPoints(heightMm), MIN_ROW_HEIGHT_PT, MAX_ROW_HEIGHT_PT)
  return excelRow + 1
}

function cellValue(
  cell: RenderCell,
  row: RenderRow,
  table: PlacedTable,
  tableCol: number,
  opts: XlsxOptions,
  dataRuns: Array<[number, number]> | undefined,
  col: number,
  multiSlice: boolean,
): ExcelCellValue | undefined {
  if (opts.blankData && row.kind === 'data') return ''

  // 聚合 → Excel 公式（改数据自动重算）
  const agg = aggregateKindForCell(cell, row, table, tableCol)
  if (dataRuns?.length && agg) {
    const ranges = dataRuns
      .map(([a, b]) => `${colLetter(col)}${a}:${colLetter(col)}${b}`)
      .join(',')
    switch (agg) {
      case 'pageSum':
      case 'totalSum':
        return { formula: `SUM(${ranges})` }
      case 'pageAvg':
      case 'totalAvg':
        return { formula: `AVERAGE(${ranges})` }
      case 'pageCount':
      case 'totalCount':
        return { formula: `COUNTA(${ranges})` }
      default:
        break
    }
  }

  // 多页连续表里的页小计行不保留（已在 writeTable 过滤）；这里只做兜底
  if (multiSlice && row.footerKind === 'pageSubtotal') return ''

  const text = cell.parts?.length
    ? cell.parts.map((p) => (p.kind === 'text' ? p.text : '')).join('')
    : cell.text
  return toExcelValue(text)
}

/**
 * 识别该 footer cell 的聚合语义：
 * 1. `{{#totalSum}}` 这类 token 行：布局引擎已经写了 isAgg/tokenKind；
 * 2. `options.summaryRow` / `control.summary` 自动生成的合计行：引擎只写死值，
 *    这里按列 field 反推 SUM/COUNTA，改数据才能自动重算。
 * 分组小计（row.kind='subtotal'）不公式化：它只统计本组，Excel 单列区间无法直接表达。
 */
function aggregateKindForCell(
  cell: RenderCell,
  row: RenderRow,
  table: PlacedTable,
  tableCol: number,
): RenderCell['tokenKind'] | undefined {
  if (cell.isAgg && cell.tokenKind) return cell.tokenKind
  if (row.kind !== 'summary' || row.footerKind !== 'static') return undefined

  const field = table.control.columns?.[tableCol]?.field
  if (!field) return undefined
  const short = field.includes('[].') ? field.slice(field.indexOf('[].') + 3) : field

  const configured = table.control.summary?.find((s) => s.field === field || s.field === short)
  if (configured) return configured.type === 'count' ? 'totalCount' : 'totalSum'

  const sr = table.control.options?.summaryRow
  if (!sr || sr.type === 'custom') return undefined
  const hit = (sr.fields ?? []).some((f) => f === field || f === short)
  if (!hit) return undefined
  return sr.type === 'count' ? 'totalCount' : 'totalSum'
}

/** 数字写成 number，Excel 才能直接求和；编号/前导零/超长数字保持字符串 */
function toExcelValue(text: string): string | number {
  const raw = text ?? ''
  const t = raw.trim()
  if (!t) return ''
  if (/^0\d/.test(t)) return raw
  if (t.length > 15) return raw
  const cleaned = t.replace(/,/g, '').replace(/^[¥￥$€£]\s*/, '')
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return raw
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : raw
}

function applyTableStyle(
  cell: CellT,
  rc: RenderCell,
  row: RenderRow,
  table: PlacedTable,
  c1: number,
  c2: number,
  rowPos: number,
  meta: TableBoxMeta,
): void {
  const opts = table.control.options ?? {}
  const isHeader = row.kind === 'header'
  const emphasize =
    isHeader || row.kind === 'group' || row.kind === 'subtotal' || row.kind === 'summary'
  const fontColor = toArgb(rc.color)
  cell.font = {
    name: cleanFontFamily(rc.fontFamily),
    size: rc.fontSize ? Math.max(1, rc.fontSize) : 10,
    bold: rc.bold || emphasize,
    italic: rc.italic ?? false,
    underline: rc.underline ?? false,
    ...(fontColor ? { color: { argb: fontColor } } : {}),
  }
  cell.alignment = {
    horizontal: rc.align ?? 'left',
    vertical: rc.valign ?? opts.verticalAlign ?? 'middle',
    wrapText: true,
  }

  const bg = toArgb(rc.background) ?? (isHeader ? HEADER_BG : undefined)
  const stripe = !bg && opts.striped && row.kind === 'data' && (row.dataIndex ?? 0) % 2 === 1
  if (bg || stripe) {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: bg ?? STRIPE_BG },
    }
  }

  cell.border = tableBorders(opts.borders, rowPos, c1, c2, meta)
}

function tableBorders(
  mode: TableOptions['borders'],
  rowPos: number,
  c1: number,
  c2: number,
  meta: TableBoxMeta,
): CellT['border'] {
  if (mode === 'none') return {}
  const thin = { style: 'thin' as const, color: { argb: 'FF999999' } }
  const isFirstRow = rowPos === 0
  const isLastRow = rowPos === meta.rowCount - 1
  const isHeaderEnd = rowPos === meta.headerEndPos
  const isLeftEdge = c1 === meta.gridStart
  const isRightEdge = c2 === meta.gridEnd

  if (mode === 'outline') {
    return {
      ...(isFirstRow ? { top: thin } : {}),
      ...(isLastRow ? { bottom: thin } : {}),
      ...(isLeftEdge ? { left: thin } : {}),
      ...(isRightEdge ? { right: thin } : {}),
    }
  }
  if (mode === 'three-line') {
    // 三线表：顶线 + 表头底线 + 底线，无内部线/竖线
    return {
      ...(isFirstRow ? { top: thin } : {}),
      ...(isHeaderEnd || isLastRow ? { bottom: thin } : {}),
    }
  }
  if (mode === 'horizontal') {
    return {
      top: thin,
      ...(isLastRow ? { bottom: thin } : {}),
    }
  }
  return { top: thin, bottom: thin, left: thin, right: thin }
}

/* ------------------------------ 控件 -------------------------------- */

async function writeControl(
  ws: WorksheetT,
  wb: WorkbookT,
  grid: Grid,
  node: PlacedControl,
  cursor: number,
): Promise<number> {
  const content = node.content
  const [c1, c2] = colRange(grid, node.left, node.left + Math.max(1, node.width))
  const control = node.control

  // 线条：用当前行的下边框近似，不占一整行高度
  if (control.type === 'line') {
    const row = ws.getRow(cursor)
    row.height = Math.max(row.height ?? 0, 4)
    for (let c = c1; c <= c2; c++) {
      const cell = ws.getCell(cursor, c)
      cell.border = {
        ...(cell.border ?? {}),
        bottom: { style: 'thin', color: { argb: toArgb(control.stroke) ?? 'FF666666' } },
      }
    }
    return cursor + 1
  }

  // 矩形：合并区域 + 底色/边框近似，不承载文字
  if (control.type === 'rect') {
    const master = ws.getCell(cursor, c1)
    const fill = toArgb(control.fill)
    if (fill) master.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } }
    const stroke = { style: 'thin' as const, color: { argb: toArgb(control.stroke) ?? 'FF999999' } }
    master.border = { top: stroke, left: stroke, bottom: stroke, right: stroke }
    if (c2 > c1) ws.mergeCells(cursor, c1, cursor, c2)
    ws.getRow(cursor).height = clamp(mmToPoints(node.height), MIN_ROW_HEIGHT_PT, MAX_ROW_HEIGHT_PT)
    return cursor + 1
  }

  // 图片 / 条码 / 二维码 / 图表 / 签名：栅格化后嵌入
  if (content.kind === 'image' || content.kind === 'svg') {
    const ok = await addImageFromContent(ws, wb, {
      col: c1 - 1,
      row: cursor - 1,
      src: content.kind === 'image' ? content.src : undefined,
      svg: content.kind === 'svg' ? content.svg : undefined,
      widthMm: Math.max(2, node.width),
      heightMm: Math.max(2, node.height),
    })
    if (!ok) {
      ws.getCell(cursor, c1).value = content.kind === 'image' ? '[图片]' : '[条码/图形]'
    }
    if (c2 > c1) ws.mergeCells(cursor, c1, cursor, c2)
    ws.getRow(cursor).height = clamp(mmToPoints(node.height), MIN_ROW_HEIGHT_PT, MAX_ROW_HEIGHT_PT)
    return cursor + 1
  }

  const text =
    content.kind === 'text'
      ? content.text
      : content.kind === 'html'
        ? htmlToText(content.html)
        : content.kind === 'placeholder'
          ? content.label
          : ''
  if (!text) return cursor

  const master = ws.getCell(cursor, c1)
  master.value = toExcelValue(text)
  applyControlTextStyle(master, control)
  if (c2 > c1) ws.mergeCells(cursor, c1, cursor, c2)
  ws.getRow(cursor).height = clamp(mmToPoints(node.height), MIN_ROW_HEIGHT_PT, MAX_ROW_HEIGHT_PT)
  return cursor + 1
}

function applyControlTextStyle(cell: CellT, control: PlacedControl['control']): void {
  // 只有 TextControl 有 style；富文本/占位走默认字体
  const style = control.type === 'text' ? (control as TextControl).style ?? {} : {}
  const fontColor = toArgb(style.fill)
  cell.font = {
    name: cleanFontFamily(style.fontFamily),
    size: style.fontSize ?? 10,
    bold: style.fontWeight === 'bold',
    italic: style.fontStyle === 'italic',
    underline: style.textDecoration === 'underline',
    ...(fontColor ? { color: { argb: fontColor } } : {}),
  }
  cell.alignment = {
    horizontal: style.textAlign ?? 'left',
    vertical: 'middle',
    wrapText: true,
  }
}

/* ------------------------------ 图片 -------------------------------- */

async function addImageFromContent(
  ws: WorksheetT,
  wb: WorkbookT,
  task: ImageTask,
): Promise<boolean> {
  const base64 = task.src
    ? normalizeImageDataUri(task.src)
    : task.svg
      ? await rasterizeSvg(task.svg)
      : null
  if (!base64) return false
  const ext = imageExtension(base64)
  if (!ext) return false
  try {
    const id = wb.addImage({ base64, extension: ext })
    ws.addImage(id, {
      tl: { col: task.col, row: task.row },
      ext: { width: mmToPx(task.widthMm), height: mmToPx(task.heightMm) },
      editAs: 'oneCell',
    })
    return true
  } catch {
    return false
  }
}

function normalizeImageDataUri(src: string): string | null {
  return /^data:image\/[a-zA-Z0-9.+-]+;base64,/i.test(src) ? src : null
}

function imageExtension(dataUri: string): 'png' | 'jpeg' | 'gif' | null {
  const m = /^data:image\/([a-zA-Z0-9.+-]+);base64,/i.exec(dataUri)
  if (!m) return null
  const kind = m[1]!.toLowerCase()
  if (kind === 'jpg' || kind === 'jpeg') return 'jpeg'
  if (kind === 'png') return 'png'
  if (kind === 'gif') return 'gif'
  return null
}

async function rasterizeSvg(svg: string): Promise<string | null> {
  // 导出器同时被 headless/测试环境复用；没有 DOM 时跳过图片，不影响表格导出
  if (typeof document === 'undefined') return null
  try {
    const canvas = await svgToCanvas(svg, 3, '#ffffff')
    return canvas.toDataURL('image/png')
  } catch {
    return null
  }
}

/* ---------------------------- 页面设置 ------------------------------- */

function applyPageSetup(
  ws: WorksheetT,
  result: LayoutResult,
  lastRow: number,
  lastCol: number,
  printTitlesRow: string | undefined,
): void {
  const m = result.metrics.margin
  ws.pageSetup = {
    paperSize: paperSizeOf(result.metrics.pageWidth, result.metrics.pageHeight),
    orientation: result.metrics.pageWidth > result.metrics.pageHeight ? 'landscape' : 'portrait',
    margins: {
      left: m.left / 25.4,
      right: m.right / 25.4,
      top: m.top / 25.4,
      bottom: m.bottom / 25.4,
      header: 0.3,
      footer: 0.3,
    },
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    printArea: `A1:${colLetter(Math.max(1, lastCol))}${Math.max(1, lastRow)}`,
    ...(printTitlesRow ? { printTitlesRow } : {}),
  } as unknown as WorksheetT['pageSetup']
}

function paperSizeOf(widthMm: number, heightMm: number): number {
  const w = Math.max(widthMm, heightMm)
  const h = Math.min(widthMm, heightMm)
  if (w > 250) return 8 // A3（ExcelJS enum 未列出，8 是 OOXML 的 A3）
  if (Math.abs(w - 210) < 10 && Math.abs(h - 297) < 10) return 9 // A4
  if (Math.abs(w - 148) < 10 && Math.abs(h - 210) < 10) return 11 // A5
  if (Math.abs(w - 215.9) < 10 && Math.abs(h - 279.4) < 10) return 1 // Letter
  return 9
}

/* ------------------------------ 工具 -------------------------------- */

function mmToPoints(mm: number): number {
  return (mm * 72) / 25.4
}

function mmToColWidth(mm: number): number {
  const px = (mm * 96) / 25.4
  // Excel 列宽单位 ≈ 默认字体字符数；Calibri 11 下 px ≈ 7 * width + 5
  return Math.min(MAX_COL_WIDTH, Math.max(3, (px - 5) / 7))
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0)
}

function colLetter(col: number): string {
  let n = Math.max(1, col)
  let s = ''
  while (n > 0) {
    const r = (n - 1) % 26
    s = String.fromCharCode(65 + r) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

function toArgb(color?: string): string | undefined {
  if (!color) return undefined
  const s = color.trim()
  if (!s || s === 'transparent') return undefined
  if (/^#[0-9a-f]{6}$/i.test(s)) return `FF${s.slice(1).toUpperCase()}`
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    const [r, g, b] = s.slice(1).split('')
    return `FF${r}${r}${g}${g}${b}${b}`.toUpperCase()
  }
  const m = /^rgba?\(([^)]+)\)$/i.exec(s)
  if (m) {
    const parts = m[1]!.split(',').map((v) => Number(v.trim()))
    if (parts.length >= 3 && parts.slice(0, 3).every((n) => Number.isFinite(n))) {
      const [r, g, b, a = 1] = parts
      const alpha = Math.round(clamp(a, 0, 1) * 255)
        .toString(16)
        .padStart(2, '0')
      const rgb = [r, g, b]
        .map((n) =>
          Math.round(clamp(n!, 0, 255))
            .toString(16)
            .padStart(2, '0'),
        )
        .join('')
      return `${alpha}${rgb}`.toUpperCase()
    }
  }
  const named: Record<string, string> = {
    black: 'FF000000',
    white: 'FFFFFFFF',
    red: 'FFFF0000',
    green: 'FF00AA00',
    blue: 'FF0000FF',
    gray: 'FF808080',
    grey: 'FF808080',
  }
  return named[s.toLowerCase()]
}

function cleanFontFamily(family?: string): string | undefined {
  if (!family) return undefined
  const first = family.split(',')[0]?.trim().replace(/^['"]|['"]$/g, '')
  if (!first) return undefined
  if (/^(sans-serif|serif|monospace|system-ui|cursive|fantasy)$/i.test(first)) return undefined
  return first
}

function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
      .replace(/<[^>]*>/g, ''),
  )
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
}

function sanitizeSheetName(name: string): string {
  const cleaned = (name || '文档').replace(/[\\/?*[\]:]/g, '_').slice(0, 31)
  return cleaned || '文档'
}
