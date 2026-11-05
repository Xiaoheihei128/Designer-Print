/**
 * createUMCDataSourceRepository —— UMC PrintDataSource 数据源仓库适配
 *
 * 对接 UMC `[Route("api/[controller]")]`（`XY.UserMgr.Service/Controllers/PrintModule/PrintDataSourceController.cs`）：
 *   GET /api/PrintDataSource              → 列表（camelCase `{ data: { items: [...], total } }`）
 *   GET /api/PrintDataSource/{id}/fields  → 字段列表（camelCase `{ data: { items: [...], total } }`）
 *
 * 与 createDataSourceHttp / createMockDataSource 同一 `DataSourceRepository` 接口，可无缝替换。
 *
 * 字段映射（UMC camelCase wire → 前端契约）：
 *   id / name / description / tables[]  → DataSourceMeta 直接对应
 *   tables 内 id/name/relation/pathPrefix/isArray 直接对应
 *   path / label / type / tableId / group / sort / sample → FieldDef 直接对应
 *
 * 鉴权：与 createUMCRepository 同，iany 三头 `AppId / AuthUserToken / SysAuthToken`。
 *
 * ⚠ 2026-10-08 fix:wire 实测为 camelCase + `data.items` envelope,本文件已切到 camelCase
 *   并保留 PascalCase 兜底。
 *
 * ⚠ 当前 UMC PrintDataSource 是 hard-coded demo（1 个 `inspection-report` 数据源 + 19 字段），
 *   等后端接 MSSQL 后无需改本文件（DTO 形状不变）。
 */
import type {
  DataSourceMeta,
  DataSourceRepository,
  FieldDef,
  TableMeta,
} from '@op/types/datasource'

// ============================================================
// 配置
// ============================================================

export interface UMCDataSourceOptions {
  /** 基地址，如 `http://192.168.0.225:28097` 或 `/umcapi`（同源） */
  baseUrl: string
  /** UMC appid（请求头 `AppId`），默认 `XYSrvUmc` */
  appId?: string
  /**
   * 注入 iany 鉴权头。每次请求调用一次以拿最新值（token 可能过期/刷新）。
   * 典型实现：从 cookie/localStorage/session 取 AuthUserToken，从全局状态取 SysAuthToken。
   */
  getAuthHeaders: () => { AuthUserToken: string; SysAuthToken?: string }
  /**
   * UMC 响应大小写风格。`PascalCase`（默认）/ `camelCase`。
   * 本文件实现按 PascalCase 写死；若实测为 camelCase 在本文件改各 Raw 接口字段名即可。
   */
  caseStyle?: 'PascalCase' | 'camelCase'
}

const BASE = '/api/PrintDataSource'

// ============================================================
// 内部类型（UMC wire shape，来自 UserMgr.DataContract/PrintModule/PrintDataSourceDto.cs）
// ============================================================

interface UMCDataSourceTableRaw {
  // camelCase (实测)
  id?: string
  name?: string
  relation?: string
  pathPrefix?: string
  isArray?: boolean
  // PascalCase 兜底
  Id?: string
  Name?: string
  Relation?: string
  PathPrefix?: string
  IsArray?: boolean
}

interface UMCDataSourceRaw {
  // camelCase (实测)
  id?: string
  name?: string
  description?: string
  tables?: UMCDataSourceTableRaw[]
  // PascalCase 兜底
  Id?: string
  Name?: string
  Description?: string
  Tables?: UMCDataSourceTableRaw[]
}

/** UMC list envelope:`{ data: { items: [...], total } }` (camelCase 优先) */
interface UMCDataSourceListEnvelopeRaw {
  data?: { items?: UMCDataSourceRaw[]; total?: number }
  Data?: { items?: UMCDataSourceRaw[]; total?: number }
  items?: UMCDataSourceRaw[]
  Items?: UMCDataSourceRaw[]
  total?: number
  Total?: number
}

interface UMCDataSourceFieldRaw {
  // camelCase (实测)
  path?: string
  label?: string
  type?: string
  tableId?: string
  group?: string
  sort?: number
  sample?: unknown
  // PascalCase 兜底
  Path?: string
  Label?: string
  Type?: string
  TableId?: string
  Group?: string
  Sort?: number
  Sample?: unknown
}

/** UMC field list envelope,同 list envelope 形态 */
interface UMCDataSourceFieldListEnvelopeRaw {
  data?: { items?: UMCDataSourceFieldRaw[]; total?: number }
  Data?: { items?: UMCDataSourceFieldRaw[]; total?: number }
  items?: UMCDataSourceFieldRaw[]
  Items?: UMCDataSourceFieldRaw[]
  total?: number
  Total?: number
}

interface UMCErrorBodyRaw {
  Code?: string
  Message?: string
  Detail?: unknown
  RequestId?: string
  // camelCase 兜底
  code?: string
  message?: string
  detail?: unknown
  requestId?: string
}

// ============================================================
// 错误
// ============================================================

export class UMCDataSourceError extends Error {
  code?: string
  status?: number
  detail?: unknown
  requestId?: string

  constructor(message: string, init?: Partial<Omit<UMCDataSourceError, 'message'>>) {
    super(message)
    this.name = 'UMCDataSourceError'
    if (init) Object.assign(this, init)
  }
}

// ============================================================
// fetch helper
// ============================================================

function buildHeaders(opts: UMCDataSourceOptions): Record<string, string> {
  const auth = opts.getAuthHeaders()
  return {
    Accept: 'application/json',
    AppId: opts.appId ?? 'XYSrvUmc',
    AuthUserToken: auth.AuthUserToken,
    ...(auth.SysAuthToken ? { SysAuthToken: auth.SysAuthToken } : {}),
  }
}

async function request<T>(
  opts: UMCDataSourceOptions,
  path: string,
  init?: RequestInit,
): Promise<T | null> {
  const url = `${opts.baseUrl.replace(/\/+$/, '')}${path}`
  let res: Response
  try {
    res = await fetch(url, {
      ...init,
      headers: { ...buildHeaders(opts), ...(init?.headers ?? {}) },
    })
  } catch (e) {
    throw new UMCDataSourceError(`网络请求失败：${(e as Error).message}`, { status: 0 })
  }

  // 204 No Content
  if (res.status === 204) return null

  const text = await res.text()
  const body = text.length > 0 ? (JSON.parse(text) as unknown) : null

  if (!res.ok) {
    const errBody = (body ?? {}) as UMCErrorBodyRaw
    throw new UMCDataSourceError(
      errBody.Message ?? errBody.message ?? `请求失败（HTTP ${res.status}）`,
      {
        code: errBody.Code ?? errBody.code,
        status: res.status,
        detail: errBody.Detail ?? errBody.detail,
        requestId: errBody.RequestId ?? errBody.requestId,
      },
    )
  }
  return body as T
}

// ============================================================
// 字段映射：UMC → 前端契约
// ============================================================

/** 严格白名单的 FieldDef.type 联合（UMC Type 字段可能返回未登记值，需 fallback） */
const ALLOWED_TYPES: ReadonlyArray<FieldDef['type']> = [
  'string',
  'number',
  'boolean',
  'date',
  'image',
  'array',
  'object',
]

function normalizeType(t: string | undefined): FieldDef['type'] {
  if (!t) return 'string'
  return (ALLOWED_TYPES as readonly string[]).includes(t)
    ? (t as FieldDef['type'])
    : 'string'
}

function mapTable(t: UMCDataSourceTableRaw): TableMeta {
  return {
    id: t.id ?? t.Id ?? '',
    name: t.name ?? t.Name ?? '',
    relation: (t.relation ?? t.Relation) as TableMeta['relation'] ?? 'main',
    pathPrefix: t.pathPrefix ?? t.PathPrefix ?? '',
    isArray: t.isArray ?? t.IsArray ?? false,
  }
}

function mapSource(d: UMCDataSourceRaw): DataSourceMeta {
  return {
    id: d.id ?? d.Id ?? '',
    name: d.name ?? d.Name ?? '',
    description: d.description ?? d.Description,
    tables: (d.tables ?? d.Tables ?? []).map(mapTable),
  }
}

function mapField(f: UMCDataSourceFieldRaw): FieldDef {
  return {
    path: f.path ?? f.Path ?? '',
    label: f.label ?? f.Label ?? '',
    type: normalizeType(f.type ?? f.Type),
    tableId: f.tableId ?? f.TableId,
    group: f.group ?? f.Group,
    sort: f.sort ?? f.Sort,
    sample: f.sample ?? f.Sample,
  }
}

/** 解 list envelope,4 种 wire 变体(camelCase/PascalCase × envelope/flat)兜底 */
function unwrapList<T>(env: { data?: { items?: T[]; total?: number }; Data?: { items?: T[]; total?: number }; items?: T[]; Items?: T[]; total?: number; Total?: number } | null | undefined): T[] {
  return (
    env?.data?.items ??
    env?.Data?.items ??
    env?.items ??
    env?.Items ??
    []
  )
}

// ============================================================
// 工厂
// ============================================================

export function createUMCDataSourceRepository(
  opts: UMCDataSourceOptions,
): DataSourceRepository {
  // caseStyle 当前保留接口；解析按 PascalCase 写死。
  void opts.caseStyle

  return {
    async listSources() {
      const env = await request<UMCDataSourceListEnvelopeRaw>(opts, BASE)
      return unwrapList(env).map(mapSource)
    },

    async getFields(sourceId) {
      const env = await request<UMCDataSourceFieldListEnvelopeRaw>(
        opts,
        `${BASE}/${encodeURIComponent(sourceId)}/fields`,
      )
      return unwrapList(env).map(mapField)
    },
  }
}
