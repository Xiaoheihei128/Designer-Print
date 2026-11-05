/**
 * useJobDataLoader —— 大数据方案:通过 cookie + jobId 从 MES 后端拉 JSON
 *
 * 设计前提:
 *   - MES 后端在调 /prepare 时已种 cookie: mes_print_job=<jobId>
 *   - 设计器和 MES 后端 同源(或 MES 后端允许设计器跨域拉数据)
 *   - URL 上冗余带 jobId,作为 cookie 失效时的备份凭据
 *
 * 错误码:
 *   - 401: cookie 丢失 / jobId 不匹配 → COOKIE_MISSING / JOB_MISMATCH
 *   - 404: 任务已过期或已消费 → JOB_NOT_FOUND
 *   - 其他: 网络错误
 */
export interface UseJobDataLoaderOptions {
  /** 后端拉数据 URL 模板,如 '/api/mes/print/job/{jobId}' */
  jobFetchUrl?: string
}

export function useJobDataLoader(options: UseJobDataLoaderOptions = {}) {
  const fetchUrlTemplate =
    options.jobFetchUrl || '/api/mes/print/job/{jobId}'

  /**
   * 浏览器侧读 cookie(只读 HttpOnly=false 的 cookie)
   * 如果 MES 后端把 mes_print_job 设成 HttpOnly, 这里读不到,
   * 必须依赖 URL 上的 jobId 参数 + 后端 cookie 校验
   */
  function readCookie(name: string): string | null {
    if (typeof document === 'undefined') return null
    const all = document.cookie.split(';')
    for (const c of all) {
      const [k, v] = c.trim().split('=')
      if (k === name) return decodeURIComponent(v || '')
    }
    return null
  }

  /**
   * 取 cookie 中的 jobId(只在 HttpOnly=false 时能读到)
   */
  function readJobIdFromCookie(): string | null {
    return readCookie('mes_print_job')
  }

  /**
   * 凭 jobId 拉 JSON
   */
  async function load(jobId?: string): Promise<Record<string, unknown>> {
    // 优先级: 参数 jobId > cookie
    const id = jobId || readJobIdFromCookie()
    if (!id) {
      throw new Error('未找到 jobId:URL 和 cookie 都没有 mes_print_job')
    }

    const url = fetchUrlTemplate.replace('{jobId}', encodeURIComponent(id))
    const res = await fetch(url, {
      credentials: 'include',  // ★ 必须带 cookie(MES 后端会校验 cookie jobId)
    })

    if (res.status === 401) {
      const body = await res.json().catch(() => ({}))
      throw new Error(`cookie 校验失败:${body.message || res.statusText}`)
    }
    if (res.status === 404) {
      const body = await res.json().catch(() => ({}))
      throw new Error(`任务已过期:${body.message || res.statusText}`)
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}:${res.statusText}`)
    }

    const body = await res.json()
    if (typeof body.data !== 'string') {
      throw new Error('返回数据格式错误:缺少 data 字段')
    }

    // body.data 是 JSON 字符串
    return JSON.parse(body.data)
  }

  return { load, readJobIdFromCookie }
}
