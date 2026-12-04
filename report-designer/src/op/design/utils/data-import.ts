/**
 * 数据导入解析 —— 支持 CSV / JSON / Excel(xlsx, xls)
 *
 * 纯前端、零后端。CSV 走 csv.ts 零依赖解析；Excel 用 xlsx 动态 import（自动拆成按需 chunk）。
 *
 * 约定（与导入弹窗一致）：
 * - 导入文件的第一行作为列标题（表名取自文件名）；其余每行作为一条记录。
 * - 解析结果交给 DataImportModal 做「预览 / 列改名 / 删列 / 删行」，确认后由
 *   designer.importAsFieldSource 注册为字段目录,用户从字段树拖到控件上。
 *
 * 【2026-10-21】rows 不再是唯一成功判据 —— 见 ParsedData.detailKey / columnBinding。
 * 【2026-11-16】纯标量根对象 `{a:1,b:'x'}` 也合法:没有表头对象时整封对象就是根记录,
 *   字段路径是裸键名(与 introspect-json 的 __root__ 表对齐),可直接绑定 a / b。
 */
import { csvToRecords } from './csv'

export interface ImportColumn {
  /** 数据键（来自原表头；重命名标题不影响数据映射） */
  key: string
  /** 显示标题（默认等于 key，可在弹窗中编辑） */
  title: string
}

/** columns 在字段目录里的归属,用于把弹窗里改的标题落到正确的路径前缀上 */
export interface ColumnBinding {
  /** 字段目录里的表 ID */
  tableId: string
  /** 字段路径前缀,末尾自带 '.' 或 '[].';纯标量根对象为空字符串(列 key 即完整路径) */
  pathPrefix: string
}

export interface ParsedData {
  sourceName: string
  columns: ImportColumn[]
  /**
   * 明细行。**合法地可能为空数组** —— 文件只有 {Header:{...}} 这种「单实体单据」
   * （秤具标识卡）时就是这种形态:没有明细行,但表头字段一个不少。
   * 纯标量根对象 `{a:1,b:'x'}` 同理:rows 为空,字段挂在根对象上。
   * 判断「这个文件有没有东西」要看 hasEnvelopeContent(envelope),不要看 rows.length。
   */
  rows: Array<Record<string, unknown>>
  /**
   * 原始信封对象 —— 给字段内省 + businessData 用,与 rows 的关系:
   * - JSON 业务信封 {Header, ReportItems, Footer} → envelope = 原对象,rows = ReportItems[]
   * - JSON 顶层数组 [{...}] → envelope = {ReportItems: rows},无 Header/Footer
   * - CSV / Excel → envelope = {ReportItems: rows},无 Header/Footer
   *
   * 字段路径约定(与 clientDb / 后端 catalog 一致):
   * - 明细数组字段: <detailKey>[].<key>（detailKey 多数情况是 ReportItems）
   * - 主表标量字段: Header.<key>(仅业务信封场景)
   * - 纯标量根对象: <key>(无前缀,tableId='__root__';与 introspect-json 的根表一致)
   */
  envelope: Record<string, unknown>
  /**
   * rows 取自 envelope 的哪个顶层键。
   * - 有明细数组 → 就是那个 key（可能是 ReportItems,也可能是 dataSource / listData / Details）
   * - 顶层数组 / CSV / Excel → 'ReportItems'（envelope 是我们造的,统一用这个名字）
   * - 文件没有任何明细数组 → null(envelope-only 模式,rows 合法地为 [])
   */
  detailKey: string | null
  /**
   * columns 拼进字段路径时该用的前缀。
   * 2026-10-21 起由本字段驱动,不再在 designer.ts 里写死 'ReportItems[].' ——
   * 写死会让明细数组叫 dataSource / listData 的文件(实测命中 0/29、0/54)
   * 列改名全部静默失效,因为 introspect-json 用的是真实 topKey。
   * 2026-11-16 起 pathPrefix 允许为空字符串(= 纯标量根对象,列 key 就是字段路径)。
   */
  columnBinding: ColumnBinding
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
 *
 * 【2026-10-21】返回值从裸数组改成 {rows, key} —— key 是「rows 取自哪个顶层键」。
 * 不返回 key 的话,消费方只能猜 'ReportItems',而明细数组真叫 dataSource/listData 的
 * 文件猜不到,列改名就会静默失效(实测 0/29、0/54)。
 */
interface NormalizedJson {
  rows: Record<string, unknown>[]
  /** 取自哪个顶层键;顶层数组时为 null,由调用方兜成 'ReportItems' */
  key: string | null
}

function normalizeJsonRecords(input: unknown): NormalizedJson {
  if (Array.isArray(input)) {
    return {
      rows: input.filter((x) => x && typeof x === 'object') as Record<string, unknown>[],
      key: null,
    }
  }
  if (!input || typeof input !== 'object') return { rows: [], key: null }
  const obj = input as Record<string, unknown>
  const isRowArray = (v: unknown): v is Record<string, unknown>[] =>
    Array.isArray(v) && v.length > 0 && v.every((x) => x && typeof x === 'object')

  // 1) 显式信封
  for (const k of ['records', 'data', 'items']) {
    if (isRowArray(obj[k])) return { rows: obj[k] as Record<string, unknown>[], key: k }
  }

  // 2) 业务数据信封 —— 按常见 key 顺序找明细数组
  for (const k of ['ReportItems', 'Details', 'Rows', 'Items', 'List']) {
    if (isRowArray(obj[k])) return { rows: obj[k] as Record<string, unknown>[], key: k }
  }

  // 3) 兜底:扫所有顶层字段,取第一个 object 数组
  //    (Header/Footer 标量对象被 !Array.isArray 排除)
  for (const [k, v] of Object.entries(obj)) {
    if (isRowArray(v)) return { rows: v as Record<string, unknown>[], key: k }
  }

  return { rows: [], key: null }
}

/**
 * 是否 plain object。**判定口径必须与 introspect-json.ts 的 isPlainObject 逐字一致** ——
 * 两边不一致会导致「内省产出的路径」和「弹窗派生出来的列 key」对不上,改名又失效。
 */
function isPlainObj(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object') return false
  if (Array.isArray(v)) return false
  if (v instanceof Date || v instanceof RegExp || v instanceof Map || v instanceof Set) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

/**
 * envelope 里有没有任何可绑定的内容。
 * 用于替代「rows.length === 0 就抛错」这个过严的判据 ——
 * {Header:{...}} 有 29 个字段,凭什么算「没有可解析的数据」。
 *
 * 认可的内容(2026-11-16 放宽):
 * - plain object(Header/Footer 这类表头对象)
 * - 非空数组(对象数组 / 标量数组)
 * - 标量(字符串/数字/布尔/null)
 * **空数组故意不算** —— {ReportItems:[]} / {a:[]} 要按「用户把明细行删光了」继续报错,
 * 不能因为键存在就放行(否则弹窗能确认,store 里却建不出字段)。
 */
export function hasEnvelopeContent(env: Record<string, unknown> | null | undefined): boolean {
  if (!env || typeof env !== 'object' || Array.isArray(env)) return false
  return Object.values(env).some((v) => {
    if (isPlainObj(v)) return true
    if (Array.isArray(v)) return v.length > 0
    return v !== undefined
  })
}

/**
 * 无明细行时,表头字段挂在哪个顶层键下。优先叫 Header 的,否则第一个 plain object。
 * 返回 null = 没有任何对象型顶层键(纯标量根对象),调用方应把整封对象当根记录。
 */
function pickHeaderKey(env: Record<string, unknown>): string | null {
  if (isPlainObj(env.Header)) return 'Header'
  for (const [k, v] of Object.entries(env)) if (isPlainObj(v)) return k
  return null
}

/**
 * 从表头对象派生列,key 是**相对 headerKey 的叶子路径** —— 拼上 columnBinding.pathPrefix
 * 后必须与 introspect-json 产出的 FieldDef.path 逐字相同,否则改名匹配不上。
 *
 * 规则严格对齐 introspectObject:
 *   plain object  → 递归,路径加 '.' ,本层不产列
 *   对象数组       → 递归进「所有元素 key 的并集」,路径加 '[].'
 *   标量 / 标量数组 → 出叶子
 */
function deriveHeaderColumns(
  obj: Record<string, unknown>,
  pathPrefix: string,
  depth: number,
  maxDepth: number,
): ImportColumn[] {
  if (depth >= maxDepth) return []
  const out: ImportColumn[] = []
  for (const key of Object.keys(obj)) {
    const value = obj[key]
    const fullPath = pathPrefix + key
    if (isPlainObj(value)) {
      out.push(...deriveHeaderColumns(value, fullPath + '.', depth + 1, maxDepth))
      continue
    }
    if (Array.isArray(value)) {
      const merged: Record<string, unknown> = {}
      let hasObj = false
      for (const item of value) {
        if (isPlainObj(item)) {
          hasObj = true
          Object.assign(merged, item)
        }
      }
      if (hasObj) {
        out.push(...deriveHeaderColumns(merged, fullPath + '[].', depth + 1, maxDepth))
        continue
      }
    }
    out.push({ key: fullPath, title: fullPath })
  }
  return out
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

/** 与 introspect-json.ts 的默认 maxDepth 保持一致,派生列才不会被提前截断 */
const HEADER_MAX_DEPTH = 8

export async function parseDataFile(file: File): Promise<ParsedData> {
  const name = file.name
  const ext = name.toLowerCase().split('.').pop() ?? ''
  const buf = await file.arrayBuffer()
  let rows: Array<Record<string, unknown>>
  /** rows 取自 envelope 的哪个顶层键;CSV/Excel 与顶层数组由我们造 envelope,统一 'ReportItems' */
  let detectedKey: string | null = null
  /** 顶层数组场景下保留原 JSON 给 introspectJson;CSV/Excel 也构造等效对象 */
  let envelope: Record<string, unknown> | null = null

  if (ext === 'csv') {
    rows = csvToRecords(new TextDecoder('utf-8').decode(buf))
    detectedKey = 'ReportItems'
  } else if (ext === 'json') {
    const parsed = JSON.parse(new TextDecoder('utf-8').decode(buf)) as unknown
    const norm = normalizeJsonRecords(parsed)
    rows = norm.rows
    detectedKey = norm.key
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
    detectedKey = 'ReportItems'
  } else {
    throw new Error(`不支持的文件类型：.${ext}（仅支持 .csv / .json / .xlsx / .xls）`)
  }

  // 顶层数组 / CSV / Excel 场景:envelope = { ReportItems: rows }
  // 字段路径形如 ReportItems[].xxx,与 clientDb / 后端 catalog 一致
  const finalEnvelope = envelope ?? { ReportItems: rows }

  if (rows.length === 0 && !hasEnvelopeContent(finalEnvelope)) {
    throw new Error(
      Object.keys(finalEnvelope).length === 0
        ? '文件内容为空'
        : '文件中没有任何可绑定的字段（只含空数组），无法推导字段目录',
    )
  }

  const detailKey = rows.length > 0 ? detectedKey ?? 'ReportItems' : null
  // 无明细行 → 列从表头对象派生,归属到 Header.(或第一个 plain object 顶层键)
  const headerKey = detailKey === null ? pickHeaderKey(finalEnvelope) : null
  const columnBinding: ColumnBinding =
    detailKey !== null
      ? { tableId: detailKey, pathPrefix: `${detailKey}[].` }
      : { tableId: headerKey ?? '__root__', pathPrefix: headerKey ? `${headerKey}.` : '' }

  // ★ 2026-11-16:没有表头对象(纯标量根对象,如秤具标识卡 {code,name,...})时,
  //   把整封对象当根记录 —— 列 key 就是顶层字段名,columnBinding 前缀为空,
  //   与 introspect-json 的 __root__ 表(path 也是裸键名)逐字对齐,改名才不会失效。
  const columnSource: Record<string, unknown> | null =
    detailKey !== null
      ? null
      : headerKey !== null
        ? (finalEnvelope[headerKey] as Record<string, unknown>)
        : finalEnvelope
  const columns = columnSource
    ? deriveHeaderColumns(columnSource, '', 1, HEADER_MAX_DEPTH)
    : deriveColumns(rows)

  return {
    sourceName: name,
    columns,
    rows,
    envelope: finalEnvelope,
    detailKey,
    columnBinding,
  }
}
