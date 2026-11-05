/**
 * usePrintController —— 打印控制 hook
 *
 * 关键步骤(对齐 PreviewPanel 的实现):
 *   1. 等全局字体就绪(防 Type3 空字形 + bwip-js 字体缺失)
 *   2. 重置 --op-scale 为 1(防止预览缩放被打进打印)
 *   3. iframe.contentWindow.focus() + .print()
 *   4. 监听 afterprint(主信号) + 兜底超时(防止 afterprint 漏触发)
 *
 * 复用思路:与 PreviewPanel.vue §doPrint 等价,但更轻,只针对 /print 路由的 iframe。
 */
import { ref, type Ref } from 'vue'

export type PrintControllerState = 'idle' | 'printing' | 'done' | 'failed'

export function usePrintController(iframeRef: Ref<HTMLIFrameElement | null>) {
  const state = ref<PrintControllerState>('idle')
  /** 兜底超时(毫秒),超过视为打印失败 */
  const FALLBACK_TIMEOUT_MS = 15_000
  /** 字体等待额外延时(毫秒),给 KaTeX / bwip-js 留缓冲 */
  const FONT_EXTRA_DELAY_MS = 150

  async function print(): Promise<void> {
    const iframe = iframeRef.value
    if (!iframe) {
      state.value = 'failed'
      throw new Error('iframe 未就绪')
    }

    const win = iframe.contentWindow
    const doc = iframe.contentDocument
    if (!win || !doc) {
      state.value = 'failed'
      throw new Error('iframe contentWindow/Document 不可访问')
    }

    state.value = 'printing'

    // ── 1. 等字体 ──────────────────────────────────
    if (doc.fonts && typeof doc.fonts.ready?.then === 'function') {
      try {
        await doc.fonts.ready
      } catch {
        /* 字体加载失败不阻塞打印 */
      }
    }
    await new Promise((r) => setTimeout(r, FONT_EXTRA_DELAY_MS))

    // ── 2. 重置缩放 ────────────────────────────────
    doc.documentElement.style.setProperty('--op-scale', '1')

    // ── 3. 触发打印 ────────────────────────────────
    try {
      win.focus()
      win.print()
    } catch (e: any) {
      state.value = 'failed'
      throw new Error(`调起打印失败:${e.message ?? e}`)
    }

    // ── 4. 等 afterprint ───────────────────────────
    await new Promise<void>((resolve) => {
      let settled = false
      const onAfter = () => {
        if (settled) return
        settled = true
        win.removeEventListener('afterprint', onAfter)
        state.value = 'done'
        resolve()
      }
      win.addEventListener('afterprint', onAfter, { once: true })

      // 兜底超时
      setTimeout(() => {
        if (settled) return
        settled = true
        win.removeEventListener('afterprint', onAfter)
        state.value = 'done' // 兜底视为完成(用户可能已手动取消)
        resolve()
      }, FALLBACK_TIMEOUT_MS)
    })
  }

  return { state, print }
}
