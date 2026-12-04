/**
 * 回归测试：文件选择框的「取消」判定
 *
 * 背景（2026-11-30）：importTemplateFile 原先监听 window blur + 150ms 计时来判定取消。
 * 但浏览器打开文件对话框时 window 先 blur，此时 input.files 必然为空 ——
 * 计时器会把用户随后选中的文件一并取消，表现为「选了 JSON，画布毫无反应」。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { importTemplateFile } from './template-file'

class FakeInput extends EventTarget {
  type = ''
  accept = ''
  style: Record<string, string> = {}
  files: FileList | null = null
  parentNode: unknown = null
  click(): void {}
}

const fakeBody = {
  appendChild(node: unknown): unknown {
    ;(node as { parentNode: unknown }).parentNode = fakeBody
    return node
  },
  removeChild(node: unknown): unknown {
    ;(node as { parentNode: unknown }).parentNode = null
    return node
  },
}

const VALID_TPL = { version: '1.0', document: { type: 'report', page: {}, sections: [] } }

function selectFile(input: FakeInput, name: string, content: string): void {
  input.files = [new File([content], name, { type: 'application/json' })] as unknown as FileList
  input.dispatchEvent(new Event('change'))
}

describe('importTemplateFile', () => {
  let input: FakeInput
  let win: EventTarget

  beforeEach(() => {
    vi.useFakeTimers()
    input = new FakeInput()
    win = new EventTarget()
    ;(globalThis as Record<string, unknown>).document = {
      createElement: () => input,
      body: fakeBody,
    }
    ;(globalThis as Record<string, unknown>).window = win
  })

  afterEach(() => {
    vi.useRealTimers()
    delete (globalThis as Record<string, unknown>).document
    delete (globalThis as Record<string, unknown>).window
  })

  it('打开对话框时的 window blur 不算取消，随后选中的文件仍能正常导入', async () => {
    const pending = importTemplateFile()
    // 浏览器打开文件选择框 → window 先失焦，此时 files 为空
    win.dispatchEvent(new Event('blur'))
    await vi.advanceTimersByTimeAsync(200)
    // 用户随后选中文件
    selectFile(input, 'tpl.json', JSON.stringify(VALID_TPL))

    const result = await pending
    expect(result.status).toBe('ok')
    if (result.status === 'ok') {
      expect(result.data.version).toBe('1.0')
      expect(result.fileName).toBe('tpl.json')
    }
  })

  it('点击取消（cancel 事件）→ canceled', async () => {
    const pending = importTemplateFile()
    input.dispatchEvent(new Event('cancel'))
    await expect(pending).resolves.toEqual({ status: 'canceled' })
  })

  it('旧浏览器无 cancel 事件：窗口重新聚焦且未选文件 → canceled', async () => {
    const pending = importTemplateFile()
    win.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(350)
    await expect(pending).resolves.toEqual({ status: 'canceled' })
  })

  it('JSON 解析失败 → error', async () => {
    const pending = importTemplateFile()
    selectFile(input, 'bad.json', 'not json')
    const result = await pending
    expect(result.status).toBe('error')
  })
})
