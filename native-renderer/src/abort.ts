/**
 * 取消支持 —— 预览服务在请求被取代/超时/客户端断开时通过 AbortSignal 通知渲染链路。
 *
 * 只在阶段边界检查（布局前/后、每页、每个节点），不做绘制中途抢占：
 * 单页渲染是同步 CPU 工作，抢占本身也拿不到事件循环。
 */

export class AbortError extends Error {
  constructor(message = '渲染已取消') {
    super(message)
    this.name = 'AbortError'
  }
}

export function isAbortError(e: unknown): e is Error {
  return e instanceof AbortError || (e instanceof Error && e.name === 'AbortError')
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return
  const reason = signal.reason as unknown
  if (reason instanceof Error) throw reason
  throw new AbortError()
}
