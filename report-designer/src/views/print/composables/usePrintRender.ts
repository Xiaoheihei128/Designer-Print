/**
 * usePrintRender —— /print 路由的主流程 hook
 *
 * 阶段:
 *   1. 校验 token(HMAC-SHA256) + 过期时间
 *   2. 解码 data(URL 直传模式) 或 fetch jobId(cookie 中转模式)
 *   3. 选模板(templateId 显式指定 OR 自动匹配 OR 兜底)
 *   4. 加载模板详情(走 TemplateRepository)
 *   5. 注入业务数据到 Pinia(useBusinessDataStore + useFieldCatalogStore)
 *   6. 调用 @op/core/sdk.render() 生成 HTML
 *
 * 数据源方案:
 *   - URL 直传(< 20KB): params.data 是 base64 编码的 JSON
 *   - cookie 中转(> 20KB): params.jobId + 浏览器 cookie mes_print_job, 走后端 /api/mes/print/job/{jobId}
 *
 * 对齐现有 matcher 页面的"后端列表已含 matchRules"模式,自动匹配无需逐个拉详情。
 */
import { render } from '@op/core/sdk'
import { getAllMatchResults } from '@/services/templateMatcher'
import { useBusinessDataStore } from '@/op/design/stores/businessData'
import { useFieldCatalogStore } from '@/op/design/stores/fieldCatalog'
import { createHttpRepository } from '@op/repository/http-repo'
import type { TemplateRepository, TemplateRecord } from '@op/repository/types'
import type { ReportTemplate } from '@/types/template'
import { decodeData, hmacSha256 } from '@/services/print/codec'
import { SHARED_SECRET, LINK_TTL_SECONDS } from '@/config/print'
import { useJobDataLoader } from './useJobDataLoader'
import type { PrintPageQuery, RenderResult } from '../types'

export interface UsePrintRenderOptions {
  /**
   * 模板仓库(MES 嵌入场景必须走 HTTP,不走 localStorage)
   * 不传时自动创建 HTTP 仓库,baseUrl 默认 '/'(走 vite proxy → :5000)
   */
  repository?: TemplateRepository
}

/**
 * 后端 /api/print/templates 列表返回的原始结构
 * 包含 matchRules(JSON 字符串),参考 views/template-matcher/index.vue §mapBackendTemplate
 */
interface BackendTemplateItem {
  id: string
  name: string
  category?: string
  remark?: string
  matchRules?: string
  isActive?: boolean
  createdAt?: string
  createdBy?: string
  updatedAt?: string
  updatedBy?: string
}

export function usePrintRender(options: UsePrintRenderOptions = {}) {
  const businessDataStore = useBusinessDataStore()
  const fieldCatalogStore = useFieldCatalogStore()
  const jobLoader = useJobDataLoader()
  // MES 嵌入场景:模板只在后端 .NET API,必须用 HTTP 仓库
  // 不能用 useDesignerStore().repository(默认是 localStorage,会找不到模板)
  // baseUrl 优先级: 显式传入 > 环境变量 > 默认 '/'(走 vite proxy → :5000)
  const baseUrl =
    options.repository ? '' // 已显式传仓库,此变量无意义
      : ((import.meta.env.VITE_OPENPRINT_API_BASE as string | undefined) || '/')
  const repository: TemplateRepository = options.repository ?? createHttpRepository({ baseUrl })

  async function run(params: PrintPageQuery): Promise<RenderResult> {
    // ── 1. 校验 token ────────────────────────────────
    // 签名 payload 区分两种数据模式:
    //   - URL 直传: <mode>|<templateId>|<data>|<ts>
    //   - jobId 中转: <mode>|<templateId>|job:<jobId>|<ts>
    // MES 后端必须用同样的格式签 token
    const signPayload = params.data
      ? `${params.mode}|${params.templateId || ''}|${params.data}|${params.ts}`
      : `${params.mode}|${params.templateId || ''}|job:${params.jobId || ''}|${params.ts}`

    const expected = await hmacSha256(SHARED_SECRET, signPayload)
    if (expected !== params.token) {
      throw Object.assign(new Error('签名校验失败'), { code: 'INVALID_TOKEN' as const })
    }

    // ── 2. 校验过期 ──────────────────────────────────
    const age = Date.now() / 1000 - Number(params.ts)
    if (!Number.isFinite(age) || age < 0 || age > LINK_TTL_SECONDS) {
      throw Object.assign(new Error('链接已过期或时间戳无效'), { code: 'TOKEN_EXPIRED' as const })
    }

    // ── 3. 加载业务数据 ──────────────────────────────
    // 两种数据源二选一:
    //   - URL 直传(< 20KB): base64 解码
    //   - jobId 中转(> 20KB): fetch 后端 /api/mes/print/job/{jobId}
    let jsonData: Record<string, unknown>
    try {
      if (params.data) {
        // 方案 1: URL 直传
        jsonData = decodeData(params.data)
      } else if (params.jobId) {
        // 方案 2: cookie + jobId 中转
        jsonData = await jobLoader.load(params.jobId)
      } else {
        throw new Error('缺少 data 或 jobId 参数')
      }
    } catch (e: any) {
      throw Object.assign(
        new Error(`数据加载失败:${e.message}`),
        { code: 'DATA_LOAD_FAILED' as const },
      )
    }

    // ── 4. 选模板 ────────────────────────────────────
    let templateId: string
    let isFallback = false

    if (params.templateId && params.templateId !== 'auto') {
      // 显式指定
      templateId = params.templateId
    } else {
      // 自动匹配:直接 fetch 后端列表(含 matchRules,无需逐个拉详情)
      const list = await fetchBackendTemplates()
      const candidates = list.map(toReportTemplate)
        .filter((t) => t.isActive !== false)

      // getAllMatchResults 返回 MatchResult[],每个含 matchedRules 和 score
      const allResults = getAllMatchResults(candidates, jsonData)
      const matched = allResults.filter((r) => r.score > 0)
      const pool = matched.length > 0 ? matched : allResults

      if (pool.length === 0) {
        throw Object.assign(new Error('未找到可用模板'), { code: 'NO_MATCH' as const })
      }

      pool.sort((a, b) => b.score - a.score)
      const best = pool[0]
      templateId = String(best.template.id)

      // 判断是否用了兜底:
      //   - 没有任何规则全匹配的模板 → 走的是兜底(命中 activeTemplates[0])
      //   - 有规则但全部未命中 → 也算兜底
      isFallback = matched.length === 0
        || best.matchedRules.some((r) => !r.matched)
    }

    // ── 5. 加载模板详情 ──────────────────────────────
    const record: TemplateRecord | null = await repository.get(templateId)
    if (!record) {
      throw Object.assign(
        new Error(`模板不存在:${templateId}`),
        { code: 'TEMPLATE_NOT_FOUND' as const },
      )
    }

    // ── 6. 注入业务数据到 Pinia ──────────────────────
    businessDataStore.setFromMatcher(jsonData)
    fieldCatalogStore.injectFromJson(jsonData, {
      sourceId: `print:${record.id}`,
      sourceName: 'MES 打印',
    })

    // ── 7. 调用 SDK render ──────────────────────────
    let renderResp
    try {
      renderResp = await render({
        template: record.data,
        data: jsonData,
        output: { screen: true },
      })
    } catch (e: any) {
      throw Object.assign(new Error(`渲染失败:${e.message}`), { code: 'RENDER_FAILED' as const })
    }

    return {
      html: renderResp.html,
      pages: renderResp.pages,
      templateId: record.id,
      templateName: record.name,
      isFallback,
      warnings: renderResp.warnings.map((w) => w.message),
    }
  }

  return { run }
}

/**
 * 拉后端模板列表(对齐 matcher 页面 §onMounted 的 fetch)
 * 直接读 /api/print/templates,绕过 repository 抽象(因为这里需要 matchRules 字段)
 */
async function fetchBackendTemplates(): Promise<BackendTemplateItem[]> {
  const res = await fetch('/api/print/templates')
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const data = await res.json()
  return Array.isArray(data.items) ? data.items : []
}

/**
 * 后端模板摘要 → ReportTemplate(对齐 matcher §mapBackendTemplate)
 */
function toReportTemplate(item: BackendTemplateItem): ReportTemplate {
  let matchRules: ReportTemplate['matchRules'] = []
  if (item.matchRules) {
    try {
      matchRules = JSON.parse(item.matchRules)
    } catch {
      /* 损坏规则忽略 */
    }
  }
  return {
    id: item.id as any, // 后端 id 为字符串,匹配器容忍(用 String() 比较)
    version: 1,
    name: item.name || '未命名模板',
    category: (item.category as ReportTemplate['category']) || 'Other',
    description: item.remark || '',
    paper: {
      size: 'A4',
      width: 210,
      height: 297,
      unit: 'mm',
      orientation: 'portrait',
      margins: { top: 20, bottom: 20, left: 20, right: 20 },
    } as any,
    controls: [],
    pages: [{ id: 1, background: '#FFFFFF' }],
    isActive: item.isActive !== false,
    matchRules,
    createdAt: item.createdAt || '',
    createdBy: item.createdBy || '',
    updatedAt: item.updatedAt || '',
    updatedBy: item.updatedBy || '',
  }
}
