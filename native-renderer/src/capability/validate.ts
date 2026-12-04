/**
 * 发布期能力校验 —— 规格：docs/native-renderer-spec.md §4.2。
 *
 * 纯结构检查，不依赖字体文件、不跑 layout：
 *   1. 单元格 style.fontFamily / italic        → TEMPLATE_UNSUPPORTED（决策 A：只用测量字体）
 *   2. 富文本 / 公式 / 图表 / 电子签名控件      → TEMPLATE_UNSUPPORTED
 *   3. rowSpan 跨段（表头/数据行/静态尾行）      → TEMPLATE_UNSUPPORTED
 *   4. 字体族名不在 §3.2 映射表                 → FONT_FALLBACK 告警（不拒绝）
 *
 * 数据表行（data sample row）的 rowSpan 是引擎文档化的"强制降为 1"行为，
 * 不在这里拒绝（§2.1），避免老模板被误杀。
 */
import type { AnyControl, LabelGridControl, TableCell, TableCellStyle, TableControl, ZoneControl } from '@op/types/control'
import type { TemplateData } from '@op/types/template'
import { LAYOUT_SPEC_VERSION } from '@op/core/layout-engine/types'
import { buildDesignGrid, isDataTable } from '@op/core/layout-engine/table-cells'
import { classifyFontFamily } from '../fonts'

export type IssueCode = 'TEMPLATE_INVALID' | 'TEMPLATE_UNSUPPORTED' | 'FONT_FALLBACK'

export interface ValidationIssue {
  code: IssueCode
  /** 模板内路径，如 `sections[1].components[0].cells[2][1].style.fontFamily` */
  path: string
  message: string
}

export interface ValidationStats {
  sections: number
  controls: number
  tables: number
  cells: number
  /** 含条码/二维码（顶层控件或单元格段级）——输出必须 PNG */
  hasCodes: boolean
  fontFamilies: string[]
}

export interface ValidationReport {
  ok: boolean
  issues: ValidationIssue[]
  warnings: ValidationIssue[]
  stats: ValidationStats
  layoutSpecVersion: string
}

const UNSUPPORTED_CONTROL_TYPES = new Set(['richtext', 'chart', 'math', 'signature'])

const UNSUPPORTED_LABEL: Record<string, string> = {
  richtext: '富文本',
  chart: '图表',
  math: '数学公式',
  signature: '电子签名',
}

const CELL_STYLE_LABEL: Record<string, string> = {
  fontFamily: 'fontFamily 自定义字体（决策 A：单元格只使用测量字体）',
  italic: 'italic 斜体（单元格不支持）',
}

/**
 * 单元格样式里的两个不支持项。
 * - `italic: false` / `fontFamily: ''` 是显式关闭，不算自定义（真实模板里有）
 * - fontFamily 仍参与字体映射告警扫描（即使非空会先被拒绝）
 */
function checkCellStyle(
  style: TableCellStyle | undefined,
  path: string,
  reject: (code: IssueCode, path: string, message: string) => void,
  noteFamily: (family: string | undefined, path: string) => void,
): void {
  if (!style) return
  if (style.fontFamily?.trim()) {
    reject('TEMPLATE_UNSUPPORTED', `${path}.fontFamily`, `单元格含 ${CELL_STYLE_LABEL.fontFamily}`)
  }
  if (style.italic === true) {
    reject('TEMPLATE_UNSUPPORTED', `${path}.italic`, `单元格含 ${CELL_STYLE_LABEL.italic}`)
  }
  noteFamily(style.fontFamily, `${path}.fontFamily`)
}

type GridSegment = 'header' | 'data' | 'static' | 'body'

function segmentOf(grid: { isData: boolean; headerRows: number }, row: number): GridSegment {
  if (row < grid.headerRows) return 'header'
  if (grid.isData) return row === grid.headerRows ? 'data' : 'static'
  return 'body'
}

function isBlankCell(cell: TableCell | undefined): boolean {
  if (!cell) return true
  return (
    !cell.segments?.length &&
    !cell.text?.trim() &&
    !cell.field &&
    !cell.expression &&
    !cell.style &&
    !cell.format
  )
}

export function validateTemplate(input: unknown): ValidationReport {
  const issues: ValidationIssue[] = []
  const warnings: ValidationIssue[] = []
  const stats: ValidationStats = {
    sections: 0,
    controls: 0,
    tables: 0,
    cells: 0,
    hasCodes: false,
    fontFamilies: [],
  }
  const families = new Map<string, string>() // family -> 首次出现的路径

  const reject = (code: IssueCode, path: string, message: string) =>
    issues.push({ code, path, message })

  const noteFamily = (family: string | undefined, path: string) => {
    if (!family || !family.trim()) return
    if (!families.has(family)) families.set(family, path)
  }

  let template: TemplateData<AnyControl>
  try {
    template = (typeof input === 'string' ? JSON.parse(input) : input) as TemplateData<AnyControl>
  } catch (e) {
    return {
      ok: false,
      issues: [
        {
          code: 'TEMPLATE_INVALID',
          path: '',
          message: `模板 JSON 解析失败: ${(e as Error).message}`,
        },
      ],
      warnings,
      stats,
      layoutSpecVersion: LAYOUT_SPEC_VERSION,
    }
  }

  if (!template || typeof template !== 'object' || !template.document) {
    reject('TEMPLATE_INVALID', '', '缺少 document')
    return { ok: false, issues, warnings, stats, layoutSpecVersion: LAYOUT_SPEC_VERSION }
  }
  if (template.document.type !== 'report') {
    reject('TEMPLATE_INVALID', 'document.type', `不支持的文档类型: ${String(template.document.type)}`)
  }
  if (!template.document.page || !Array.isArray(template.document.sections)) {
    reject('TEMPLATE_INVALID', 'document', '缺少 page 或 sections')
    return { ok: false, issues, warnings, stats, layoutSpecVersion: LAYOUT_SPEC_VERSION }
  }

  const visitTable = (table: TableControl, path: string) => {
    stats.tables++
    const data = isDataTable(table)

    // 列样式 / 表默认样式会下发给每个单元格 —— 同样属于"单元格 fontFamily/italic"
    for (const [ci, col] of (table.columns ?? []).entries()) {
      checkCellStyle(col.style, `${path}.columns[${ci}].style`, reject, noteFamily)
      // 列 format 会下发给每个数据单元格：段级条码/二维码也算
      if (col.format?.kind === 'barcode' || col.format?.kind === 'qrcode') stats.hasCodes = true
    }
    checkCellStyle(table.options?.defaultCellStyle, `${path}.options.defaultCellStyle`, reject, noteFamily)

    const grid = buildDesignGrid(table)
    const rowCount = grid.cells.length
    for (let r = 0; r < rowCount; r++) {
      const row = grid.cells[r] ?? []
      const seg = segmentOf({ isData: data, headerRows: grid.headerRows }, r)
      for (let c = 0; c < row.length; c++) {
        const cell = row[c]!
        if (isBlankCell(cell)) continue
        stats.cells++
        const cpath = `${path}.cells[${r}][${c}]`
        if (cell.format?.kind === 'barcode' || cell.format?.kind === 'qrcode') stats.hasCodes = true
        for (const seg of cell.segments ?? []) {
          if (seg.kind !== 'field') continue
          if (seg.format?.kind === 'barcode' || seg.format?.kind === 'qrcode') stats.hasCodes = true
        }
        const style = cell.style
        checkCellStyle(style, `${cpath}.style`, reject, noteFamily)

        const span = Math.max(1, Math.floor(cell.rowSpan ?? 1))
        if (span <= 1) continue
        // 数据模板行的 rowSpan 引擎强制降为 1（§2.1）：既不是跨段，也不告警
        if (seg === 'data') continue
        const end = r + span - 1
        if (end >= rowCount) {
          reject(
            'TEMPLATE_UNSUPPORTED',
            `${cpath}.rowSpan`,
            `rowSpan=${span} 超出表格网格（${rowCount} 行），运行期只能截断`,
          )
          continue
        }
        for (let k = r + 1; k <= end; k++) {
          const other = segmentOf({ isData: data, headerRows: grid.headerRows }, k)
          if (other !== seg) {
            reject(
              'TEMPLATE_UNSUPPORTED',
              `${cpath}.rowSpan`,
              `rowSpan 跨段（${seg} → ${other}，行 ${r}..${end}）：表头/数据/静态尾行不能合并`,
            )
            break
          }
        }
      }
    }
  }

  const visitComponents = (components: AnyControl[], base: string) => {
    for (let i = 0; i < components.length; i++) {
      const ctl = components[i]!
      const path = `${base}[${i}]`
      stats.controls++
      if (UNSUPPORTED_CONTROL_TYPES.has(ctl.type)) {
        reject(
          'TEMPLATE_UNSUPPORTED',
          path,
          `不支持${UNSUPPORTED_LABEL[ctl.type] ?? ctl.type}控件（能力矩阵外）`,
        )
        continue
      }
      if (ctl.type === 'barcode' || ctl.type === 'qrcode') stats.hasCodes = true
      if (ctl.type === 'table') {
        visitTable(ctl as TableControl, path)
      } else if (ctl.type === 'text') {
        const style = (ctl as { style?: { fontFamily?: string } }).style
        noteFamily(style?.fontFamily, `${path}.style.fontFamily`)
      } else if (ctl.type === 'labelgrid') {
        visitComponents((ctl as LabelGridControl).children ?? [], `${path}.children`)
      } else if (ctl.type === 'zone') {
        visitComponents((ctl as ZoneControl).children ?? [], `${path}.children`)
      }
    }
  }

  stats.sections = template.document.sections.length
  for (let si = 0; si < template.document.sections.length; si++) {
    const section = template.document.sections[si]!
    visitComponents(section.components ?? [], `sections[${si}].components`)
  }

  // 字体族 → §3.2 映射；不在表内只告警（回退后测量/绘制仍自洽）
  stats.fontFamilies = [...families.keys()]
  for (const [family, path] of families) {
    const cls = classifyFontFamily(family)
    if (!cls.fallback) continue
    warnings.push({
      code: 'FONT_FALLBACK',
      path,
      message: `字体族「${family}」不在原生字体映射表，回退为 ${cls.native}（换行位置可能与浏览器预览不同）`,
    })
  }

  return {
    ok: issues.length === 0,
    issues,
    warnings,
    stats,
    layoutSpecVersion: LAYOUT_SPEC_VERSION,
  }
}
