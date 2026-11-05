/**
 * usePrintParams —— 解析 URL query 为 PrintPageQuery
 *
 * 设计目标(库模式适配):
 *   - 不依赖 vue-router, 直接读 window.location.search
 *   - 这样无论宿主项目有没有 vue-router、有没有插 /print 路由,
 *     都能直接 <PrintPreview /> 嵌入使用
 *   - 新窗口打开 /print?xxx 时也能正常工作(浏览器原生 URL)
 *
 * 仅做参数提取和必填校验, token 校验交给 usePrintRender。
 */

export interface PrintPageQuery {
  mode: 'preview'
  source?: string
  /** 模板 ID, 'auto' 表示自动匹配 */
  templateId?: string
  /** 方案 1(小数据): URL 直传 */
  data?: string
  /** 方案 2(大数据): cookie + jobId 中转 */
  jobId?: string
  /** 是否渲染完成后自动触发浏览器打印 */
  autoPrint?: 'true' | 'false'
  /** 时间戳(秒), 用于过期校验 */
  ts: string
  /** HMAC-SHA256 签名 */
  token: string
}

/**
 * 把完整 URL 或 query string 解析为 query 对象
 *
 * 支持:
 *   - '?mode=preview&jobId=xxx&...' (query string,带或不带前导 ?)
 *   - 'https://host/print?mode=preview&...' (完整 URL)
 *   - 留空/null/undefined → 读 window.location.search
 */
function parseQueryString(queryString?: string | null): Record<string, string> {
  if (typeof window === 'undefined') return {}

  let raw = queryString
  if (!raw) {
    // 默认读当前浏览器 URL
    raw = window.location.search
  } else if (raw.includes('?')) {
    // 完整 URL 或带 ? 的 query, 只取 ? 之后
    const idx = raw.indexOf('?')
    raw = raw.slice(idx + 1)
  }

  const params = new URLSearchParams(raw)
  const result: Record<string, string> = {}
  for (const [k, v] of params.entries()) {
    result[k] = v
  }
  return result
}

export interface UsePrintParamsOptions {
  /**
   * 外部传入 URL 或 query string(库模式嵌入场景使用)
   *
   * 不传时默认读 window.location.search(新窗口 / 直接路由场景)
   *
   * 接受:
   *   - '?mode=preview&jobId=xxx&...'   (query string)
   *   - 'https://host/print?mode=...'   (完整 URL)
   */
  queryString?: string
}

export function usePrintParams(options: UsePrintParamsOptions = {}) {
  // 在 hook 调用时立即解析一次,避免组件卸载后 window 失效
  const querySource = parseQueryString(options.queryString)

  function parse(): PrintPageQuery {
    const q = querySource

    const missing: string[] = []
    if (!q.data && !q.jobId) missing.push('data 或 jobId')
    if (!q.ts) missing.push('ts')
    if (!q.token) missing.push('token')

    if (missing.length > 0) {
      throw Object.assign(
        new Error(`缺少参数:${missing.join(', ')}`),
        { code: 'MISSING_PARAMS' as const },
      )
    }

    return {
      mode: (q.mode as PrintPageQuery['mode']) || 'preview',
      source: q.source,
      templateId: q.templateId,
      data: q.data,
      jobId: q.jobId,
      autoPrint: q.autoPrint as 'true' | 'false' | undefined,
      ts: q.ts,
      token: q.token,
    }
  }

  return { parse }
}
