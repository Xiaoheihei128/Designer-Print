/**
 * 模板文件导入 / 导出（B 功能，纯前端、零后端）。
 * - 导出：把模板 JSON 序列化成 .json 文件下载到本地。
 * - 导入：弹出文件选择框，读取并解析 .json 为 TemplateData（校验由调用方做）。
 */
import type { AnyControl } from '@op/types/control'
import type { TemplateData } from '@op/types/template'

/** 导出模板为 .json 文件并触发浏览器下载 */
export function exportTemplateFile(data: TemplateData<AnyControl>, name: string): void {
  const safe = (name || 'template').replace(/[\\/:*?"<>|]/g, '_').trim() || 'template'
  const json = JSON.stringify(data, null, 2)
  const blob = new Blob([json], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${safe}.json`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  // 释放对象 URL（延迟一帧，确保下载已开始）
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export type ImportTemplateResult =
  | { status: 'ok'; data: TemplateData<AnyControl>; fileName: string }
  | { status: 'canceled' }
  | { status: 'error'; error: string }

/** 打开文件选择框，读取用户选择的 .json 模板，解析为 TemplateData。 */
export function importTemplateFile(): Promise<ImportTemplateResult> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'application/json,.json'
    input.style.display = 'none'

    let settled = false
    // change 一旦触发就锁定「不是取消」：read 文件/解析可能比 focus 兜底计时更慢
    let changeSeen = false

    const finish = (result: ImportTemplateResult) => {
      if (settled) return
      settled = true
      input.removeEventListener('change', onChange)
      input.removeEventListener('cancel', onCancel)
      window.removeEventListener('focus', onWindowFocus)
      if (input.parentNode) input.parentNode.removeChild(input)
      resolve(result)
    }

    const onChange = () => {
      changeSeen = true
      const file = input.files?.[0]
      if (!file) {
        finish({ status: 'canceled' })
        return
      }
      file
        .text()
        .then((text) => {
          try {
            finish({
              status: 'ok',
              data: JSON.parse(text) as TemplateData<AnyControl>,
              fileName: file.name,
            })
          } catch (err) {
            finish({ status: 'error', error: err instanceof Error ? err.message : String(err) })
          }
        })
        .catch((err) => {
          finish({ status: 'error', error: err instanceof Error ? err.message : String(err) })
        })
    }

    // 用户点「取消」：现代浏览器会触发 input 的 cancel 事件
    const onCancel = () => finish({ status: 'canceled' })

    // 兜底（旧浏览器没有 cancel 事件）：对话框关闭、窗口重新聚焦后再判定；
    // change 先于 focus 触发，所以留 300ms 给 change/读取。
    //
    // ★ 不要在 window blur 时开始计时「取消」：打开文件对话框时 window 先 blur，
    //   此时 input.files 必然为空，会把用户随后选中的文件一并取消 ——
    //   这正是 2026-11-30「导入模板后画布无反应」的根因。
    const onWindowFocus = () => {
      setTimeout(() => {
        if (!settled && !changeSeen) finish({ status: 'canceled' })
      }, 300)
    }

    input.addEventListener('change', onChange)
    input.addEventListener('cancel', onCancel)
    window.addEventListener('focus', onWindowFocus, { once: true })
    document.body.appendChild(input)
    input.click()
  })
}
