/**
 * 原生渲染服务入口：
 *
 *   PREVIEW_HMAC_SECRET      必填（≥32 字符，BFF 与本服务共享）
 *   PREVIEW_HOST             默认 127.0.0.1（不直接对外）
 *   PREVIEW_PORT             默认 18500
 *   NATIVE_RENDERER_ENABLED  默认 true；false → /preview 与 /render 503（kill switch）
 *   PREVIEW_DEBOUNCE_MS      默认 350（建议 300–500）
 *   PREVIEW_TIMEOUT_MS       默认 5000（含排队）
 *   PREVIEW_MAX_CONCURRENCY  默认 1
 *   PREVIEW_MAX_QUEUE        默认 64
 *   PREVIEW_CACHE_TTL_MS     默认 60000
 *   PREVIEW_CACHE_MAX        默认 64
 *   RENDER_TIMEOUT_MS        默认 15000（/render 打印通道，含排队）
 *   RENDER_MAX_CONCURRENCY   默认 2
 *   RENDER_MAX_QUEUE         默认 64
 *   RENDER_CACHE_TTL_MS      默认 300000
 *   RENDER_CACHE_MAX         默认 128
 *   PREVIEW_MAX_BODY_BYTES   默认 8388608（两条通道共用）
 *   PREVIEW_REQUIRE_FONTS    默认 true
 *
 * 无浏览器：只走 layout() + node-canvas。启动时校验必需字体（除非已 kill）。
 */
import process from 'node:process'
import { assertFontsAvailable } from '../fonts'
import { createPreviewServer } from './http'

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n)) {
    console.error(`[native-render] 环境变量 ${name} 不是数字: ${raw}`)
    process.exit(1)
  }
  return n
}

function envBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  return !['false', '0', 'off', 'no'].includes(raw.trim().toLowerCase())
}

const secret = process.env.PREVIEW_HMAC_SECRET
if (!secret) {
  console.error(
    '[native-render] 拒绝启动：缺少 PREVIEW_HMAC_SECRET。本服务不允许匿名端点，必须由 BFF 用共享密钥签名。',
  )
  process.exit(1)
}

const enabled = envBool('NATIVE_RENDERER_ENABLED', true)
const host = process.env.PREVIEW_HOST?.trim() || '127.0.0.1'
const port = envNumber('PREVIEW_PORT', 18_500)
const requireFonts = envBool('PREVIEW_REQUIRE_FONTS', true)

if (enabled && requireFonts) assertFontsAvailable()

const server = createPreviewServer({
  secret,
  enabled,
  requireFonts,
  debounceMs: envNumber('PREVIEW_DEBOUNCE_MS', 350),
  timeoutMs: envNumber('PREVIEW_TIMEOUT_MS', 5_000),
  maxConcurrency: envNumber('PREVIEW_MAX_CONCURRENCY', 1),
  maxQueue: envNumber('PREVIEW_MAX_QUEUE', 64),
  cacheTtlMs: envNumber('PREVIEW_CACHE_TTL_MS', 60_000),
  cacheMaxEntries: envNumber('PREVIEW_CACHE_MAX', 64),
  maxBodyBytes: envNumber('PREVIEW_MAX_BODY_BYTES', 8 * 1024 * 1024),
  renderChannel: {
    timeoutMs: envNumber('RENDER_TIMEOUT_MS', 15_000),
    maxConcurrency: envNumber('RENDER_MAX_CONCURRENCY', 2),
    maxQueue: envNumber('RENDER_MAX_QUEUE', 64),
    cacheTtlMs: envNumber('RENDER_CACHE_TTL_MS', 300_000),
    cacheMaxEntries: envNumber('RENDER_CACHE_MAX', 128),
  },
  log: (level, message) => {
    console.error(`[native-render] ${level.toUpperCase()} ${message}`)
  },
})

const bound = await server.listen(port, host)
console.error(
  `[native-render] listening on http://${bound.host}:${bound.port} (enabled=${enabled}, fonts=${requireFonts ? 'required' : 'unchecked'}, channels=preview,render)`,
)

let shuttingDown = false
const shutdown = (signal: string): void => {
  if (shuttingDown) return
  shuttingDown = true
  console.error(`[native-render] ${signal} received, shutting down`)
  void server.close().then(() => process.exit(0))
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
