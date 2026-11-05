/**
 * /print 路由的局部类型定义
 * MES 嵌入场景的 URL 参数契约、状态机、错误码
 */

/** URL query 解析后的结构化参数 */
export interface PrintPageQuery {
  mode: 'preview'
  source?: string
  /** 模板 ID,'auto' 表示自动匹配 */
  templateId?: string
  /**
   * 方案 1(小数据 < 20KB): URL 直传
   * 编码后的业务数据(base64 + encodeURIComponent)
   */
  data?: string
  /**
   * 方案 2(大数据 20~100KB+): cookie + jobId 中转
   * 设计器读 cookie 拿到 jobId,再 fetch 后端 /api/mes/print/job/{jobId}
   * URL 上冗余带 jobId,跨域时仍可作为凭据
   */
  jobId?: string
  /** 是否渲染完成后自动触发浏览器打印 */
  autoPrint?: 'true' | 'false'
  /** 时间戳(秒),用于过期校验 */
  ts: string
  /** HMAC-SHA256 签名 */
  token: string
}

/** 状态机:从 URL 解析到打印完成的全流程 */
export type PrintState =
  | 'idle'
  | 'parsing'              // 解析 URL
  | 'verifying'             // 校验 token
  | 'loading-templates'     // 拉模板列表
  | 'matching'              // 匹配模板
  | 'loading-template'      // 拉模板详情
  | 'rendering'             // 渲染 HTML
  | 'ready'                 // 预览就绪
  | 'fallback'              // 使用兜底模板
  | 'printing'              // 正在打印
  | 'done'                  // 打印完成
  | 'error'                 // 错误

/** 错误码(给 MES 后端 / 日志用) */
export type PrintErrorCode =
  | 'MISSING_PARAMS'
  | 'INVALID_TOKEN'
  | 'TOKEN_EXPIRED'
  | 'INVALID_JSON'
  | 'DATA_LOAD_FAILED'      // jobId 模式加载数据失败(cookie 丢失 / 后端 404)
  | 'TEMPLATE_NOT_FOUND'
  | 'NO_MATCH'
  | 'RENDER_FAILED'
  | 'PRINT_FAILED'

export interface PrintError {
  code: PrintErrorCode
  message: string
  detail?: string
}

/** 渲染结果 */
export interface RenderResult {
  html: string
  pages: number
  templateId: string | number
  templateName: string
  isFallback: boolean
  warnings: string[]
}
