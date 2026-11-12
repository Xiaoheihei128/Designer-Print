/**
 * 动态列（行转列）物化器 v2 —— layout() 入口的最前置一步。
 *
 * 背景：表格原本只能"动态行"（dataSource 数组 → N 行）。业务模板（如水质检验报告）
 * 需要把数据行里的一个数组字段（resultValue[]）按 key（standard）摊成 N 列：
 *
 *   result: [{ inspectionItem, resultValue: [{ standard, standardRequirement, testResult }] }]
 *   → 列：检验项目 | 色泽 | 气味 | ... ；行：自来水 | 一级RO系统 | ...
 *
 * v1 是「整表展开」：占位列在**所有行**里都克隆成 N 列，meta 表头行、签字表尾行
 * 也跟着变宽。v2 改为「按行分带」：只有动态表头行（列名 key 行 + 标准要求行）和
 * 数据行展开，其余行保持原列布局。HTML 表格共享一套列网格，一张 <table> 不可能
 * 同时有两种列布局，所以在排版前把一张设计表拆成最多 3 张堆叠表：
 *
 *   ┌ ${id}__head  静态表头带（布局网格，只在第 1 页）
 *   ├ ${id}        动态数据带（数据表，每页重复动态表头）—— 保留原 id，仍是 flow table
 *   └ ${id}__foot  固定尾行带（布局网格，只在最后一页、紧贴末片）
 *
 * 几何上三条带首尾相接，动态带底边 == 原表设计底，因此 pagination-engine 的
 * above/below 分类与 below-static 落点全部沿用现有逻辑，无需改动。
 *
 * 纯函数：不修改入参 template / data，只克隆受影响的表格与 body section。
 */
import type {
  AnyControl,
  LabelGridControl,
  Segment,
  TableCell,
  TableColumn,
  TableControl,
  TableOptions,
  ZoneControl,
} from '@op/types/control'
import type { PageUnit, TemplateData } from '@op/types/template'
import { resolveBinding } from './expression'
import { buildDesignGrid, computeSpanLayout, designRowHeights, isDataTable } from './table-cells'
import type { CellSpan, DesignGrid } from './table-cells'
import { expandDataSource } from './table-engine'
import { isAggToken } from './aggregate'
import { fromMm, toMm } from '../units'
import type { RenderWarning } from './types'

/** 默认最大动态列数（防止异常数据把页面撑爆） */
export const DEFAULT_MAX_DYNAMIC_COLUMNS = 64
/** 物化后动态列在数据行里的合成字段前缀 */
export const DYNAMIC_COLUMN_FIELD_PREFIX = '__op_dyn_'
/** 分带接缝：与 pagination-engine 的 BORDER_COLLAPSE_SHIFT_MM 同值（避免循环依赖，本地常量） */
const BAND_SEAM_MM = 0.2
/**
 * 单元格边框 CSS 宽 / 浏览器实际渲染宽（mm）—— 与 table-engine 的 BORDER_CSS_MM /
 * BORDER_RENDER_MM 同值。1 CSS px = 25.4/96 mm；Blink 把 0.2mm(0.76px) 边框吸附成 1px。
 */
const BORDER_CSS_MM = 0.2
const BORDER_RENDER_MM = 25.4 / 96
/**
 * 上带 / 下带末行的「边框吸附增量」：auto 行高 = 内容 + 2×0.2mm 边框，
 * 末行多画一条 border-bottom，实际边框是 1px×2 而非 0.2mm×2，DOM 行高多出
 * 2×(1px − 0.2mm) ≈ 0.129mm。分带接缝按真实渲染高记账，接缝才是设计的 −0.2mm。
 * （fixed 行高 = 用户指定值，末行是否被撑高取决于内容，无法静态推断，故不修正。）
 */
const LAST_ROW_SNAP_MM = Math.max(0, 2 * BORDER_RENDER_MM - 2 * BORDER_CSS_MM)
/** 供测试 / 分页断言引用的末行边框吸附增量（mm） */
export const BAND_LAST_ROW_SNAP_MM = LAST_ROW_SNAP_MM

export interface DynamicColumnsMaterializeResult {
  template: TemplateData<AnyControl>
  warnings: RenderWarning[]
}

/** 配置级问题（设计器面板与运行期物化器共用，避免两套规则漂移） */
export interface DynamicColumnsIssue {
  code: RenderWarning['code']
  message: string
  /** 0-based 行号（仅合并冲突定位用） */
  row?: number
  /** 0-based 列号（仅合并冲突定位用） */
  col?: number
}

/* ------------------------------- 小工具 ------------------------------- */

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

/** 列 key 的字符串化：null/undefined → ''，其余 String(value).trim() */
function keyText(v: unknown): string {
  if (v === null || v === undefined) return ''
  return String(v).trim()
}

/** 单元格内容的字符串化（不 trim，保留数据原样） */
function cellText(v: unknown): string {
  if (v === null || v === undefined) return ''
  if (Array.isArray(v)) return v.map((x) => cellText(x)).join('')
  return String(v)
}

/** 深拷贝单元格（segments / style 是唯一需要深拷贝的可变结构） */
function cloneCell(cell: TableCell): TableCell {
  return {
    ...cell,
    segments: cell.segments?.map((s) => ({ ...s })),
    style: cell.style ? { ...cell.style } : undefined,
  }
}

/** 清掉 legacy 内容字段，保证 segments 是唯一真理源 */
function clearLegacyContent(cell: TableCell): void {
  delete cell.text
  delete cell.field
  delete cell.expression
  delete cell.contentType
}

/** 基于范围内第一列的单元格克隆出「固定文字」单元格 */
function cellWithText(base: TableCell, text: string): TableCell {
  const cell = cloneCell(base)
  clearLegacyContent(cell)
  cell.segments = text ? [{ kind: 'text', value: text }] : []
  cell.colSpan = 1
  cell.rowSpan = 1
  return cell
}

/** 基于范围内第一列的单元格克隆出「字段绑定」单元格 */
function cellWithField(base: TableCell, path: string): TableCell {
  const cell = cloneCell(base)
  clearLegacyContent(cell)
  cell.segments = [{ kind: 'field', path }]
  cell.colSpan = 1
  cell.rowSpan = 1
  return cell
}

/** 单元格纯文字（只取 text 段，用于聚合 token 识别） */
function cellPlainText(cell: TableCell): string {
  return (cell.segments ?? [])
    .filter((s): s is Extract<Segment, { kind: 'text' }> => s.kind === 'text')
    .map((s) => s.value)
    .join('')
}

/** 单元格里的全部字段绑定路径（segments + legacy field） */
function cellFieldPaths(cell: TableCell): string[] {
  const paths = (cell.segments ?? [])
    .filter((s): s is Extract<Segment, { kind: 'field' }> => s.kind === 'field')
    .map((s) => s.path)
  if (cell.field) paths.push(cell.field)
  return paths
}

/**
 * 路径是否引用了动态列数组「按段匹配」：`result[].resultValue[].standard` 在
 * field=resultValue 时命中；`result[].itemsTotal` 在 field=items 时不命中。
 */
function pathUsesDynamicField(path: string, field: string): boolean {
  if (!path || !field) return false
  const tokens = path
    .replace(/\[\]/g, '.')
    .split('.')
    .map((t) => t.trim())
    .filter(Boolean)
  return tokens.includes(field)
}

/**
 * 把固定列里形如 `result[].inspectionItem` 的路径 rebase 成行内相对路径
 * `inspectionItem`。物化后走内嵌数据通道，行对象不再有 result 根。
 *
 * 行粒度下钻过（grainPath 比 dataSource 更深，如 `a[].b[]`）时只剥 grain 前缀：
 * 父级绝对路径（`a[].itemSeq`）必须保留，靠 __parentRows sticky 解析；
 * 若用更短的 dataSource 前缀去剥，会把它错改成 `itemSeq` 而取到子行上的同名值。
 */
function rebaseFieldPath(
  path: string,
  dataSource: string | null,
  grainPath: string | null = null,
): string {
  if (!path) return path
  if (grainPath && grainPath !== dataSource) {
    // 内嵌通道的 grain 带合成根前缀，对单元格而言等价的业务前缀是去掉合成根后的形式
    const canonical = grainPath.replace(/^__op_embedded__\[\]\./, '')
    for (const gp of [grainPath, canonical]) {
      if (gp && path.startsWith(`${gp}.`)) return path.slice(gp.length + 1)
    }
    return path
  }
  if (!dataSource) return path
  const ds = dataSource.trim()
  if (!ds) return path
  const dsNoTail = ds.endsWith('[]') ? ds.slice(0, -2) : ds
  const prefixes = [`${ds}[].`, `${ds}.`, `${dsNoTail}[].`, `${dsNoTail}.`]
  for (const p of prefixes) {
    if (path.startsWith(p)) return path.slice(p.length)
  }
  return path
}

/** 对单元格内所有 field 段 / legacy field 做路径 rebase */
function rebaseCellPaths(
  cell: TableCell,
  dataSource: string | null,
  grainPath: string | null = null,
): void {
  if (!dataSource && !grainPath) return
  if (cell.segments) {
    const next: Segment[] = cell.segments.map((s) =>
      s.kind === 'field' ? { ...s, path: rebaseFieldPath(s.path, dataSource, grainPath) } : s,
    )
    cell.segments = next
  }
  if (cell.field) cell.field = rebaseFieldPath(cell.field, dataSource, grainPath)
}

/** 解析 dataSource 行数组；兼容尾部 `[]` 写法 */
function resolveDataSourceRows(
  dataSource: string,
  data: Record<string, unknown>,
): unknown {
  const direct = resolveBinding(dataSource, { data })
  if (direct !== undefined) return direct
  const tail = dataSource.replace(/\[\]$/, '')
  if (tail !== dataSource) return resolveBinding(tail, { data })
  return undefined
}

/** 内嵌 data 展开用的合成根（不会与业务字段冲突） */
const EMBEDDED_ROOT = '__op_embedded__'

/** 按 `.` 与 `[]` 切路径（与 table-engine.expandDataSource 同规则） */
function splitPathSegs(path: string): string[] {
  const segs: string[] = []
  let cur = ''
  for (let i = 0; i < path.length; i++) {
    const ch = path[i]
    if (ch === '.') {
      if (cur) {
        segs.push(cur)
        cur = ''
      }
    } else if (ch === '[' && path[i + 1] === ']') {
      if (cur) {
        segs.push(cur)
        cur = ''
      }
      segs.push('[]')
      i++ // skip ']'
    } else {
      cur += ch
    }
  }
  if (cur) segs.push(cur)
  return segs
}

/** 段数组 → 路径字符串（`['a','[]','b','[]']` → `a[].b[]`） */
function segsToPath(segs: string[]): string {
  let out = ''
  for (const seg of segs) {
    if (seg === '[]') out += '[]'
    else out += out ? `.${seg}` : seg
  }
  return out
}

interface DynamicFieldPath {
  /** 数组元素上的字段名（如 testContent） */
  leaf: string
  /** 字段路径里 leaf 之前的段（如 testCondition[].testContent → ['testCondition','[]']） */
  grainSegs: string[]
  /** 是否下钻到嵌套数组（grainSegs 里含 '[]'） */
  nested: boolean
  /** 归一化后的相对路径（去掉数据源前缀） */
  relative: string
}

/**
 * 解析「数组字段」配置。支持：
 *   - 简单字段：`resultValue`（数据行上的数组字段）
 *   - 相对路径：`testCondition[].testContent`（`[]` 决定下钻到哪一层）
 *   - 完整路径：`stabilityTestItems[].testCondition[].testContent`（自动去掉数据源前缀）
 *
 * 返回 null = 路径非法（空 / 以 `[]` 结尾）。
 */
function parseDynamicFieldPath(
  raw: string,
  dataSource: string | null,
): DynamicFieldPath | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  let relative = trimmed
  if (dataSource) {
    const ds = dataSource.trim()
    const dsNoTail = ds.endsWith('[]') ? ds.slice(0, -2) : ds
    const prefixes = [`${ds}.`, `${dsNoTail}[].`]
    // dataSource 带根别名（如 `data.stabilityTestItems`）时，用户常写不带别名的
    // 完整路径 `stabilityTestItems[].x` —— 按末段再匹配一次
    const dsTail = dsNoTail.split('.').filter(Boolean).pop() ?? ''
    if (dsTail && dsTail !== dsNoTail) prefixes.push(`${dsTail}[].`, `${dsTail}.`)
    // 注意顺序：数据源本身可能已到中间层（a[].b[]），先试完整前缀
    for (const prefix of prefixes) {
      if (prefix.length > 1 && relative.startsWith(prefix)) {
        relative = relative.slice(prefix.length)
        break
      }
    }
  }
  const segs = splitPathSegs(relative)
  if (segs.length === 0) return null
  const last = segs[segs.length - 1]!
  if (last === '[]') return null
  const grainSegs = segs.slice(0, -1)
  return {
    leaf: last,
    grainSegs,
    nested: grainSegs.includes('[]'),
    relative,
  }
}

interface GrainRows {
  records: Record<string, unknown>[]
  /** 与 records 对齐的父级链（round-10 sticky 语义） */
  parents: unknown[][]
  /** 下钻后的绝对行路径（供固定列 rebase）；null = 未下钻 */
  grainPath: string | null
}

/**
 * 取「动态列行粒度」的数据行。
 *
 * 数组字段是嵌套路径（如 testCondition[].testContent）时，行粒度必须下钻到
 * 拥有该数组的那一层（testCondition），否则多个中间层对象的同名 key 会互相覆盖。
 * 复用 expandDataSource 拿行，顺带得到父级链 —— 固定列里 `stabilityTestItems[].itemSeq`
 * 这类父级路径靠它做 sticky，而不是退化成整数组 join。
 */
function resolveGrainRows(
  control: TableControl,
  field: DynamicFieldPath,
  data: Record<string, unknown>,
  warnings: RenderWarning[],
): GrainRows | null {
  const dataSource = control.dataSource?.trim() || null
  const embedded = Array.isArray(control.data) ? control.data : null
  const pushWarn = (code: RenderWarning['code'], message: string): void => {
    warnings.push({ code, message, controlId: control.id })
  }
  const dsSegs = dataSource ? splitPathSegs(dataSource) : []
  const dsHasArrays = dsSegs.includes('[]')
  const dsRoot = dsSegs[0]
  const businessUsable = Boolean(
    dataSource && dataSource !== '__embedded__' && dsRoot && data[dsRoot] !== undefined,
  )

  if (field.nested || (dataSource && dataSource !== '__embedded__' && dsHasArrays)) {
    let baseSegs: string[]
    let dataRoot: Record<string, unknown>
    if (businessUsable) {
      baseSegs = [...dsSegs]
      // 数据源自身要展开成行：末尾不是 [] 时补一个
      if (baseSegs[baseSegs.length - 1] !== '[]') baseSegs.push('[]')
      dataRoot = data
    } else if (embedded && embedded.length > 0) {
      baseSegs = [EMBEDDED_ROOT, '[]']
      dataRoot = { [EMBEDDED_ROOT]: embedded }
    } else {
      pushWarn(
        'DYNAMIC_COLUMNS_INVALID',
        dataSource && dataSource !== '__embedded__'
          ? `动态列数据源 "${dataSource}" 在业务数据中不存在`
          : '动态列要求表格配置 dataSource（或提供内嵌 data 行）',
      )
      return null
    }
    const fullSegs = [...baseSegs, ...(field.nested ? field.grainSegs : [])]
    const fullPath = segsToPath(fullSegs)
    const warnBefore = warnings.length
    const flat = expandDataSource(fullPath, dataRoot, warnings, control.id)
    const records: Record<string, unknown>[] = []
    const parents: unknown[][] = []
    for (const fr of flat) {
      records.push(isRecord(fr.row) ? fr.row : {})
      parents.push(fr.parentRows)
    }
    const broken = warnings
      .slice(warnBefore)
      .some((w) => w.code === 'DATASOURCE_PATH_BROKEN' && w.controlId === control.id)
    // 一行都展开不出来且路径中断（中间层不是数组 / 字段不存在）→ 保留原表，
    // 不退回 1 个空列占位（那会把「配错路径」伪装成「没数据」）。
    if (records.length === 0 && broken) return null
    // 全是 null marker（数组为空 / 中间层空数组）→ 交给空数据处理（占位列）
    if (!records.some((r) => Object.keys(r).length > 0)) {
      return { records: [], parents: [], grainPath: field.nested ? fullPath : null }
    }
    return { records, parents, grainPath: field.nested ? fullPath : (dataSource ?? null) }
  }

  /* 老路径：数据源本身就是行数组（不再下钻） */
  let rowsValue: unknown
  if (dataSource && dataSource !== '__embedded__') {
    rowsValue = resolveDataSourceRows(dataSource, data)
    if (rowsValue === undefined || rowsValue === null) {
      pushWarn('DYNAMIC_COLUMNS_INVALID', `动态列数据源 "${dataSource}" 在业务数据中不存在`)
      return null
    }
  } else if (embedded) {
    rowsValue = embedded
  } else {
    pushWarn('DYNAMIC_COLUMNS_INVALID', '动态列要求表格配置 dataSource（或提供内嵌 data 行）')
    return null
  }
  if (!Array.isArray(rowsValue)) {
    pushWarn('DATASOURCE_NOT_ARRAY', `动态列数据源 "${dataSource ?? '__embedded__'}" 不是数组`)
    return null
  }
  const records = rowsValue.filter(isRecord)
  return { records, parents: records.map(() => []), grainPath: null }
}

/**
 * 检测 labelgrid / zone 内的表格：只支持 body 顶层表格，
 * 嵌套表格配了动态列时明确告警（而不是静默保留占位列）。
 */
function warnNestedDynamicTables(
  components: AnyControl[] | undefined,
  warnings: RenderWarning[],
  inside?: string,
): void {
  if (!components?.length) return
  for (const control of components) {
    if (inside && control.type === 'table' && (control as TableControl).dynamicColumns) {
      warnings.push({
        code: 'DYNAMIC_COLUMNS_NESTED_UNSUPPORTED',
        message: `表格 "${control.id}" 配置了动态列，但位于 ${inside} 容器内：仅支持 body 顶层表格，已跳过展开`,
        controlId: control.id,
      })
    }
    if (control.type === 'labelgrid') {
      warnNestedDynamicTables((control as LabelGridControl).children, warnings, 'labelgrid')
    } else if (control.type === 'zone') {
      warnNestedDynamicTables((control as ZoneControl).children, warnings, 'zone')
    }
  }
}

/* --------------------------- 结构解析 / 校验 --------------------------- */

/** 连续替换范围（列下标升序相邻） */
interface DynamicRange {
  /** 范围首列下标 */
  c0: number
  /** 替换列数 */
  R: number
  /** 范围内全部原列下标（升序） */
  indices: number[]
  /** 范围内全部列 id（升序，用于 vMerge / 合成列 id） */
  ids: string[]
}

/** 动态表头带的行配置 */
interface DynamicBandRows {
  /** 静态表头行数 = spec.headerRow（只有这些行进 ${id}__head 带） */
  staticHeaderRows: number
  /** 列名 key 行（0-based） */
  headerRow: number
  /** 标准要求行（-1 = 无） */
  requirementRow: number
  hasRequirement: boolean
  /** 动态表头行数：1（只有 key 行）或 2（key 行 + 要求行） */
  bandRows: number
}

/** 把 spec.columnIds（缺省 [columnId]）解析成连续列范围 */
function resolveDynamicRange(
  control: TableControl,
  spec: NonNullable<TableControl['dynamicColumns']>,
): { range?: DynamicRange; message?: string } {
  const columns = control.columns ?? []
  const ids = (spec.columnIds?.length ? spec.columnIds : [spec.columnId]).filter(
    (id) => Boolean(id),
  )
  if (ids.length === 0) return { message: '动态列未指定替换范围' }
  if (new Set(ids).size !== ids.length) {
    return { message: '动态列替换范围存在重复列，请重新选择' }
  }
  const indices = ids.map((id) => columns.findIndex((c) => c.id === id))
  const missAt = indices.indexOf(-1)
  if (missAt >= 0) {
    const missing = ids[missAt]!
    return {
      message:
        ids.length === 1 && missing === spec.columnId
          ? `动态列占位列 id "${missing}" 不存在于表格列配置中`
          : `动态列替换范围中的列 "${missing}" 不存在于表格列配置中`,
    }
  }
  for (let i = 1; i < indices.length; i++) {
    if (indices[i] !== indices[i - 1]! + 1) {
      return { message: '动态列替换范围必须是连续的列（不能跳过中间列）' }
    }
  }
  return {
    range: {
      c0: indices[0]!,
      R: indices.length,
      indices,
      ids: indices.map((i) => columns[i]!.id!),
    },
  }
}

/** 计算分带行配置：动态表头行必须是表头的最后 1～2 行 */
function resolveBandRows(
  grid: DesignGrid,
  spec: NonNullable<TableControl['dynamicColumns']>,
): { band?: DynamicBandRows; message?: string } {
  const H = grid.headerRows
  const headerRow = Math.trunc(spec.headerRow ?? 0)
  if (headerRow < 0 || headerRow >= H) {
    return { message: `动态列表头行 ${headerRow} 超出 headerRows=${H}` }
  }
  const requirementField = spec.requirementField?.trim()
  const requirementRow = Math.trunc(spec.requirementRow ?? 1)
  const hasRequirement = Boolean(requirementField) && requirementRow >= 0
  if (hasRequirement && requirementRow >= H) {
    return { message: `动态列标准要求行 ${requirementRow} 超出 headerRows=${H}` }
  }
  const bandRows = hasRequirement ? 2 : 1
  if (headerRow !== H - bandRows) {
    return {
      message: hasRequirement
        ? `动态表头行必须是表头的最后两行（列名行 + 标准要求行），当前表头行 ${headerRow} / headerRows=${H}`
        : `动态表头行必须是表头的最后一行，当前表头行 ${headerRow} / headerRows=${H}`,
    }
  }
  if (hasRequirement && requirementRow !== headerRow + 1) {
    return {
      message: `标准要求行必须紧跟在动态表头行之后（期望第 ${headerRow + 2} 行，当前第 ${requirementRow + 1} 行）`,
    }
  }
  return {
    band: {
      staticHeaderRows: headerRow,
      headerRow,
      requirementRow: hasRequirement ? requirementRow : -1,
      hasRequirement,
      bandRows,
    },
  }
}

/** 数据模板行下标（数据表 = headerRows；布局网格无模板行 → -1） */
function dataTemplateRowOf(grid: DesignGrid): number {
  return grid.isData ? grid.headerRows : -1
}

/**
 * 配置级校验（不依赖业务数据）—— 设计器属性面板与运行期物化器共用。
 *
 * 覆盖：字段缺失 / 非数据表 / 替换范围非法 / 分带行位置非法 / 替换范围在
 * 动态表头行或数据模板行上存在合并单元格（无合并才能展开）。
 */
export function checkDynamicColumnsConfig(control: TableControl): DynamicColumnsIssue[] {
  const spec = control.dynamicColumns
  if (!spec) return []
  const issues: DynamicColumnsIssue[] = []
  const invalid = (message: string): void => {
    issues.push({ code: 'DYNAMIC_COLUMNS_INVALID', message })
  }

  if (!spec.field?.trim() || !spec.keyField?.trim() || !spec.valueField?.trim()) {
    invalid('动态列 field / keyField / valueField 不能为空')
  }
  if (!control.columns?.length) {
    invalid('表格没有列，无法展开动态列')
    return issues
  }
  if (!isDataTable(control)) {
    invalid('动态列要求表格配置 dataSource（或提供内嵌 data 行）')
  }

  // 「数组字段」支持嵌套路径：`a[].b` 表示先按 a 展开、再取每行上的数组 b。
  const ds = control.dataSource?.trim() ?? ''
  const fieldPath = spec.field?.trim() ? parseDynamicFieldPath(spec.field, ds || null) : null
  if (spec.field?.trim() && !fieldPath) {
    invalid(
      `「数组字段」路径非法 "${spec.field.trim()}"：不能以 [] 结尾（数组字段本身是叶子名）；正确写法如 resultValue 或 testCondition[].testContent`,
    )
    return issues
  }

  // 「数组字段」误填为数据源本身（典型：把数据源 result 填进了数组字段）：
  // 数据行上并没有 result 这个数组属性，收不到任何列 key，等于没配。
  if (ds && fieldPath) {
    const dsNoTail = ds.endsWith('[]') ? ds.slice(0, -2) : ds
    const dsLast = dsNoTail.split('.').filter(Boolean).pop() ?? ''
    if (dsLast && fieldPath.leaf === dsLast && !fieldPath.nested) {
      invalid(
        `「数组字段」填的是数据源本身 "${dsLast}"：它应该是每一行对象上的数组字段（如 resultValue），不是 dataSource；列名 key / 值字段 / 要求字段要填该数组元素的字段。数组若在子列表下，请写嵌套路径（如 testCondition[].testContent）`,
      )
      return issues
    }
  }

  const rangeRes = resolveDynamicRange(control, spec)
  if (!rangeRes.range) {
    invalid(rangeRes.message ?? '动态列替换范围不合法')
    return issues
  }
  const grid = buildDesignGrid(control)
  const bandRes = resolveBandRows(grid, spec)
  if (!bandRes.band) {
    invalid(bandRes.message ?? '动态表头行位置不合法')
    return issues
  }

  // 动态表头行 + 数据模板行的替换范围列必须都是无合并的独立单元格
  const range = rangeRes.range
  const spanLayout = computeSpanLayout(grid.cells, grid.rowCount, grid.colCount)
  const dynRows = [bandRes.band.headerRow]
  if (bandRes.band.hasRequirement) dynRows.push(bandRes.band.requirementRow)
  const templateRow = dataTemplateRowOf(grid)
  if (templateRow >= 0) dynRows.push(templateRow)
  for (const r of dynRows) {
    for (const c of range.indices) {
      const span = spanLayout[r]?.[c] ?? { skip: false, colSpan: 1, rowSpan: 1 }
      if (span.skip || span.colSpan !== 1 || span.rowSpan !== 1) {
        issues.push({
          code: 'DYNAMIC_COLUMNS_SPAN_UNSUPPORTED',
          message: `替换范围在第 ${r + 1} 行第 ${c + 1} 列存在合并单元格（或已被合并覆盖），无法展开为多列`,
          row: r,
          col: c,
        })
      }
    }
  }

  // 替换范围外仍有列绑定动态列数组的元素 → 物化后该数组字段会从行数据里移除，
  // 这些列会变成空白（漏配范围的典型症状），提前拦下来而不是静默丢数据。
  if (templateRow >= 0) {
    // 嵌套路径按叶子字段匹配：`testCondition[].testContent` 的动态数组是 testContent
    const field = fieldPath?.leaf ?? spec.field.trim()
    const outside: number[] = []
    for (let c = 0; c < grid.colCount; c++) {
      if (c >= range.c0 && c < range.c0 + range.R) continue
      if (spanLayout[templateRow]?.[c]?.skip) continue
      const cell = grid.cells[templateRow]?.[c]
      if (!cell) continue
      if (cellFieldPaths(cell).some((p) => pathUsesDynamicField(p, field))) outside.push(c + 1)
    }
    if (outside.length > 0) {
      invalid(
        `第 ${outside.join('、')} 列的数据格绑定了动态列数组 "${field}" 下的字段，但不在替换范围内：展开后这些列会变为空白。请把替换范围扩展到这些列，或改绑其它字段`,
      )
    }
  }
  return issues
}

/**
 * 列增删 / 移动后的范围自愈：在当前 columns 里找 columnIds 仍构成的最大连续段。
 *
 * - 返回 null = 范围已完全失效（起始列被删等），调用方应关闭动态列；
 * - 返回新 id 数组 = 应回写的 columnIds（columnId = 首元素）。
 */
export function normalizeDynamicRangeIds(control: TableControl): string[] | null {
  const spec = control.dynamicColumns
  if (!spec) return null
  const columns = control.columns ?? []
  const wanted = new Set(
    (spec.columnIds?.length ? spec.columnIds : [spec.columnId]).filter(Boolean),
  )
  let best: string[] = []
  let cur: string[] = []
  for (const col of columns) {
    if (col.id && wanted.has(col.id)) {
      cur.push(col.id)
      if (cur.length > best.length) best = [...cur]
    } else {
      cur = []
    }
  }
  return best.length > 0 ? best : null
}

/* ------------------------------- 主流程 ------------------------------- */

/**
 * 扫描模板 body 顶层表格，物化所有配置了 `dynamicColumns` 的表格。
 * 返回新 template + 警告；无动态列时原样返回入参（零开销）。
 */
export function materializeDynamicColumns(
  template: TemplateData<AnyControl>,
  data: Record<string, unknown>,
): DynamicColumnsMaterializeResult {
  const warnings: RenderWarning[] = []
  const doc = template.document
  const sections = doc.sections ?? []
  const bodyIndex = sections.findIndex((s) => s.type === 'body')
  if (bodyIndex < 0) return { template, warnings }

  const body = sections[bodyIndex]!
  const components = body.components ?? []

  // 快速路径：顶层没有动态列表格 → 只做嵌套告警扫描
  const hasTopLevel = components.some(
    (c) => c.type === 'table' && Boolean((c as TableControl).dynamicColumns),
  )
  if (!hasTopLevel) {
    warnNestedDynamicTables(components, warnings)
    return { template, warnings }
  }

  const unit: PageUnit = doc.page?.unit ?? 'mm'
  const usedIds = new Set(components.map((c) => c.id))
  const dataTableCount = components.filter(
    (c) => c.type === 'table' && isDataTable(c as TableControl),
  ).length

  let changed = false
  let splitCount = 0
  const nextComponents: AnyControl[] = []
  for (const control of components) {
    if (control.type !== 'table') {
      nextComponents.push(control)
      continue
    }
    const table = control as TableControl
    if (!table.dynamicColumns) {
      nextComponents.push(control)
      continue
    }
    const bands = materializeTableBands(table, data, unit, usedIds, warnings)
    if (!bands) {
      nextComponents.push(control)
      continue
    }
    changed = true
    if (bands.length > 1) splitCount++
    nextComponents.push(...bands)
  }
  warnNestedDynamicTables(nextComponents, warnings)

  if (!changed) return { template, warnings }

  // 多数据表 + 分带：静态表头/尾行带是独立控件，多流分页会参与重排 → 明确提示
  if (splitCount > 0 && dataTableCount > 1) {
    warnings.push({
      code: 'DYNAMIC_COLUMNS_MULTI_FLOW_UNSUPPORTED',
      message: `文档包含 ${dataTableCount} 张数据表，动态列分带（静态表头 / 固定尾行）在多流分页下可能被重新排序；建议让动态表成为唯一数据表`,
    })
  }

  const nextSections = sections.map((s, i) =>
    i === bodyIndex ? { ...s, components: nextComponents } : s,
  )
  return {
    template: {
      ...template,
      document: { ...doc, sections: nextSections },
    },
    warnings,
  }
}

/** 为生成的带取一个不与现有控件冲突的 id */
function claimId(base: string, used: Set<string>): string {
  let id = base
  let n = 1
  while (used.has(id)) id = `${base}~${n++}`
  used.add(id)
  return id
}

/** 生成带（静态表头 / 固定尾行）的 options：清掉只对数据表有意义的分页/聚合配置 */
function staticBandOptions(options: TableOptions | undefined): TableOptions | undefined {
  if (!options) return undefined
  const next: TableOptions = { ...options }
  delete next.vMerge
  delete next.summaryRow
  delete next.keepTogether
  delete next.repeatHeader
  delete next.repeatFooter
  delete next.pageRows
  delete next.fixBottomRows
  delete next.fixBottomMargin
  delete next.mergeSheets
  return next
}

/** 单表物化。配置/数据不合法时返回 null（调用方保留原表，避免半物化状态）。 */
function materializeTableBands(
  control: TableControl,
  data: Record<string, unknown>,
  unit: PageUnit,
  usedIds: Set<string>,
  warnings: RenderWarning[],
): TableControl[] | null {
  const spec = control.dynamicColumns
  if (!spec) return null
  const pushWarn = (code: RenderWarning['code'], message: string): void => {
    warnings.push({ code, message, controlId: control.id })
  }

  /* ── 1. 结构校验（与设计器面板共用同一检查器） ── */
  const issues = checkDynamicColumnsConfig(control)
  if (issues.length > 0) {
    for (const issue of issues) {
      warnings.push({ code: issue.code, message: issue.message, controlId: control.id })
    }
    return null
  }
  const rangeRes = resolveDynamicRange(control, spec)
  const grid = buildDesignGrid(control)
  const bandRes = resolveBandRows(grid, spec)
  if (!rangeRes.range || !bandRes.band) return null
  const range = rangeRes.range
  const band = bandRes.band

  const rawField = spec.field.trim()
  const keyField = spec.keyField.trim()
  const valueField = spec.valueField.trim()
  const requirementField = spec.requirementField?.trim() ?? ''

  /* ── 2. 行数据：按「数组字段」解析行粒度（支持嵌套数组，如 testCondition[].testContent） ── */
  const dataSource = control.dataSource?.trim() || null
  const fieldPath = parseDynamicFieldPath(rawField, dataSource)
  if (!fieldPath) {
    pushWarn(
      'DYNAMIC_COLUMNS_INVALID',
      `动态列「数组字段」路径非法："${rawField}"：不能为空，不能以 [] 结尾；应填数组元素上的字段（如 resultValue，或下钻路径 testCondition[].testContent）`,
    )
    return null
  }
  const specField = fieldPath.leaf
  const grain = resolveGrainRows(control, fieldPath, data, warnings)
  if (!grain) return null
  const rows = grain.records

  /* ── 3. 收集列 key（首次出现顺序）+ 标准要求（首个非空值） ── */
  const keys: string[] = []
  const seen = new Set<string>()
  const requirements = new Map<string, string>()
  const conflicts = new Set<string>()
  let missingKeyEntries = 0

  for (const row of rows) {
    const arr = row[specField]
    if (!Array.isArray(arr)) continue
    for (const entry of arr) {
      if (!isRecord(entry)) continue
      const key = keyText(entry[keyField])
      if (!key) {
        missingKeyEntries++
        continue
      }
      if (!seen.has(key)) {
        seen.add(key)
        keys.push(key)
      }
      if (band.hasRequirement && requirementField) {
        const req = cellText(entry[requirementField])
        if (!req) continue
        const prev = requirements.get(key)
        if (prev === undefined) requirements.set(key, req)
        else if (prev !== req) conflicts.add(key)
      }
    }
  }

  if (missingKeyEntries > 0) {
    pushWarn(
      'DYNAMIC_COLUMNS_INVALID',
      `动态列有 ${missingKeyEntries} 个条目缺少 keyField "${keyField}"，已跳过`,
    )
  }

  const maxColumns = Math.max(1, Math.trunc(spec.maxColumns ?? DEFAULT_MAX_DYNAMIC_COLUMNS))
  let effectiveKeys = keys
  if (keys.length > maxColumns) {
    effectiveKeys = keys.slice(0, maxColumns)
    pushWarn(
      'DYNAMIC_COLUMNS_TRUNCATED',
      `动态列数 ${keys.length} 超过上限 ${maxColumns}，已截断到前 ${maxColumns} 列`,
    )
  }
  if (effectiveKeys.length === 0) {
    if (rows.length === 0) {
      // 空数据：保留三带结构（静态表头 / 固定尾行按设计渲染），动态带用 1 个空列占位
      effectiveKeys = ['']
      pushWarn('DYNAMIC_COLUMNS_EMPTY', '数据为空：动态列暂按 1 个空列占位')
    } else {
      // 有数据却收不到 key = 字段映射写错（最常见：数组字段填了数据源本身）。
      // 不能退化成 1 个空列继续物化 —— 那会丢掉范围列的内容，并让范围外的嵌套
      // 数组绑定在「数据源级行 + 无父链」下退化成整数组 join（逗号串）。
      const arrayRows = rows.filter((row) => Array.isArray(row[specField])).length
      const hint = fieldPath.nested
        ? `请确认「数组字段」路径里每层 [] 与字段名一致（"${rawField}" → 行粒度下钻到 ${fieldPath.grainSegs.filter((s) => s !== '[]').join(' → ')}，叶子字段 "${specField}"），且该叶子字段在展开后的行对象上是数组`
        : `请填每一行对象上的数组字段（如 resultValue），而不是数据源本身（${dataSource ?? '内嵌 data'}）；列名 key / 值字段 / 要求字段需是该数组元素的字段`
      pushWarn(
        'DYNAMIC_COLUMNS_EMPTY',
        arrayRows === 0
          ? `动态列未展开：数组字段 "${rawField}" 在 ${rows.length} 行数据里都不是数组。${hint}。已保留原表`
          : `动态列未展开：数组字段 "${rawField}" 的条目里没有可用的列名 key "${keyField}"。请确认列名 key 是该数组元素的字段。已保留原表`,
      )
      return null
    }
  }
  if (conflicts.size > 0) {
    pushWarn(
      'DYNAMIC_COLUMNS_CONFLICT',
      `列 ${[...conflicts].join('、')} 的标准要求在多行数据中不一致，已取首个非空值`,
    )
  }

  /* ── 4. 数据行扁平化：每行追加 __op_dyn_i 字段 ── */
  const dynFields = effectiveKeys.map((_, i) => `${DYNAMIC_COLUMN_FIELD_PREFIX}${i}`)
  const flatRows = rows.map((row, i) => {
    // ★ 非动态列必须保持「原数据源行」的取值语义，否则只配了替换范围、没配
    //   绝对路径的固定列（itemSeq / testPicture / customerTestPicture …）会
    //   因为行粒度下钻到 testCondition 而全部变空。
    //   做法：把祖先行（item 级）的字段平铺进数据行，下钻行自己的字段最后写入
    //   （同名时更具体的一层优先）。父级链 dataParents 仍保留，供绝对路径 sticky。
    const rec: Record<string, unknown> = {}
    for (const parent of grain.parents[i] ?? []) {
      if (isRecord(parent)) Object.assign(rec, parent)
    }
    Object.assign(rec, row)
    const arr = Array.isArray(row[specField]) ? (row[specField] as unknown[]) : []
    delete rec[specField]
    const byKey = new Map<string, unknown>()
    for (const entry of arr) {
      if (!isRecord(entry)) continue
      const key = keyText(entry[keyField])
      if (!key || byKey.has(key)) continue
      byKey.set(key, entry[valueField])
    }
    dynFields.forEach((field, i) => {
      const v = byKey.get(effectiveKeys[i]!)
      rec[field] = v === null || v === undefined ? '' : v
    })
    return rec
  })
  // 父级链（每行对齐）：下钻行粒度时固定列的父级绝对路径靠 __parentRows sticky
  const dataParents = grain.parents.some((p) => p.length > 0) ? grain.parents : undefined

  /* ── 5. 列配置：替换范围（R 列）→ N 列（样式 / 对齐 / 格式从范围首列克隆） ── */
  const firstCol = control.columns[range.c0]!
  const rangeWidth = range.indices.reduce(
    (sum, i) => sum + (control.columns[i]?.width ?? 0),
    0,
  )
  const dynWidth = rangeWidth > 0 ? rangeWidth / effectiveKeys.length : 20
  const dynColumns: TableColumn[] = effectiveKeys.map((key, i) => ({
    ...firstCol,
    id: `${firstCol.id}__dyn_${i}`,
    title: key,
    field: dynFields[i],
    expression: undefined,
    aggregate: false,
    width: dynWidth,
  }))
  const nextColumns: TableColumn[] = [
    ...control.columns.slice(0, range.c0),
    ...dynColumns,
    ...control.columns.slice(range.c0 + range.R),
  ]

  /* ── 6. 网格上下文 + 几何 ── */
  const spanLayout = computeSpanLayout(grid.cells, grid.rowCount, grid.colCount)
  const dataTemplateRow = dataTemplateRowOf(grid)
  const expansion: ExpansionContext = {
    grid,
    spanLayout,
    range,
    headerRow: band.headerRow,
    requirementRow: band.requirementRow,
    hasRequirement: band.hasRequirement,
    dataTemplateRow,
    effectiveKeys,
    requirements,
    dynFields,
    dataSource,
    grainPath: grain.grainPath,
  }

  const nextOptions = cleanupBodyOptions(control, range, pushWarn)
  const nextSummary = filterSummaryFields(control, range)
  const heights = designRowHeights(control)
  const H = grid.headerRows
  const F = grid.staticRows

  /* ── 7. 无需分带（S=0 且 F=0）或固定尾行含聚合 token → 整表展开（v1 行为） ── */
  const needsSplit = band.staticHeaderRows > 0 || F > 0
  if (!needsSplit || footerHasAggToken(grid, H, F)) {
    if (needsSplit) {
      pushWarn(
        'DYNAMIC_COLUMNS_INVALID',
        '固定尾行含聚合 token（{{#pageSum}} 等），已回退为整表展开以保留聚合语义（静态表头行无法保持原列布局）',
      )
    }
    const allRows = Array.from({ length: grid.rowCount }, (_, r) => r)
    return [
      {
        ...control,
        columns: nextColumns,
        cells: buildExpandedCells(expansion, allRows),
        headerRows: H,
        staticRows: F,
        rowHeights: undefined,
        dataSource: '__embedded__',
        data: flatRows,
        dataParents,
        options: nextOptions,
        summary: nextSummary,
        dynamicColumns: undefined,
      },
    ]
  }

  /* ── 8. 三带几何：head / body / foot 首尾相接，body 底 == 原表设计底 ── */
  const T = toMm(control.top, unit)
  const Hc = toMm(control.height, unit)
  const headHeights = heights.slice(0, band.staticHeaderRows)
  const footHeights = heights.slice(H + 1, H + 1 + F)
  const H1 = headHeights.reduce((sum, h) => sum + h, 0)
  const H3 = footHeights.reduce((sum, h) => sum + h, 0)
  const borders = control.options?.borders ?? 'all'
  const rowBorders = borders === 'all' || borders === 'horizontal'
  const seam = band.staticHeaderRows > 0 && borders !== 'none' ? BAND_SEAM_MM : 0
  // 上/下带都是布局网格，末行会画 border-bottom；auto 行高下 DOM 末行比设计高
  // 多 0.129mm（边框吸附）。把它计入带高，接缝才落在真实的 −0.2mm，而非 −0.32mm。
  const autoHeight =
    (control.options?.rowHeightMode ?? 'auto') === 'auto' && !control.rowHeights
  const snapGrowth = rowBorders && autoHeight ? LAST_ROW_SNAP_MM : 0
  const headRenderH = H1 + (band.staticHeaderRows > 0 ? snapGrowth : 0)
  const footRenderH = H3 + (F > 0 ? snapGrowth : 0)
  const bodyTopMm = T + headRenderH - seam
  const bodyBottomMm = Math.max(T + Hc, bodyTopMm + 1)
  const bodyHeightMm = bodyBottomMm - bodyTopMm

  const headId = claimId(`${control.id}__head`, usedIds)
  const footId = claimId(`${control.id}__foot`, usedIds)
  const bands: TableControl[] = []

  /* 静态表头带：原 header 行 0..S-1，保持 is-header 样式，只在第 1 页 */
  if (band.staticHeaderRows > 0 && H1 > 0) {
    bands.push(
      buildStaticBand(control, {
        id: headId,
        top: fromMm(T, unit),
        height: fromMm(headRenderH, unit),
        cells: cloneBandCells(grid, 0, band.staticHeaderRows),
        headerRows: band.staticHeaderRows,
        designRows: 0,
        rowHeights: headHeights,
      }),
    )
  }

  /* 动态数据带：原 id 不变（仍是唯一 flow table），2~3 行、每页重复动态表头 */
  const bodyRows: number[] = [band.headerRow]
  if (band.hasRequirement) bodyRows.push(band.requirementRow)
  if (dataTemplateRow >= 0) bodyRows.push(dataTemplateRow)
  bands.push({
    ...control,
    top: fromMm(bodyTopMm, unit),
    height: fromMm(bodyHeightMm, unit),
    columns: nextColumns,
    cells: buildExpandedCells(expansion, bodyRows),
    headerRows: band.bandRows,
    staticRows: 0,
    designRows: undefined,
    rowHeights: undefined,
    dataSource: '__embedded__',
    data: flatRows,
    dataParents,
    options: nextOptions ? { ...nextOptions, keepTogether: false } : { keepTogether: false },
    summary: nextSummary,
    dynamicColumns: undefined,
  } as TableControl)

  /* 固定尾行带：原 static 行，保持原列布局，只在最后一页紧贴末片 */
  if (F > 0 && H3 > 0) {
    bands.push(
      buildStaticBand(control, {
        id: footId,
        top: fromMm(bodyBottomMm, unit),
        height: fromMm(footRenderH, unit),
        cells: cloneBandCells(grid, H + 1, F),
        headerRows: 0,
        designRows: F,
        rowHeights: footHeights,
      }),
    )
  }

  return bands
}

/* ----------------------------- 单元格重建 ----------------------------- */

interface ExpansionContext {
  grid: DesignGrid
  spanLayout: CellSpan[][]
  range: DynamicRange
  headerRow: number
  requirementRow: number
  hasRequirement: boolean
  dataTemplateRow: number
  effectiveKeys: string[]
  requirements: Map<string, string>
  dynFields: string[]
  dataSource: string | null
  /** 下钻后的绝对行路径（如 `stabilityTestItems[].testCondition[]`）；null = 未下钻 */
  grainPath: string | null
}

/**
 * 重建单元格矩阵（**满宽矩阵**：每行长度 = 新列数）。
 *
 * - 替换范围列只在范围首列位置写入 N 个动态格（key 行文字 / 要求行文字 / 模板行字段）；
 * - 范围外固定列按 `c < c0 ? c : c - R + N` 映射到新下标；
 * - `span.skip` 格保持空对象，由引擎的 computeSpanLayout 重新推导；
 * - 非动态行（整表回退路径里的静态尾行）按 v1 行为把范围首列克隆 N 份。
 */
function buildExpandedCells(ctx: ExpansionContext, rowsToEmit: number[]): TableCell[][] {
  const { grid, spanLayout, range } = ctx
  const N = ctx.dynFields.length
  const newColCount = grid.colCount - range.R + N
  const out: TableCell[][] = []

  for (const r of rowsToEmit) {
    const origRow = grid.cells[r] ?? []
    const row: TableCell[] = Array.from({ length: newColCount }, () => ({}))
    for (let c = 0; c < grid.colCount; c++) {
      if (c >= range.c0 && c < range.c0 + range.R) {
        if (c !== range.c0) continue
        const base = origRow[c] ?? {}
        if (r === ctx.headerRow) {
          for (let i = 0; i < N; i++) row[c + i] = cellWithText(base, ctx.effectiveKeys[i]!)
        } else if (ctx.hasRequirement && r === ctx.requirementRow) {
          for (let i = 0; i < N; i++) {
            row[c + i] = cellWithText(base, ctx.requirements.get(ctx.effectiveKeys[i]!) ?? '')
          }
        } else if (r === ctx.dataTemplateRow) {
          for (let i = 0; i < N; i++) row[c + i] = cellWithField(base, ctx.dynFields[i]!)
        } else {
          // 静态尾行等其它行：把范围首列内容克隆 N 份，避免无内容输出
          for (let i = 0; i < N; i++) row[c + i] = cloneCell(base)
        }
        continue
      }

      const span = spanLayout[r]?.[c] ?? { skip: false, colSpan: 1, rowSpan: 1 }
      if (span.skip) continue

      const cell = cloneCell(origRow[c] ?? {})
      rebaseCellPaths(cell, ctx.dataSource, ctx.grainPath)
      const newC = c < range.c0 ? c : c - range.R + N
      // 防御：锚点跨列跨进替换区（结构校验已禁止；此处只兜底收敛）
      if (c < range.c0 && c + span.colSpan > range.c0) cell.colSpan = range.c0 - c
      row[newC] = cell
    }
    out.push(row)
  }
  return out
}

/** 克隆布局网格带的行区间，并把超界的 rowSpan 收敛到带内 */
function cloneBandCells(grid: DesignGrid, start: number, count: number): TableCell[][] {
  const rows: TableCell[][] = []
  for (let r = start; r < start + count; r++) {
    const src = grid.cells[r] ?? []
    const row = src.map(cloneCell)
    for (const cell of row) {
      if (cell.rowSpan && cell.rowSpan > count - (r - start)) {
        cell.rowSpan = Math.max(1, count - (r - start))
      }
    }
    rows.push(row)
  }
  return rows
}

/** 生成静态带（布局网格）：清掉数据源/动态列/聚合等只对数据表有意义的配置 */
function buildStaticBand(
  control: TableControl,
  opts: {
    id: string
    top: number
    height: number
    cells: TableCell[][]
    headerRows: number
    designRows: number
    rowHeights: number[]
  },
): TableControl {
  return {
    ...control,
    id: opts.id,
    top: opts.top,
    height: opts.height,
    // 静态带是纯布局网格：单元格内容全部靠自身 segments 字面量，列级绑定必须清空。
    // 否则布局网格对「空单元格」会回退到列绑定求值（table-engine staticCellText），
    // 数组路径（result[].resultValue[].x）会被 join 成一长串灌进签字栏的空白格。
    columns: control.columns.map((c) => {
      const next: TableColumn = { ...c }
      delete next.field
      delete next.expression
      delete next.aggregate
      return next
    }),
    cells: opts.cells,
    headerRows: opts.headerRows,
    designRows: opts.designRows,
    staticRows: 0,
    rowHeights: opts.rowHeights,
    dataSource: undefined,
    data: undefined,
    dynamicColumns: undefined,
    groupBy: undefined,
    summary: undefined,
    name: control.name ? `${control.name} · ${opts.headerRows > 0 ? '表头' : '表尾'}` : undefined,
    options: staticBandOptions(control.options),
  }
}

/** vMerge / summaryRow 里引用了被替换列的配置必须清掉（否则该列静默不生效） */
function cleanupBodyOptions(
  control: TableControl,
  range: DynamicRange,
  pushWarn: (code: RenderWarning['code'], message: string) => void,
): TableOptions | undefined {
  const opts = control.options
  if (!opts) return opts
  let vm = opts.vMerge
  let summaryRow = opts.summaryRow
  let changed = false

  if (vm?.columns?.length) {
    const removed = vm.columns.filter((id) => range.ids.includes(id))
    if (removed.length) {
      pushWarn(
        'DYNAMIC_COLUMNS_INVALID',
        `vMerge 引用了被替换的列 ${removed.join('、')}，展开后已不存在，已从 vMerge 配置中移除`,
      )
      vm = { ...vm, columns: vm.columns.filter((id) => !range.ids.includes(id)) }
      changed = true
    }
  }
  if (summaryRow?.fields?.length) {
    const removedFields = range.ids
      .map((id) => control.columns.find((c) => c.id === id)?.field)
      .filter((f): f is string => Boolean(f))
    if (removedFields.length && summaryRow.fields.some((f) => removedFields.includes(f))) {
      summaryRow = {
        ...summaryRow,
        fields: summaryRow.fields.filter((f) => !removedFields.includes(f)),
      }
      changed = true
    }
  }
  if (!changed) return opts
  return { ...opts, vMerge: vm, summaryRow }
}

/** 表格顶层 summary 数组里引用了被替换列 field 的条目要移除 */
function filterSummaryFields(
  control: TableControl,
  range: DynamicRange,
): TableControl['summary'] {
  const summary = control.summary
  if (!summary?.length) return summary
  const fields = new Set(
    range.ids
      .map((id) => control.columns.find((c) => c.id === id)?.field)
      .filter((f): f is string => Boolean(f)),
  )
  if (!fields.size) return summary
  return summary.filter((s) => !fields.has(s.field))
}

/** 静态尾行任一行含聚合 token（{{#pageSum}} 等）→ 分带会丢聚合语义，需要整表回退 */
function footerHasAggToken(grid: DesignGrid, headerRows: number, staticRows: number): boolean {
  if (staticRows <= 0) return false
  for (let r = headerRows + 1; r < headerRows + 1 + staticRows; r++) {
    for (const cell of grid.cells[r] ?? []) {
      if (isAggToken(cellPlainText(cell).trim())) return true
    }
  }
  return false
}
