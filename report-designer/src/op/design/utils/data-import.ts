/**
 * 数据导入解析 —— 支持 CSV / JSON / Excel(xlsx, xls)
 *
 * 纯前端、零后端。CSV 走 csv.ts 零依赖解析；Excel 用 xlsx 动态 import（自动拆成按需 chunk）。
 *
 * 约定（与导入弹窗一致）：
 * - 导入文件的第一行作为列标题（表名取自文件名）；其余每行作为一条记录。
 * - 解析结果交给 DataImportModal 做「预览 / 列改名 / 删列 / 删行」，确认后才落为
 *   画布上的「内嵌数据表格」（TableControl.data），从而与 dataSource 字段绑定彻底解耦。
 */
import { csvToRecords } from './csv'

export interface ImportColumn {
  /** 数据键（来自原表头；重命名标题不影响数据映射） */
  key: string
  /** 显示标题（默认等于 key，可在弹窗中编辑） */
  title: string
}

export interface ParsedData {
  sourceName: string
  columns: ImportColumn[]
  rows: Array<Record<string, unknown>>
  /**
   * 原始信封对象 —— 给字段内省 + businessData 用,与 rows 的关系:
   * - JSON 业务信封 {Header, ReportItems, Footer} → envelope = 原对象,rows = ReportItems[]
   * - JSON 顶层数组 [{...}] → envelope = {ReportItems: rows},无 Header/Footer
   * - CSV / Excel → envelope = {ReportItems: rows},无 Header/Footer
   *
   * 字段路径约定(与 clientDb / 后端 catalog 一致):
   * - 明细数组字段: ReportItems[].<key>
   * - 主表标量字段: Header.<key>(仅业务信封场景)
   */
  envelope: Record<string, unknown>
}

/**
 * 把任意 JSON 解析结果规整为记录数组。
 *
 * 支持 3 种结构(优先级从高到低):
 * 1. 顶层数组 `[{...}, {...}]` —— 直接当记录集
 * 2. 显式信封 `{records|data|items:[...]}` —— 通用约定
 * 3. 业务数据信封 `{Header:{...}, ReportItems:[...], Footer:{...}}` —
 *    检验报告/采购订单等 canonical 结构(主表标量 + 明细数组 + 汇总),
 *    优先认 ReportItems/Details/Rows/Items/List 这些明细 key,
 *    兜底取第一个 object 数组(Header/Footer 标量对象被自然跳过)
 *
 * 2026-10-08 用户反馈:raw-material.json 走检验报告业务信封(Header+ReportItems+Footer),
 * 旧解析只认 records/data/items,返回空数组,前端弹"文件中没有可解析的数据行"。
 * 业务数据文件是 user 落地里最常见的格式,不应该要求手工展平。
 */
function normalizeJsonRecords(input: unknown): Record<string, unknown>[] {
  if (Array.isArray(input)) {
    return input.filter((x) => x && typeof x === 'object') as Record<string, unknown>[]
  }
  if (!input || typeof input !== 'object') return []
  const obj = input as Record<string, unknown>

  // 1) 显式信封
  const envArr = obj.records ?? obj.data ?? obj.items
  if (Array.isArray(envArr) && envArr.length > 0) {
    return envArr.filter((x) => x && typeof x === 'object') as Record<string, unknown>[]
  }

  // 2) 业务数据信封 —— 按常见 key 顺序找明细数组
  const businessKeys = ['ReportItems', 'Details', 'Rows', 'Items', 'List']
  for (const k of businessKeys) {
    const v = obj[k]
    if (Array.isArray(v) && v.length > 0 && v.every((x) => x && typeof x === 'object')) {
      return v as Record<string, unknown>[]
    }
  }

  // 3) 兜底:扫所有顶层字段,取第一个 object 数组
  //    (Header/Footer 标量对象被 typeof === 'object' && !Array.isArray 排除)
  for (const v of Object.values(obj)) {
    if (Array.isArray(v) && v.length > 0 && v.every((x) => x && typeof x === 'object')) {
      return v as Record<string, unknown>[]
    }
  }

  return []
}

/** 从记录数组推导列（取所有行的 key 并集，保留首次出现顺序；空键名补 col{序号}） */
function deriveColumns(rows: Array<Record<string, unknown>>): ImportColumn[] {
  const seen = new Map<string, string>()
  for (const row of rows) {
    for (const rawKey of Object.keys(row)) {
      const key = rawKey.trim() || `col${seen.size + 1}`
      if (!seen.has(key)) seen.set(key, key)
    }
  }
  return [...seen.values()].map((key) => ({ key, title: key }))
}

export async function parseDataFile(file: File): Promise<ParsedData> {
  const name = file.name
  const ext = name.toLowerCase().split('.').pop() ?? ''
  const buf = await file.arrayBuffer()
  let rows: Array<Record<string, unknown>>
  /** 顶层数组场景下保留原 JSON 给 introspectJson;CSV/Excel 也构造等效对象 */
  let envelope: Record<string, unknown> | null = null

  if (ext === 'csv') {
    rows = csvToRecords(new TextDecoder('utf-8').decode(buf))
  } else if (ext === 'json') {
    const parsed = JSON.parse(new TextDecoder('utf-8').decode(buf)) as unknown
    rows = normalizeJsonRecords(parsed)
    // ★ 业务信封场景:parse 后保留原对象,字段内省时 Header/Footer 也进字段树
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      envelope = parsed as Record<string, unknown>
    }
  } else if (ext === 'xlsx' || ext === 'xls') {
    const XLSX = await import('xlsx')
    const wb = XLSX.read(new Uint8Array(buf), { type: 'array' })
    const sheetName = wb.SheetNames[0]
    const sheet = sheetName ? wb.Sheets[sheetName] : undefined
    if (!sheet) throw new Error('Excel 文件中没有可读取的工作表')
    rows = XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false }) as Record<string, unknown>[]
  } else {
    throw new Error(`不支持的文件类型：.${ext}（仅支持 .csv / .json / .xlsx / .xls）`)
  }

  if (rows.length === 0) throw new Error('文件中没有可解析的数据行')

  // 顶层数组 / CSV / Excel 场景:envelope = { ReportItems: rows }
  // 字段路径形如 ReportItems[].xxx,与 clientDb / 后端 catalog 一致
  const finalEnvelope = envelope ?? { ReportItems: rows }

  return {
    sourceName: name,
    columns: deriveColumns(rows),
    rows,
    envelope: finalEnvelope,
  }
}
