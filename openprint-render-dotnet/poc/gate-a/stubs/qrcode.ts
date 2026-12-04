/**
 * Gate A fake qrcode.
 *
 * 真实 qrcode 的 toString 是异步的；这里返回同步 Promise，配合 sync-promise.js
 * 验证 async/await 同步桥。Gate C 会替换成真实 qrcode core + svg-tag。
 */
function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function makeSvg(text: string): string {
  const safe = xmlEscape(text)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100"><rect x="0" y="0" width="100" height="100" fill="#ffffff"/><rect x="8" y="8" width="84" height="84" fill="#000000"/><text x="50" y="54" text-anchor="middle" font-size="8" font-family="sans-serif" fill="#ffffff">${safe}</text></svg>`
}

const QRCode = {
  toString(text: string, _opts?: unknown): Promise<string> {
    return Promise.resolve(makeSvg(String(text ?? '')))
  },
}

export default QRCode
