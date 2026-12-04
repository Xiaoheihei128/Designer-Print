/**
 * 最小 TextEncoder polyfill（UTF-8）。
 *
 * qrcode 的 byte-data 在 Jint 里没有 TextEncoder，会抛 "TextEncoder is not defined"，
 * 布局层把二维码降级为 placeholder（Gate C 首跑 3 个 QR 用例差异即此原因）。
 *
 * 与 Node 的 WHATWG TextEncoder 对齐：
 *   - 合法代理对 → 编码为 4 字节；
 *   - 孤立高位/低位代理 → U+FFFD；
 *   - 其余按标准 UTF-8。
 * Node 侧已存在原生 TextEncoder，本 polyfill 直接跳过，保证两侧同一份 bundle。
 */
(function (global) {
  if (typeof global.TextEncoder === 'function') return

  var REPLACEMENT = 0xfffd

  function pushCodePoint(out, cp) {
    if (cp < 0x80) {
      out.push(cp)
    } else if (cp < 0x800) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f))
    } else if (cp < 0x10000) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f))
    } else {
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      )
    }
  }

  function encodeUtf8(value) {
    var str = String(value)
    var out = []
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i)
      if (c >= 0xd800 && c <= 0xdbff) {
        var d = i + 1 < str.length ? str.charCodeAt(i + 1) : 0
        if (d >= 0xdc00 && d <= 0xdfff) {
          pushCodePoint(out, 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00))
          i++
        } else {
          pushCodePoint(out, REPLACEMENT)
        }
      } else if (c >= 0xdc00 && c <= 0xdfff) {
        pushCodePoint(out, REPLACEMENT)
      } else {
        pushCodePoint(out, c)
      }
    }
    return new Uint8Array(out)
  }

  function TextEncoder() {}
  TextEncoder.prototype.encoding = 'utf-8'
  TextEncoder.prototype.encode = function (value) {
    return encodeUtf8(value)
  }

  global.TextEncoder = TextEncoder
})(typeof globalThis !== 'undefined' ? globalThis : this);
