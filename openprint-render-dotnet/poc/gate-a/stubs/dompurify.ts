/**
 * Gate A headless DOMPurify stub.
 *
 * 真实 data-binder 在无 DOM 时会走 headless fallback；本 stub 只需保证
 * sanitize 可用。富文本能力在发布期已被拒绝，Gate A 不验证 HTML。
 */
const DOMPurify = {
  sanitize(html: string): string {
    return String(html ?? '')
  },
}

export default DOMPurify
