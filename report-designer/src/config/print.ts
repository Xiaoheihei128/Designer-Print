/**
 * 打印路由的运行时配置
 *
 * SHARED_SECRET: 与 MES 共享的 HMAC 密钥。
 *
 * ⚠️ 安全提示:
 *   - 生产环境强烈建议放到 .env(前端通过 import.meta.env 读取)
 *   - 更高安全等级:MES 后端签 token,设计器后端验签,密钥不落前端
 *   - 当前默认占位仅供本地开发,部署前必须替换
 */

/** 共享密钥(从环境变量读取,部署前必须替换) */
export const SHARED_SECRET: string =
  (import.meta.env.VITE_PRINT_SHARED_SECRET as string | undefined) ?? 'mes-print-dev-secret-do-not-use-in-prod'

/** 链接过期时间(秒) */
export const LINK_TTL_SECONDS = 300

/** 与 MES 默认的允许 origin(打印完成回传消息时校验) */
export const ALLOWED_OPENER_ORIGINS: ReadonlyArray<string> = [
  // 生产:MES 域名
  // (import.meta.env.VITE_MES_ORIGIN as string | undefined) ?? 'https://mes.example.com',
]

/**
 * MES 后端基础地址(用于 jobId 模式下 fetch 业务数据)
 *
 * 默认 '/':走 vite proxy → http://localhost:5000(report-designer-service)
 *
 * 生产部署时通过环境变量指定:
 *   VITE_MES_API_BASE=https://mes-api.example.com
 *
 * 注意: 此地址必须和 MES 后端 cookie 的 domain 一致,
 * 否则浏览器不会携带 cookie 到此 origin 的请求
 */
export const MES_API_BASE: string =
  (import.meta.env.VITE_MES_API_BASE as string | undefined) ?? '/'

/**
 * jobId 模式下,设计器拉数据的 URL 模板
 *
 * {jobId} 会被实际 jobId 替换,例如:
 *   /api/mes/print/job/job_abc123
 *
 * 默认走同源 MES 后端(由 nginx 反代或 vite proxy 转发)
 */
export const JOB_FETCH_URL_TEMPLATE: string =
  (import.meta.env.VITE_MES_JOB_FETCH_URL as string | undefined)
  ?? `${MES_API_BASE}/api/mes/print/job/{jobId}`
