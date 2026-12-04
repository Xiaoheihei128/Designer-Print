import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { embedFontsInHtml, embedFontsInSvg } from './fonts'

const WOFF2 = 'data:font/woff2;base64,AAAA'
const TTF = 'data:font/ttf;base64,BBBB'

describe('export-engine/fonts —— 内联字体（data URI）短路', () => {
  beforeEach(() => {
    // 内置字体已是 data URI，任何网络请求都说明短路失效
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        throw new Error('不应发起网络请求')
      }),
    )
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('embedFontsInHtml 直接复用 data URI，format 从 MIME 推断', async () => {
    const html = await embedFontsInHtml('<html><head></head><body>x</body></html>', [
      { family: 'X', src: WOFF2, weight: 400 },
    ])
    expect(html).toContain('@font-face')
    expect(html).toContain(WOFF2)
    expect(html).toContain('format("woff2")')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('embedFontsInSvg 同样短路，ttf 推断为 truetype', async () => {
    const svg =
      '<svg><foreignObject><div xmlns="http://www.w3.org/1999/xhtml"></div></foreignObject></svg>'
    const out = await embedFontsInSvg(svg, [{ family: 'Y', src: TTF }])
    expect(out).toContain(TTF)
    expect(out).toContain('format("truetype")')
    expect(fetch).not.toHaveBeenCalled()
  })
})
