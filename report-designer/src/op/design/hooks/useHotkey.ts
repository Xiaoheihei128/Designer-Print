/**
 * useHotkey —— 全局快捷键（删除/复制/粘贴/再制/撤销/重做/取消选中）
 * 安装在 CanvasStage，仅在画布可见时生效。
 *
 * 复制 / 粘贴走 store 的控件剪贴板（模块级内存，可跨模板），
 * 不再与「再制（Ctrl+D）」绑成同一个动作。
 */
import { onBeforeUnmount, onMounted } from 'vue'
import { useMessage } from 'naive-ui'
import { useDesignerStore } from '@op/design/stores/designer'
import { useUiStore } from '@op/design/stores/ui'

const MAC = /Mac|iPhone|iPad/.test(navigator.platform)

export function useHotkey(): void {
  const store = useDesignerStore()
  const uiStore = useUiStore()

  // 设计器一般挂在 NMessageProvider 下；脱离宿主（如单测）时静默降级
  const message = (() => {
    try {
      return useMessage()
    } catch {
      return null
    }
  })()

  function onKeyDown(e: KeyboardEvent): void {
    // 忽略输入框内按键
    if (
      (e.target as HTMLElement)?.tagName === 'INPUT' ||
      (e.target as HTMLElement)?.tagName === 'TEXTAREA' ||
      (e.target as HTMLElement)?.isContentEditable
    )
      return

    const mod = MAC ? e.metaKey : e.ctrlKey
    const key = e.key.toLowerCase()

    // Ctrl/Cmd + Z = 撤销
    if (mod && !e.shiftKey && key === 'z') {
      e.preventDefault()
      store.undo()
      return
    }
    // Ctrl/Cmd + Shift + Z or Ctrl+Y = 重做
    if ((mod && e.shiftKey && key === 'z') || (mod && key === 'y')) {
      e.preventDefault()
      store.redo()
      return
    }
    // Delete / Backspace = 删除选中控件
    if ((e.key === 'Delete' || e.key === 'Backspace') && store.selectedIds.length > 0) {
      e.preventDefault()
      for (const id of store.selectedIds) {
        store.removeControl(id)
      }
      return
    }
    // Ctrl/Cmd + C = 复制选中控件（只有真的有东西可复制才拦截浏览器默认行为）
    if (mod && !e.shiftKey && key === 'c') {
      if (store.selectedIds.length === 0) return
      const result = store.copySelection()
      if (!result.ok) {
        message?.warning(
          result.skipped > 0
            ? '当前选中项不支持复制（页眉/页脚本体、标签网格卡片内的子控件需连整卡复制）'
            : '没有可复制的控件',
        )
        return
      }
      e.preventDefault()
      message?.success(
        result.skipped > 0
          ? `已复制 ${result.count} 个控件，跳过 ${result.skipped} 个不支持项`
          : `已复制 ${result.count} 个控件，可切换模板后粘贴`,
      )
      return
    }
    // Ctrl/Cmd + V = 粘贴（同模板偏移 10mm，跨模板保持原坐标）
    if (mod && !e.shiftKey && key === 'v') {
      if (!store.canPaste) return
      e.preventDefault()
      const result = store.pasteControls()
      if (!result.ok) {
        message?.warning('剪贴板为空')
        return
      }
      const fallbackNote =
        result.fallbackToBody > 0
          ? `，${result.fallbackToBody} 个页眉/页脚控件因目标模板无色带改落正文`
          : ''
      message?.success(
        result.sourceName
          ? `已粘贴 ${result.count} 个控件（来自「${result.sourceName}」）${fallbackNote}`
          : `已粘贴 ${result.count} 个控件${fallbackNote}`,
      )
      return
    }
    // Ctrl/Cmd + D = 再制选中控件（复制并向右下偏移 10mm，可撤销）
    if (mod && !e.shiftKey && key === 'd') {
      if (store.selectedIds.length === 0) return
      e.preventDefault()
      const result = store.duplicateSelection()
      if (result.ok && result.skipped > 0) {
        message?.info(`已再制 ${result.count} 个控件，跳过 ${result.skipped} 个不支持项`)
      }
      return
    }
    // Escape = 关闭标签网格快速面板（最优先）/ 退出平移模式 / 取消选中
    if (e.key === 'Escape') {
      if (uiStore.labelGridQuickPanelOpen) {
        uiStore.closeLabelGridQuickPanel()
        return
      }
      if (uiStore.panMode) {
        uiStore.setPanMode(false)
        return
      }
      store.selectControl(null)
      return
    }
  }

  onMounted(() => window.addEventListener('keydown', onKeyDown))
  onBeforeUnmount(() => window.removeEventListener('keydown', onKeyDown))
}
