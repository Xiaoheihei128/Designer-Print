/**
 * 宿主 HTTP 压测（仅测试用；有界 soak，不是无限压测）。
 * 每个请求使用不同的 data 键强制真实出图（避开缓存），统计客户端与服务端耗时分位。
 *
 * 用法（先启动服务）：
 *   OPENPRINT_HMAC_SECRET=... node smoke/soak.mjs
 * 环境变量：
 *   SOAK_BASE=http://127.0.0.1:18502  SOAK_SECONDS=60  SOAK_CONCURRENCY=4
 *   SOAK_DPI=192  SOAK_FIXTURE=<template json>
 */
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const base = (process.env.SOAK_BASE ?? 'http://127.0.0.1:18502').replace(/\/$/, '')
const secret = process.env.OPENPRINT_HMAC_SECRET
const seconds = Number(process.env.SOAK_SECONDS ?? 60)
const concurrency = Number(process.env.SOAK_CONCURRENCY ?? 4)
const dpi = Number(process.env.SOAK_DPI ?? 192)
const fixturePath =
  process.env.SOAK_FIXTURE ?? path.resolve(here, '../../../poc/gate-f/cases/empty.json')

if (!secret || secret.length < 32) {
  console.error('OPENPRINT_HMAC_SECRET（≥32 字符）必填')
  process.exit(2)
}
if (!Number.isFinite(seconds) || seconds <= 0 || !Number.isFinite(concurrency) || concurrency < 1) {
  console.error('SOAK_SECONDS / SOAK_CONCURRENCY 必须是正数')
  process.exit(2)
}

const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'))
const basePayload = {
  template: JSON.stringify(fixture.template),
  data: fixture.data ?? {},
  dpi,
  format: 'png',
  quality: 0.92,
  pageIndex: 0,
}

function sign(body) {
  const timestamp = String(Date.now())
  const nonce = randomBytes(12).toString('hex')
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

async function oneRequest(index) {
  const body = Buffer.from(
    JSON.stringify({
      ...basePayload,
      data: { ...basePayload.data, __soak: index },
      requestId: `soak-${index}`,
    }),
    'utf8',
  )
  const started = performance.now()
  const response = await fetch(base + '/render', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...sign(body) },
    body,
    signal: AbortSignal.timeout(60_000),
  })
  await response.arrayBuffer()
  const clientMs = performance.now() - started
  const serverMs = Number(response.headers.get('x-render-ms'))
  return {
    status: response.status,
    bytes: Number(response.headers.get('content-length') ?? 0),
    clientMs,
    serverMs: Number.isFinite(serverMs) ? serverMs : null,
    cache: response.headers.get('x-render-cache'),
    error: response.ok ? null : response.headers.get('content-type'),
  }
}

const samples = []
const failures = []
let issued = 0
const deadline = Date.now() + seconds * 1000

async function worker(slot) {
  while (Date.now() < deadline) {
    const index = issued++
    try {
      const result = await oneRequest(index)
      result.slot = slot
      samples.push(result)
      if (result.status !== 200) failures.push({ index, ...result })
    } catch (error) {
      failures.push({ index, status: 0, error: String(error) })
    }
  }
}

console.log(
  `soak ${seconds}s × ${concurrency} 并发 → ${base}（dpi=${dpi}，每请求独立数据强制出图）`,
)
const startedAt = Date.now()
const timer = setInterval(() => {
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(0)
  const done = samples.length
  console.log(`  ${elapsed}s  done=${done}  failures=${failures.length}`)
}, 10_000)

await Promise.all(Array.from({ length: concurrency }, (_, slot) => worker(slot)))
clearInterval(timer)

function percentile(values, p) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const rank = Math.ceil((p / 100) * sorted.length) - 1
  return sorted[Math.max(0, rank)]
}

const ok = samples.filter((s) => s.status === 200)
const client = ok.map((s) => s.clientMs)
const server = ok.map((s) => s.serverMs).filter((v) => v !== null)
const totalBytes = ok.reduce((sum, s) => sum + s.bytes, 0)
const summary = {
  seconds,
  concurrency,
  dpi,
  issued,
  completed: samples.length,
  ok: ok.length,
  failures: failures.length,
  clientMs: {
    p50: percentile(client, 50),
    p95: percentile(client, 95),
    p99: percentile(client, 99),
    max: client.length ? Math.max(...client) : null,
  },
  serverMs: {
    p50: percentile(server, 50),
    p95: percentile(server, 95),
    p99: percentile(server, 99),
    max: server.length ? Math.max(...server) : null,
  },
  throughputPerSec: samples.length / ((Date.now() - startedAt) / 1000),
  avgBytes: ok.length ? totalBytes / ok.length : 0,
  cacheHeaders: ok.reduce((acc, s) => {
    const key = s.cache ?? 'none'
    acc[key] = (acc[key] ?? 0) + 1
    return acc
  }, {}),
}
console.log(JSON.stringify(summary, null, 2))
if (failures.length) {
  console.log('failures:', JSON.stringify(failures.slice(0, 10), null, 2))
  process.exit(1)
}
