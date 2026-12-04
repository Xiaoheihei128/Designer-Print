/**
 * TableEngine —— 动态表格建模与切片分页
 * 真理源：《OpenPrint-设计方案.md》§5.4（表格统一设计）、§7.4（难点清单）
 *
 * 覆盖 §7.4 难点：
 * | 难点 | 实现位置 |
 * |---|---|
 * | 动态表格分页 / 表头重复 | sliceTable() 的 repeatHeader 分支 |
 * | 每页行数控制 pageRows | sliceTable() 的 forcedRows |
 * | 行内文本测量 rowHeightMode:'auto' | measureRowHeight() |
 * | keepTogether 起始不足整体下移 | minStartHeight()（由 pagination-engine 调用） |
 * | 合计/表尾 repeatFooter | sliceTable() 的 footer 预算 |
 * | 空行 / 空表 skipEmptyRows | buildTableModel() |
 * | 多单合并 mergeSheets | resolveRows() |
 *
 * 分两步：**建模**（一次性算完所有行与高度）→ **切片**（按页可用高度取行）。
 * 这样分页只是纯几何切割，不再触碰数据语义，逻辑可测且不会走样。
 *
 * ## 内容真理源 = 设计期单元格网格（方案 A）
 *
 * 建模不再直接读列配置，而是统一经 `buildDesignGrid(control)`：
 * 表头行、数据样例行（模板）、静态尾行都来自同一份 `cells` 网格 —— 设计画布画的是它、
 * 打印吃的也是它，字体/颜色/对齐/合并因此天然一致（真·所见即所得）。
 * 未设置 `cells` 的老模板由 `buildDesignGrid` 从列配置瞬时推导，行为与旧版逐字节等价。
 */
import type { HAlign, TableCell, TableCellStyle, TableColumn, TableControl, CellFormat } from '@op/types/control'
import { FILTERS, interpolate, resolveBinding, stringifyValue, formatCellValue } from './expression'
import { resolveSegments } from './segments'
import {
  aggValueForRows,
  columnAggregatable,
  formatAggNumber,
  isAggToken,
  parseAggToken,
  stripItems,
  toChineseCapitalRMB,
  type AggKind,
  type FooterKind,
} from './aggregate'
import {
  buildDesignGrid,
  computeSpanLayout,
  designRowHeights,
  ensureColumnIds,
  isDataTable,
  resolveCellStyleFor,
  NATURAL_H,
  MIN_ROW_HEIGHT_FIXED,
  type CellSpan,
  type DesignRowKind,
} from './table-cells'
import {
  avgDataRowHeight,
  buildBlankPlans,
  buildSummaryPlan,
  isEmptyRow,
  planRows,
  readField,
  summaryLabel,
  type RowPlan,
} from './group-engine'
import { computeVMergeSpans, cellIndexByColumn } from './vmerge'
import { expandRowSpanHeights, type SpanRowMeta } from './span-height'
import type { TextMeasurer } from './measure'
import type { EvalContext, RenderCell, RenderPart, RenderRow, RenderWarning, RowSpanHeightMode } from './types'
import {
  clampUserWidthToColumn,
  ensureCodeNaturalDimsSync,
  makeCodeKey,
  makeNaturalDimsFailedWarning,
  makeRuntimeFallbackWarning,
  type NaturalCodeDims,
} from './code-runtime-fallback'
import { effectiveQrSizeMm } from './qr-scale'

/**
 * 段级 SVG 缓存 key —— 由 pagination-engine 在 buildTableModel 之前预生成。
 * 形态段(qrcode/barcode)异步生成 SVG,buildTableModel 保持同步契约,从 cache 取。
 * 格式:`${segIdx}:${path}:${value}` —— value 参与以让不同值不同 svg 命中正确项。
 * 同一 cell 内形态段位置由 segIdx 区分(同 path 多次出现也独立缓存)。
 */
export type SegKey = `${number}:${string}:${string}`

/* ------------------------------- 排版常数 ------------------------------- */

/** 表格文字字号（pt）—— 与设计画布 PrintTable 的 9pt 保持一致，确保"所见即所得" */
export const TABLE_FONT_SIZE = 9
/**
 * 单元格水平内边距（mm）。
 * 说明：协议注释写的默认 4mm 若同时用作垂直内边距会让行高凭空多出 8mm，
 * 对 ERP 密集表格不可用；这里把 cellPadding 解释为**水平内缩**（业界报表工具通用语义），
 * 垂直方向由 CELL_PADDING_Y 单独控制。
 */
export const DEFAULT_CELL_PADDING = 2
/** 单元格垂直内边距（mm，上下各一份） */
export const CELL_PADDING_Y = 1.2
/** 最小行高（mm），防止空行被压成一条线 */
export const MIN_ROW_HEIGHT = 6
/** 表头行相对数据行的高度系数 */
export const HEADER_ROW_FACTOR = 1

/* -------------------------------- 模型 -------------------------------- */

export interface TableModel {
  control: TableControl
  columns: TableColumn[]
  /** 归一化后的各列实际宽度（mm，合计 = 控件宽度） */
  columnWidths: number[]
  /** 表头行（支持多行；无表头时为空数组） */
  headerRows: RenderRow[]
  /** 数据 + 组头 + 小计行（按打印顺序） */
  rows: RenderRow[]
  /** 表尾块：聚合尾行（本页合计/总计/大写金额）+ 设计期静态尾行（备注 / 签字栏） */
  footerRows: RenderRow[]
  /** 解析后的全表数据行（供切片期重算合计；尾行聚合的真理源） */
  dataRows: Array<Record<string, unknown>>
  /**
   * ★ 2026-10-16 第十轮:与 dataRows 平行的「父级链」数组,长度 === dataRows.length。
   *   dataSource 写到最深层(如 `ReportItems[].TestRecord[]`)时,每个 leaf 行的父级链
   *   从 root 下一层到 leaf 上一层,供 buildRow 注入到 rowCtx.__parentRows,让
   *   resolveBinding 在 row context 用 parent chain 走路径(父级 sticky / 本行 specific)。
   *   老模板 / 单层 dataSource / 内嵌数据场景:每项都是空数组 `[]`(rowDepth=1,无父级)。
   */
  parentRowsList: unknown[][]
  warnings: RenderWarning[]
  /** 是否为布局网格（无 dataSource 的空白表格，§5.4） */
  isLayoutGrid: boolean
}

/** 行高累加（表头 / 表尾块） */
export function sumRowHeights(rows: RenderRow[]): number {
  return rows.reduce((s, r) => s + r.height, 0)
}

/* ---------------------------- 渲染高（几何真理） ---------------------------- */

/** 单元格边框 CSS 宽（mm）—— 与 tableCss `td { border-top: 0.2mm }` 一致 */
const BORDER_CSS_MM = 0.2
/**
 * 浏览器实际使用的边框宽（mm）。
 * Blink 把不足 1px 的可见边框吸附到 1 个 CSS px（0.2mm=0.756px → 1px），
 * 因此「行高 + 内容边框」的真实占位比 0.2mm 略大。1px = 25.4/96 mm。
 */
const BORDER_RENDER_MM = 25.4 / 96

/**
 * 行在浏览器里的真实渲染高（仅 b-all / b-horizontal 的逐行边框模式需要修正）。
 *
 * 两种来源：
 * - `height < NATURAL_H`：renderer 下发 compactCellStyle 缩小字号/行高/内边距，
 *   把内容压进行高，非末行渲染高 = height；末行多一条 border-bottom，
 *   还会被撑高 `2×渲染边框 − 2×CSS 边框`（≈0.129mm）。
 * - `height ≥ NATURAL_H`：内容未压缩，渲染高 = max(height, contentHeight + 边框)。
 *   contentHeight 不含边框，故多行文本行会比模型高约 1px/边。
 *
 * 预算（sliceTable 的 rowBorder=0.2/行）仍保持保守；本函数只用于返回给分页的
 * 「实际占高」，让表格末底、下方静态表与 DOM 对齐。
 */
export function renderedRowHeight(row: RenderRow, isLastRow: boolean, rowBorders: boolean): number {
  if (!rowBorders) return row.height
  const content = row.contentHeight ?? row.height
  if (row.height < NATURAL_H) {
    // 压缩行：内容被 compactCellStyle 压到 (height − 2×0.2)，非末行渲染高 = height。
    // 末行多一条 border-bottom，实际边框 1px×2 比预留的 0.2mm×2 宽 → 撑高 2×(1px−0.2mm)。
    // 空行（contentHeight=0）没有内容可压，末行也不会被撑高。
    return isLastRow && content > 0
      ? row.height + Math.max(0, 2 * BORDER_RENDER_MM - 2 * BORDER_CSS_MM)
      : row.height
  }
  const borders = BORDER_RENDER_MM + (isLastRow ? BORDER_RENDER_MM : 0)
  return Math.max(row.height, content + borders)
}

/* ------------------------------ 数据行解析 ------------------------------ */

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null
}

/* ----------------------------- 嵌套数组行扩展(第十轮) ----------------------------- */

/**
 * ★ 2026-10-16 第十轮:FlatRow —— dataSource 写到最深层后,引擎把嵌套数组
 *   摊平成 N 行 leaf。每行带 parent chain(从 root 下一层到 row 上一层),
 *   供 resolveBinding 在 row context 走「父级 sticky」或「本行 specific leaf」。
 *
 * 例:dataSource=`ReportItems[].TestRecord[]` + 3 个 ReportItem + 各自 3/2/3 个 TestRecord
 *   → 8 个 FlatRow,每个:
 *     { row: TestRecord[i], parentRows: [ReportItem[k]], parentIndexes: [k], path: 'ReportItems[k].TestRecord[i]' }
 *
 * 中间层空数组 → 1 行 FlatRow,row=null marker,parentRows 仍记录(用户要的「显示一行空」)。
 * 中间层 missing(字段不存在)→ 0 行 + DATASOURCE_PATH_BROKEN 警告,walker 终止。
 */
export interface FlatRow {
  /** 当前行(最深层 leaf);中间层空数组时为 null marker */
  row: unknown
  /** 父级链,从 root 下一层到 row 上一层,[firstParent, ..., deepestParent] */
  parentRows: unknown[]
  /** 对应父级在原数组里的下标,长度 === parentRows.length */
  parentIndexes: (number | null)[]
  /** 路径描述,供调试 / 警告用 */
  path: string
}

/* --------------------- A2 自动展开 dataSource(第十轮 v2) --------------------- */

/**
 * 把 dataSource 路径(如 `ReportItems[].TestRecord[]`)拆成段数组。
 *   - 'ReportItems' → ['ReportItems']
 *   - 'ReportItems[].TestRecord[]' → ['ReportItems', '[]', 'TestRecord', '[]']
 *   - 'a.b[].c' → ['a', 'b', '[]', 'c']
 * 与 expandDataSource 内部的解析规则一致(同一个段格式,共用)。
 */
function parseDataSourceToSegs(path: string): string[] {
  if (!path) return []
  const segs: string[] = []
  let cur = ''
  for (let i = 0; i < path.length; i++) {
    const ch = path[i]
    if (ch === '.') {
      if (cur) { segs.push(cur); cur = '' }
    } else if (ch === '[' && path[i + 1] === ']') {
      if (cur) { segs.push(cur); cur = '' }
      segs.push('[]')
      i++
    } else {
      cur += ch
    }
  }
  if (cur) segs.push(cur)
  return segs
}

/** 段数组拼回路径字符串 —— '[]' 后不补 '.',其余 '.' 分隔 */
function segsToPath(segs: string[]): string {
  let out = ''
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i]!
    if (i > 0 && segs[i - 1] !== '[]') out += '.'
    out += seg
  }
  return out
}

function countBrackets(segs: string[]): number {
  return segs.filter((s) => s === '[]').length
}

/**
 * 从 control 收集所有可能含 `[]` 链的 path 字符串:
 *   - columns[].field(列字段)
 *   - columns[].expression(列表达式)
 *   - groupBy(分组字段)
 *   - options.summaryRow.expression / expressions(合计表达式)
 *   - cells[].segments[](单元格段:field.path / expr.src)
 *
 * 不解析的 path 也保留(expr 里有 {{row.x}} 这种不算 path),但反正用 parseDataSourceToSegs
 * 拆不出 '[]' 就会被自动忽略,不干扰 max depth 计算。
 */
function collectAllBindingPaths(control: TableControl): string[] {
  const paths: string[] = []
  for (const col of control.columns ?? []) {
    if (col.field) paths.push(col.field)
    if (col.expression) paths.push(col.expression)
  }
  if (control.groupBy) paths.push(control.groupBy)
  const sr = control.options?.summaryRow
  if (sr) {
    if (sr.expression) paths.push(sr.expression)
    if (sr.expressions) {
      for (const v of Object.values(sr.expressions)) paths.push(v)
    }
  }
  for (const row of control.cells ?? []) {
    for (const cell of row) {
      for (const seg of cell.segments ?? []) {
        if (seg.kind === 'field' && seg.path) paths.push(seg.path)
        if (seg.kind === 'expr' && seg.src) paths.push(seg.src)
      }
      // 老 schema 兜底(field 段已废弃但仍可能在持久化数据里)
      if (cell.field) paths.push(cell.field)
    }
  }
  return paths
}

/**
 * ★ 2026-10-16 第十轮 v2:A2 自动展开 dataSource。
 *
 * 设计动机:
 *   老模板 dataSource='ReportItems' + 列字段 'ReportItems[].TestRecord[].X'
 *   是 v9 时代最常见的写法,但引擎把它当扁平读,X 拿不到 / 挤在一行。
 *   用户期望:列字段含更深 `[]` 链时,dataSource 自动延伸到最深,免去手动改模板。
 *
 * 推断规则(以 dataSource 的 root 为锚):
 *   1. 扫所有列字段 / groupBy / summaryRow / cells.segments,找以 dataSource 根开头的
 *      最深 path
 *   2. 把这个 path 去掉最后一段(leaf 字段名)作为新的 dataSource —— 列字段语义是
 *      「对每个 leaf 取 X」,所以 leaf 集合 = 扩展后的 dataSource
 *   3. 如果 leaf 字段前的最后一段不是 '[]',补一个 '[]'(表示对该层取每项)
 *
 * 多根混排:列字段根与 dataSource 根不同 → 该 path 跳过,不参与 max depth 计算
 *   (不告警,用户原意可能是「详情列」/ 跨表汇总,扩展它会破坏原意)
 *
 * 不展开边界:
 *   - dataSource 为空(走 __embedded__ / 老模板 import)
 *   - 所有列字段都不以 dataSource 根开头
 *   - 最深列字段深度 <= dataSource 深度(已经是最新层)
 *   - 拿不到更深层(列字段全是 'X' 不带 '[]',但已经在最深层)
 *
 * 返回 { expanded, extended, sourcePath }:
 *   - expanded: 推断后的 dataSource(可能与原值相同)
 *   - extended: 是否实际触发了延伸(用于决定要不要发警告)
 *   - sourcePath: 触发延伸的源 path(供警告说明)
 */
function autoExpandDataSource(
  declared: string,
  control: TableControl,
): { expanded: string; extended: boolean; sourcePath?: string } {
  if (!declared) return { expanded: declared, extended: false }
  const declaredSegs = parseDataSourceToSegs(declared)
  if (declaredSegs.length === 0) return { expanded: declared, extended: false }
  const root = declaredSegs[0]
  if (!root) return { expanded: declared, extended: false }
  const declaredDepth = countBrackets(declaredSegs)

  const allPaths = collectAllBindingPaths(control)
  if (allPaths.length === 0) return { expanded: declared, extended: false }

  // 找以 root 开头的最深 column path
  let longestSegs: string[] | null = null
  let sourcePath: string | undefined
  for (const p of allPaths) {
    if (!p) continue
    const segs = parseDataSourceToSegs(p)
    if (segs.length === 0) continue
    if (segs[0] !== root) continue  // 多根,跳过
    const d = countBrackets(segs)
    if (!longestSegs || d > countBrackets(longestSegs)) {
      longestSegs = segs
      sourcePath = p
    }
  }

  if (!longestSegs) return { expanded: declared, extended: false }
  const longestDepth = countBrackets(longestSegs)
  if (longestDepth <= declaredDepth) {
    return { expanded: declared, extended: false }
  }

  // 拼回:column path 去掉最后一段(leaf 字段名)
  const newSegs = longestSegs.slice(0, -1)
  const lastSeg = newSegs[newSegs.length - 1]
  if (lastSeg !== '[]') {
    newSegs.push('[]')  // 该层是对象,需要 '[]' 展开成多行
  }

  return {
    expanded: segsToPath(newSegs),
    extended: true,
    sourcePath,
  }
}

/**
 * ★ 2026-10-16 第十轮:沿 dataSource 路径(如 `ReportItems[].TestRecord[]`)把嵌套数组
 *   摊成 FlatRow[]。语义:
 *   - 每层遇到 `[]` → 展开该层数组,逐项 push FlatRow
 *   - 中间层 missing(字段不存在)→ 终止 walker,push DATASOURCE_PATH_BROKEN 警告,return 空
 *   - 中间层是空数组 → 仍 emit 1 行(row=null marker),让用户能看到「父级 sticky」行
 *   - dataSource 路径无 `[]`(标量)→ return 空(由调用方走老 resolveBinding 逻辑)
 *   - dataSource 为空 / 解析失败 → 走老逻辑(resolveRows 已发警告)
 *
 * @param path  dataSource 路径(可能含 0..N 个 `[]` 段)
 * @param data  业务数据根
 * @param warnings  警告列表(append-only)
 * @param controlId  警告归属 control id
 */
export function expandDataSource(
  path: string,
  data: Record<string, unknown>,
  warnings: RenderWarning[],
  controlId: string,
): FlatRow[] {
  if (!path) return []
  // 简单路径分割:按 . 和 [] 切,但保留 [] 作为一段
  // 例:`ReportItems[].TestRecord[]` → ['ReportItems', '[]', 'TestRecord', '[]']
  const segs: string[] = []
  let cur = ''
  for (let i = 0; i < path.length; i++) {
    const ch = path[i]
    if (ch === '.') {
      if (cur) { segs.push(cur); cur = '' }
    } else if (ch === '[' && path[i + 1] === ']') {
      if (cur) { segs.push(cur); cur = '' }
      segs.push('[]')
      i++ // skip ']'
    } else {
      cur += ch
    }
  }
  if (cur) segs.push(cur)

  // dataSource 必须含至少一个 `[]`(否则不是数据表数据源,走老逻辑)
  if (!segs.includes('[]')) return []

  // 用 path[0] 作为根标识符(从 data 取);其余段按顺序走
  const root = segs[0]
  if (!root) return []
  // data 可能为 undefined(ctx={} 没传 data),按 dataSource 不存在处理
  if (!data) return []
  const rootVal = data[root]
  if (rootVal === undefined) {
    // data 根里没有这个字段,走老 resolveRows 路径(它会发 DATASOURCE_EMPTY)
    return []
  }

  // 栈式 DFS 展开
  type Frame = {
    segIdx: number
    current: unknown
    parentRows: unknown[]
    parentIndexes: (number | null)[]
    pathSoFar: string
  }
  const leaves: FlatRow[] = []
  const stack: Frame[] = [{
    segIdx: 1, // segs[0] 已是根,从 segs[1] 开始走
    current: rootVal,
    parentRows: [],
    parentIndexes: [],
    pathSoFar: root,
  }]

  while (stack.length > 0) {
    const frame = stack.pop()!
    if (frame.segIdx >= segs.length) {
      // 走完所有段,emit leaf
      leaves.push({
        row: frame.current,
        parentRows: frame.parentRows,
        parentIndexes: frame.parentIndexes,
        path: frame.pathSoFar,
      })
      continue
    }
    const seg = segs[frame.segIdx]
    if (seg === '[]') {
      // 展开当前数组
      if (!Array.isArray(frame.current)) {
        // 当前不是数组,但要展开 → 字段不存在或不是数组,警告并终止此帧
        warnings.push({
          code: 'DATASOURCE_PATH_BROKEN',
          message: `表格数据源 "${path}" 在 "${frame.pathSoFar}" 处中断(期望数组,实际为 ${frame.current === null ? 'null' : typeof frame.current},或字段不存在)`,
          controlId,
        })
        continue
      }
      if (frame.current.length === 0) {
        // 空数组 → emit 1 行 null marker,parentRows 保留(用户要的「显示一行空」)
        leaves.push({
          row: null,
          parentRows: frame.parentRows,
          parentIndexes: frame.parentIndexes,
          path: frame.pathSoFar + '[]',
        })
        continue
      }
      // 正常展开,逐项 push 到 stack
      // ★ 关键:parentRows 推入「项本身」,不是数组。
      //   例:dataSource=ReportItems[].TestRecord[],逐层:ReportItems→ReportItem→TestRecord
      //   对 TestRecord[i] 来说,parentRows[0] = ReportItem[k](是父级对象,不是数组)
      //   这样 resolveBinding('ReportItems[].AnalysisItem') 走 parentRows[0].AnalysisItem
      //   就能拿到本 TestRecord 所属 ReportItem 的 AnalysisItem(sticky 重复)。
      //   修前:parentRows[0] = ReportItems 数组 → AnalysisItem 在数组上没有 → undefined
      for (let i = frame.current.length - 1; i >= 0; i--) {
        const item = frame.current[i]
        const itemPath = `${frame.pathSoFar}[${i}]`
        stack.push({
          segIdx: frame.segIdx + 1,
          current: item,
          parentRows: [...frame.parentRows, item],
          parentIndexes: [...frame.parentIndexes, i],
          pathSoFar: itemPath,
        })
      }
    } else {
      // 普通段:.X
      if (frame.current === null || frame.current === undefined) {
        // 中间层是 null/undefined,无法继续走 .X,终止
        warnings.push({
          code: 'DATASOURCE_PATH_BROKEN',
          message: `表格数据源 "${path}" 在 "${frame.pathSoFar}" 处中断(中间层是 ${frame.current === null ? 'null' : 'undefined'},无法访问 .${seg})`,
          controlId,
        })
        continue
      }
      const rec = frame.current as Record<string, unknown>
      if (!(seg in rec)) {
        warnings.push({
          code: 'DATASOURCE_PATH_BROKEN',
          message: `表格数据源 "${path}" 在 "${frame.pathSoFar}" 处中断(字段 "${seg}" 不存在)`,
          controlId,
        })
        continue
      }
      stack.push({
        segIdx: frame.segIdx + 1,
        current: rec[seg],
        parentRows: frame.parentRows,
        parentIndexes: frame.parentIndexes,
        pathSoFar: `${frame.pathSoFar}.${seg}`,
      })
    }
  }

  return leaves
}

/**
 * 取出表格的数据行。
 * mergeSheets（§9.2.1a 多单合并）：dataSource 解析出的若干数组会被**扁平拼接**成一条连续行流，
 * 使多张单据一次连续打印，而不是各自起新页。
 */
function embeddedRows(control: TableControl): Array<Record<string, unknown>> {
  if (Array.isArray(control.data) && control.data.length > 0) {
    const out: Array<Record<string, unknown>> = []
    for (const item of control.data) {
      const rec = asRecord(item)
      if (rec) out.push(rec)
    }
    return out
  }
  return []
}

function resolveRows(
  control: TableControl,
  ctx: EvalContext,
  warnings: RenderWarning[],
): FlatRow[] {
  const declaredPath = control.dataSource?.trim()
  let path = declaredPath
  let autoExpanded = false
  const embedded = embeddedRows(control)

  // 「导入数据」场景：模板落地时显式把 dataSource 写成 "__embedded__"，
  // 引擎见此值直接吃 control.data，不再尝试解析业务数据。
  if (path === '__embedded__') {
    // 动态列嵌套数组下钻时,物化器会把「父级链」随行数据一起传下来(dataParents),
    // 行内形如 `stabilityTestItems[].itemSeq` 的父级绝对路径靠它 sticky 解析。
    const parents = Array.isArray(control.dataParents) ? control.dataParents : null
    const rows: FlatRow[] = []
    ;(control.data ?? []).forEach((item, i) => {
      const rec = asRecord(item)
      if (!rec) return
      rows.push({
        row: rec,
        parentRows: parents?.[i] ?? [],
        parentIndexes: [],
        path: '__embedded__',
      })
    })
    if (rows.length === 0) {
      warnings.push({
        code: 'DATASOURCE_EMPTY',
        message: '表格 dataSource="__embedded__" 但未提供内嵌数据',
        controlId: control.id,
      })
    }
    return rows
  }

  // ★ 第十轮 v2:dataSource 自动展开(由列字段推断最深 `[]` 链)
  //   老模板 'ReportItems' + 列字段 'ReportItems[].TestRecord[].X' → 自动延展为
  //   'ReportItems[].TestRecord[]',免去手动改模板
  // 边界:仅当 ctx.data 存在且 dataSource 根在 data 里时,才走 auto-expand。
  //   否则走老 embedded 兜底(测试场景常传空 ctx + 内嵌 control.data)。
  if (path && path !== '__embedded__' && ctx.data) {
    const declaredSegs = parseDataSourceToSegs(path)
    const root = declaredSegs[0]
    if (root && ctx.data[root] !== undefined) {
      const auto = autoExpandDataSource(path, control)
      if (auto.extended && auto.expanded !== path) {
        path = auto.expanded
        autoExpanded = true
        warnings.push({
          code: 'DATASOURCE_AUTO_EXPANDED',
          message: `表格 dataSource 自动从 "${declaredPath}" 延伸为 "${path}"(由列字段 "${auto.sourcePath}" 推断)`,
          controlId: control.id,
        })
      }
    }
  }

  if (path) {
    // ★ 第十轮:dataSource 含 `[]` 走 expandDataSource(嵌套数组行扩展)
    if (path.includes('[]')) {
      const flatRows = expandDataSource(path, ctx.data, warnings, control.id)
      if (flatRows.length > 0) return flatRows
      // ★ 第十轮 v2:自动展开走不通(老数据无中间层)→ 退回 declaredPath + 软降级
      //   例:declaredPath='ReportItems'(3 行),扩展后 'ReportItems[].TestRecord[]'
      //   走 expandDataSource → 0 行 + DATASOURCE_PATH_BROKEN(老数据无 TestRecord)
      //   软降级:用 declaredPath 走老 resolveBinding,3 行 + TestRecord 列空
      if (autoExpanded && declaredPath && declaredPath !== path) {
        warnings.push({
          code: 'DATASOURCE_AUTO_FALLBACK',
          message: `表格自动展开 "${path}" 走不通(老数据无对应中间层),降级回原 dataSource "${declaredPath}"`,
          controlId: control.id,
        })
        path = declaredPath  // 退回老路径
        // 注意:不 return,继续走下面老 resolveBinding 路径
      } else {
        // 展开数据没产出(走不通或非数组),落到下面老逻辑
      }
    }

    const raw = resolveBinding(path, ctx)
    if (raw === null || raw === undefined) {
      // 业务数据里找不到 dataSource 指向的字段：回退到 control.data（兼容老模板/导入场景），
      // 没有内嵌数据再告警，避免新模型下沉默地丢失可见的明细行。
      if (embedded.length) {
        return embedded.map((r) => ({ row: r, parentRows: [], parentIndexes: [], path: '__fallback_embedded__' }))
      }
      warnings.push({
        code: 'DATASOURCE_EMPTY',
        message: `表格数据源 "${path}" 在数据中不存在`,
        controlId: control.id,
      })
      return []
    }

    if (!Array.isArray(raw)) {
      if (embedded.length) {
        return embedded.map((r) => ({ row: r, parentRows: [], parentIndexes: [], path: '__fallback_embedded__' }))
      }
      warnings.push({
        code: 'DATASOURCE_NOT_ARRAY',
        message: `表格数据源 "${path}" 不是数组（实际为 ${typeof raw}）`,
        controlId: control.id,
      })
      return []
    }

    const merge = control.options?.mergeSheets ?? false
    const out: FlatRow[] = []
    for (const item of raw) {
      if (Array.isArray(item)) {
        // 多单合并：嵌套数组扁平化；未开启合并时忽略嵌套数组（避免打出乱序内容）
        if (merge) {
          for (const sub of item) {
            const rec = asRecord(sub)
            if (rec) out.push({ row: rec, parentRows: [], parentIndexes: [], path: `${path}[merge]` })
          }
        }
        continue
      }
      const rec = asRecord(item)
      if (rec) out.push({ row: rec, parentRows: [], parentIndexes: [], path: path })
    }

    if (out.length === 0) {
      // dataSource 解析为空数组：回退到 control.data（兼容老模板/导入场景）
      if (embedded.length) {
        return embedded.map((r) => ({ row: r, parentRows: [], parentIndexes: [], path: '__fallback_embedded__' }))
      }
      warnings.push({
        code: 'DATASOURCE_EMPTY',
        message: `表格数据源 "${path}" 为空数组`,
        controlId: control.id,
      })
    }
    return out
  }

  // dataSource 未设置：老模板/导入数据场景靠 control.data 吃饭，回退到内嵌行；
  // 与上一版"完全静默 fallback"的差异：现在仅在没有内嵌数据时告警，且告警带 DATASOURCE_MISSING
  // 让用户/排错脚本能区分"模板忘了绑数据源"与"模板根本没数据"。
  if (embedded.length === 0) {
    warnings.push({
      code: 'DATASOURCE_MISSING',
      message: '表格未设置 dataSource（导入数据场景请显式写 "__embedded__"）',
      controlId: control.id,
    })
  }
  return embedded.map((r) => ({ row: r, parentRows: [], parentIndexes: [], path: '__no_datasource__' }))
}

/* ------------------------------- 列宽归一化 ------------------------------ */

/** 把列的相对宽度按控件实际宽度等比归一，保证列宽之和 === 表格宽度 */
export function normalizeColumnWidths(columns: TableColumn[], totalWidth: number): number[] {
  const sum = columns.reduce((s, c) => s + (c.width > 0 ? c.width : 0), 0)
  if (sum <= 0) {
    const even = totalWidth / Math.max(1, columns.length)
    return columns.map(() => even)
  }
  return columns.map((c) => ((c.width > 0 ? c.width : 0) / sum) * totalWidth)
}

/* ------------------------------- 单元格取值 ------------------------------ */

function interp(src: string, ctx: EvalContext, errors: string[]): string {
  const r = interpolate(src, ctx)
  errors.push(...r.errors)
  return r.text
}

/**
 * 数据行单元格取值。
 *
 * Plan B 步骤 3/5：仅走 v2 segments。cell.segments 由 buildDesignGrid 在出口处
 * 走 migrateCell 兜底派生（老 schema text/field/expression 残留 → segments 单源），
 * 故本函数可安全**只读 segments** 无需双链路口令。
 *
 * 聚合 token 短路：单 text 段且值为 `{{#xxx}}` 时返回 '' 让 buildFooterRow 接管。
 */
function dataCellText(
  cell: TableCell,
  col: TableColumn | undefined,
  ctx: EvalContext,
  errors: string[],
  svgLookup?: (segIdx: number, path: string, value: string, format?: CellFormat) => string | undefined,
): { text: string; parts: RenderPart[] } {
  if (cell.segments && cell.segments.length) {
    // ★ Bug7 修复：单 text 段且为聚合 token → 短路返回 ''，让 buildFooterRow 接管
    if (
      cell.segments.length === 1 &&
      cell.segments[0]!.kind === 'text' &&
      isAggToken(cell.segments[0]!.value)
    ) {
      return { text: '', parts: [] }
    }
    const r = resolveSegments(cell.segments, ctx, {
      fallbackFormat: cell.format ?? col?.format,
      svgLookup,
    })
    errors.push(...r.errors)
    return { text: r.text, parts: r.parts }
  }
  // 无 segments = 用户主动清空（buildDesignGrid 已跑过 migrateCell），按空串返回
  return { text: '', parts: [] }
}

/**
 * 表头 / 静态行取值。优先级与数据行对齐：单元格 expression > 单元格 field > 单元格字面量 > 列 field。
 * - 支持 {{}} 插值（如"合计：{{order.total}}"、"第 {{page}} 页"）；
 * - 也支持字段绑定（order.no）：经 resolveBinding 解析主表标量字段；
 * - 无任何标记的字面量文字原样输出（即"普通文本"约定）。
 */
function staticCellText(
  cell: TableCell,
  col: TableColumn | undefined,
  fallback: string,
  ctx: EvalContext,
  errors: string[],
  svgLookup?: (segIdx: number, path: string, value: string, format?: CellFormat) => string | undefined,
): { text: string; parts: RenderPart[] } {
  // Plan B 步骤 3/5：仅走 v2 segments（cell.segments 由 buildDesignGrid migrateCell 兜底派生）
  if (cell.segments && cell.segments.length) {
    // ★ Bug7 修复：单 text 段且为聚合 token → 短路返回 ''，让 buildFooterRow 接管
    if (
      cell.segments.length === 1 &&
      cell.segments[0]!.kind === 'text' &&
      isAggToken(cell.segments[0]!.value)
    ) {
      return { text: '', parts: [] }
    }
    const r = resolveSegments(cell.segments, ctx, {
      fallbackFormat: cell.format ?? col?.format,
      svgLookup,
    })
    errors.push(...r.errors)
    return { text: r.text, parts: r.parts }
  }
  // 布局网格正文行（emptyRow）→ 用列配置派生单段，让 col.field / col.expression 仍生效
  if (col?.field) {
    return {
      text: formatCellValue(resolveBinding(col.field, ctx), col?.format),
      parts: [],
    }
  }
  if (col?.expression) {
    return { text: interp(col.expression, ctx, errors), parts: [] }
  }
  if (!fallback) return { text: '', parts: [] }
  return { text: interp(fallback, ctx, errors), parts: [] }
}

/** 聚合值显示：整数不带小数，小数保留两位，统一加千分位 */
function formatAggregate(v: number): string {
  return Number.isInteger(v) ? FILTERS.number!(v, 0) : FILTERS.number!(v, 2)
}

/* ---------------------------- 单元格 → 渲染单元格 --------------------------- */

/** 与 cells[] 一一对应的几何（含 colSpan 合并后的宽度），供行高测量使用 */
interface RowGeometry {
  widths: number[]
  pads: number[]
}

interface BuiltRow {
  cells: RenderCell[]
  geo: RowGeometry
}

/** 把设计期样式盖到渲染单元格上（只覆盖显式设置过的项，未设置的保留 kind 默认值） */
function applyCellStyle(
  base: RenderCell,
  control: TableControl,
  col: TableColumn | undefined,
  cell: TableCell,
  kind: DesignRowKind,
): RenderCell {
  const s = resolveCellStyleFor(control, col, cell, kind)
  const out: RenderCell = { ...base }
  if (s.align) out.align = s.align
  if (s.backgroundColor) out.background = s.backgroundColor
  if (s.bold !== undefined) out.bold = s.bold
  if (s.fontSize !== undefined) out.fontSize = s.fontSize
  if (s.fontFamily) out.fontFamily = s.fontFamily
  if (s.italic !== undefined) out.italic = s.italic
  if (s.underline !== undefined) out.underline = s.underline
  if (s.color) out.color = s.color
  if (s.valign) out.valign = s.valign
  if (s.diagonal) out.diagonal = s.diagonal
  if (cell.textOverflow) out.textOverflow = cell.textOverflow
  return out
}

/**
 * 摊平一行设计期单元格：处理 colSpan / rowSpan（合并宽度、跳过被吞掉的格），
 * 同时产出与渲染单元格对齐的宽度 / 内边距数组，让行高测量吃到真实可用宽度。
 *
 * @param spanRow 本行各列的合并布局（computeSpanLayout 已算好）：skip=true 的格被上方/左侧
 *   合并吞掉，这里直接跳过；colSpan/rowSpan 作为本格的有效跨度。
 */
function layoutDesignRow(
  rowCells: TableCell[],
  spanRow: CellSpan[],
  columns: TableColumn[],
  columnWidths: number[],
  colCount: number,
  make: (cell: TableCell, col: TableColumn | undefined, colIndex: number) => RenderCell,
): BuiltRow {
  const cells: RenderCell[] = []
  const widths: number[] = []
  const pads: number[] = []
  let c = 0
  while (c < colCount) {
    if (spanRow[c]?.skip) {
      c++
      continue
    }
    const cell = rowCells[c] ?? {}
    const span = Math.max(1, spanRow[c]!.colSpan)
    const col = columns[c]
    let w = 0
    for (let k = 0; k < span; k++) w += columnWidths[c + k] ?? 0
    const rc = make(cell, col, c)
    if (span > 1) rc.colSpan = span
    if (spanRow[c]!.rowSpan > 1) rc.rowSpan = spanRow[c]!.rowSpan
    cells.push(rc)
    widths.push(w)
    pads.push(col?.cellPadding ?? DEFAULT_CELL_PADDING)
    c += span
  }
  return { cells, geo: { widths, pads } }
}

/* -------------------------------- 行高测量 ------------------------------- */

/** 行测量结果 */
interface MeasuredRowSize {
  /** tr height（预算 / 切片用） */
  height: number
  /** 内容高（mm，含上下内边距，不含单元格边框）—— 见 RenderRow.contentHeight */
  contentHeight: number
}

function measureRowHeight(
  { cells, geo }: BuiltRow,
  control: TableControl,
  measurer: TextMeasurer,
  naturalDims?: Map<string, NaturalCodeDims>,
  warnings?: RenderWarning[],
  isHeader = false,
): MeasuredRowSize {
  const mode = control.options?.rowHeightMode ?? 'auto'
  if (mode === 'fixed') {
    // ★ 2026-10-28 行高压缩：
    //   表头行 → max(NATURAL_H, rowHeight)：不压缩，保持可读
    //   数据/统计行 → max(MIN_ROW_HEIGHT_FIXED, rowHeight)：可压缩到 3mm
    //   行高 < NATURAL_H 时 renderer 通过 compactCellStyle 缩内容，td 不再撑高 tr height。
    //   contentHeight 仍记录真实内容高（不含边框）：固定行高可能被内容撑破，
    //   sliceTable 用它还原浏览器真实占高。
    const userH = control.options?.rowHeight ?? 8
    const rowH = Math.max(isHeader ? NATURAL_H : MIN_ROW_HEIGHT_FIXED, userH)
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i]!
      // ★ textOverflow='shrink'：固定行高模式下二分字号，把文本压进行高
      if (c.textOverflow === 'shrink') {
        shrinkCellTextToFit(c, geo.widths[i] ?? 0, geo.pads[i] ?? DEFAULT_CELL_PADDING, measurer, rowH)
      }
      // clip 渲染器按行高裁切，这里把裁切高度下发给渲染层
      if (c.textOverflow === 'clip') {
        c.clipHeightMm = rowH
      }
    }
    return {
      height: rowH,
      // ★ shrink 文本按单行计高（渲染端不折行），避免预算按折行高虚增
      contentHeight: measureRowContentHeight({ cells, geo }, measurer, naturalDims, warnings, control.id, rowH, true),
    }
  }

  const contentHeight = measureRowContentHeight({ cells, geo }, measurer, naturalDims, warnings, control.id)
  return { height: Math.max(MIN_ROW_HEIGHT, contentHeight), contentHeight }
}

/**
 * ★ 固定行高 + textOverflow='shrink'：字号自适应「单行放下」。
 *
 * 用户在固定行高的单元格选「缩小字体」时，期望整段值不换行、字号自动变小塞进单元格宽度；
 * 旧实现只按折行后的高度二分字号 —— 字号虽然变小，但文本仍会折成两行：
 * 预览里 td 被两行内容撑高，把下方控件挤开。新语义：
 *
 * 1. 宽度：按自动换行规则测量，折行数 ≤ 文本显式换行行数（即没有任何自动折行）
 * 2. 高度：行盒高 ≤ 行内容区高（单行字号也不能高过行高）
 * 两者同时满足的最大字号（≤ 基础字号 / 单元格显式字号），最低 2pt。
 * 2pt 仍放不下 → 按 2pt 输出，由单元格 overflow:hidden 水平裁切，**仍不折行**。
 */
function shrinkCellTextToFit(
  cell: RenderCell,
  widthMm: number,
  padMm: number,
  measurer: TextMeasurer,
  rowHeightMm: number,
): void {
  const text = cell.text ?? ''
  if (!text) return
  const availW = Math.max(1, widthMm - padMm * 2)
  const availH = Math.max(0.5, rowHeightMm - CELL_PADDING_Y * 2)
  const explicitLines = Math.max(1, text.split(/\r\n|\r|\n/).length)
  const measureAt = (fontSize: number): { lines: number; heightMm: number } =>
    measurer.measure(text, {
      fontSize,
      fontWeight: cell.bold ? 'bold' : 'normal',
      widthMm: availW,
    })
  // ★ 单行适配：只要出现自动折行（lines > 显式换行行数）就视为该字号放不下
  const fits = (fontSize: number): boolean => {
    const m = measureAt(fontSize)
    return m.lines <= explicitLines && m.heightMm <= availH
  }
  const base = cell.fontSize ?? TABLE_FONT_SIZE
  if (fits(base)) return
  const MIN_FONT = 2
  if (!fits(MIN_FONT)) {
    cell.fontSize = MIN_FONT
    return
  }
  let lo = MIN_FONT
  let hi = base
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2
    if (fits(mid)) lo = mid
    else hi = mid
  }
  cell.fontSize = Math.max(MIN_FONT, Math.floor(lo * 10) / 10)
}

/** measureCellContentHeight 的可选上限（固定行高 / rowSpan 合并组 clamp 用） */
interface CellMeasureLimits {
  /** 非文本 part（svg/image）允许的最大高度（mm）；超出时写 meta.clampedW/H */
  maxPartHeightMm?: number
  /** clip 模式的内容高上限（mm，含内边距） */
  clipHeightMm?: number
  /**
   * shrink 模式（固定行高）文本按单行计高：渲染层禁止自动换行（white-space:pre），
   * 实际占高 = 显式换行行数 × 行高，不能按折行后高度记账，否则分页预算偏大。
   */
  shrinkTextSingleLine?: boolean
}

/** 真实内容高（不含单元格边框）= max(文本高, 段级形态高) + 上下内边距 */
function measureRowContentHeight(
  { cells, geo }: BuiltRow,
  measurer: TextMeasurer,
  naturalDims?: Map<string, NaturalCodeDims>,
  warnings?: RenderWarning[],
  controlId?: string,
  clipToRowHeightMm?: number,
  shrinkSingleLine = false,
): number {
  let maxH = 0
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i]!
    const limits: CellMeasureLimits | undefined =
      (cell.textOverflow === 'clip' && clipToRowHeightMm !== undefined) ||
      (cell.textOverflow === 'shrink' && shrinkSingleLine)
        ? {
            clipHeightMm:
              cell.textOverflow === 'clip' ? clipToRowHeightMm : undefined,
            shrinkTextSingleLine: cell.textOverflow === 'shrink' && shrinkSingleLine,
          }
        : undefined
    const h = measureCellContentHeight(
      cell,
      geo.widths[i] ?? 0,
      geo.pads[i] ?? DEFAULT_CELL_PADDING,
      measurer,
      naturalDims,
      warnings,
      controlId,
      limits,
    )
    if (h > maxH) maxH = h
  }
  return maxH
}

/** 单个 cell 的内容高（含上下内边距，不含边框）。rowSpan 展开与行高测量共用。 */
function measureCellContentHeight(
  cell: RenderCell,
  widthMm: number,
  padMm: number,
  measurer: TextMeasurer,
  naturalDims?: Map<string, NaturalCodeDims>,
  warnings?: RenderWarning[],
  controlId?: string,
  limits?: CellMeasureLimits,
): number {
  const avail = Math.max(1, widthMm - padMm * 2)
  const { heightMm } = measurer.measure(cell.text ?? '', {
    fontSize: cell.fontSize ?? TABLE_FONT_SIZE,
    fontWeight: cell.bold ? 'bold' : 'normal',
    widthMm: avail,
    // ★ shrink（固定行高）：渲染端 white-space:pre 不折行，按单行/显式换行记账
    ...(limits?.shrinkTextSingleLine ? { wrap: false } : {}),
  })
  // ★ 段级形态高度:非 text part(qrcode/barcode/image)按 display.heightMm 决定。
  // resolveSegments 已按 format kind 给合理默认(qrcode=15mm/barcode=25mm/image=15mm),
  // 用户显式设置会覆盖。这里不再兜底 fontSize 公式 —— 老公式 13.5mm 不够 SVG 真实尺寸。
  let cellPartH = 0
  for (const p of cell.parts ?? []) {
    if (p.kind === 'text') continue
    const display = p.meta?.display
    let partH: number | undefined
    // 优先级 1:用户显式设了 heightMm → 直接用(向后兼容 PR-A 行为)。
    if (display?.heightMm !== undefined) {
      partH = display.heightMm
    } else if (naturalDims && p.meta?.field) {
      // 优先级 2:naturalDims 缓存可用 → 按 aspect + clampedWidth 算行高(PR-C.5 新)。
      //   cache hit → 直接用;cache miss → ensureCodeNaturalDimsSync 同步补码
      //   补码成功 → 用 + CODE_NATURAL_DIMS_RUNTIME_FALLBACK 警告
      //   补码失败 → 走 display.heightMm 兜底 + CODE_NATURAL_DIMS_FAILED 警告
      //   userWidth > colWidth → 静默 clamp(避免 CSS 隐式压缩导致 Bug A 复发)
      partH = computePartHeightFromNaturalDims(
        p, avail, widthMm, naturalDims, warnings, controlId,
      )
    }
    // 优先级 3:无 naturalDims 缓存 / 无 userWidth 设值 → 用 display.heightMm 兜底
    if (partH === undefined) partH = display?.heightMm ?? 0
    // ★ 固定行高 + rowSpan：把形态段 clamp 进合并组，避免撑高行
    if (limits?.maxPartHeightMm !== undefined) {
      clampPartHeight(p, limits.maxPartHeightMm)
      const clampedH = effectivePartSize(p).h
      partH = clampedH !== undefined ? clampedH : Math.min(partH, limits.maxPartHeightMm)
    }
    if (partH > cellPartH) cellPartH = partH
  }
  const raw = Math.max(heightMm, cellPartH) + CELL_PADDING_Y * 2
  // ★ clip：内容高按行高封顶，切片预算不再为被裁内容预留空间
  return limits?.clipHeightMm !== undefined ? Math.min(raw, limits.clipHeightMm) : raw
}

/** 段级形态最小几何（与 renderer 输出优先级一致，用于 clamp 计算） */
interface PartMetaLike {
  display?: { widthMm?: number; heightMm?: number }
  computedW?: number
  computedH?: number
  aspect?: number
  clampedW?: number
  clampedH?: number
}

/** 读取 part 当前将被 renderer 输出的尺寸（clamp 前基准） */
function effectivePartSize(part: RenderPart): { w?: number; h?: number } {
  if (part.kind === 'text') return {}
  const meta = part.meta as PartMetaLike | undefined
  if (!meta) return {}
  if (meta.clampedW !== undefined || meta.clampedH !== undefined) {
    return { w: meta.clampedW, h: meta.clampedH }
  }
  const d = meta.display
  if (part.kind === 'image') return { w: d?.widthMm, h: d?.heightMm }
  // svg：userW&userH → computedW&computedH → 单维
  if (d?.widthMm !== undefined && d?.heightMm !== undefined) return { w: d.widthMm, h: d.heightMm }
  if (meta.computedW !== undefined && meta.computedH !== undefined) {
    return { w: meta.computedW, h: meta.computedH }
  }
  if (d?.widthMm !== undefined) return { w: d.widthMm }
  if (d?.heightMm !== undefined) return { h: d.heightMm }
  return {}
}

/**
 * 把 part 尺寸按同一比例 clamp 到 maxHmm，写 meta.clampedW/clampedH（只缩不放大）。
 * 以未 clamp 的有效尺寸为基准重复调用时结果稳定，不会二次缩放。
 */
function clampPartHeight(part: RenderPart, maxHmm: number): void {
  if (!(maxHmm > 0)) return
  if (part.kind === 'text') return
  const meta = part.meta as PartMetaLike | undefined
  if (!meta) return
  const baseMeta: PartMetaLike = { ...meta, clampedW: undefined, clampedH: undefined }
  const base = effectivePartSize({ ...part, meta: baseMeta } as RenderPart)
  let { w, h } = base
  if (h === undefined && w !== undefined && meta.aspect !== undefined && meta.aspect > 0) {
    h = w / meta.aspect
  }
  if (h === undefined || h <= maxHmm + 1e-6) return
  const k = maxHmm / h
  meta.clampedH = Math.round(maxHmm * 1000) / 1000
  if (w !== undefined) meta.clampedW = Math.round(w * k * 1000) / 1000
}

/** 从 RenderRow.cells（已按 colSpan/skip 压缩）推导与 cells 对齐的几何 */
function spanMetaFor(
  row: RenderRow,
  columnWidths: number[],
  columns: TableColumn[],
): SpanRowMeta {
  const cellColStarts: number[] = []
  const cellWidths: number[] = []
  const cellPads: number[] = []
  let col = 0
  for (const cell of row.cells) {
    const span = Math.max(1, Math.floor(cell.colSpan ?? 1))
    let w = 0
    for (let k = 0; k < span; k++) w += columnWidths[col + k] ?? 0
    cellColStarts.push(col)
    cellWidths.push(w)
    cellPads.push(columns[col]?.cellPadding ?? DEFAULT_CELL_PADDING)
    col += span
  }
  return { cellColStarts, cellWidths, cellPads }
}

/**
 * ★ 固定行高 + rowSpan 的"不展开"归一化。
 *
 * 用户语义：合并后的整块单元格行高 = 各合并行行高之和，**不再反过来改变行高**。
 * 因此固定行高模式（以及布局网格）下不跑 expandRowSpanHeights，而是：
 * 1) 把跨越行区边界的 rowSpan 收敛到剩余行数（ROWSPAN_TRUNCATED）
 * 2) 合并组高度 = Σ 行高 + (span−1)×边框，把组内 svg/image 段等比例 clamp
 *    （写 meta.clampedW/H，渲染器优先消费）——合并单元格内的二维码/条码不再撑高行
 * 3) 重算锚行 contentHeight：不再把合并单元格的内容高重复计到锚行上；
 *    文本等无法 clamp 的内容仍超出合并组时，把差额记到锚行，保证分页预算与 DOM 总高一致
 */
function normalizeFixedRowSpans(
  rows: RenderRow[],
  columnWidths: number[],
  columns: TableColumn[],
  measurer: TextMeasurer,
  naturalDims: Map<string, NaturalCodeDims> | undefined,
  warnings: RenderWarning[],
  controlId: string,
  borderMm: number,
  /** true = 固定行高模式：启用 textOverflow='shrink' 单行缩字号（auto 模式保持折行） */
  shrinkEnabled = false,
): void {
  if (rows.length === 0) return
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!
    const meta = spanMetaFor(row, columnWidths, columns)
    const remain = rows.length - r
    let maxContentH = 0
    for (let i = 0; i < row.cells.length; i++) {
      const cell = row.cells[i]!
      if (cell.consumed) continue
      const widthMm = meta.cellWidths[i] ?? 0
      const padMm = meta.cellPads[i] ?? DEFAULT_CELL_PADDING
      const declared = Math.max(1, Math.floor(cell.rowSpan ?? 1))
      let span = Math.min(declared, remain)
      if (span < declared) {
        warnings.push({
          code: 'ROWSPAN_TRUNCATED',
          message: `单元格 rowSpan=${declared} 超出所在行区剩余 ${remain} 行，已收敛为 ${span}。`,
          controlId,
        })
        row.cells[i] = span > 1 ? { ...cell, rowSpan: span } : { ...cell, rowSpan: undefined }
      }
      if (span > 1) {
        let groupH = 0
        for (let k = 0; k < span; k++) groupH += rows[r + k]!.height
        groupH += (span - 1) * borderMm
        if (shrinkEnabled && cell.textOverflow === 'shrink') {
          shrinkCellTextToFit(cell, widthMm, padMm, measurer, groupH)
        }
        const innerMax = Math.max(0.5, groupH - CELL_PADDING_Y * 2)
        const required = measureCellContentHeight(
          cell,
          widthMm,
          padMm,
          measurer,
          naturalDims,
          warnings,
          controlId,
          {
            maxPartHeightMm: innerMax,
            clipHeightMm: cell.textOverflow === 'clip' ? groupH : undefined,
            shrinkTextSingleLine: shrinkEnabled && cell.textOverflow === 'shrink',
          },
        )
        if (cell.textOverflow === 'clip') {
          row.cells[i] = { ...(row.cells[i] ?? cell), clipHeightMm: groupH }
        }
        // 文本仍高于合并组 → 浏览器会撑高该 rowspan 格；按差额记到锚行
        const excess = Math.max(0, required - groupH)
        if (row.height + excess > maxContentH) maxContentH = row.height + excess
        continue
      }
      // 普通单元格（含被收敛后 span=1 的格）
      if (cell.textOverflow === 'clip') {
        row.cells[i] = { ...(row.cells[i] ?? cell), clipHeightMm: row.height }
      }
      const h = measureCellContentHeight(
        cell,
        widthMm,
        padMm,
        measurer,
        naturalDims,
        warnings,
        controlId,
        cell.textOverflow === 'clip'
          ? { clipHeightMm: row.height }
          : cell.textOverflow === 'shrink' && shrinkEnabled
            ? { shrinkTextSingleLine: true }
            : undefined,
      )
      if (h > maxContentH) maxContentH = h
    }
    row.contentHeight = Math.max(maxContentH, CELL_PADDING_Y * 2)
  }
}

/**
 * 对一段行区（表头 / 正文 / 表尾）执行 rowSpan 高度展开。
 * 三段分开调用：跨段 rowSpan 会被收敛并告警（原生渲染器不支持跨段合并）。
 */
function expandRowSpansInModel(
  rows: RenderRow[],
  columnWidths: number[],
  columns: TableColumn[],
  measurer: TextMeasurer,
  naturalDims: Map<string, NaturalCodeDims> | undefined,
  warnings: RenderWarning[],
  controlId: string,
  borderMm: number,
): void {
  if (rows.length === 0) return
  const metas = rows.map((row) => spanMetaFor(row, columnWidths, columns))
  expandRowSpanHeights(
    rows,
    metas,
    (cell, widthMm, padMm) =>
      measureCellContentHeight(cell, widthMm, padMm, measurer, naturalDims, warnings, controlId),
    { borderMm, warnings, controlId },
  )
}

/**
 * ★ PR-C.5:按 naturalDims.aspect + clamped userWidth 算 part 高度。
 *
 * 行为契约:
 * - naturalDims cache hit → 用 aspect × clampedWidth(无 userWidth 时用 naturalWidthMm 兜底)
 * - naturalDims cache miss + sync补码成功 → 同上 + push CODE_NATURAL_DIMS_RUNTIME_FALLBACK 警告
 * - naturalDims cache miss + sync补码失败(bwip-js 抛错) → 返回 undefined,让 caller fallback
 * - userWidth > colWidth → 静默 clamp 到 colWidth - 4mm,不警告
 *
 * 返回 undefined 表示无法用 naturalDims 路径(让 caller 走兜底)
 */
function computePartHeightFromNaturalDims(
  part: RenderPart,
  colAvailMm: number,
  rawColWidthMm: number,
  naturalDims: Map<string, NaturalCodeDims>,
  warnings: RenderWarning[] | undefined,
  controlId: string | undefined,
): number | undefined {
  if (part.kind === 'image') {
    // image 暂无 aspect 概念(走 fitMode),PR-C 才接入。返回 undefined 让 caller 走 defaultDisplayForFormat
    return undefined
  }
  if (part.kind !== 'svg') return undefined
  const meta = part.meta
  if (!meta?.field) return undefined
  const fmtKind = meta.formatKind
  if (fmtKind !== 'barcode' && fmtKind !== 'qrcode') return undefined
  // 用最小化的 CellFormat 喂 makeCodeKey,只含 bcid/errorLevel/showText(其它字段非 cache key)
  const fmtLike = {
    kind: fmtKind,
    bcid: meta.bcid,
    errorLevel: meta.errorLevel,
    showText: meta.showText,
  } as Parameters<typeof makeCodeKey>[2]
  const value = meta.value ?? ''
  // ★ PR-C.5:cache miss 同步补码 —— 写回 cache + 警告
  const { dims, runtimeFallback } = ensureCodeNaturalDimsSync(
    meta.field, value, fmtLike, naturalDims,
  )
  if (runtimeFallback) {
    // cache miss 触发的同步补码(无论成功失败)—— 发警告
    if (dims && warnings) {
      warnings.push(makeRuntimeFallbackWarning(meta.field, controlId))
    } else if (!dims && warnings) {
      warnings.push(makeNaturalDimsFailedWarning(meta.field, controlId))
    }
  }
  if (!dims) {
    // 同步补码失败 → 让 caller fallback 到 display.heightMm 兜底
    return undefined
  }
  // ★ PR-C.5 clamp:userWidth 必须先 clamp 到列宽 - padding,避免 Bug A 复发
  // 注:clampUserWidthToColumn 内部再减一次 padding(默认 4mm),所以传原始 colWidth
  //   而不是 colAvail(已被 measureRowHeight 减过一次)。否则双重 padding → over-clamp。
  //   当前从 caller 拿不到原始 colWidth,只能让 caller 改传 —— 见 measureRowHeight 改法。
  const userW = meta.display?.widthMm
  const lockRatio = meta.display?.lockRatio ?? false
  const { actual: clampedW } = clampUserWidthToColumn(userW, rawColWidthMm, 4)
  // 计算行高:
  // - PR-D QR(新):scaleFactor 或 widthMm → 方形尺寸(mm) clamp 到 colWidth
  // - lockRatio=true + 设了 userWidth → clampedW / aspect
  // - lockRatio=true + 没设 userWidth → naturalWidthMm / aspect = naturalHeightMm
  // - lockRatio=false → naturalHeightMm(不按 aspect 推,renderer 撑满 cell)
  let computedH: number
  let computedW: number
  // ★ PR-D:QR cell 走「倍率」或「绝对 mm」,两边都收口到方形边长
  const qrSizeMm = fmtKind === 'qrcode' ? effectiveQrSizeMm(meta.display) : undefined
  if (qrSizeMm !== undefined) {
    const { actual: clampedSize } = clampUserWidthToColumn(qrSizeMm, rawColWidthMm, 4)
    computedW = clampedSize
    // ★ showText=true 时下方多一行文字，自然高度 = 宽度 × 1.2（aspect 已含该比例）
    computedH = clampedSize / Math.max(0.01, dims.aspect)
  } else if (lockRatio) {
    computedW = userW !== undefined ? clampedW : dims.naturalWidthMm
    computedH = computedW / Math.max(0.01, dims.aspect)
  } else {
    computedW = userW !== undefined ? clampedW : dims.naturalWidthMm
    computedH = dims.naturalHeightMm
  }
  // ★ PR-C:写回 part.meta,renderer 据此精确输出 style。
  //   cell.parts 由 segments.ts 在 buildTableModel 一次性创建,无跨 cell 共享引用 → 直接 mutate 安全
  meta.computedW = computedW
  meta.computedH = computedH
  meta.aspect = dims.aspect
  return computedH
}

/* -------------------------------- 建模 -------------------------------- */

export interface BuildTableOptions {
  control: TableControl
  ctx: EvalContext
  measurer: TextMeasurer
  /**
   * 表格宽度（mm）。协议 page.unit 可能是 in/pt，而测量器只认 mm，
   * 因此调用方必须把换算后的值传进来；缺省时按 control.width 已是 mm 处理。
   */
  widthMm?: number
  /** 表格高度（mm），仅布局网格算行数时用到 */
  heightMm?: number
  /**
   * 段级 SVG 缓存查找函数 —— 由 pagination-engine 在调用 buildTableModel 之前预生成。
   * 接受 (segIdx, path, value) → svg|undefined。
   * 命中后,resolveSegments 输出的占位 text:'' 被替换成 svg part。
   * 未传或未命中 → parts 保留 text 占位,渲染器输出空字符串(运行期未走预生成也能渲染)。
   *
   * 用 lookup 函数而非 Map:让 caller 自定 key 策略(同 cell 内 resolveSegments 的
   * segIdx 是 cell-local;caller 负责把它转成全局 key,例如 `${cellIdx}:${segIdx}:...`)。
   */
  svgLookup?: (segIdx: number, path: string, value: string, format?: CellFormat) => string | undefined
  /**
   * ★ PR-C.5:naturalDims 缓存 —— 由 pagination-engine 预生成 (path,value,bcid,errorLevel) →
   * NaturalCodeDims。measurer 在 cache miss 时同步补码,bwip-js 失败则 25mm 兜底。
   * 未传 → measurer 用 defaultDisplayForFormat.heightMm 兜底(向后兼容)。
   */
  naturalDims?: Map<string, NaturalCodeDims>
  /**
   * rowSpan 高度展开策略：
   * - 'expand'（默认）：锚点内容高差额均分到被跨行（原生渲染器依赖）
   * - 'model'：旧模型，仅写 rowSpan 属性不展开行高（兼容逃生）
   */
  rowSpanHeight?: RowSpanHeightMode
}

export function buildTableModel({
  control: controlIn,
  ctx,
  measurer,
  widthMm,
  heightMm,
  svgLookup,
  naturalDims,
  rowSpanHeight = 'expand',
}: BuildTableOptions): TableModel {
  const warnings: RenderWarning[] = []
  // 老模板兼容：列无 id 时运行时补齐（不写回持久化，详见 ensureColumnIds 注释）
  const control = ensureColumnIds(controlIn)
  const columns = control.columns ?? []
  const tableWidth = widthMm ?? control.width
  const tableHeight = heightMm ?? control.height
  const columnWidths = normalizeColumnWidths(columns, tableWidth)
  const errors: string[] = []

  // 设计期网格 = 内容与样式的唯一真理源（无 cells 的老模板由列配置瞬时推导）
  const grid = buildDesignGrid(control)
  const colCount = grid.colCount
  // 整张网格的合并布局（colSpan + rowSpan 一起算，设计 overlay 与运行期引擎共用同一份）
  const spanLayout = computeSpanLayout(grid.cells, grid.rowCount, colCount)

  const buildRowFrom = (
    rowCells: TableCell[],
    spanRow: CellSpan[],
    make: (cell: TableCell, col: TableColumn | undefined, colIndex: number) => RenderCell,
  ): BuiltRow => layoutDesignRow(rowCells, spanRow, columns, columnWidths, colCount, make)

  /* ── 表头行（支持多行表头） ── */
  const headerRows: RenderRow[] = []
  for (let r = 0; r < grid.headerRows; r++) {
    const built = buildRowFrom(grid.cells[r] ?? [], spanLayout[r]!, (cell, col) => {
      const t = staticCellText(cell, col, col?.title ?? '', ctx, errors, svgLookup)
      return applyCellStyle(
        {
          text: t.text,
          parts: t.parts.length ? t.parts : undefined,
          align: col?.headerAlign ?? col?.align ?? 'center',
          background: col?.headerBackgroundColor,
          bold: true,
        },
        control,
        col,
        cell,
        'header',
      )
    })
    const measured = measureRowHeight(built, control, measurer, naturalDims, warnings, true)
    headerRows.push({
      kind: 'header',
      height: measured.height * HEADER_ROW_FACTOR,
      contentHeight: measured.contentHeight,
      cells: built.cells,
    })
  }

  /** 静态行（布局网格正文 / 数据表静态尾行）：字面量 + 全局插值 */
  const buildStaticRow = (rowCells: TableCell[], height: number | undefined, spanRow: CellSpan[]): RenderRow => {
    const built = buildRowFrom(rowCells, spanRow, (cell, col) => {
      const t = staticCellText(cell, col, '', ctx, errors, svgLookup)
      return applyCellStyle(
        {
          text: t.text,
          parts: t.parts.length ? t.parts : undefined,
          align: col?.align ?? 'left',
        },
        control,
        col,
        cell,
        'static',
      )
    })
    // 即使行高来自设计网格（rowHeights / designRowHeights），也要测一次内容高：
    // 渲染时 td 边框可能把行撑高，sliceTable 需要 contentHeight 还原真实占高。
    const measured = measureRowHeight(built, control, measurer, naturalDims, warnings)
    return {
      kind: 'static',
      height: height ?? measured.height,
      contentHeight: measured.contentHeight,
      cells: built.cells,
    }
  }

  const flushErrors = (): void => {
    for (const message of new Set(errors)) {
      warnings.push({ code: 'EXPRESSION_ERROR', message, controlId: control.id })
    }
  }

  /* ── 布局网格：无数据源，行高与设计画布逐行对齐（§5.4） ── */
  const isLayoutGrid = !isDataTable(control)
  if (isLayoutGrid) {
    // 与设计期共用 designRowHeights：画布上是几毫米，打印就是几毫米
    const heights = designRowHeights(control, tableHeight)
    headerRows.forEach((row, i) => {
      row.height = heights[i] ?? row.height
    })
    const rows: RenderRow[] = []
    for (let r = grid.headerRows; r < grid.rowCount; r++) {
      rows.push(buildStaticRow(grid.cells[r] ?? [], heights[r], spanLayout[r]!))
    }
    // ★ 固定行高/布局网格：合并单元格不再反向撑高行。
    //   合并组高 = 各行高之和；组内 svg/image clamp 进组高，其余内容按需记入 contentHeight。
    if (rowSpanHeight === 'expand') {
      const fixedRows = (control.options?.rowHeightMode ?? 'auto') === 'fixed'
      normalizeFixedRowSpans(headerRows, columnWidths, columns, measurer, naturalDims, warnings, control.id, 0, fixedRows)
      normalizeFixedRowSpans(rows, columnWidths, columns, measurer, naturalDims, warnings, control.id, 0, fixedRows)
    }
    flushErrors()
    return {
      control,
      columns,
      columnWidths,
      headerRows,
      rows,
      footerRows: [],
      dataRows: [],
      parentRowsList: [],
      warnings,
      isLayoutGrid: true,
    }
  }

  /* ── 数据行 ── */
  // ★ 第十轮:resolveRows 返回 FlatRow[];拆成 dataRows(leaf Records,给 planRows / 聚合用)
  //   + parentRowsList(父级链,供 buildRow 注入 ctx.__parentRows)
  let flatRows = resolveRows(control, ctx, warnings)

  if (control.options?.skipEmptyRows) {
    const fields = columns.map((c) => c.field).filter((f): f is string => Boolean(f))
    // isEmptyRow 只看 leaf record,不影响 parent chain
    flatRows = flatRows.filter((fr) => !isEmptyRow(fr.row as Record<string, unknown>, fields))
  }

  const dataRows = flatRows.map((fr) => fr.row as Record<string, unknown>)
  const parentRowsList: unknown[][] = flatRows.map((fr) => fr.parentRows)
  // 动态列「嵌套数组下钻」带：行对象已平铺祖先字段（见 dynamic-columns.ts），
  // 标记后带 [] 的路径若首段在本行上，按「原数据源行」的老语义展开
  const rowFirstPaths =
    control.dataSource === '__embedded__' &&
    Array.isArray(control.dataParents) &&
    control.dataParents.length > 0

  const plans = planRows({ control, rows: dataRows, parentRowsList, ctx })

  /** 与列 1:1 对齐的行（组头 / 小计 / 合计）的测量几何 */
  const columnGeo: RowGeometry = {
    widths: columnWidths,
    pads: columns.map((c) => c.cellPadding ?? DEFAULT_CELL_PADDING),
  }

  // 数据样例行（模板）：决定每个数据行的取值方式与单元格样式
  const template = grid.cells[grid.headerRows] ?? []
  // 数据行由运行期逐条生成，跨行会跨越不同记录，语义不成立 → 强制模板行 rowSpan=1（colSpan 保留）
  const templateSpan: CellSpan[] = spanLayout[grid.headerRows]!.map((s) => ({ ...s, rowSpan: 1 }))

  const rows: RenderRow[] = plans.map((plan) => buildRow(plan))

  function buildRow(plan: RowPlan): RenderRow {
    if (plan.kind === 'group') {
      const text = plan.label ?? ''
      const cells: RenderCell[] = [
        { text, align: 'left', colSpan: colCount, bold: true, background: '#F5F7FA' },
      ]
      const measured = measureRowHeight(
        { cells, geo: { widths: [tableWidth], pads: [columnGeo.pads[0] ?? DEFAULT_CELL_PADDING] } },
        control,
        measurer,
        naturalDims,
        warnings,
      )
      return {
        kind: 'group',
        height: measured.height,
        contentHeight: measured.contentHeight,
        cells,
      }
    }

    if (plan.kind === 'subtotal' || plan.kind === 'summary') {
      const style =
        plan.kind === 'subtotal' ? control.options?.summaryRow?.subtotalStyle : undefined
      const cells = buildAggregateCells(plan.label ?? '小计', plan.aggregates ?? {}, style)
      const measured = measureRowHeight({ cells, geo: columnGeo }, control, measurer, naturalDims, warnings)
      return {
        kind: plan.kind,
        height: measured.height,
        contentHeight: measured.contentHeight,
        cells,
      }
    }

    // 数据行：内容与样式都由"数据样例行"模板驱动（含 colSpan 合并；rowSpan 强制为 1）
    // ★ 第十轮:从 parentRowsList 拿父级链,注入 ctx.__parentRows,让 resolveBinding 在 row context
    //   走 parent chain(父级 sticky / 本行 specific leaf)
    const rowCtx: EvalContext = {
      ...ctx,
      row: plan.row,
      rowIndex: plan.dataIndex ?? 0,
      __parentRows: parentRowsList[plan.dataIndex ?? 0],
      __rowFirstPaths: rowFirstPaths || undefined,
    }
    const built = buildRowFrom(template, templateSpan, (cell, col) => {
      const t = dataCellText(cell, col, rowCtx, errors, svgLookup)
      return applyCellStyle(
        {
          text: t.text,
          parts: t.parts.length ? t.parts : undefined,
          align: col?.align ?? 'left',
          background: col?.cellBackgroundColor,
        },
        control,
        col,
        cell,
        'data',
      )
    })
    // ★ PR-B:cell.hasCode + row.cantSplit 判定
    //   - cell 含 svg/image part → cell.hasCode=true
    //   - 行内全部 cell 都只有 svg/image(无 text part) → row.cantSplit=true
    //   - 行内含 text part → row.cantSplit=false(允许文字被切,barcode 不下移)
    let hasAnySvgCell = false
    let hasAnyTextCell = false
    const markedCells = built.cells.map((c) => {
      const parts = c.parts ?? []
      const hasSvg = parts.some((p) => p.kind === 'svg' || p.kind === 'image')
      const hasText = parts.some((p) => p.kind === 'text' && (p as { text: string }).text !== '')
      if (hasSvg) hasAnySvgCell = true
      if (hasText) hasAnyTextCell = true
      return hasSvg ? { ...c, hasCode: true as const } : c
    })
    // 仅纯 svg/image cell 触发行级 cantSplit;混排(text+svg)允许切
    const cantSplit = hasAnySvgCell && !hasAnyTextCell ? (true as const) : undefined
    const measured = measureRowHeight(built, control, measurer, naturalDims, warnings)
    return {
      kind: 'data',
      dataIndex: plan.dataIndex,
      height: measured.height,
      contentHeight: measured.contentHeight,
      cells: markedCells,
      cantSplit,
    }
  }

  /**
   * 合计行按列填值：第一列放标签，配置了聚合的列放数值，其余留空。
   * 若第一列本身就是聚合列，则标签退到"无处可放"，此时把标签并入该列前缀。
   * @param style 可选样式覆盖（如分组小计行自定义样式），只覆盖显式设置的项。
   */
  function buildAggregateCells(
    label: string,
    agg: Record<string, number>,
    style?: TableCellStyle,
  ): RenderCell[] {
    const applyStyle = (cell: RenderCell): RenderCell => {
      if (!style) return cell
      const out: RenderCell = { ...cell }
      if (style.bold !== undefined) out.bold = style.bold
      if (style.italic !== undefined) out.italic = style.italic
      if (style.underline !== undefined) out.underline = style.underline
      if (style.fontSize !== undefined) out.fontSize = style.fontSize
      if (style.fontFamily) out.fontFamily = style.fontFamily
      if (style.color) out.color = style.color
      if (style.backgroundColor) out.background = style.backgroundColor
      if (style.align) out.align = style.align
      if (style.valign) out.valign = style.valign
      return out
    }

    const cells: RenderCell[] = columns.map((c, i) => {
      const field = c.field
      const hit =
        field !== undefined && (field in agg ? field : stripPrefix(field) in agg ? stripPrefix(field) : null)
      if (hit) {
        return applyStyle({
          text: formatAggregate(agg[hit] ?? 0),
          align: c.align ?? 'right',
          bold: true,
        })
      }
      return applyStyle({
        text: i === 0 ? label : '',
        align: i === 0 ? 'left' : (c.align ?? 'left'),
        bold: true,
      })
    })
    if (cells.length === 0) {
      cells.push(applyStyle({ text: label, align: 'left', bold: true, colSpan: 1 }))
    }
    return cells
  }

  function stripPrefix(field: string): string {
    return field.includes('[].') ? field.slice(field.indexOf('[].') + 3) : field
  }

  /* ── 表尾块：聚合尾行（本页合计 / 总计 / 大写金额）+ 设计期静态尾行 ── */

  /**
   * 构建一行表尾（语义尾行）。若该静态行含聚合 token，则按列字段类型判断是否需要计算：
   * - 数值列 → 标记 isAgg + aggField，渲染期由切片器按本页/总计重算；
   * - 非数值列（字符串等）→ 不计算，渲染为空占位。
   * 首列的行名标签（"本页合计"/"总计"/"大写金额"）按普通静态文本处理。
   */
  /**
 * 从 cell 提取聚合 token（Plan B 步骤 3/5：仅走 v2 segments）。
 *
 * 老路径 cell.text 由 buildDesignGrid 的 migrateCell 兜底（聚合 token 跳过迁移，
 * cell.text 保留为 token 字符串）。但本函数仍只读 segments：seedSummaryTail 在
 * Commit 2 同时写 text + segments 保持双轨；为收口单源链路，parseAggTokenFromCell
 * 改为只走 segments。cell.text 字段保留在 schema（不进 undo / 不归一化），仅
 * 作为未来回退路径。
 */
function parseAggTokenFromCell(cell: TableCell): AggKind | null {
  return parseAggTokenFromSegments(cell.segments)
}

/** 单 text 段且值为聚合 token → 识别为该 token；其它形态返回 null */
function parseAggTokenFromSegments(segments: TableCell['segments']): AggKind | null {
  if (!segments || segments.length !== 1) return null
  const seg = segments[0]!
  if (seg.kind !== 'text') return null
  return parseAggToken(seg.value)
}

function buildFooterRow(rowCells: TableCell[], spanRow: CellSpan[]): RenderRow {
    // ★ Bug7 修复：聚合 token 既可能在 cell.text 里也可能在 cell.segments 里
    // segments 是单 text 段且为 agg token 时（v2 路径）也要识别
    const tokens = rowCells.map((c) => parseAggTokenFromCell(c))
    const hasToken = tokens.some((t) => t !== null)
    let fk: FooterKind = 'static'
    if (hasToken) {
      if (tokens.some((t) => t === 'pageCap' || t === 'totalCap')) fk = 'capital'
      else if (tokens.some((t) => t === 'totalSum' || t === 'totalAvg' || t === 'totalCount'))
        fk = 'grandTotal'
      else fk = 'pageSubtotal'
    }
    const built = buildRowFrom(rowCells, spanRow, (cell, col) => {
      const tk = parseAggTokenFromCell(cell)
      if (tk) {
        const field = stripItems(col?.field)
        // Bug10 修复：count token（pageCount/totalCount）只算行数、不依赖列字段类型，
        // 不应该被「非数值列」分支吞掉。其它 token（sum/avg/cap）才需要数值列。
        const isCountToken = tk === 'pageCount' || tk === 'totalCount'
        const numeric = columnAggregatable(col, dataRows[0])
        if ((numeric && field) || isCountToken) {
        return applyCellStyle(
          {
            text: '',
            align: col?.align ?? 'center',
            bold: true,
            isAgg: true,
            tokenKind: tk,
            aggField: field,
          },
          control,
          col,
          cell,
          'static',
        )
        }
        // 非数值列 + 非 count token：聚合 token 不参与计算，留空
        return applyCellStyle(
          { text: '', align: col?.align ?? 'left', bold: true },
          control,
          col,
          cell,
          'static',
        )
      }
      return applyCellStyle(
        (() => {
          const t = staticCellText(cell, col, '', ctx, errors, svgLookup)
          return {
            text: t.text,
            parts: t.parts.length ? t.parts : undefined,
            align: col?.align ?? 'left',
            bold: true,
          }
        })(),
        control,
        col,
        cell,
        'static',
      )
    })
    const measured = measureRowHeight(built, control, measurer, naturalDims, warnings)
    return {
      kind: fk === 'static' ? 'static' : fk === 'pageSubtotal' ? 'subtotal' : 'summary',
      footerKind: fk,
      height: measured.height,
      contentHeight: measured.contentHeight,
      cells: built.cells,
    }
  }

  const footerRows: RenderRow[] = []
  const summaryPlan = buildSummaryPlan(dataRows, control)
  if (summaryPlan) {
    const cells = buildAggregateCells(summaryLabel(control), summaryPlan.aggregates ?? {})
    const measured = measureRowHeight({ cells, geo: columnGeo }, control, measurer, naturalDims, warnings)
    footerRows.push({
      kind: 'summary',
      footerKind: 'static',
      height: measured.height,
      contentHeight: measured.contentHeight,
      cells,
    })
  }
  const sample = dataRows[0]
  for (let r = grid.headerRows + 1; r < grid.rowCount; r++) {
    footerRows.push(buildFooterRow(grid.cells[r] ?? [], spanLayout[r]!))
  }

  /* ── vMerge 同值纵向合并（M3 P0-1） ──
   * 在所有 row（含 footer）都构建好之后做最后一遍折叠：
   *   1) 对启用列上的「相邻 data 行同值」算 rowspan + 被吞行集合
   *   2) 锚点行：cell.rowSpan = N、row.height *= N（视觉上撑满合并组空间）
   *   3) 从 rows 移除被吞行（breakOnPage=true 时合并组自然不跨页——
   *      sliceTable 看到的是已折叠的连续行）
   * 已知取舍：被吞行的 dataIndex 不计入 pageSubtotal（sliceTable 的
   * pickedDataRows 只看 anchor 的 dataIndex）；grandTotal 用 model.dataRows
   * 不受影响。视觉上"少显示几行"是 vMerge 的目的，小计略少属可接受代价。 */
  const vMergeCfg = control.options?.vMerge
  if (vMergeCfg?.columns?.length) {
    const { spans, consumed } = computeVMergeSpans({
      plans,
      rows,
      columns,
      options: { columns: vMergeCfg.columns, breakOnGroup: vMergeCfg.breakOnGroup },
    })
    // 1) 锚点写 rowSpan（仅 vMerge 列；行高展开由下方 expandRowSpansInModel 统一处理）
    for (let p = 0; p < rows.length; p++) {
      const rowSpans = spans[p]
      if (!rowSpans || rowSpans.length === 0) continue
      const row = rows[p]!
      if (row.kind !== 'data') continue
      const cells = row.cells
      // 列下标 → cells 下标（模板行可能有 colSpan，cells 被压缩，不能直接用列下标）
      const colToCell = cellIndexByColumn(cells)
      for (let c = 0; c < rowSpans.length; c++) {
        const rs = rowSpans[c]
        const ci = colToCell[c]
        if (ci === undefined || ci < 0) continue
        if (rs && rs > 1) {
          cells[ci] = { ...cells[ci]!, rowSpan: rs }
        }
      }
    }
    // 2) 被吞行：在 vMerge 列的 cell 上打 consumed=true（不删行）。
    //    渲染器看到此标记不输出 <td>（上方 rowspan 已吞掉该格位），
    //    同行其他列照常输出 —— 这就是 vMerge 的核心语义：
    //    "仅合并指定列，其他列每行独立显示自己的数据"。
    if (consumed.size > 0) {
      const idSet = new Set(vMergeCfg.columns)
      const colIdxs: number[] = []
      columns.forEach((c, i) => {
        if (c.id && idSet.has(c.id)) colIdxs.push(i)
      })
      for (const p of consumed) {
        const row = rows[p]
        if (!row) continue
        const colToCell = cellIndexByColumn(row.cells)
        for (const c of colIdxs) {
          const ci = colToCell[c]
          if (ci === undefined || ci < 0) continue
          const cell = row.cells[ci]
          if (cell) row.cells[ci] = { ...cell, consumed: true }
        }
      }
    }
  }

  // vMerge 折叠完成后再处理 rowSpan：
  // - auto 行高：锚点内容差额均分回被跨行（expandRowSpansInModel）
  // - fixed 行高：不展开行高，合并组高 = Σ 行高，clamp 组内码/图 + 归一 contentHeight
  if (rowSpanHeight === 'expand') {
    const borders = control.options?.borders ?? 'all'
    const rowBorder = borders === 'all' || borders === 'horizontal' ? 0.2 : 0
    const fixedRows = (control.options?.rowHeightMode ?? 'auto') === 'fixed'
    if (fixedRows) {
      normalizeFixedRowSpans(headerRows, columnWidths, columns, measurer, naturalDims, warnings, control.id, rowBorder, true)
      normalizeFixedRowSpans(rows, columnWidths, columns, measurer, naturalDims, warnings, control.id, rowBorder, true)
      normalizeFixedRowSpans(footerRows, columnWidths, columns, measurer, naturalDims, warnings, control.id, rowBorder, true)
    } else {
      expandRowSpansInModel(headerRows, columnWidths, columns, measurer, naturalDims, warnings, control.id, rowBorder)
      expandRowSpansInModel(rows, columnWidths, columns, measurer, naturalDims, warnings, control.id, rowBorder)
      expandRowSpansInModel(footerRows, columnWidths, columns, measurer, naturalDims, warnings, control.id, rowBorder)
    }
  }

  flushErrors()

  return {
    control,
    columns,
    columnWidths,
    headerRows,
    rows,
    footerRows,
    dataRows,
    parentRowsList,
    warnings,
    isLayoutGrid: false,
  }
}

/* -------------------------------- 切片 -------------------------------- */

export interface SliceRequest {
  /** 本页分配给表格的可用高度（mm） */
  avail: number
  /** 从 model.rows 的第几行开始 */
  start: number
}

export interface SliceResult {
  headerRows: RenderRow[]
  rows: RenderRow[]
  footerRows: RenderRow[]
  /** 下一片起始下标 */
  nextStart: number
  /** 本片实际占高（mm） */
  height: number
  isLast: boolean
  warnings: RenderWarning[]
}

/** 表格在一页上至少要占的高度（表头 + 1 行 + 表尾），用于 keepTogether 判定 */
export function minStartHeight(model: TableModel): number {
  const h = sumRowHeights(model.headerRows)
  const firstRow = model.rows[0]?.height ?? MIN_ROW_HEIGHT
  const footer = sumRowHeights(model.footerRows)
  return h + firstRow + footer
}

/**
 * 从 start 位置切出一页能放下的内容。
 *
 * 预算顺序：可用高 −（表头）−（表尾）= 数据行预算。
 * 表尾是否占预算取决于 repeatFooter：
 * - repeatFooter !== false → 每页都有表尾，恒占预算
 * - repeatFooter === false → 只有末片有表尾，先按"无表尾"试算，
 *   若恰好切到最后一行，再回头检查表尾能否塞下，塞不下就吐出若干行留到下一页
 */
export function sliceTable(model: TableModel, req: SliceRequest): SliceResult {
  const warnings: RenderWarning[] = []
  const opts = model.control.options ?? {}
  const isFirst = req.start === 0

  const repeatHeader = opts.repeatHeader ?? true
  const repeatFooter = opts.repeatFooter ?? true

  const headerRows = isFirst || repeatHeader ? model.headerRows : []
  // td 0.2mm 边框（b-all / b-horizontal 的 border-top）未计入测量行高，渲染时逐行累积，
  // 会让切片实际底部超过预算、压到页脚/页面边缘。按行预留边框：宁少排一行，不压页脚。
  const borders = opts.borders ?? 'all'
  const rowBorder = borders === 'all' || borders === 'horizontal' ? 0.2 : 0
  const headerH = sumRowHeights(headerRows) + headerRows.length * rowBorder
  // 尾行按"是否每页都出现"拆分预算，避免非末页为总计/大写行预留留白：
  // - 每页固定：本页合计 + 静态尾行（repeatFooter 时）
  // - 仅末页：总计 + 大写金额 + 静态尾行（repeatFooter 关时）
  const pageFooterH = model.footerRows
    .filter((f) => f.footerKind === 'pageSubtotal' || (f.footerKind === 'static' && repeatFooter))
    .reduce((s, r) => s + r.height + rowBorder, 0)
  const lastFooterH = model.footerRows
    .filter(
      (f) =>
        f.footerKind === 'grandTotal' ||
        f.footerKind === 'capital' ||
        (f.footerKind === 'static' && !repeatFooter),
    )
    .reduce((s, r) => s + r.height + rowBorder, 0)

  // 固定每页行数（pageRows 为数字时强制分页）
  const forcedRows =
    typeof opts.pageRows === 'number' && opts.pageRows > 0 ? Math.floor(opts.pageRows) : null

  let budget = req.avail - headerH - pageFooterH

  // 把尾行模板按当前切片重算（本页合计用本页数据行；总计/大写用全表数据行，仅末页）
  function resolveTailRow(fr: RenderRow, rows: Array<Record<string, unknown>>): RenderRow {
    const cells: RenderCell[] = fr.cells.map((cell) => {
      if (!cell.isAgg || !cell.tokenKind) return cell
      // count token（pageCount/totalCount）不需要 aggField；其它 token 必须有字段
      const isCountToken = cell.tokenKind === 'pageCount' || cell.tokenKind === 'totalCount'
      if (!isCountToken && !cell.aggField) return cell
      const text =
        cell.tokenKind === 'totalCap' || cell.tokenKind === 'pageCap'
          ? toChineseCapitalRMB(aggValueForRows('totalSum', rows, cell.aggField ?? ''))
          : formatAggNumber(aggValueForRows(cell.tokenKind, rows, cell.aggField ?? ''))
      return { ...cell, text }
    })
    return { ...fr, cells }
  }

  function resolveFooterRows(
    pickedDataRows: Array<Record<string, unknown>>,
    last: boolean,
  ): RenderRow[] {
    const out: RenderRow[] = []
    for (const fr of model.footerRows) {
      const fk = fr.footerKind
      if (fk === 'pageSubtotal') {
        out.push(resolveTailRow(fr, pickedDataRows))
      } else if (fk === 'grandTotal' || fk === 'capital') {
        if (last) out.push(resolveTailRow(fr, model.dataRows))
      } else if (repeatFooter || last) {
        out.push(fr)
      }
    }
    return out
  }

  const picked: RenderRow[] = []
  let used = 0
  let i = req.start

  while (i < model.rows.length) {
    const row = model.rows[i]!
    const rowH = row.height + rowBorder
    if (forcedRows !== null && picked.length >= forcedRows) break

    if (used + rowH > budget) {
      // 一行都放不下：强制放一行，避免无限循环（并告警）
      if (picked.length === 0) {
        if (row.height > req.avail) {
          warnings.push({
            code: 'ROW_TOO_TALL',
            message: `第 ${(row.dataIndex ?? i) + 1} 行高度 ${row.height.toFixed(1)}mm 超过整页可用高度，已强制放置`,
            controlId: model.control.id,
          })
        }
        picked.push(row)
        used += rowH
        i++
      } else if (row.cantSplit) {
        // ★ PR-B:整行不可切(纯 svg/image cell) → 整行下推到下一页,发警告
        warnings.push({
          code: 'ROW_HAS_CODE_NOTSPLIT',
          message: `第 ${(row.dataIndex ?? i) + 1} 行含不可分割内容(条形码/二维码),已强制下推到下一页`,
          controlId: model.control.id,
        })
      }
      break
    }

    picked.push(row)
    used += rowH
    i++
  }

  let isLast = i >= model.rows.length
  let footerRows: RenderRow[] = []

  // 仅当本片确有数据行时才挂表尾；否则空尾片（上一页已放完全部行）会渲染出多余的合计
  if (model.footerRows.length > 0 && picked.length > 0) {
    // 本片涉及的数据行（映射回原始数据，供本页合计重算）
    const pickedDataRows = picked
      .filter((r) => r.kind === 'data' && r.dataIndex !== undefined)
      .map((r) => model.dataRows[r.dataIndex!]!)
      .filter(Boolean)

    if (isLast) {
      // 末页需额外容纳总计 / 大写金额行：放不下则把数据行让给下一页
      while (picked.length > 0 && headerH + used + pageFooterH + lastFooterH > req.avail) {
        const removed = picked.pop()!
        used -= removed.height
        i--
      }
      // while 弹出行后，可能出现「footer 放下了但还有行没放完」的情况：
      // 这种 slice 的 i 已 < rows.length，实质是"被迫让行给真末页"，必须当作非末页
      // 只挂本页合计，绝不挂总计/大写（否则非末页出现总计 → 用户看到的"两页都有总计"bug）
      if (picked.length === 0) {
        // 极端：所有数据行弹出（avail 极小，连一行都放不下），表尾不挂、
        // 标记非末页，让下一页 sliceTable 重新放（否则会出现"非末页带总计/大写"）
        footerRows = []
        isLast = false
      } else if (i >= model.rows.length) {
        // 没让行（footer 装得下）→ 真末页，挂总计/大写
        footerRows = resolveFooterRows(pickedDataRows, true)
      } else {
        // 让了行给下一页 → 非末页，只挂本页合计
        isLast = false
        footerRows = resolveFooterRows(pickedDataRows, false)
      }
    } else {
      footerRows = resolveFooterRows(pickedDataRows, false)
    }
  }

  isLast = isLast && i >= model.rows.length

  /* ------------- P0-2 按纸张补空行 ------------- */
  // 语义：剩余预算够时按需补空，使表格块延展至页面可用区域。覆盖中间页 + 单页凭证两种场景。
  // 与 pageRows（数字）互斥：pageRows 优先；冲突时发 PAGE_ROWS_CONFLICT 警告
  // 只在「剩余预算能放下整行 blank」时补空；放不下一整行时保留自然留白，绝不为填满而挤掉数据行。
  const fixBottomMode = opts.fixBottomRows
  const fixBottomActive = forcedRows === null && fixBottomMode && fixBottomMode !== 'off'
  if (forcedRows !== null && fixBottomMode && fixBottomMode !== 'off') {
    warnings.push({
      code: 'PAGE_ROWS_CONFLICT',
      message: 'fixBottomRows 与 pageRows 同时设置，pageRows 优先（fixBottomRows 被忽略）',
      controlId: model.control.id,
    })
  }
  if (fixBottomActive) {
    // 补空可用预算 = 总可用 - 表头 - 已用数据行 - 本页表尾预留 - 离页底留白
    const footerSum = sumRowHeights(footerRows) + footerRows.length * rowBorder
    const remainBudget =
      req.avail - headerH - used - pageFooterH - footerSum - (opts.fixBottomMargin ?? 0)
    // blank 行高：取「MIN_ROW_HEIGHT」与「已 picked 数据行均高」中较大者，保证视觉与数据行一致
    const blankH = Math.max(MIN_ROW_HEIGHT, avgDataRowHeight(picked))
    // 注：这里曾用「让位」把页尾最后几个数据行替换成同高 blank 行，让页面视觉填满。
    // 但被让出的数据行既不在本页渲染，也没有回退 i（nextStart 已越过它），
    // 下一片从「被让出行的后一行」开始 → 该数据行永久丢失。
    // 若改成 i-- 真让位，又会翻转 isLast/表尾（总计/大写）判定，可能多出一整页。
    // 「填满页底」只是视觉诉求，不能让数据行做代价：剩余预算不足一行时就保留
    // 这段 < blankH 的自然留白，数据行永远不被替换。
    if (remainBudget >= blankH) {
      let n = 0
      if (fixBottomMode === 'fill') {
        n = Math.floor(remainBudget / blankH)
      } else if (typeof fixBottomMode === 'object') {
        // { count: N }：严格 N 行，超出可用则裁剪到能放下的最多行数
        n = Math.min(fixBottomMode.count, Math.floor(remainBudget / blankH))
      }
      if (n > 0) {
        const blanks = buildBlankPlans(n, blankH, model.columnWidths)
        picked.push(...blanks)
        used += blanks.reduce((s, r) => s + r.height + rowBorder, 0)
      }
    }
  }

  // 返回「浏览器真实渲染高」：逐行按 tr height + 边框吸附后的实际占高累加。
  // 预算仍用 row.height + rowBorder（保守，宁少排一行），但 placed 高度 / skeleton.lastBottom
  // 必须与 DOM 一致——否则下方静态表（如分带尾行）会按虚高的底边落位，留下 0.1~0.4mm 缝隙。
  const renderedRows = [...headerRows, ...picked, ...footerRows]
  const rowBorders = borders === 'all' || borders === 'horizontal'
  let renderedHeight = 0
  for (let k = 0; k < renderedRows.length; k++) {
    renderedHeight += renderedRowHeight(renderedRows[k]!, k === renderedRows.length - 1, rowBorders)
  }

  return {
    headerRows,
    rows: picked,
    footerRows,
    nextStart: i,
    height: renderedHeight,
    isLast,
    warnings,
  }
}

/** 表格全部内容一次性排开的总高度（用于判断是否需要分页） */
export function totalTableHeight(model: TableModel): number {
  return sumRowHeights(model.headerRows) + sumRowHeights(model.rows) + sumRowHeights(model.footerRows)
}

export type { HAlign }
