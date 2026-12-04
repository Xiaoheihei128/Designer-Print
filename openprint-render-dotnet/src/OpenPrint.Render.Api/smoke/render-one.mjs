/**
 * 单模板手动测试（仅测试用）：把一个模板 fixture 发到宿主，保存图片并打印响应头。
 *
 * fixture 支持两种形态：
 *   { "template": {...}, "data": {...} }   —— 与 poc/gate-f/cases/*.json 一致
 *   { "document": {...}, ... }             —— 直接是模板，data 用 {}
 *
 * 用法：
 *   OPENPRINT_HMAC_SECRET=... node smoke/render-one.mjs <fixture.json> [out.png]
 *     可选：--base http://127.0.0.1:18502  --dpi 192  --page 0
 *           --format png|jpeg  --quality 0.92  --preview  --session manual-1
 */
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const secret = process.env.OPENPRINT_HMAC_SECRET
if (!secret || secret.length < 32) {
  console.error('OPENPRINT_HMAC_SECRET（≥32 字符）必填')
  process.exit(2)
}

const args = process.argv.slice(2)
const positional = []
const options = { base: 'http://127.0.0.1:18501', dpi: 192, page: 0, format: 'png', quality: 0.92, preview: false, session: null }
for (let i = 0; i < args.length; i++) {
  const arg = args[i]
  switch (arg) {
    case '--base': options.base = args[++i]; break
    case '--dpi': options.dpi = Number(args[++i]); break
    case '--page': options.page = Number(args[++i]); break
    case '--format': options.format = args[++i]; break
    case '--quality': options.quality = Number(args[++i]); break
    case '--preview': options.preview = true; break
    case '--session': options.session = args[++i]; break
    default:
      if (arg.startsWith('--')) {
        console.error(`未知参数: ${arg}`)
        process.exit(2)
      }
      positional.push(arg)
  }
}

const fixturePath = positional[0]
if (!fixturePath) {
  console.error('用法: node smoke/render-one.mjs <fixture.json> [out.png] [--base URL] [--dpi 192] [--page 0] [--format png|jpeg] [--preview]')
  process.exit(2)
}

let parsed
try {
  parsed = JSON.parse(readFileSync(fixturePath, 'utf8'))
} catch (error) {
  console.error(`读取 fixture 失败: ${error}`)
  process.exit(2)
}
const template = parsed?.document ? parsed : parsed?.template
if (!template || typeof template !== 'object') {
  console.error('fixture 里没有 template（也没有 document）')
  process.exit(2)
}
const data = parsed?.document ? {} : (parsed.data ?? {})

const outPath = positional[1] ?? path.join(
  process.cwd(),
  `render-${path.basename(fixturePath, path.extname(fixturePath))}-p${options.page}.${options.format === 'jpeg' ? 'jpg' : 'png'}`,
)
const base = options.base.replace(/\/$/, '')
const endpoint = options.preview ? '/preview' : '/render'
const sessionId = options.preview ? (options.session ?? `manual-${randomBytes(4).toString('hex')}`) : null

const payload = {
  template: JSON.stringify(template),
  data,
  dpi: options.dpi,
  format: options.format,
  quality: options.quality,
  pageIndex: options.page,
  requestId: `manual-${randomBytes(6).toString('hex')}`,
  ...(sessionId ? { sessionId } : {}),
}
const body = Buffer.from(JSON.stringify(payload), 'utf8')

const timestamp = String(Date.now())
const nonce = randomBytes(12).toString('hex')
const bodyHash = createHash('sha256').update(body).digest('hex')
const signature = createHmac('sha256', secret)
  .update(`${timestamp}\n${nonce}\n${bodyHash}`)
  .digest('hex')

const response = await fetch(base + endpoint, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-OpenPrint-Timestamp': timestamp,
    'X-OpenPrint-Nonce': nonce,
    'X-OpenPrint-Signature': signature,
  },
  body,
  signal: AbortSignal.timeout(60_000),
})
const bytes = Buffer.from(await response.arrayBuffer())
const contentType = response.headers.get('content-type') ?? ''

const headerNames = [
  'x-page-index', 'x-page-no', 'x-page-count', 'x-render-ms',
  'x-renderer-version', 'x-layout-spec-version', 'x-render-cache', 'x-preview-cache',
  'x-render-channel', 'x-request-id', 'etag',
]
const headers = Object.fromEntries(
  headerNames.map((name) => [name, response.headers.get(name)]).filter(([, value]) => value !== null),
)

if (response.ok && contentType.startsWith('image/')) {
  writeFileSync(outPath, bytes)
  console.log(JSON.stringify({ ok: true, status: response.status, endpoint, bytes: bytes.length, out: outPath, headers }, null, 2))
  process.exit(0)
}

let error = null
try {
  error = JSON.parse(bytes.toString('utf8'))
} catch {
  error = bytes.toString('utf8').slice(0, 500)
}
console.log(JSON.stringify({ ok: false, status: response.status, endpoint, contentType, headers, error }, null, 2))
process.exit(1)
