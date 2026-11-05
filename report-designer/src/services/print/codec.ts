/**
 * 打印 URL 编解码工具(零依赖版)
 *
 * 设计取舍:
 *   - 不引入 lz-string / pako 依赖(避免包体积膨胀)
 *   - data 参数用 base64(JSON) 编码,简单可靠
 *   - MES 端控制 JSON 大小:< 1MB 走 URL,>= 1MB 走 POST /api/print/jobs 拿 jobId
 *   - HMAC-SHA256 用浏览器原生 SubtleCrypto
 *
 * 注意:MES 端需要用同样方式编码(可以参考本文档 §encodeData 实现)
 */

/**
 * 编码 JSON → URL-safe base64 字符串
 * 配套设计的 decodeData 使用
 *
 * 为什么不用 encodeURIComponent(JSON.stringify(data))?
 *   - JSON 中的 +、=、/ 字符在 base64 里需要特殊处理
 *   - 直接 base64(JSON) 后所有字符都是 [A-Za-z0-9+/=],URL-safe
 *   - MES 端可以无歧义地用对应 base64 解码
 */
export function encodeData(data: unknown): string {
  const json = JSON.stringify(data)
  // UTF-8 → base64(处理中文等多字节字符)
  const bytes = new TextEncoder().encode(json)
  return bytesToBase64(bytes)
}

/**
 * 解码 URL-safe base64 字符串 → JSON 对象
 */
export function decodeData(encoded: string): Record<string, unknown> {
  const bytes = base64ToBytes(encoded)
  const json = new TextDecoder().decode(bytes)
  return JSON.parse(json)
}

/**
 * 字节数组 → base64 字符串(URL-safe 变体:把 + 换成 -,/ 换成 _)
 */
function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

/**
 * base64 字符串 → 字节数组(支持 URL-safe 变体)
 */
function base64ToBytes(base64: string): Uint8Array {
  // 还原标准 base64
  let standard = base64.replace(/-/g, '+').replace(/_/g, '/')
  // 补齐 padding
  while (standard.length % 4 !== 0) {
    standard += '='
  }
  const binary = atob(standard)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

/**
 * HMAC-SHA256(浏览器侧,仅前端兜底用)
 * 生产建议:设计器后端做验签,密钥不落前端
 *
 * @param secret  共享密钥
 * @param message 待签名消息
 * @returns hex 字符串
 */
export async function hmacSha256(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message))
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}
