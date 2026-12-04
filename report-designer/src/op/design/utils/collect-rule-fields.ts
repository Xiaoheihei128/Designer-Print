/**
 * collectRuleFields —— 从模板内容里收集「匹配规则可用字段」
 *
 * 背景：模板管理器的规则字段原先写死了一批 `Header.ReportType` /
 * `ReportItems[].Item` 之类的示例。实际运行时服务端（UMC PrintRenderController
 * .AutoMatch）只做两种查找：
 *   1. 规则 field 去掉 `Header.` 前缀后，在 Header 字典里按 key 找；
 *   2. 找不到再在所有明细数组的行对象里按裸字段名找（任一行命中即可）。
 * 所以 `ReportItems[].Item` 这种带 `[]` 的写法**永远匹配不上**。
 *
 * 本模块从模板自身的绑定（segments / binding / expression / 表格单元格 /
 * 标签网格子控件）里提取字段，并归一化成服务端真正能匹配的 key：
 *   - `Header.Code`              → `Header.Code`
 *   - `ReportItems[].Code`       → `Code`（明细，任一行命中）
 *   - `ReportItems[].Sub[].X`    → `X`（明细，取 `[]` 之后的叶子）
 *   - 裸根字段 `code`            → `code`
 *   - `row.X` / `data.X`         → `X`
 * 页码、行号、嵌套对象路径等无法被服务端匹配的，直接丢弃。
 */

import type { AnyControl, Segment } from '@op/types/control'

export interface RuleFieldOption {
  label: string
  value: string
}

/** 上下文变量：不是业务字段，不参与规则匹配 */
const CONTEXT_KEYS = new Set([
  'data',
  'row',
  'rowIndex',
  'page',
  'pageNo',
  'pageNumber',
  'pages',
  'pageCount',
  'totalPages',
  'Header',
  'ReportItems',
  'Footer',
])

/** 简单路径：标识符 + 可选 []/索引，允许点号分段（不含运算符/函数/过滤器） */
const PATH_RE = /^[A-Za-z_$][\w$]*(?:\[\d*\])?(?:\.[A-Za-z_$][\w$]*(?:\[\d*\])?)*$/
const LEAF_RE = /^[A-Za-z_$][\w$]*$/
const MUSTACHE_RE = /\{\{([\s\S]*?)\}\}/g

interface Candidate extends RuleFieldOption {
  /** 0=Header 主表 / 1=明细 / 2=裸根字段；用于排序，不影响匹配语义 */
  rank: number
}

/**
 * 收集模板中已绑定的字段，返回可直接喂给 NSelect 的 options。
 * 输入是模板协议对象（TemplateData），做防御式解析，老模板缺字段不抛错。
 */
export function collectRuleFields(data: unknown): RuleFieldOption[] {
  const raw: string[] = []
  const sections = (data as { document?: { sections?: unknown } } | null | undefined)?.document?.sections
  if (Array.isArray(sections)) {
    for (const section of sections) {
      const components = (section as { components?: unknown } | null)?.components
      if (!Array.isArray(components)) continue
      for (const control of components) walkControl(control as AnyControl, raw)
    }
  }

  const seen = new Set<string>()
  const out: Candidate[] = []
  for (const path of raw) {
    const candidate = normalize(path)
    if (!candidate || seen.has(candidate.value)) continue
    seen.add(candidate.value)
    out.push(candidate)
  }
  // Array.prototype.sort 是稳定排序：同 rank 内保持模板中的绑定顺序
  out.sort((a, b) => a.rank - b.rank)
  return out.map(({ label, value }) => ({ label, value }))
}

function walkControl(control: AnyControl, out: string[]): void {
  // 防御式：老模板 / 脏数据里可能出现 null 或非对象
  if (!control || typeof control !== 'object') return
  const c = control as unknown as Record<string, unknown>

  collectSegments(c.segments, out)
  if (typeof c.binding === 'string') out.push(c.binding)

  // 文本/富文本/条形码的静态内容里也可能手写 {{字段}}
  if (typeof c.value === 'string') extractFromExpression(c.value, out)

  switch (control.type) {
    case 'image': {
      const value = c.value as { mode?: string; content?: string } | undefined
      if (value?.mode === 'binding' && typeof value.content === 'string') out.push(value.content)
      break
    }
    case 'table': {
      const columns = c.columns
      if (Array.isArray(columns)) {
        for (const col of columns) {
          const column = col as { field?: unknown; expression?: unknown }
          if (typeof column.field === 'string') out.push(column.field)
          if (typeof column.expression === 'string') extractFromExpression(column.expression, out)
        }
      }
      const rows = c.cells
      if (Array.isArray(rows)) {
        for (const row of rows) {
          if (!Array.isArray(row)) continue
          for (const cell of row) {
            const tc = cell as {
              segments?: Segment[]
              field?: unknown
              expression?: unknown
              text?: unknown
            }
            collectSegments(tc.segments, out)
            if (typeof tc.field === 'string') out.push(tc.field)
            if (typeof tc.expression === 'string') extractFromExpression(tc.expression, out)
            if (typeof tc.text === 'string') extractFromExpression(tc.text, out)
          }
        }
      }
      break
    }
    case 'labelgrid': {
      const children = c.children
      if (Array.isArray(children)) {
        for (const child of children) walkControl(child as AnyControl, out)
      }
      break
    }
  }
}

function collectSegments(segments: unknown, out: string[]): void {
  if (!Array.isArray(segments)) return
  for (const seg of segments as Segment[]) {
    if (!seg || typeof seg !== 'object') continue
    if (seg.kind === 'field' && typeof seg.path === 'string') out.push(seg.path)
    else if (seg.kind === 'expr' && typeof seg.src === 'string') extractFromExpression(seg.src, out)
    else if (seg.kind === 'text' && typeof seg.value === 'string') extractFromExpression(seg.value, out)
  }
}

/** 从 `{{path | filter}}` / 纯表达式里提取简单路径；复杂表达式（运算/三元）跳过 */
function extractFromExpression(src: string, out: string[]): void {
  let matched = false
  MUSTACHE_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = MUSTACHE_RE.exec(src))) {
    matched = true
    const body = m[1]?.split('|')[0]?.trim() ?? ''
    if (PATH_RE.test(body)) out.push(body)
  }
  if (matched) return
  const body = src.trim()
  if (PATH_RE.test(body)) out.push(body)
}

function normalize(raw: string): Candidate | null {
  let p = raw.trim()
  if (!p) return null
  // 容错：调用方可能把整段 {{path}} 传进来
  const whole = p.match(/^\{\{([\s\S]*?)\}\}$/)
  if (whole) p = whole[1]!.split('|')[0]!.trim()
  if (!PATH_RE.test(p)) return null
  if (CONTEXT_KEYS.has(p)) return null

  // data.X / row.X 都是「当前上下文里的业务字段」；服务端按裸字段名匹配
  if (p.startsWith('data.')) p = p.slice(5)
  else if (p.startsWith('row.')) p = p.slice(4)
  if (!p || CONTEXT_KEYS.has(p)) return null

  if (p.startsWith('Header.')) {
    const rest = p.slice(7)
    if (LEAF_RE.test(rest)) return { value: `Header.${rest}`, label: `Header.${rest}`, rank: 0 }
    return null
  }

  if (p.includes('[]')) {
    const tail = p.split('[]').pop() ?? ''
    const leaf = tail.replace(/^\./, '')
    if (LEAF_RE.test(leaf)) return { value: leaf, label: `${leaf}（明细）`, rank: 1 }
    return null
  }

  if (LEAF_RE.test(p)) return { value: p, label: p, rank: 2 }

  // 嵌套对象 / 索引路径：服务端 AutoMatch 不做层级遍历，不提供以免误导
  return null
}
