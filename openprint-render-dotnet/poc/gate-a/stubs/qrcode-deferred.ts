/**
 * Gate A 反例 stub：二维码返回一个永不 settle 的 Promise。
 *
 * 用途：验证同步桥在「异步结果无法同步取出」时 fail closed
 * （抛 ASYNC_BRIDGE_UNRESOLVED），而不是返回半成品。
 */
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"></svg>'

export default {
  toString(_text: string, _opts: unknown): Promise<string> {
    // 同步 Promise polyfill 下 executor 立即执行但永不 resolve
    return new Promise<string>(() => {
      /* never settles */
    })
  },
}

export const __deferredSvg = svg
