/**
 * 预览服务的请求鉴权 —— BFF + HMAC（用户选定的方案）。
 *
 * 原生服务**不暴露任何匿名端点**：所有请求（含 /healthz）都必须携带 BFF 签名。
 * 设计器会话鉴权在 BFF（C# ReportDesigner.Api）完成，BFF 用共享密钥签发给本服务；
 * 本服务只认签名，不存用户态。
 *
 *   X-OpenPrint-Timestamp: <epoch ms>
 *   X-OpenPrint-Nonce:     <16+ 字符随机串，重放拒绝>
 *   X-OpenPrint-Signature: hex(HMAC-SHA256(secret, `${timestamp}\n${nonce}\n${sha256(body)}`))
 *
 * 时间窗默认 ±5 分钟；nonce 在时间窗内一次性。
 */
import crypto from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'

export const AUTH_HEADER_TIMESTAMP = 'x-openprint-timestamp'
export const AUTH_HEADER_NONCE = 'x-openprint-nonce'
export const AUTH_HEADER_SIGNATURE = 'x-openprint-signature'

export type AuthFailureCode = 'AUTH_REQUIRED' | 'AUTH_INVALID' | 'AUTH_EXPIRED' | 'AUTH_REPLAY'

export type AuthResult =
  | { ok: true }
  | { ok: false; code: AuthFailureCode; message: string }

export interface AuthOptions {
  secret: string
  /** 允许的时钟偏移（默认 5 分钟） */
  maxSkewMs?: number
  /** 可注入时钟（测试用） */
  now?: () => number
}

const DEFAULT_MAX_SKEW_MS = 5 * 60 * 1000
const NONCE_RE = /^[A-Za-z0-9_.:-]{8,128}$/
const TIMESTAMP_RE = /^\d{13}$/
const MIN_SECRET_LENGTH = 32
const NONCE_CACHE_LIMIT = 20_000

export function assertSecret(secret: string | undefined): asserts secret is string {
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`HMAC 共享密钥缺失或过短（要求 ≥${MIN_SECRET_LENGTH} 字符，来自 PREVIEW_HMAC_SECRET）`)
  }
}

export function bodyHashHex(body: Buffer | string): string {
  return crypto.createHash('sha256').update(body).digest('hex')
}

export function computeSignature(
  secret: string,
  timestamp: string,
  nonce: string,
  bodyHash: string,
): string {
  return crypto.createHmac('sha256', secret).update(`${timestamp}\n${nonce}\n${bodyHash}`).digest('hex')
}

/** BFF / 运维脚本签请求用 */
export function signHeaders(
  secret: string,
  body: Buffer | string,
  opts: { timestamp?: number; nonce?: string } = {},
): Record<string, string> {
  const timestamp = String(opts.timestamp ?? Date.now())
  const nonce = opts.nonce ?? crypto.randomBytes(16).toString('hex')
  return {
    [AUTH_HEADER_TIMESTAMP]: timestamp,
    [AUTH_HEADER_NONCE]: nonce,
    [AUTH_HEADER_SIGNATURE]: computeSignature(secret, timestamp, nonce, bodyHashHex(body)),
  }
}

function getHeader(headers: IncomingHttpHeaders, name: string): string | undefined {
  const v = headers[name]
  return Array.isArray(v) ? v[0] : v
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
  } catch {
    return false
  }
}

/** 有状态的校验器：负责 nonce 重放窗口（随服务实例生命周期） */
export class RequestAuthenticator {
  private readonly secret: string
  private readonly maxSkewMs: number
  private readonly now: () => number
  private readonly nonces = new Map<string, number>()

  constructor(opts: AuthOptions) {
    assertSecret(opts.secret)
    this.secret = opts.secret
    this.maxSkewMs = opts.maxSkewMs ?? DEFAULT_MAX_SKEW_MS
    this.now = opts.now ?? Date.now
  }

  verify(headers: IncomingHttpHeaders, body: Buffer): AuthResult {
    const timestamp = getHeader(headers, AUTH_HEADER_TIMESTAMP)
    const nonce = getHeader(headers, AUTH_HEADER_NONCE)
    const signature = getHeader(headers, AUTH_HEADER_SIGNATURE)
    if (!timestamp || !nonce || !signature) {
      return { ok: false, code: 'AUTH_REQUIRED', message: '缺少签名头（BFF 必须签名，禁止匿名访问）' }
    }
    if (!TIMESTAMP_RE.test(timestamp)) {
      return { ok: false, code: 'AUTH_INVALID', message: '时间戳格式非法（要求 epoch 毫秒）' }
    }
    if (!NONCE_RE.test(nonce)) {
      return { ok: false, code: 'AUTH_INVALID', message: 'nonce 格式非法' }
    }

    const now = this.now()
    const ts = Number(timestamp)
    if (Math.abs(now - ts) > this.maxSkewMs) {
      return { ok: false, code: 'AUTH_EXPIRED', message: `时间戳超出允许窗口 ±${Math.round(this.maxSkewMs / 1000)}s` }
    }

    const expected = computeSignature(this.secret, timestamp, nonce, bodyHashHex(body))
    if (!safeEqualHex(expected, signature.toLowerCase())) {
      return { ok: false, code: 'AUTH_INVALID', message: '签名不匹配' }
    }

    this.pruneNonces(now)
    const seen = this.nonces.get(nonce)
    if (seen !== undefined && seen >= now) {
      return { ok: false, code: 'AUTH_REPLAY', message: 'nonce 已被使用（重放拒绝）' }
    }
    this.nonces.set(nonce, ts + this.maxSkewMs)
    if (this.nonces.size > NONCE_CACHE_LIMIT) this.pruneNonces(now, true)
    return { ok: true }
  }

  private pruneNonces(now: number, aggressive = false): void {
    if (!aggressive && this.nonces.size < NONCE_CACHE_LIMIT / 2) return
    for (const [nonce, expiry] of this.nonces) {
      if (expiry < now) this.nonces.delete(nonce)
      else if (aggressive) break
    }
  }
}
