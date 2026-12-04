/**
 * createUMCRepository —— UMC PrintTemplate 云端仓库适配
 *
 * 对接 UMC `[Route("api/[controller]")]` (`XY.UserMgr.Service/Controllers/PrintModule/PrintTemplateController.cs`):
 *   GET    /api/PrintTemplate              → 列表 (camelCase `{ data: { items: [...], total } }`)
 *   GET    /api/PrintTemplate/{templateId} → 详情 (camelCase `{ data: { ..., content: '...' } }`)
 *   POST   /api/PrintTemplate              → 创建 (返回 `{ data: PrintTemplateDetailDto }`)
 *   PUT    /api/PrintTemplate/{templateId} → 全量更新
 *   DELETE /api/PrintTemplate/{templateId} → 删除 (204 No Content)
 *
 * 与 createHttpRepository / createLocalRepository 同一 `TemplateRepository` 接口,可无缝替换。
 *
 * 字段映射表(UMC camelCase wire → 前端 camelCase TemplateRepository):
 *   id            → id (string,优先取 templateId 业务编号)
 *   templateId    → 业务编号
 *   name          → name
 *   permissions.editable / deletable  → editable / deletable (默认 true)
 *   updatedAt     → updatedAt
 *   content       → data (JSON.parse;空值 fallback 空 TemplateData)
 *   data.items[]  → 数组 (list 信封)
 *   data.total    → total (list 信封)
 *
 * ⚠ UMC 响应是 **camelCase**(iany `ResultFormatFilter` 全局包装 + 内部 JSON 序列化)
 *   不是文件早期假设的 PascalCase。本文件已切到 camelCase,同时保留 PascalCase 兜底。
 *   响应 envelope 是 `data`(`Items`/`items` 都尝试)而不是顶层 `Items`。
 *
 * ⚠ URL 参数语义:UMC 路由 `{templateId}` 是业务编号(string),不是数据库 Id(number)。
 *   前端 `id` 优先取 `templateId`,无则降级 `String(id)`。
 *
 * 鉴权:UMC 用 iany 自定义三头 `AppId / AuthUserToken / SysAuthToken`,
 * 必须在每次请求时通过 `getAuthHeaders()` 拉取(token 可能会过期)。
 */
import type { TemplateRecord, TemplateRepository, TemplateSummary } from './types'
import type { AnyControl } from '@op/types/control'
import type { MatchRule, TemplateData } from '@op/types/template'

// ============================================================
// 配置
// ============================================================

export interface UMCRepositoryOptions {
  /** 基地址,如 `http://192.168.0.225:28097` 或 `/umcapi`(同源) */
  baseUrl: string
  /** UMC appid(请求头 `AppId`),默认 `XYSrvUmc` */
  appId?: string
  /**
   * 注入 iany 鉴权头。每次请求调用一次以拿最新值(token 可能过期/刷新)。
   * 典型实现:从 cookie/localStorage/session 取 AuthUserToken,从全局状态取 SysAuthToken。
   */
  getAuthHeaders: () => { AuthUserToken: string; SysAuthToken?: string }
}

const BASE = '/api/PrintTemplate'

// ============================================================
// 内部类型(UMC wire shape, **camelCase 优先,PascalCase 兜底**)
// ============================================================

interface UMCListItemRaw {
  // camelCase(实测)
  id?: number | string
  templateId?: string
  name?: string
  code?: string
  category?: string
  visibility?: string | null
  matchRules?: string | null
  isActive?: boolean
  createdBy?: string
  createdAt?: string | null
  updatedBy?: string | null
  updatedAt?: string | null
  permissions?: { editable?: boolean; deletable?: boolean; copyable?: boolean }
  // PascalCase 兜底(若 iany 切了 Newtonsoft 默认)
  Id?: number | string
  TemplateId?: string
  Name?: string
  Category?: string
  UpdatedAt?: string | null
  Permissions?: { Editable?: boolean; Deletable?: boolean }
}

interface UMCDetailRaw extends UMCListItemRaw {
  content?: string
  Content?: string
  /** 匹配规则 JSON 字符串（UMC 独立列，PascalCase 优先） */
  matchRules?: string
  MatchRules?: string
}

/** UMC list envelope:`{ data: { items: [...], total } }`, PascalCase fallback 保留 */
interface UMCListEnvelope {
  data?: { items?: UMCListItemRaw[]; total?: number }
  Data?: { items?: UMCListItemRaw[]; total?: number }
  // 直接 Items/Total 兜底(若某天 iany 不再包 envelope)
  items?: UMCListItemRaw[]
  Items?: UMCListItemRaw[]
  total?: number
  Total?: number
}

/** UMC single envelope:`{ data: DetailDto }` */
interface UMCDetailEnvelope {
  data?: UMCDetailRaw
  Data?: UMCDetailRaw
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
  // envelope 内嵌(iany ResultFormatFilter 会把 exception 放这里)
  exception?: string
}

// ============================================================
// 错误
// ============================================================

export class UMCError extends Error {
  code?: string
  status?: number
  detail?: unknown
  requestId?: string

  constructor(message: string, init?: Partial<Omit<UMCError, 'message'>>) {
    super(message)
    this.name = 'UMCError'
    if (init) Object.assign(this, init)
  }
}

// ============================================================
// fetch helper
// ============================================================

function buildHeaders(opts: UMCRepositoryOptions): Record<string, string> {
  const auth = opts.getAuthHeaders()
  // 2026-10-10 fix: Chrome fetch 会把 { key: undefined } 序列化成字符串 "undefined"
  // 发出,触发 UMC 1103 "解析Token失败"(实测)。
  // 过滤 undefined/空字符串,保持键的"不存在"语义,与不带该 header 等价。
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    AppId: opts.appId ?? 'XYSrvUmc',
  }
  if (auth.AuthUserToken) headers.AuthUserToken = auth.AuthUserToken
  if (auth.SysAuthToken) headers.SysAuthToken = auth.SysAuthToken
  return headers
}

async function request<T>(
  opts: UMCRepositoryOptions,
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
    throw new UMCError(`网络请求失败:${(e as Error).message}`, { status: 0 })
  }

  // 204 No Content(删除接口)
  if (res.status === 204) return null

  const text = await res.text()
  const body = text.length > 0 ? (JSON.parse(text) as unknown) : null

  if (!res.ok) {
    const errBody = (body ?? {}) as UMCErrorBodyRaw
    throw new UMCError(
      errBody.Message ?? errBody.message ?? `请求失败(HTTP ${res.status})`,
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

/** 从 envelope 安全解出 list payload(items + total),兼容 4 种 wire 变体 */
function unwrapList(env: UMCListEnvelope | null | undefined): {
  items: UMCListItemRaw[]
  total: number
} {
  const items =
    env?.data?.items ??
    env?.Data?.items ??
    env?.items ??
    env?.Items ??
    []
  const total = env?.data?.total ?? env?.Data?.total ?? env?.total ?? env?.Total ?? items.length
  return { items, total }
}

/** 从 envelope 安全解出 detail payload,兼容 camelCase/PascalCase 两种 */
function unwrapDetail(env: UMCDetailEnvelope | null | undefined): UMCDetailRaw | null {
  if (!env) return null
  return env.data ?? env.Data ?? null
}

// ============================================================
// 字段映射:UMC → 前端契约
// ============================================================

/** 决定 id 取值:templateId 优先(业务编号 = UMC 路由参数),无则 String(id) */
function pickId(r: UMCListItemRaw): string {
  if (r.templateId) return r.templateId
  if (r.TemplateId) return r.TemplateId
  if (typeof r.id === 'string') return r.id
  if (typeof r.Id === 'string') return r.Id
  if (typeof r.id === 'number') return String(r.id)
  if (typeof r.Id === 'number') return String(r.Id)
  throw new UMCError('UMC 响应缺 templateId 和 id,无法派生 id')
}

function mapSummary(r: UMCListItemRaw): TemplateSummary {
  return {
    id: pickId(r),
    name: r.name ?? r.Name ?? '',
    category: r.category ?? r.Category ?? undefined,
    editable: r.permissions?.editable ?? r.Permissions?.Editable ?? true,
    deletable: r.permissions?.deletable ?? r.Permissions?.Deletable ?? true,
    updatedAt: r.updatedAt ?? r.UpdatedAt ?? undefined,
  }
}

/** 兜底解析 UMC matchRules JSON 字符串，失败/缺失返回 [] */
function parseMatchRules(raw: string | null | undefined): MatchRule[] {
  if (!raw) return []
  try {
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? (arr as MatchRule[]) : []
  } catch {
    return []
  }
}

function mapRecord(r: UMCDetailRaw): TemplateRecord {
  let data: TemplateData<AnyControl>
  const content = r.content ?? r.Content
  if (content && content !== '{}' && content !== 'null') {
    try {
      data = JSON.parse(content) as TemplateData<AnyControl>
    } catch (e) {
      throw new UMCError(
        `模板 ${pickId(r)} 的 Content 不是合法 JSON:${(e as Error).message}`,
        { status: 200 },
      )
    }
  } else {
    // 空内容 fallback 为空 TemplateData(UMC DTO 默认 Content="{}")
    data = {} as TemplateData<AnyControl>
  }
  // 匹配规则：从 MatchRules 列(独立 JSON 字符串)解析;若 data 内已带则优先
  const matchRules = data.matchRules ?? parseMatchRules(r.matchRules ?? r.MatchRules)
  if (!data.matchRules && matchRules.length > 0) data.matchRules = matchRules
  return {
    id: pickId(r),
    name: r.name ?? r.Name ?? '',
    category: r.category ?? r.Category ?? undefined,
    editable: r.permissions?.editable ?? r.Permissions?.Editable ?? true,
    deletable: r.permissions?.deletable ?? r.Permissions?.Deletable ?? true,
    updatedAt: r.updatedAt ?? r.UpdatedAt ?? undefined,
    data,
    matchRules,
  }
}

// ============================================================
// 工厂
// ============================================================

export function createUMCRepository(opts: UMCRepositoryOptions): TemplateRepository {
  return {
    async list() {
      const env = await request<UMCListEnvelope>(opts, BASE)
      const { items } = unwrapList(env)
      return items.map(mapSummary)
    },

    async get(id) {
      const env = await request<UMCDetailEnvelope>(opts, `${BASE}/${encodeURIComponent(id)}`)
      const r = unwrapDetail(env)
      if (!r) return null
      return mapRecord(r)
    },

    async create(record) {
      // UMC 写入 DTO(PrintTemplateUpsertDto)PascalCase 字段。
      // 2026-10-08 fix B2:Body 必须带 VersionNo=1,否则 DB DEFAULT 触发,但 EF 实体缺字段
      // 也会失败;显式带上更稳。Visibility/IsActive 走默认(后端 DTO 默认值)。
      // 2026-10-09:MatchRules 走独立列(JSON 字符串),与 Content 平级
      const body: Record<string, unknown> = {
        Name: record.name,
        Content: JSON.stringify(record.data),
        VersionNo: 1,
        MatchRules: JSON.stringify(record.data?.matchRules ?? record.matchRules ?? []),
      }
      // 模板类型 = 后端 PrintTemplate.Category；空值不发（后端 DTO 默认 null）
      if (record.category) body.Category = record.category.trim()
      const env = await request<UMCDetailEnvelope>(opts, BASE, {
        method: 'POST',
        body: JSON.stringify(body),
      })
      const r = unwrapDetail(env)
      if (!r) throw new UMCError('创建模板失败:后端未返回数据', { status: 201 })
      return mapRecord(r)
    },

    async update(id, record) {
      const body: Record<string, unknown> = {}
      if (record.name !== undefined) body.Name = record.name
      if (record.data !== undefined) body.Content = JSON.stringify(record.data)
      // 优先取 record.matchRules 顶层,兜底从 data.matchRules,最后 []
      if (record.matchRules !== undefined || record.data?.matchRules !== undefined) {
        const rules = record.matchRules ?? record.data?.matchRules ?? []
        body.MatchRules = JSON.stringify(rules)
      }
      // 模板类型 = 后端 PrintTemplate.Category。
      // ★ 注意 UMC PUT 是整行覆盖语义：只发 Category 会把 Content 写成 "{}"、MatchRules 清空。
      //   调用方做「仅改类型」时请同时带上 data + matchRules（见 TemplateModal.saveCategory）。
      if (record.category !== undefined) body.Category = record.category
      const env = await request<UMCDetailEnvelope>(opts, `${BASE}/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      })
      const r = unwrapDetail(env)
      if (!r) throw new UMCError('更新模板失败:后端未返回数据', { status: 200 })
      return mapRecord(r)
    },

    async remove(id) {
      await request(opts, `${BASE}/${encodeURIComponent(id)}`, { method: 'DELETE' })
    },
  }
}
