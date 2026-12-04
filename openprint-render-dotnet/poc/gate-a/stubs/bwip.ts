/**
 * Gate A fake @bwip-js/generic.
 *
 * 只为让布局引擎的码几何路径跑通；输出稳定、可解析 viewBox 的 SVG。
 * Gate C 会替换成真实 bwip-js。
 */
export interface BwipOptions {
  text?: string
  [key: string]: unknown
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function toSVG(opts: BwipOptions = {}): string {
  const text = xmlEscape(String(opts.text ?? ''))
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 120" width="300" height="120"><rect x="0" y="0" width="300" height="120" fill="#ffffff"/><rect x="12" y="12" width="276" height="84" fill="#000000"/><text x="150" y="114" text-anchor="middle" font-size="12" font-family="sans-serif">${text}</text></svg>`
}
