<script setup lang="ts">
/**
 * TableProps —— 表格控件属性（§5.4）
 * 核心 3 开关置顶（repeatHeader / repeatFooter / pageRows），进阶折叠。
 *
 * #100 网格管理：表头/正文/静态尾行数 stepper、列增删与左右移动、表格默认单元格样式、列单元格样式。
 * 所有网格变更走 table-cells.ts 的纯函数（setGridRows / addTableColumn / removeTableColumn / moveTableColumn），
 * 保证 cells 矩阵与 headerRows/designRows/staticRows 元数据始终一致。
 */
import { computed, ref } from 'vue'
import {
  NAutoComplete,
  NButton,
  NInput,
  NInputNumber,
  NSelect,
  NSwitch,
  NColorPicker,
  NCollapse,
  NCollapseItem,
  NTooltip,
} from 'naive-ui'
import type { DynamicColumnsSpec, TableColumn, TableControl, TableOptions, TableCellStyle, CellFormat, CellFormatKind, TableStylePreset } from '@op/types/control'
import { useDesignerStore } from '@op/design/stores/designer'
import { useFieldCatalogStore } from '@op/design/stores/fieldCatalog'
import {
  addTableColumn,
  ensureColumnIds,
  headerRowsOf,
  isDataTable,
  moveTableColumn,
  removeTableColumn,
  setGridRows,
} from '@op/core/layout-engine/table-cells'
import {
  checkDynamicColumnsConfig,
  normalizeDynamicRangeIds,
} from '@op/core/layout-engine/dynamic-columns'
import {
  formatKindOptions,
  datePatternOptions,
  currencyCodeOptions,
  makeFormat,
  needsPattern,
  needsDigits,
  needsCode,
  supportsThousands,
} from '@op/design/format-options'
import { tableStyleLabel, TABLE_STYLE_PRESETS } from '@op/design/canvas/table-style-presets'
import TableStylePickerModal from '@op/design/modals/TableStylePickerModal.vue'
import VariableModal from './VariableModal.vue'

const store = useDesignerStore()
const control = computed(() => store.selectedControl as TableControl | null)
const isData = computed(() => Boolean(control.value?.dataSource?.trim()))

function patch(p: Record<string, unknown>): void {
  if (control.value) store.updateControl(control.value.id, p)
}

function patchOptions(p: Partial<TableOptions>): void {
  if (!control.value) return
  const next: Record<string, unknown> = { ...control.value.options, ...p }
  // 清理被显式置 undefined 的键（如关闭合计行时 summaryRow:undefined），避免脏字段残留
  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k]
  patch({ options: next as unknown as TableOptions })
}

function patchColumn(index: number, p: Partial<TableColumn>): void {
  if (!control.value) return
  const columns = control.value.columns.map((c, i) => (i === index ? { ...c, ...p } : c))
  patch({ columns })
}

/**
 * 列字段下拉选项：与左侧数据源联动。
 * 数据表的列字段应是「数组（明细）字段」——路径含 `ReportItems[].`，运行期按行迭代取值。
 * 自由文本仍允许（用户可手填任意路径），故用 NAutoComplete 而非 NSelect。
 */
const columnFieldOptions = computed(() => {
  const list = ds.flatFields.filter((f) => f.path.includes('[]'))
  return [
    { label: '（不绑定）', value: '' },
    ...list.map((f) => ({
      label: `${f.label}  ·  ${f.path}`,
      value: f.path,
    })),
  ]
})

/**
 * 数据源下拉选项：仅展示明细（数组）表的数组路径。
 *
 * 修复背景：原先误用 <BindingEditor>（字段路径编辑器）做 Table 的 dataSource 下拉，
 * 导致下拉里只有 `Header.ReportNo` 这类字段路径，看不到 `ReportItems` 数组路径，
 * 用户被迫手敲 `ReportItems` 才能展开行。
 *
 * 运行时契约：TableControl.dataSource 是「数组路径」，由 resolveRows() 直接 resolveBinding()
 * 取数组（见 table-engine.ts）。数组路径 = pathPrefix 去掉 `[]` 后缀。
 *
 * - 业务数据源（isArray=true）：从 activeSource.tables 推导
 * - 导入数据场景（"__embedded__"）：保留占位项
 * - tag + filterable：仍允许手填自定义数组路径（兼容老模板）
 */
const dataSourceOptions = computed(() => {
  const tables = ds.activeSource?.tables ?? []
  const businessTables = tables
    .filter((t) => t.isArray)
    .map((t) => {
      // pathPrefix 形如 "ReportItems[]." / "items[]"，去掉 [] 与可选的尾点即数组路径
      const arrayPath = (t.pathPrefix ?? '').replace(/\[\]\.?,?$/, '')
      if (!arrayPath) return null
      return {
        label: `${t.name}（${arrayPath}）`,
        value: arrayPath,
      }
    })
    .filter((o): o is { label: string; value: string } => o !== null)
  return [
    ...businessTables,
    { label: '导入数据（内嵌 __embedded__）', value: '__embedded__' },
  ]
})

/** 列是否参与尾行合计（本页合计 / 总计） */
function setColumnAggregate(index: number, on: boolean): void {
  patchColumn(index, { aggregate: on ? true : false })
}

/* --------------------- M3 P0-1 vMerge（同值纵向合并）--------------------- */
/**
 * 列是否启用 vMerge：勾选 → 把列 id 加入 options.vMerge.columns；取消 → 移出。
 * 列 id 由 buildTableModel 入口的 ensureColumnIds 兜底生成（详见 table-cells.ts），
 * UI 上读 col.id 即可；老模板列若没 id，此处返回 undefined 也不会崩（兜底后必有值）。
 */
function isVMergeCol(index: number): boolean {
  const c = control.value?.columns?.[index]
  if (!c?.id) return false
  const vm = control.value?.options?.vMerge?.columns
  return Array.isArray(vm) && vm.includes(c.id)
}

function setVMergeCol(index: number, on: boolean): void {
  const c = control.value?.columns?.[index]
  if (!c?.id) return // 列无 id 时不响应（ensureColumnIds 兜底，但保险起见）
  const opts = control.value?.options
  const current: string[] = opts?.vMerge?.columns ?? []
  const next = on
    ? current.includes(c.id) ? current : [...current, c.id]
    : current.filter((id) => id !== c.id)
  patchOptions({ vMerge: { ...opts?.vMerge, columns: next } })
}

/** 应用一个返回"新控件"的网格纯函数（保持类型/ID 不变） */
function applyGrid(fn: (c: TableControl) => TableControl): void {
  const c = control.value
  if (!c) return
  store.updateControl(c.id, fn(c))
}

/* ----------------------------- 网格结构（行） ----------------------------- */

function setHeaderRows(v: number | null): void {
  applyGrid((c) => clampDynamicBandRows(setGridRows(c, { headerRows: v ?? 0 })))
}
function setDesignRows(v: number | null): void {
  applyGrid((c) => setGridRows(c, { designRows: v ?? 0 }))
}
function setStaticRows(v: number | null): void {
  applyGrid((c) => setGridRows(c, { staticRows: v ?? 0 }))
}

/* ------------------------------- 列管理 ------------------------------- */

/** 列增删 / 移动后自愈动态列替换范围（范围彻底失效则关闭动态列） */
function healDynamicRange(c: TableControl): TableControl {
  if (!c.dynamicColumns) return c
  const ids = normalizeDynamicRangeIds(c)
  if (!ids?.length) return { ...c, dynamicColumns: undefined }
  const spec = c.dynamicColumns
  const same =
    spec.columnId === ids[0] &&
    (spec.columnIds?.length ?? 0) === ids.length &&
    ids.every((id, i) => spec.columnIds?.[i] === id)
  return same ? c : { ...c, dynamicColumns: { ...spec, columnId: ids[0]!, columnIds: ids } }
}

function addColumn(): void {
  applyGrid((c) => healDynamicRange(addTableColumn(c)))
}
function removeColumn(index: number): void {
  const c = control.value
  if (!c) return
  store.updateControl(c.id, healDynamicRange(removeTableColumn(c, index)))
}
function moveColumn(index: number, dir: -1 | 1): void {
  applyGrid((c) => healDynamicRange(moveTableColumn(c, index, index + dir)))
}

/* --------------------------- 动态列（行转列） --------------------------- */

const dynamicSpec = computed(() => control.value?.dynamicColumns ?? null)
const headerRowCount = computed(() => (control.value ? headerRowsOf(control.value) : 1))

const dynamicColumnOptions = computed(() =>
  (control.value?.columns ?? []).map((c, i) => ({
    label: `第 ${i + 1} 列 · ${c.title || '（无标题）'}`,
    value: c.id ?? '',
  })),
)

/** 当前替换范围（columnIds，兼容旧模板的单个 columnId） */
const dynamicRangeIds = computed<string[]>(() => {
  const s = dynamicSpec.value
  if (!s) return []
  return (s.columnIds?.length ? s.columnIds : [s.columnId]).filter(Boolean)
})
const dynamicStartIndex = computed(() => {
  const cols = control.value?.columns ?? []
  const i = cols.findIndex((c) => c.id === dynamicRangeIds.value[0])
  return i >= 0 ? i : 0
})
const dynamicColumnCount = computed(() => Math.max(1, dynamicRangeIds.value.length))
const dynamicRangeMax = computed(() =>
  Math.max(1, (control.value?.columns.length ?? 1) - dynamicStartIndex.value),
)
const dynamicRangeLabel = computed(() => {
  const cols = control.value?.columns ?? []
  if (!dynamicRangeIds.value.length) return '—'
  const width = dynamicRangeIds.value.reduce(
    (sum, id) => sum + (cols.find((c) => c.id === id)?.width ?? 0),
    0,
  )
  const start = dynamicStartIndex.value + 1
  const end = dynamicStartIndex.value + dynamicRangeIds.value.length
  return start === end ? `第 ${start} 列（${width}mm）` : `第 ${start}–${end} 列（共 ${width}mm）`
})

/** 配置级校验（与运行期物化器共用同一检查器） */
const dynamicIssues = computed(() =>
  control.value?.dynamicColumns ? checkDynamicColumnsConfig(control.value) : [],
)

/** 分带预览：静态表头只在第 1 页 / 动态表头每页重复 / 固定尾行只在最后一页 */
const dynamicBandInfo = computed(() => {
  const c = control.value
  const s = dynamicSpec.value
  if (!c || !s) return null
  const H = headerRowsOf(c)
  const hasReq = Boolean(s.requirementField?.trim()) && (s.requirementRow ?? 1) >= 0
  const bandRows = hasReq ? 2 : 1
  return {
    staticHeaderRows: Math.max(0, H - bandRows),
    bandRows,
    staticFooterRows: isDataTable(c) ? Math.max(0, c.staticRows ?? 0) : 0,
  }
})

function setDynamicRange(startIndex: number, count: number): void {
  const c = control.value
  if (!c) return
  const ids = c.columns
    .slice(startIndex, startIndex + count)
    .map((col) => col.id)
    .filter((id): id is string => Boolean(id))
  if (!ids.length) return
  patchDynamic({ columnId: ids[0]!, columnIds: ids })
}

function setDynamicStart(id: string | null): void {
  const c = control.value
  if (!c || !id) return
  const idx = c.columns.findIndex((col) => col.id === id)
  if (idx < 0) return
  const count = Math.min(dynamicColumnCount.value, c.columns.length - idx)
  setDynamicRange(idx, count)
}

function setDynamicCount(v: number | null): void {
  const count = Math.min(dynamicRangeMax.value, Math.max(1, Math.trunc(v ?? 1)))
  setDynamicRange(dynamicStartIndex.value, count)
}

/** 开启：补列 id + 至少 2 行表头（key 行 + 要求行），默认替换最后一列 */
function setDynamicColumns(on: boolean): void {
  const c = control.value
  if (!c) return
  if (!on) {
    patch({ dynamicColumns: undefined })
    return
  }
  let next = ensureColumnIds(c)
  if (headerRowsOf(next) < 2) next = setGridRows(next, { headerRows: 2 })
  const col = next.columns[next.columns.length - 1]
  const headerRow = Math.max(0, headerRowsOf(next) - 2)
  store.updateControl(c.id, {
    ...next,
    dynamicColumns: {
      columnId: col?.id ?? '',
      columnIds: col?.id ? [col.id] : [],
      field: 'resultValue',
      keyField: 'standard',
      valueField: 'testResult',
      requirementField: 'standardRequirement',
      headerRow,
      requirementRow: headerRow + 1,
      maxColumns: 64,
    },
  })
}

function patchDynamic(p: Partial<DynamicColumnsSpec>): void {
  const c = control.value
  if (!c?.dynamicColumns) return
  patch({ dynamicColumns: { ...c.dynamicColumns, ...p } })
}

/** 表头行数变化后把动态表头行 / 要求行夹回「表头最后 1~2 行」 */
function clampDynamicBandRows(c: TableControl): TableControl {
  const spec = c.dynamicColumns
  if (!spec) return c
  const H = headerRowsOf(c)
  const hasReq = Boolean(spec.requirementField?.trim()) && (spec.requirementRow ?? 1) >= 0
  const bandRows = hasReq ? 2 : 1
  if (H < bandRows) return c
  const headerRow = H - bandRows
  const requirementRow = hasReq ? headerRow + 1 : -1
  if (spec.headerRow === headerRow && spec.requirementRow === requirementRow) return c
  return { ...c, dynamicColumns: { ...spec, headerRow, requirementRow } }
}

function setDynamicHeaderRow(v: number | null): void {
  const c = control.value
  if (!c) return
  const H = headerRowsOf(c)
  const headerRow = Math.min(Math.max(1, Math.trunc(v ?? 1)), Math.max(1, H)) - 1
  const spec = c.dynamicColumns
  const hasReq = Boolean(spec?.requirementField?.trim()) && (spec?.requirementRow ?? 1) >= 0
  patchDynamic({
    headerRow,
    ...(hasReq && headerRow + 1 < H ? { requirementRow: headerRow + 1 } : {}),
  })
}

/** UI 1-based；0 = 不生成要求行（存 -1） */
const dynamicRequirementRow = computed(() => {
  const s = dynamicSpec.value
  if (!s?.requirementField?.trim()) return 0
  const r = s.requirementRow ?? 1
  return r < 0 ? 0 : r + 1
})

function setDynamicRequirementRow(v: number | null): void {
  const c = control.value
  if (!c) return
  const n = Math.trunc(v ?? 0)
  if (n <= 0) {
    patchDynamic({ requirementRow: -1 })
    return
  }
  const H = headerRowsOf(c)
  const headerRow = c.dynamicColumns?.headerRow ?? 0
  const row = Math.min(Math.max(1, n), Math.max(1, H)) - 1
  patchDynamic({ requirementRow: row > headerRow ? row : headerRow + 1 })
}

function isDynamicColumn(col: TableColumn): boolean {
  return Boolean(col.id && dynamicRangeIds.value.includes(col.id))
}

/** 列「字段」的变量选择弹窗（数据列字段应为明细数组字段，弹窗展示全部字段 + 类型 + 示例值） */
const colVarShow = ref(false)
const colVarIndex = ref(-1)
function openColVar(i: number): void {
  colVarIndex.value = i
  colVarShow.value = true
}
function onColVarConfirm(path: string): void {
  if (colVarIndex.value >= 0) patchColumn(colVarIndex.value, { field: path })
}

/* ------------------------------ 样式编辑 ------------------------------ */

const alignOptions = [
  { label: '左', value: 'left' },
  { label: '中', value: 'center' },
  { label: '右', value: 'right' },
]

/** 当前表格样式预设（用于「样式库」弹窗选中高亮与按钮文案） */
const currentStyle = computed<TableStylePreset>(
  () => (control.value?.options?.tableStyle ?? 'none') as TableStylePreset,
)
const pickerShow = ref(false)
function pickStyle(key: TableStylePreset): void {
  const meta = TABLE_STYLE_PRESETS.find((p) => p.key === key)
  // 预设若捆绑了边框方案，则配色 + 框线一并套用；否则只改配色、保留当前边框
  patchOptions(meta?.borders ? { tableStyle: key, borders: meta.borders } : { tableStyle: key })
}
const valignOptions = [
  { label: '顶部', value: 'top' },
  { label: '居中', value: 'middle' },
  { label: '底部', value: 'bottom' },
]

/** 合并补丁并清理"被清空"的项（null / 空串），避免脏样式残留 */
function mergeClean(cur: Record<string, unknown>, p: Record<string, unknown>): Record<string, unknown> {
  const next = { ...cur, ...p }
  for (const k of Object.keys(next)) {
    if (next[k] === null || next[k] === '') delete next[k]
  }
  return next
}

function patchDefaultStyle(p: Record<string, unknown>): void {
  if (!control.value) return
  const cur = (control.value.options?.defaultCellStyle ?? {}) as Record<string, unknown>
  patchOptions({ defaultCellStyle: mergeClean(cur, p) as unknown as TableCellStyle })
}

function patchColumnStyle(index: number, p: Record<string, unknown>): void {
  if (!control.value) return
  const cur = (control.value.columns[index]?.style ?? {}) as Record<string, unknown>
  patchColumn(index, { style: mergeClean(cur, p) as unknown as TableCellStyle })
}

/* ------------------------------ 列数据格式 ------------------------------ */

/** 写回列格式：kind='none' 视为清除（删字段，保持模型干净） */
function patchColumnFormat(index: number, fmt: CellFormat | undefined): void {
  patchColumn(index, { format: fmt && fmt.kind !== 'none' ? fmt : undefined })
}

/** 数据源字段类型查表（按完整 path），用于给出"字段类型"提示 */
const fieldTypeMap = computed(() => {
  const m = new Map<string, string>()
  for (const f of ds.flatFields) m.set(f.path, f.type)
  return m
})
function fieldTypeOf(path?: string): string | undefined {
  return path ? fieldTypeMap.value.get(path) : undefined
}
function isPresetDatePattern(p?: string): boolean {
  return Boolean(p && datePatternOptions.some((o) => o.value !== '__custom__' && o.value === p))
}

/* --------------------------- 数据源 store（合计/分组字段枚举） --------------------------- */
const ds = useFieldCatalogStore()

/* ------------------------------ 合计行（总计） ------------------------------ */

const summary = computed(() => control.value?.options?.summaryRow ?? null)
const hasSummary = computed(() => summary.value !== null)

/* --------------- P0-2 按纸张补空行（fixBottomRows） --------------- */
// 把 fixBottomRows 的三态（off / fill / { count }）映射到 NSelect 的下拉：
// - 'off'    → "关闭"
// - 'fill'   → "填满至页底（自动）"——按可用预算自动算 N 行
// - 对象形式 → "固定 N 行"（附带 NInputNumber 改 count，count 模式不走让位、严格按 N 行）
const fixBottomModeOptions: Array<{ label: string; value: 'off' | 'fill' | 'count' }> = [
  { label: '关闭', value: 'off' },
  { label: '填满至页底（自动）', value: 'fill' },
  { label: '固定 N 行', value: 'count' },
]
const fixBottomMode = computed(() => {
  const v = control.value?.options?.fixBottomRows
  if (v === undefined || v === 'off') return 'off'
  if (v === 'fill') return 'fill'
  return 'count' // 对象形式 → 固定 N 行
})
const fixBottomCount = computed(() => {
  const v = control.value?.options?.fixBottomRows
  return typeof v === 'object' ? v.count : 1
})
function onFixBottomModeChange(mode: 'off' | 'fill' | 'count'): void {
  if (mode === 'off') patchOptions({ fixBottomRows: 'off' })
  else if (mode === 'fill') patchOptions({ fixBottomRows: 'fill' })
  else patchOptions({ fixBottomRows: { count: fixBottomCount.value || 1 } })
}
function onFixBottomCountChange(n: number | null): void {
  patchOptions({ fixBottomRows: { count: Math.max(0, n ?? 1) } })
}

/** 模板引用：让"N ="前缀点击后 focus 到 NInputNumber */
const fixBottomInputRef = ref<{ focus: () => void }>()
function focusFixBottomInput(): void {
  fixBottomInputRef.value?.focus()
}

/** 开关合计行：开启时给一个兜底配置，关闭时清空 summaryRow 与遗留的 summary[]（单真相源） */
function toggleSummary(on: boolean): void {
  if (!control.value) return
  if (on) {
    patchOptions({ summaryRow: { type: 'sum', fields: [], label: '合计' } })
    patch({ summary: undefined })
  } else {
    patchOptions({ summaryRow: undefined })
    patch({ summary: undefined })
  }
}

function patchSummary(p: Partial<NonNullable<TableControl['options']>['summaryRow']>): void {
  if (!control.value) return
  const cur = summary.value ?? { type: 'sum' as const, fields: [] as string[], label: '合计' }
  patchOptions({ summaryRow: { ...cur, ...p } })
  patch({ summary: undefined })
}

/** 自定义合计：编辑某字段的专属表达式（expressions[field]） */
function patchSummaryExpr(field: string, expr: string | null): void {
  if (!control.value) return
  const cur = summary.value ?? { type: 'custom' as const, fields: [], label: '合计' }
  const expressions = { ...(cur.expressions ?? {}) }
  if (expr && expr.trim()) expressions[field] = expr
  else delete expressions[field]
  patchOptions({ summaryRow: { ...cur, type: 'custom', expressions } })
  patch({ summary: undefined })
}

/** 自定义合计：兜底单表达式（无聚合列时生效） */
function patchSummaryFallbackExpr(expr: string | null): void {
  if (!control.value) return
  const cur = summary.value ?? { type: 'custom' as const, fields: [], label: '合计' }
  patchOptions({ summaryRow: { ...cur, type: 'custom', expression: expr || undefined } })
  patch({ summary: undefined })
}

/** 分组小计标签模板（${key} 占位分组值） */
function patchSubtotalLabel(v: string | null): void {
  patchSummary({ subtotalLabel: v || undefined })
}

/** 聚合列选项：取"已绑定字段的列"，其值须与列 field 一致引擎才能按列落位 */
const summaryFieldOptions = computed(() =>
  (control.value?.columns ?? [])
    .filter((c) => c.field)
    .map((c) => ({ label: `${c.title || c.field} · ${c.field}`, value: c.field! })),
)

/* ------------------------------ 分组统计 ------------------------------ */

/** 分组字段选项：取明细（数组）表的字段，value 用裸字段名（与运行期列 field 约定一致） */
const groupFieldOptions = computed(() => {
  const tables = ds.activeSource?.tables ?? []
  const arrayIds = new Set(tables.filter((t) => t.isArray).map((t) => t.id))
  return ds.flatFields
    .filter((f) => (f.tableId ? arrayIds.has(f.tableId) : f.path.includes('[]')))
    .map((f) => {
      const tail = f.path.includes('[].') ? f.path.slice(f.path.indexOf('[].') + 3) : f.path
      return { label: `${f.label} · ${f.path}`, value: tail }
    })
})

function patchGroupBy(v: string | null): void {
  patch({ groupBy: v || undefined })
}
</script>

<template>
  <div v-if="control" class="props-section">
    <div class="props-title">数据设置</div>
    <div class="props-row">
      <span class="props-label">数据源</span>
      <NSelect
        :value="control.dataSource ?? null"
        :options="dataSourceOptions"
        placeholder="选择明细表数组路径（留空 = 空白表格）"
        size="small"
        filterable
        tag
        clearable
        class="flex-1"
        @update:value="patch({ dataSource: $event || undefined })"
      />
    </div>
  </div>

  <div v-if="control" class="props-section">
    <div class="props-title">核心开关</div>
    <div class="props-row">
      <span class="props-label" style="min-width: 88px">每页打印标题行</span>
      <NSwitch
        size="small"
        :value="control.options?.repeatHeader ?? true"
        @update:value="patchOptions({ repeatHeader: $event })"
      />
    </div>
    <div class="props-row">
      <span class="props-label" style="min-width: 88px">每页打印合计行</span>
      <NSwitch
        size="small"
        :value="control.options?.repeatFooter ?? true"
        @update:value="patchOptions({ repeatFooter: $event })"
      />
    </div>
    <div class="props-row">
      <span class="props-label" style="min-width: 88px">每页行数</span>
      <NInputNumber
        size="small"
        button-placement="both"
        :value="control.options?.pageRows === 'auto' || control.options?.pageRows === undefined ? null : control.options.pageRows"
        :min="1"
        placeholder="auto"
        clearable
        @update:value="patchOptions({ pageRows: $event ?? 'auto' })"
      />
    </div>
    <div class="props-row">
      <span class="props-label" style="min-width: 88px">按纸张补空</span>
      <NSelect
        size="small"
        :value="fixBottomMode"
        :options="fixBottomModeOptions"
        style="min-width: 140px"
        @update:value="onFixBottomModeChange"
      />
    </div>
    <!-- 第二行：count 模式 N 行 / fill 模式离页底留白 mm，与下拉错开独占一行，输入更显眼 -->
    <div v-if="fixBottomMode === 'count'" class="props-row">
      <span class="props-label" style="min-width: 88px">&nbsp;</span>
      <NInputNumber
        ref="fixBottomInputRef"
        size="small"
        :value="fixBottomCount"
        :min="0"
        :show-button="false"
        placeholder="N 行数"
        style="width: 160px"
        @update:value="onFixBottomCountChange"
      >
        <template #prefix>
          <span
            style="font-size: 12px; color: var(--op-text-3, #999); cursor: pointer; user-select: none"
            title="点击输入行数"
            @mousedown.prevent
            @click="focusFixBottomInput"
          >N&nbsp;=</span>
        </template>
      </NInputNumber>
    </div>
    <div v-else-if="fixBottomMode === 'fill'" class="props-row">
      <span class="props-label" style="min-width: 88px">&nbsp;</span>
      <NInputNumber
        size="small"
        :value="control.options?.fixBottomMargin ?? 0"
        :min="0"
        placeholder="mm"
        style="width: 160px"
        @update:value="patchOptions({ fixBottomMargin: $event ?? 0 })"
      >
        <template #prefix>
          <span style="font-size: 12px; color: var(--op-text-3, #999)">留白</span>
        </template>
      </NInputNumber>
    </div>
  </div>

  <div v-if="control && isData" class="props-section">
    <div class="props-title">合计行（总计）</div>
    <div class="props-row">
      <span class="props-label" style="min-width: 88px">显示合计行</span>
      <NSwitch size="small" :value="hasSummary" @update:value="toggleSummary" />
    </div>
    <template v-if="hasSummary">
      <div class="props-row">
        <span class="props-label" style="min-width: 88px">统计方式</span>
        <NSelect
          size="small"
          :value="summary?.type ?? 'sum'"
          :options="[
            { label: '求和', value: 'sum' },
            { label: '计数', value: 'count' },
            { label: '自定义表达式', value: 'custom' },
          ]"
          @update:value="patchSummary({ type: $event })"
        />
      </div>
      <div class="props-row">
        <span class="props-label" style="min-width: 88px">聚合列</span>
        <NSelect
          size="small"
          multiple
          :value="summary?.fields ?? []"
          :options="summaryFieldOptions"
          placeholder="选择参与统计的列"
          @update:value="patchSummary({ fields: $event })"
        />
      </div>
      <div class="props-row">
        <span class="props-label" style="min-width: 88px">合计标签</span>
        <NInput
          size="small"
          :value="summary?.label ?? '合计'"
          placeholder="合计"
          @update:value="patchSummary({ label: $event || '合计' })"
        />
      </div>
      <template v-if="summary?.type === 'custom'">
        <div class="props-tip">
          自定义表达式作用域：<code>sum.字段</code> / <code>avg.字段</code>（按列预聚合）、<code>rows</code>（当前分组行）、<code>allRows</code>（整表行）。
          先在上方「聚合列」选要显示结果的列，再为每列填表达式。例如 <code>sum.amount - sum.discount</code>。
        </div>
        <div v-for="f in summary?.fields ?? []" :key="f" class="props-row">
          <span class="props-label" style="min-width: 88px">{{ f }} 表达式</span>
          <NInput
            size="small"
            :value="summary?.expressions?.[f] ?? ''"
            placeholder="如 sum.amount"
            @update:value="patchSummaryExpr(f, $event)"
          />
        </div>
        <div class="props-row">
          <span class="props-label" style="min-width: 88px">兜底表达式</span>
          <NInput
            size="small"
            :value="summary?.expression ?? ''"
            placeholder="无聚合列时生效"
            @update:value="patchSummaryFallbackExpr($event)"
          />
        </div>
      </template>
      <div class="props-tip">合计行固定在表尾；开启「每页打印合计行」后可每页重复。聚合列显示数值，其余列留空。</div>
    </template>
  </div>

  <div v-if="control && isData" class="props-section">
    <div class="props-title">分组统计</div>
    <div class="props-row">
      <span class="props-label" style="min-width: 88px">分组字段</span>
      <NSelect
        size="small"
        clearable
        filterable
        :value="control.groupBy ?? null"
        :options="groupFieldOptions"
        placeholder="不分组"
        @update:value="patchGroupBy"
      />
    </div>
    <div class="props-tip">
      按该字段分组打印；同时开启「合计行」后，<b>每个分组自动生成小计行</b>，末尾再附总计。
    </div>
    <template v-if="control.groupBy && hasSummary">
      <div class="props-row">
        <span class="props-label" style="min-width: 88px">小计标签</span>
        <NInput
          size="small"
          :value="summary?.subtotalLabel ?? ''"
          placeholder="${key} 小计"
          @update:value="patchSubtotalLabel($event)"
        />
      </div>
      <div class="props-tip"><code>${key}</code> 会被替换为分组值。例如 <code>类别合计</code> 或 <code>${key} 小计</code>。</div>
      <div class="props-row">
        <span class="props-label" style="min-width: 88px">小计加粗</span>
        <NSwitch
          size="small"
          :value="summary?.subtotalStyle?.bold ?? true"
          @update:value="patchSummary({ subtotalStyle: { ...(summary?.subtotalStyle ?? {}), bold: $event } })"
        />
      </div>
      <div class="props-row">
        <span class="props-label" style="min-width: 88px">小计字色</span>
        <NColorPicker
          size="small"
          :modes="['hex']"
          :value="summary?.subtotalStyle?.color"
          :show-alpha="false"
          @update:value="patchSummary({ subtotalStyle: { ...(summary?.subtotalStyle ?? {}), color: $event } })"
        />
      </div>
    </template>
  </div>

  <div v-if="control" class="props-section">
    <div class="props-title">表格样式</div>
    <div class="props-row">
      <span class="props-label" style="min-width: 88px">样式预设</span>
      <span
        class="props-link"
        style="cursor: pointer"
        @click="pickerShow = true"
      >{{ tableStyleLabel(currentStyle) }}</span>
      <NButton size="tiny" quaternary circle title="打开表格样式库" @click="pickerShow = true">
        <span class="i-carbon-table" />
      </NButton>
    </div>
    <div class="props-tip">
      点击打开「表格样式库」，可预览每种样式并直接点选套用（类似 Excel 表格样式快速切换）。默认「无」仅显示边框与表头加粗，无任何背景色（含标题行）。
    </div>
    <TableStylePickerModal v-model:show="pickerShow" :current="currentStyle" @select="pickStyle" />
  </div>

  <div v-if="control" class="props-section">
    <div class="props-title">网格结构</div>
    <!-- 三种行数始终展示：表头行数永远可调；正文行数（布局网格可调、数据表置灰由数据源决定）；
         固定尾行（数据表可调用于备注 / 签字栏、布局网格置灰无此概念）。保持 UI 一致，
         同时让用户直观看到模型里这三个字段各自的适用场景。 -->
    <div class="props-row">
      <span class="props-label" style="min-width: 88px">表头行数</span>
      <NInputNumber
        size="small"
        button-placement="both"
        :value="control.headerRows ?? (control.columns.some((c) => c.title) ? 1 : 0)"
        :min="0"
        :max="10"
        @update:value="setHeaderRows($event)"
      />
    </div>
    <div class="props-row">
      <span class="props-label" style="min-width: 88px">正文行数</span>
      <NTooltip :disabled="!isData">
        <template #trigger>
          <NInputNumber
            size="small"
            button-placement="both"
            :value="control.designRows ?? 0"
            :min="0"
            :max="100"
            :disabled="isData"
            @update:value="setDesignRows($event)"
          />
        </template>
        数据表行数由数据源决定（每条数据自动生成一行）；正文行数仅对布局网格生效。
      </NTooltip>
    </div>
    <div class="props-row">
      <span class="props-label" style="min-width: 88px">固定尾行</span>
      <NTooltip :disabled="isData">
        <template #trigger>
          <NInputNumber
            size="small"
            button-placement="both"
            :value="control.staticRows ?? 0"
            :min="0"
            :max="20"
            :disabled="!isData"
            @update:value="setStaticRows($event)"
          />
        </template>
        布局网格无「固定尾行」概念（行数全部由表头/正文控制）；仅数据表可配置备注 / 签字栏。
      </NTooltip>
    </div>
    <div class="props-tip">
      {{
        isData
          ? '数据表：固定尾行用于备注 / 签字栏等；合计行由「高级选项」配置。'
          : '布局网格：双击单元格可填写静态内容（表头 / 正文）。'
      }}
    </div>
  </div>

  <div v-if="control" class="props-section">
    <div class="props-title">动态列（行转列）</div>
    <div class="props-row">
      <span class="props-label" style="min-width: 88px">启用</span>
      <NSwitch size="small" :value="Boolean(dynamicSpec)" @update:value="setDynamicColumns" />
    </div>

    <template v-if="dynamicSpec">
      <div class="props-row">
        <span class="props-label" style="min-width: 88px">起始列</span>
        <NSelect
          size="small"
          class="flex-1"
          :value="dynamicRangeIds[0] ?? ''"
          :options="dynamicColumnOptions"
          @update:value="setDynamicStart"
        />
      </div>
      <div class="props-row">
        <span class="props-label" style="min-width: 88px">替换列数</span>
        <NInputNumber
          size="small"
          button-placement="both"
          :value="dynamicColumnCount"
          :min="1"
          :max="dynamicRangeMax"
          @update:value="setDynamicCount"
        />
      </div>
      <div class="props-tip">
        替换范围：{{ dynamicRangeLabel }} → 展开为 N 列（N = key 去重数量，宽度按范围总宽均分）
      </div>
      <div class="props-row">
        <span class="props-label" style="min-width: 88px">数组字段</span>
        <NInput
          size="small"
          :value="dynamicSpec.field"
          placeholder="resultValue 或 testCondition[].testContent"
          @update:value="patchDynamic({ field: $event })"
        />
      </div>
      <div class="props-row">
        <span class="props-label" style="min-width: 88px">列名 key</span>
        <NInput
          size="small"
          :value="dynamicSpec.keyField"
          placeholder="standard"
          @update:value="patchDynamic({ keyField: $event })"
        />
      </div>
      <div class="props-row">
        <span class="props-label" style="min-width: 88px">值字段</span>
        <NInput
          size="small"
          :value="dynamicSpec.valueField"
          placeholder="testResult"
          @update:value="patchDynamic({ valueField: $event })"
        />
      </div>
      <div class="props-row">
        <span class="props-label" style="min-width: 88px">要求字段</span>
        <NInput
          size="small"
          :value="dynamicSpec.requirementField ?? ''"
          placeholder="standardRequirement（可空）"
          @update:value="patchDynamic({ requirementField: $event || undefined })"
        />
      </div>
      <div class="grid grid-cols-2 gap-2">
        <div class="props-row">
          <span class="props-label">表头行</span>
          <NInputNumber
            size="small"
            button-placement="both"
            :value="(dynamicSpec.headerRow ?? 0) + 1"
            :min="1"
            :max="Math.max(1, headerRowCount)"
            @update:value="setDynamicHeaderRow"
          />
        </div>
        <div class="props-row">
          <span class="props-label">要求行</span>
          <NInputNumber
            size="small"
            button-placement="both"
            :value="dynamicRequirementRow"
            :min="0"
            :max="Math.max(1, headerRowCount)"
            @update:value="setDynamicRequirementRow"
          />
        </div>
      </div>
      <div class="props-row">
        <span class="props-label" style="min-width: 88px">最大列数</span>
        <NInputNumber
          size="small"
          button-placement="both"
          :value="dynamicSpec.maxColumns ?? 64"
          :min="1"
          :max="500"
          @update:value="(v: number | null) => patchDynamic({ maxColumns: v ?? 64 })"
        />
      </div>
      <div class="props-tip">
        数据契约：数据源 <code>{{ control?.dataSource || '（内嵌 data）' }}</code> 的每一行要有数组
        <code>{{ dynamicSpec.field || 'resultValue' }}</code>，其元素含
        <code>{{ dynamicSpec.keyField || 'standard' }}</code> /
        <code>{{ dynamicSpec.valueField || 'testResult' }}</code>
        <template v-if="dynamicSpec.requirementField">
          / <code>{{ dynamicSpec.requirementField }}</code>
        </template>
        。「数组字段」是行对象上的数组（不是数据源本身）；替换范围内的原绑定会被动态列替换。
        数组在子列表下时写嵌套路径：<code>testCondition[].testContent</code> —— 每个 <code>[]</code>
        下钻一层，行粒度 = 最后一个 <code>[]</code> 所在层；父级字段在固定列用完整路径
        （如 <code>{{ control?.dataSource || 'stabilityTestItems' }}[].itemSeq</code>），每行重复。
      </div>
      <div v-if="dynamicBandInfo" class="props-tip">
        分带：静态表头 {{ dynamicBandInfo.staticHeaderRows }} 行（只在第 1 页） · 动态表头
        {{ dynamicBandInfo.bandRows }} 行（每页重复） · 固定尾行 {{ dynamicBandInfo.staticFooterRows }} 行（只在最后一页）
      </div>
      <div
        v-for="(issue, i) in dynamicIssues"
        :key="`dyn-issue-${i}`"
        class="props-tip"
        style="color: #d03050"
      >
        ⚠ {{ issue.message }}
      </div>
      <div class="props-tip">
        只有动态表头行（列名行 + 标准要求行）与数据行按 N 列展开；静态表头行与固定尾行保持原列布局。
        列顺序 = key 首次出现顺序，要求值取首个非空；要求行填 0 = 不生成。
      </div>
    </template>
    <div v-else class="props-tip">
      启用后选择「起始列 + 替换列数」（可连续多列），填写行数据里的数组字段（如 <code>resultValue</code>）与 key / 值字段。适用于「检测标准」这类每个项目一组、需要摊成表头的场景。
    </div>
  </div>

  <div v-if="control" class="props-section">
    <div class="props-title">
      行高
      <span class="props-title-tip">画布与打印一致（所见即所得）</span>
    </div>
    <div class="props-row">
      <span class="props-label" style="min-width: 88px">行高模式</span>
      <NSelect
        size="small"
        :value="control.options?.rowHeightMode ?? 'auto'"
        :options="[
          { label: '自动（内容撑开）', value: 'auto' },
          { label: '固定行高', value: 'fixed' },
        ]"
        @update:value="patchOptions({ rowHeightMode: $event })"
      />
    </div>
    <div v-if="control.options?.rowHeightMode === 'fixed'" class="props-row">
      <span class="props-label" style="min-width: 88px">行高 (mm)</span>
      <NInputNumber
        size="small"
        button-placement="both"
        style="flex: 1"
        :value="control.options?.rowHeight ?? 8"
        :min="3"
        :precision="1"
        @update:value="patchOptions({ rowHeight: $event ?? 8 })"
      />
    </div>
    <div v-if="control.options?.rowHeightMode === 'fixed'" class="props-tip">
      低于 7.1mm 时自动缩小字号/行高/内边距（表头不压缩）
    </div>
    <div class="props-tip">
      自动：每行高度按实际内容自适应（单行 ≈ 6.7mm）；固定：所有行统一为指定高度（下限 3mm），改后画布包围盒自动跟随。
    </div>
  </div>

  <div v-if="control" class="props-section">
    <div class="props-title">列配置（{{ control.columns.length }} 列）</div>
    <div v-for="(col, i) in control.columns" :key="i" class="mb-2 rounded border border-brand-border p-2">
      <div class="mb-1.5 flex items-center justify-between">
        <div class="flex items-center gap-1.5">
          <span class="text-12px text-gray-500">列 {{ i + 1 }}</span>
          <span
            v-if="isDynamicColumn(col)"
            class="rounded bg-emerald-100 px-1 text-11px text-emerald-700"
            title="该列由动态列（行转列）在打印时展开为 N 列"
          >动态列</span>
        </div>
        <div class="flex items-center gap-1">
          <NButton text size="tiny" :disabled="i === 0" title="左移" @click="moveColumn(i, -1)">←</NButton>
          <NButton text size="tiny" :disabled="i === control.columns.length - 1" title="右移" @click="moveColumn(i, 1)">→</NButton>
          <NButton text size="tiny" type="error" :disabled="control.columns.length <= 1" @click="removeColumn(i)">
            删除
          </NButton>
        </div>
      </div>
      <div class="props-row">
        <span class="props-label">标题</span>
        <NInput size="small" :value="col.title" @update:value="patchColumn(i, { title: $event })" />
      </div>
      <div class="props-row">
        <span class="props-label">字段</span>
        <NAutoComplete
          size="small"
          class="flex-1"
          :value="col.field ?? ''"
          :options="columnFieldOptions"
          placeholder="选择或输入字段，如 ReportItems[].qty"
          @update:value="patchColumn(i, { field: $event || undefined })"
        />
        <NButton size="tiny" title="从数据源选择字段" @click="openColVar(i)">
          <template #icon><span class="i-carbon-list-dropdown" /></template>
        </NButton>
      </div>
      <div class="props-row">
        <span class="props-label">参与合计</span>
        <NSwitch
          size="small"
          :value="col.aggregate === true || col.aggregate === 'sum' || col.aggregate === 'avg' || col.aggregate === 'count'"
          @update:value="(v: boolean) => setColumnAggregate(i, v)"
        />
      </div>
      <div class="props-row" v-if="isData">
        <span class="props-label">同值合并</span>
        <NSwitch
          size="small"
          :value="isVMergeCol(i)"
          @update:value="(v: boolean) => setVMergeCol(i, v)"
        />
      </div>
      <div class="props-tip" v-else>
        同值合并仅适用于<b>数据表</b>（已绑定明细数组数据源）。静态表的跨行合并请在设计画布上直接合并单元格。
      </div>
      <div class="grid grid-cols-2 gap-2">
        <div class="props-row">
          <span class="props-label">宽</span>
          <NInputNumber
            size="small"
            button-placement="both"
            :value="col.width"
            :min="5"
            @update:value="patchColumn(i, { width: $event ?? 30 })"
          />
        </div>
        <div class="props-row">
          <span class="props-label">对齐</span>
          <NSelect
            size="small"
            :value="col.align ?? 'left'"
            :options="alignOptions"
            @update:value="patchColumn(i, { align: $event })"
          />
        </div>
      </div>

      <div class="mt-1.5 border-t border-brand-border pt-1.5">
        <div class="mb-1 text-12px text-gray-500">数据格式</div>
        <div class="props-row">
          <span class="props-label">类型</span>
          <NSelect
            size="small"
            :value="col.format?.kind ?? 'none'"
            :options="formatKindOptions"
            @update:value="(k: CellFormatKind) => patchColumnFormat(i, k === 'none' ? undefined : makeFormat(k))"
          />
        </div>
        <template v-if="col.format && col.format.kind !== 'none'">
          <div v-if="needsPattern(col.format.kind)" class="props-row">
            <span class="props-label">日期模板</span>
            <NSelect
              size="small"
              :value="isPresetDatePattern(col.format.pattern) ? col.format.pattern : '__custom__'"
              :options="datePatternOptions"
              @update:value="(v: string) => { if (v !== '__custom__') patchColumnFormat(i, { ...col.format!, pattern: v }) }"
            />
          </div>
          <div v-if="needsPattern(col.format.kind) && !isPresetDatePattern(col.format.pattern)" class="props-row">
            <span class="props-label">自定义</span>
            <NInput
              size="small"
              :value="col.format.pattern"
              placeholder="如 YYYY年MM月DD日"
              @update:value="(v: string) => patchColumnFormat(i, { ...col.format!, pattern: v || 'YYYY-MM-DD' })"
            />
          </div>
          <div v-if="needsDigits(col.format.kind)" class="props-row">
            <span class="props-label">小数位</span>
            <NInputNumber
              size="small"
              button-placement="both"
              :value="col.format.digits ?? (col.format.kind === 'int' ? 0 : 2)"
              :min="0"
              :max="6"
              @update:value="(v: number | null) => patchColumnFormat(i, { ...col.format!, digits: v ?? 0 })"
            />
          </div>
          <div v-if="needsCode(col.format.kind)" class="props-row">
            <span class="props-label">币种</span>
            <NSelect
              size="small"
              :value="col.format.code ?? 'CNY'"
              :options="currencyCodeOptions"
              @update:value="(v: string) => patchColumnFormat(i, { ...col.format!, code: v })"
            />
          </div>
          <div v-if="supportsThousands(col.format.kind)" class="props-row">
            <span class="props-label">千分位</span>
            <NSwitch
              size="small"
              :value="col.format.thousands ?? true"
              @update:value="(v: boolean) => patchColumnFormat(i, { ...col.format!, thousands: v })"
            />
          </div>
          <div v-if="fieldTypeOf(col.field)" class="props-tip">
            绑定的字段类型为 <b>{{ fieldTypeOf(col.field) === 'date' ? '日期' : '数值' }}</b>，建议相应选择日期 / 数值格式。
          </div>
        </template>
      </div>
      <NCollapse class="mt-1">
        <NCollapseItem title="单元格样式" name="col-style">
          <div class="grid grid-cols-2 gap-2">
            <div class="props-row">
              <span class="props-label">加粗</span>
              <NSwitch size="small" :value="col.style?.bold ?? false" @update:value="patchColumnStyle(i, { bold: $event })" />
            </div>
            <div class="props-row">
              <span class="props-label">字色</span>
              <NColorPicker
                size="small"
                :modes="['hex']"
                :value="col.style?.color"
                :show-alpha="false"
                @update:value="patchColumnStyle(i, { color: $event })"
              />
            </div>
            <div class="props-row">
              <span class="props-label">单元格底</span>
              <NColorPicker
                size="small"
                :modes="['hex']"
                :value="col.cellBackgroundColor"
                :show-alpha="true"
                @update:value="patchColumn(i, { cellBackgroundColor: $event || undefined })"
              />
            </div>
            <div class="props-row">
              <span class="props-label">表头底</span>
              <NColorPicker
                size="small"
                :modes="['hex']"
                :value="col.headerBackgroundColor"
                :show-alpha="true"
                @update:value="patchColumn(i, { headerBackgroundColor: $event || undefined })"
              />
            </div>
          </div>
        </NCollapseItem>
      </NCollapse>
    </div>
    <NButton size="small" dashed block @click="addColumn">+ 添加列</NButton>
  </div>

  <div v-if="control" class="props-section">
    <div class="props-title">默认单元格样式</div>
    <div class="props-tip">整表默认样式，可被列样式 / 单元格样式覆盖。</div>
    <div class="grid grid-cols-2 gap-2">
      <div class="props-row">
        <span class="props-label">字号(pt)</span>
        <NInputNumber
          size="small"
          button-placement="both"
          :value="control.options?.defaultCellStyle?.fontSize ?? null"
          :min="6"
          :max="72"
          placeholder="继承"
          clearable
          @update:value="patchDefaultStyle({ fontSize: $event })"
        />
      </div>
      <div class="props-row">
        <span class="props-label">对齐</span>
        <NSelect
          size="small"
          :value="control.options?.defaultCellStyle?.align ?? 'left'"
          :options="alignOptions"
          @update:value="patchDefaultStyle({ align: $event })"
        />
      </div>
      <div class="props-row">
        <span class="props-label">垂直对齐</span>
        <NSelect
          size="small"
          :value="control.options?.defaultCellStyle?.valign ?? 'middle'"
          :options="valignOptions"
          @update:value="patchDefaultStyle({ valign: $event })"
        />
      </div>
      <div class="props-row">
        <span class="props-label">字色</span>
        <NColorPicker
          size="small"
          :modes="['hex']"
          :value="control.options?.defaultCellStyle?.color"
          :show-alpha="false"
          @update:value="patchDefaultStyle({ color: $event })"
        />
      </div>
      <div class="props-row">
        <span class="props-label">背景</span>
        <NColorPicker
          size="small"
          :modes="['hex']"
          :value="control.options?.defaultCellStyle?.backgroundColor"
          :show-alpha="true"
          @update:value="patchDefaultStyle({ backgroundColor: $event })"
        />
      </div>
    </div>
    <div class="mt-1 grid grid-cols-3 gap-2">
      <div class="props-row">
        <span class="props-label">加粗</span>
        <NSwitch size="small" :value="control.options?.defaultCellStyle?.bold ?? false" @update:value="patchDefaultStyle({ bold: $event })" />
      </div>
      <div class="props-row">
        <span class="props-label">斜体</span>
        <NSwitch size="small" :value="control.options?.defaultCellStyle?.italic ?? false" @update:value="patchDefaultStyle({ italic: $event })" />
      </div>
      <div class="props-row">
        <span class="props-label">下划线</span>
        <NSwitch size="small" :value="control.options?.defaultCellStyle?.underline ?? false" @update:value="patchDefaultStyle({ underline: $event })" />
      </div>
    </div>
  </div>

  <div v-if="control" class="props-section">
    <NCollapse>
      <NCollapseItem title="高级选项" name="advanced">
        <div class="props-row">
          <span class="props-label" style="min-width: 88px">整行跨页换页</span>
          <NSwitch
            size="small"
            :value="control.options?.keepTogether ?? false"
            @update:value="patchOptions({ keepTogether: $event })"
          />
        </div>
        <div class="props-row">
          <span class="props-label" style="min-width: 88px">跳过空行</span>
          <NSwitch
            size="small"
            :value="control.options?.skipEmptyRows ?? false"
            @update:value="patchOptions({ skipEmptyRows: $event })"
          />
        </div>
        <div class="props-row">
          <span class="props-label" style="min-width: 88px">斑马纹</span>
          <NSwitch
            size="small"
            :value="control.options?.striped ?? false"
            @update:value="patchOptions({ striped: $event })"
          />
        </div>
        <div class="props-row">
          <span class="props-label" style="min-width: 88px">垂直对齐</span>
          <NSelect
            size="small"
            :value="control.options?.verticalAlign ?? 'middle'"
            :options="valignOptions"
            @update:value="patchOptions({ verticalAlign: $event })"
          />
        </div>
        <div class="props-row">
          <span class="props-label" style="min-width: 88px, 88px">边框</span>
          <NSelect
            size="small"
            :value="control.options?.borders ?? 'all'"
            :options="[
              { label: '全部', value: 'all' },
              { label: '仅横线', value: 'horizontal' },
              { label: '仅外框', value: 'outline' },
              { label: '无', value: 'none' },
            ]"
            @update:value="patchOptions({ borders: $event })"
          />
        </div>
        <!-- M3 P0-1 vMerge 高级：组头边界断开（v1 默认开）；跨页合并 v1 锁定 -->
        <div class="props-row" v-if="isData && (control.options?.vMerge?.columns?.length ?? 0) > 0">
          <span class="props-label" style="min-width: 88px">组头边界断开</span>
          <NSwitch
            size="small"
            :value="control.options?.vMerge?.breakOnGroup ?? true"
            @update:value="patchOptions({ vMerge: { ...control.options?.vMerge, breakOnGroup: $event } })"
          />
        </div>
        <div class="props-row" v-if="isData && (control.options?.vMerge?.columns?.length ?? 0) > 0">
          <span class="props-label" style="min-width: 88px">跨页合并</span>
          <NTooltip>
            <template #trigger>
              <NSwitch
                size="small"
                :value="false"
                disabled
              />
            </template>
            v1 限定：vMerge 组必须完整落在同一页（避免 rowspan 跨页被 PDF 打印截断）
          </NTooltip>
        </div>
      </NCollapseItem>
    </NCollapse>
  </div>

  <VariableModal
    v-model:show="colVarShow"
    :binding="colVarIndex >= 0 ? (control?.columns[colVarIndex]?.field ?? '') : ''"
    @confirm="onColVarConfirm"
  />
</template>
