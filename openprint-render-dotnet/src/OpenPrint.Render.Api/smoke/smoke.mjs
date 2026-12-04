/**
 * 宿主烟测（仅测试用；运行期不含 Node）。
 * 覆盖：签名 /healthz、未签名 401、重放、过期、坏签名、/render PNG、
 * 缓存命中、If-None-Match 304、/preview、去抖取代（含缓存命中路径）、
 * 模板能力校验 422（控件类型 / rowSpan 跨段 / rowSpan 越界）、坏 JSON 400、
 * 多页 pageIndex、JPEG、并发、kill switch（SMOKE_DISABLED）、请求体上限（SMOKE_BODY_LIMIT）。
 *
 * 用法（先启动服务）：
 *   OPENPRINT_HMAC_SECRET=... node smoke/smoke.mjs
 */
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const base = (process.env.SMOKE_BASE ?? 'http://127.0.0.1:18501').replace(/\/$/, '')
const secret = process.env.OPENPRINT_HMAC_SECRET
const fixturePath =
  process.env.SMOKE_FIXTURE ?? path.resolve(here, '../../../poc/gate-f/cases/empty.json')
const outPng = process.env.SMOKE_OUT ?? path.join(os.tmpdir(), 'openprint-host-smoke.png')

if (!secret || secret.length < 32) {
  console.error('OPENPRINT_HMAC_SECRET（≥32 字符）必填')
  process.exit(2)
}

const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'))
const results = []

function sign(body) {
  const timestamp = String(Date.now())
  const nonce = randomBytes(12).toString('hex')
  return signAt(body, timestamp, nonce)
}

function signAt(body, timestamp, nonce) {
  const bodyHash = createHash('sha256').update(body).digest('hex')
  const signature = createHmac('sha256', secret)
    .update(`${timestamp}\n${nonce}\n${bodyHash}`)
    .digest('hex')
  return {
    'X-OpenPrint-Timestamp': timestamp,
    'X-OpenPrint-Nonce': nonce,
    'X-OpenPrint-Signature': signature,
  }
}

async function request(method, pathname, body = Buffer.alloc(0), headers = {}) {
  const response = await fetch(base + pathname, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: method === 'GET' ? undefined : body,
    signal: AbortSignal.timeout(30_000),
  })
  const bytes = Buffer.from(await response.arrayBuffer())
  const isJson = (response.headers.get('content-type') ?? '').includes('application/json')
  let json = null
  if (isJson && bytes.length) {
    try {
      json = JSON.parse(bytes.toString('utf8'))
    } catch {
      // 错误体保持 null，由断言暴露。
    }
  }
  return { response, bytes, json }
}

function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition ? '' : `  ${detail ?? ''}`}`)
}

function codeOf(result) {
  return result.json?.error?.code
}

function pngSize(bytes) {
  if (bytes.length < 24 || bytes.readUInt32BE(0) !== 0x89504e47) return null
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

function isJpeg(bytes) {
  return bytes.length > 2 && bytes[0] === 0xff && bytes[1] === 0xd8
}

const healthHeaders = sign(Buffer.alloc(0))
const health = await request('GET', '/healthz', undefined, healthHeaders)
check('signed /healthz 200', health.response.status === 200, `status=${health.response.status}`)
check('healthz ok=true', health.json?.ok === true, JSON.stringify(health.json))
check('healthz fonts=4', health.json?.fonts?.files?.length === 4, JSON.stringify(health.json?.fonts))
check(
  'healthz renderer/layout versions',
  health.json?.rendererVersion && health.json?.layoutSpecVersion === '1.1',
  JSON.stringify(health.json),
)

// 请求体上限：配合 OPENPRINT_MAX_BODY_BYTES=1024 的专用进程运行。
if (process.env.SMOKE_BODY_LIMIT === '1') {
  const oversized = Buffer.from(JSON.stringify({ template: 'x'.repeat(4096) }), 'utf8')
  const oversizedResult = await request('POST', '/render', oversized, sign(oversized))
  check(
    'oversized body 413 BODY_TOO_LARGE',
    oversizedResult.response.status === 413 && codeOf(oversizedResult) === 'BODY_TOO_LARGE',
    `${oversizedResult.response.status} ${codeOf(oversizedResult)}`,
  )
  const failedLimit = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failedLimit.length}/${results.length} passed`)
  process.exit(failedLimit.length === 0 ? 0 : 1)
}

const payload = {
  template: JSON.stringify(fixture.template),
  data: fixture.data ?? {},
  dpi: 96,
  format: 'png',
  quality: 0.92,
  pageIndex: 0,
  requestId: 'smoke-render-1',
}
const body = Buffer.from(JSON.stringify(payload), 'utf8')

// kill switch：OPENPRINT_RENDER_ENABLED=false 时 /render 与 /preview 一律 503 DISABLED。
if (process.env.SMOKE_DISABLED === '1') {
  check('healthz enabled=false', health.json?.enabled === false, JSON.stringify(health.json?.enabled))
  const disabledRender = await request('POST', '/render', body, sign(body))
  check(
    'disabled /render 503 DISABLED',
    disabledRender.response.status === 503 && codeOf(disabledRender) === 'DISABLED',
    `${disabledRender.response.status} ${codeOf(disabledRender)}`,
  )
  const disabledPreviewBody = Buffer.from(JSON.stringify({ ...payload, sessionId: 'smoke-disabled' }))
  const disabledPreview = await request('POST', '/preview', disabledPreviewBody, sign(disabledPreviewBody))
  check(
    'disabled /preview 503 DISABLED',
    disabledPreview.response.status === 503 && codeOf(disabledPreview) === 'DISABLED',
    `${disabledPreview.response.status} ${codeOf(disabledPreview)}`,
  )
  const failedDisabled = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failedDisabled.length}/${results.length} passed`)
  process.exit(failedDisabled.length === 0 ? 0 : 1)
}

const unsigned = await request('POST', '/render', body)
check(
  'unsigned /render 401 AUTH_REQUIRED',
  unsigned.response.status === 401 && codeOf(unsigned) === 'AUTH_REQUIRED',
  `${unsigned.response.status} ${codeOf(unsigned)}`,
)

const firstRender = await request('POST', '/render', body, sign(body))
const firstSize = pngSize(firstRender.bytes)
check('signed /render 200', firstRender.response.status === 200, `status=${firstRender.response.status}`)
check(
  'render content-type image/png',
  (firstRender.response.headers.get('content-type') ?? '').includes('image/png'),
  firstRender.response.headers.get('content-type'),
)
check('render bytes are PNG', firstSize !== null, `bytes=${firstRender.bytes.length}`)
check(
  'render page headers',
  Number(firstRender.response.headers.get('x-page-count')) >= 1 &&
    firstRender.response.headers.get('x-page-index') === '0',
  JSON.stringify(Object.fromEntries(firstRender.response.headers)),
)
check(
  'render versions/channel',
  firstRender.response.headers.get('x-renderer-version') !== null &&
    firstRender.response.headers.get('x-layout-spec-version') === '1.1' &&
    firstRender.response.headers.get('x-render-channel') === 'print',
  JSON.stringify(Object.fromEntries(firstRender.response.headers)),
)
check(
  'render cache header',
  ['hit', 'miss'].includes(firstRender.response.headers.get('x-render-cache')),
  firstRender.response.headers.get('x-render-cache'),
)
const etag = firstRender.response.headers.get('etag')
check('render ETag present', Boolean(etag), String(etag))
if (firstSize) {
  writeFileSync(outPng, firstRender.bytes)
  console.log(`      PNG ${firstSize.width}x${firstSize.height}, ${firstRender.bytes.length} bytes -> ${outPng}`)
}

const replay = await request('POST', '/render', body, sign(body))
check('second signed /render 200', replay.response.status === 200, `status=${replay.response.status}`)
check(
  'second /render cache hit',
  replay.response.headers.get('x-render-cache') === 'hit',
  replay.response.headers.get('x-render-cache'),
)
check(
  'same ETag',
  replay.response.headers.get('etag') === etag,
  `${replay.response.headers.get('etag')} vs ${etag}`,
)

const notModified = await request(
  'POST',
  '/render',
  body,
  { ...sign(body), 'If-None-Match': etag ?? '' },
)
check('If-None-Match -> 304', notModified.response.status === 304, `status=${notModified.response.status}`)
check(
  '304 cache hit header',
  notModified.response.headers.get('x-render-cache') === 'hit',
  notModified.response.headers.get('x-render-cache'),
)

const previewBody = Buffer.from(JSON.stringify({ ...payload, sessionId: 'smoke-session', requestId: 'smoke-preview-1' }))
const preview = await request('POST', '/preview', previewBody, sign(previewBody))
check('signed /preview 200', preview.response.status === 200, `status=${preview.response.status}`)
check(
  'preview cache header',
  ['hit', 'miss'].includes(preview.response.headers.get('x-preview-cache')),
  preview.response.headers.get('x-preview-cache'),
)
check('preview bytes are PNG', pngSize(preview.bytes) !== null, `bytes=${preview.bytes.length}`)

// ---- 会话取代：同一 sessionId 的旧请求必须 409 SUPERSEDED ----
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const supersedeBase = {
  ...payload,
  dpi: 384,
  sessionId: 'smoke-supersede',
  requestId: 'smoke-supersede-1',
}
const slowBody = Buffer.from(JSON.stringify(supersedeBase), 'utf8')
const slowPromise = request('POST', '/preview', slowBody, sign(slowBody))

let observedRunning = false
for (let i = 0; i < 100; i++) {
  const probe = await request('GET', '/healthz', undefined, sign(Buffer.alloc(0)))
  if ((probe.json?.preview?.running ?? 0) > 0) {
    observedRunning = true
    break
  }
  await sleep(10)
}
check('preview observed running', observedRunning, '健康检查未观察到 preview.running > 0')

const newBody = Buffer.from(
  JSON.stringify({
    ...supersedeBase,
    data: { ...(fixture.data ?? {}), __smoke: 'supersede-2' },
    requestId: 'smoke-supersede-2',
  }),
  'utf8',
)
const newPreview = await request('POST', '/preview', newBody, sign(newBody))
const superseded = await slowPromise
check(
  'old preview 409 SUPERSEDED',
  superseded.response.status === 409 && codeOf(superseded) === 'SUPERSEDED',
  `${superseded.response.status} ${codeOf(superseded)}`,
)
check('new preview 200', newPreview.response.status === 200, `status=${newPreview.response.status}`)

// ---- 缓存命中路径也必须先取代同会话旧请求（preview-service.ts 的 enqueue 顺序）----
const cacheSupersedeBase = {
  ...payload,
  dpi: 384,
  sessionId: 'smoke-cache-supersede',
  requestId: 'smoke-cache-supersede-1',
}
const cacheSlowBody = Buffer.from(JSON.stringify(cacheSupersedeBase), 'utf8')
const cacheSlowPromise = request('POST', '/preview', cacheSlowBody, sign(cacheSlowBody))

let cacheObservedRunning = false
for (let i = 0; i < 100; i++) {
  const probe = await request('GET', '/healthz', undefined, sign(Buffer.alloc(0)))
  if ((probe.json?.preview?.running ?? 0) > 0) {
    cacheObservedRunning = true
    break
  }
  await sleep(10)
}
check('cache-supersede 旧请求已开始执行', cacheObservedRunning, '健康检查未观察到 preview.running > 0')

// 与最初那次 /preview 完全相同的渲染参数（sessionId/requestId 不进 ETag）→ 命中预览缓存
const cacheHitBody = Buffer.from(
  JSON.stringify({ ...payload, sessionId: 'smoke-cache-supersede', requestId: 'smoke-cache-supersede-2' }),
  'utf8',
)
const cacheHitPreview = await request('POST', '/preview', cacheHitBody, sign(cacheHitBody))
const cacheSlowResult = await cacheSlowPromise
check(
  '缓存命中仍取代旧请求（旧 409 SUPERSEDED）',
  cacheSlowResult.response.status === 409 && codeOf(cacheSlowResult) === 'SUPERSEDED',
  `${cacheSlowResult.response.status} ${codeOf(cacheSlowResult)}`,
)
check(
  '缓存命中新请求 200 且 X-Preview-Cache=hit',
  cacheHitPreview.response.status === 200 &&
    cacheHitPreview.response.headers.get('x-preview-cache') === 'hit',
  `${cacheHitPreview.response.status} ${cacheHitPreview.response.headers.get('x-preview-cache')}`,
)

const previewNoSession = Buffer.from(JSON.stringify(payload))
const noSession = await request('POST', '/preview', previewNoSession, sign(previewNoSession))
check(
  'preview without sessionId 400',
  noSession.response.status === 400 && codeOf(noSession) === 'BAD_REQUEST',
  `${noSession.response.status} ${codeOf(noSession)}`,
)

const badJson = Buffer.from('{', 'utf8')
const badJsonResult = await request('POST', '/render', badJson, sign(badJson))
check(
  'bad JSON 400 BAD_REQUEST',
  badJsonResult.response.status === 400 && codeOf(badJsonResult) === 'BAD_REQUEST',
  `${badJsonResult.response.status} ${codeOf(badJsonResult)}`,
)

const unsupportedTemplate = {
  version: '1.0',
  document: {
    type: 'report',
    page: { width: 210, height: 297, unit: 'mm' },
    sections: [
      {
        type: 'body',
        components: [
          { id: 'bad-1', type: 'richtext', left: 0, top: 0, width: 20, height: 10 },
        ],
      },
    ],
  },
}
const unsupportedBody = Buffer.from(
  JSON.stringify({ ...payload, template: unsupportedTemplate, requestId: 'smoke-unsupported' }),
)
const unsupported = await request('POST', '/render', unsupportedBody, sign(unsupportedBody))
check(
  'unsupported control 422',
  unsupported.response.status === 422 && codeOf(unsupported) === 'TEMPLATE_UNSUPPORTED',
  `${unsupported.response.status} ${codeOf(unsupported)}`,
)

// ---- rowSpan 能力校验（对齐 native-renderer validate.ts）----
function templateWithTable(table) {
  return {
    version: '1.0',
    document: {
      type: 'report',
      page: { width: 210, height: 297, unit: 'mm' },
      sections: [
        {
          type: 'body',
          components: [
            { id: 't1', type: 'table', left: 0, top: 0, width: 120, height: 40, ...table },
          ],
        },
      ],
    },
  }
}

async function renderTemplate(template, data, requestId) {
  const renderBody = Buffer.from(
    JSON.stringify({ ...payload, template, data: data ?? {}, requestId }),
  )
  return request('POST', '/render', renderBody, sign(renderBody))
}

// 表头行 rowSpan=2 跨到数据行 → 跨段拒绝
const crossSegment = await renderTemplate(
  templateWithTable({
    dataSource: 'Items',
    columns: [
      { field: 'a', title: 'A' },
      { field: 'b', title: 'B' },
    ],
    cells: [
      [{ text: '合并表头', rowSpan: 2 }, { text: 'B' }],
      [{ field: 'a' }, { field: 'b' }],
    ],
  }),
  { Items: [{ a: 'x', b: 'y' }] },
  'smoke-rowspan-cross',
)
check(
  'rowSpan 跨段 422 TEMPLATE_UNSUPPORTED',
  crossSegment.response.status === 422 && codeOf(crossSegment) === 'TEMPLATE_UNSUPPORTED',
  `${crossSegment.response.status} ${codeOf(crossSegment)} ${crossSegment.json?.error?.message ?? ''}`,
)

// rowSpan 超出网格 → 拒绝（布局网格 1 行，rowSpan=3）
const overGrid = await renderTemplate(
  templateWithTable({
    columns: [{ field: 'a' }],
    designRows: 1,
    cells: [[{ text: 'X', rowSpan: 3 }]],
  }),
  {},
  'smoke-rowspan-over',
)
check(
  'rowSpan 超出网格 422 TEMPLATE_UNSUPPORTED',
  overGrid.response.status === 422 && codeOf(overGrid) === 'TEMPLATE_UNSUPPORTED',
  `${overGrid.response.status} ${codeOf(overGrid)} ${overGrid.json?.error?.message ?? ''}`,
)

// 数据模板行的 rowSpan 引擎降为 1：不拒绝，正常出图
const dataRowSpan = await renderTemplate(
  templateWithTable({
    columns: [
      { field: 'a', title: 'A' },
      { field: 'b', title: 'B' },
    ],
    cells: [
      [{ text: 'A' }, { text: 'B' }],
      [{ field: 'a', rowSpan: 2 }, { field: 'b' }],
    ],
    data: [{ a: 'x', b: 'y' }],
  }),
  {},
  'smoke-rowspan-data',
)
check(
  '数据行 rowSpan 不拒绝且出图 200',
  dataRowSpan.response.status === 200 && pngSize(dataRowSpan.bytes) !== null,
  `${dataRowSpan.response.status} ${codeOf(dataRowSpan)} ${dataRowSpan.json?.error?.message ?? ''}`,
)

// ---- 多页 pageIndex / JPEG ----
const rowsFixture = JSON.parse(
  readFileSync(path.resolve(here, '../../../poc/gate-f/cases/rows-120-a4.json'), 'utf8'),
)
const rowsPayload = {
  template: JSON.stringify(rowsFixture.template),
  data: rowsFixture.data ?? {},
  dpi: 96,
  format: 'png',
  quality: 0.92,
  pageIndex: 0,
  requestId: 'smoke-rows-page-0',
}
const rowsBody = Buffer.from(JSON.stringify(rowsPayload), 'utf8')
const rowsPage0 = await request('POST', '/render', rowsBody, sign(rowsBody))
const rowsPageCount = Number(rowsPage0.response.headers.get('x-page-count'))
check(
  '120-row render 200',
  rowsPage0.response.status === 200 && pngSize(rowsPage0.bytes) !== null,
  `status=${rowsPage0.response.status}`,
)
check('120-row pageCount > 1', rowsPageCount > 1, `pageCount=${rowsPageCount}`)

const page1Body = Buffer.from(
  JSON.stringify({ ...rowsPayload, pageIndex: 1, requestId: 'smoke-rows-page-1' }),
)
const rowsPage1 = await request('POST', '/render', page1Body, sign(page1Body))
check(
  'pageIndex=1 200 且缩放正确',
  rowsPage1.response.status === 200 &&
    rowsPage1.response.headers.get('x-page-index') === '1' &&
    rowsPage1.response.headers.get('x-page-no') === '2' &&
    pngSize(rowsPage1.bytes) !== null,
  `${rowsPage1.response.status} index=${rowsPage1.response.headers.get('x-page-index')} no=${rowsPage1.response.headers.get('x-page-no')}`,
)

const jpegBody = Buffer.from(
  JSON.stringify({ ...rowsPayload, format: 'jpeg', quality: 0.8, requestId: 'smoke-rows-jpeg' }),
)
const rowsJpeg = await request('POST', '/render', jpegBody, sign(jpegBody))
check(
  'jpeg render 200 + image/jpeg',
  rowsJpeg.response.status === 200 &&
    (rowsJpeg.response.headers.get('content-type') ?? '').includes('image/jpeg') &&
    isJpeg(rowsJpeg.bytes) &&
    pngSize(rowsJpeg.bytes) === null,
  `${rowsJpeg.response.status} ${rowsJpeg.response.headers.get('content-type')} bytes=${rowsJpeg.bytes.length}`,
)

const outOfRangeBody = Buffer.from(
  JSON.stringify({ ...rowsPayload, pageIndex: rowsPageCount + 5, requestId: 'smoke-out-of-range' }),
)
const outOfRange = await request('POST', '/render', outOfRangeBody, sign(outOfRangeBody))
check(
  'pageIndex 越界 500 RENDER_FAILED',
  outOfRange.response.status === 500 && codeOf(outOfRange) === 'RENDER_FAILED',
  `${outOfRange.response.status} ${codeOf(outOfRange)}`,
)

// ---- /render 并发（2 worker）不应互相取代 ----
const concurrentStarted = Date.now()
const concurrent = await Promise.all(
  Array.from({ length: 5 }, (_, i) => {
    const concurrencyBody = Buffer.from(
      JSON.stringify({
        ...payload,
        dpi: 192,
        data: { ...(fixture.data ?? {}), __smokeConcurrent: i },
        requestId: `smoke-concurrent-${i}`,
      }),
    )
    return request('POST', '/render', concurrencyBody, sign(concurrencyBody))
  }),
)
const concurrentElapsed = Date.now() - concurrentStarted
check(
  '5 并发 /render 全部 200',
  concurrent.every((r) => r.response.status === 200 && pngSize(r.bytes) !== null),
  concurrent.map((r) => r.response.status).join(','),
)
check(
  '并发响应 ETag 唯一',
  new Set(concurrent.map((r) => r.response.headers.get('etag'))).size === concurrent.length,
  concurrent.map((r) => r.response.headers.get('etag')).join(','),
)
console.log(
  `      并发 5 请求耗时 ${concurrentElapsed}ms，各请求 X-Render-Ms=[` +
    concurrent.map((r) => r.response.headers.get('x-render-ms')).join(', ') +
    ']',
)

const expiredHeaders = signAt(body, String(Date.now() - 6 * 60 * 1000), randomBytes(12).toString('hex'))
const expired = await request('POST', '/render', body, expiredHeaders)
check(
  'expired timestamp 401 AUTH_EXPIRED',
  expired.response.status === 401 && codeOf(expired) === 'AUTH_EXPIRED',
  `${expired.response.status} ${codeOf(expired)}`,
)

const badSigHeaders = sign(body)
badSigHeaders['X-OpenPrint-Signature'] = '0'.repeat(64)
const badSig = await request('POST', '/render', body, badSigHeaders)
check(
  'bad signature 401 AUTH_INVALID',
  badSig.response.status === 401 && codeOf(badSig) === 'AUTH_INVALID',
  `${badSig.response.status} ${codeOf(badSig)}`,
)

const replayHeaders = sign(body)
const replay1 = await request('POST', '/render', body, replayHeaders)
const replay2 = await request('POST', '/render', body, replayHeaders)
check('replay first request 200', replay1.response.status === 200, `status=${replay1.response.status}`)
check(
  'replay second request 401 AUTH_REPLAY',
  replay2.response.status === 401 && codeOf(replay2) === 'AUTH_REPLAY',
  `${replay2.response.status} ${codeOf(replay2)}`,
)

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length === 0 ? 0 : 1)
