/**
 * 图片来源策略（生产安全）：
 * APP/打印通道的数据可以绑定图片字段，原生服务绝不能因此读取服务器本地文件。
 * 只允许内联 SVG / data:image / http(s)；IMAGE_ALLOWED_HOSTS 可进一步限定主机。
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { CanvasRenderingContext2D } from 'canvas'
import { drawImageInBox, isAllowedImageSource } from '../src/render/images'

afterEach(() => {
  delete process.env.IMAGE_ALLOWED_HOSTS
})

describe('图片来源策略', () => {
  it('允许内联 SVG / data:image / http(s)', () => {
    expect(isAllowedImageSource('<svg viewBox="0 0 1 1"></svg>')).toBe(true)
    expect(isAllowedImageSource('data:image/png;base64,iVBORw0KGgo=')).toBe(true)
    expect(isAllowedImageSource('https://cdn.example.com/logo.png')).toBe(true)
    expect(isAllowedImageSource('http://example.com/logo.png')).toBe(true)
  })

  it('拒绝 file: / 裸路径 / blob: / 其它协议（本地文件读取）', () => {
    expect(isAllowedImageSource('file:///C:/Windows/win.ini')).toBe(false)
    expect(isAllowedImageSource('C:\\Windows\\Fonts\\secret.png')).toBe(false)
    expect(isAllowedImageSource('/etc/passwd')).toBe(false)
    expect(isAllowedImageSource('\\\\server\\share\\a.png')).toBe(false)
    expect(isAllowedImageSource('blob:http://localhost/abc')).toBe(false)
    expect(isAllowedImageSource('ftp://example.com/a.png')).toBe(false)
    expect(isAllowedImageSource('data:text/plain;base64,aGVsbG8=')).toBe(false)
  })

  it('IMAGE_ALLOWED_HOSTS 限定 http(s) 主机（host 或 host:port）', () => {
    process.env.IMAGE_ALLOWED_HOSTS = 'cdn.example.com, 10.0.0.5:8080'
    expect(isAllowedImageSource('https://cdn.example.com/logo.png')).toBe(true)
    expect(isAllowedImageSource('http://10.0.0.5:8080/logo.png')).toBe(true)
    expect(isAllowedImageSource('https://evil.example.com/logo.png')).toBe(false)
    expect(isAllowedImageSource('http://10.0.0.6:8080/logo.png')).toBe(false)
    // 白名单不影响 data: / 内联 SVG
    expect(isAllowedImageSource('data:image/png;base64,iVBORw0KGgo=')).toBe(true)
    expect(isAllowedImageSource('<svg viewBox="0 0 1 1"></svg>')).toBe(true)
  })

  it('被拒绝的源在 drawImageInBox 里按加载失败处理，不触碰 canvas', async () => {
    const ctx = new Proxy(
      {},
      {
        get() {
          throw new Error('canvas 不应被触碰')
        },
      },
    ) as unknown as CanvasRenderingContext2D

    await expect(drawImageInBox(ctx, 'file:///C:/secret.png', 0, 0, 10, 10)).resolves.toBe(false)
    await expect(drawImageInBox(ctx, 'C:\\secret.png', 0, 0, 10, 10)).resolves.toBe(false)
  })
})
