/**
 * HMAC 请求鉴权（BFF + HMAC，无匿名端点）。
 */
import { describe, expect, it } from 'vitest'
import {
  RequestAuthenticator,
  assertSecret,
  bodyHashHex,
  computeSignature,
  signHeaders,
} from '../src/server/auth'

const SECRET = 'auth-test-secret-0123456789abcdef0123456789'
const NOW = 1_760_000_000_000
const BODY = Buffer.from('{"sessionId":"s1"}', 'utf8')

function authAt(now = NOW): RequestAuthenticator {
  return new RequestAuthenticator({ secret: SECRET, now: () => now })
}

describe('RequestAuthenticator', () => {
  it('缺少签名头 → AUTH_REQUIRED', () => {
    const r = authAt().verify({}, BODY)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('AUTH_REQUIRED')
  })

  it('合法签名通过', () => {
    const headers = signHeaders(SECRET, BODY, { timestamp: NOW, nonce: 'nonce-0001' })
    expect(authAt().verify(headers, BODY)).toEqual({ ok: true })
  })

  it('body 被篡改 → AUTH_INVALID', () => {
    const headers = signHeaders(SECRET, BODY, { timestamp: NOW, nonce: 'nonce-0002' })
    const r = authAt().verify(headers, Buffer.from('{"sessionId":"s1","x":1}', 'utf8'))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('AUTH_INVALID')
  })

  it('密钥不一致 → AUTH_INVALID', () => {
    const headers = signHeaders('other-secret-0123456789abcdef0123456789', BODY, {
      timestamp: NOW,
      nonce: 'nonce-0003',
    })
    const r = authAt().verify(headers, BODY)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('AUTH_INVALID')
  })

  it('时间戳超出窗口 → AUTH_EXPIRED', () => {
    const stale = signHeaders(SECRET, BODY, { timestamp: NOW - 6 * 60 * 1000, nonce: 'nonce-0004' })
    const r = authAt().verify(stale, BODY)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('AUTH_EXPIRED')
  })

  it('时间戳格式非法 → AUTH_INVALID', () => {
    const good = signHeaders(SECRET, BODY, { timestamp: NOW, nonce: 'nonce-0005' })
    const r = authAt().verify({ ...good, 'x-openprint-timestamp': '2026-01-01' }, BODY)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('AUTH_INVALID')
  })

  it('nonce 重放 → AUTH_REPLAY', () => {
    const headers = signHeaders(SECRET, BODY, { timestamp: NOW, nonce: 'nonce-0006' })
    const a = authAt()
    expect(a.verify(headers, BODY)).toEqual({ ok: true })
    const r = a.verify(headers, BODY)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('AUTH_REPLAY')
  })

  it('signHeaders 时间戳/body 决定签名', () => {
    const h1 = signHeaders(SECRET, BODY, { timestamp: NOW, nonce: 'n' })
    const h2 = signHeaders(SECRET, BODY, { timestamp: NOW, nonce: 'n' })
    expect(h1).toEqual(h2)
    const h3 = signHeaders(SECRET, BODY, { timestamp: NOW + 1, nonce: 'n' })
    expect(h3['x-openprint-signature']).not.toBe(h1['x-openprint-signature'])
  })

  it('computeSignature 与 bodyHashHex 组合可复现', () => {
    const expected = computeSignature(SECRET, String(NOW), 'n', bodyHashHex(BODY))
    const headers = signHeaders(SECRET, BODY, { timestamp: NOW, nonce: 'n' })
    expect(headers['x-openprint-signature']).toBe(expected)
  })
})

describe('assertSecret', () => {
  it('缺失或过短直接抛错（服务拒绝匿名启动）', () => {
    expect(() => assertSecret(undefined)).toThrow()
    expect(() => assertSecret('short')).toThrow()
    expect(() => assertSecret('x'.repeat(32))).not.toThrow()
  })
})
