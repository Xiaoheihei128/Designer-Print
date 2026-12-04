/**
 * katex-css —— KaTeX 样式与字体资源（供预览 iframe / 导出栅格化复用）
 *
 * KaTeX 渲染产物是 HTML + 一整套 class + web fonts，其布局/定位完全依赖 katex.min.css。
 * 设计期主应用已通过 `import 'katex/dist/katex.min.css'` 拿到样式；
 * 但预览 iframe（独立文档）与导出 SVG（隔离上下文）看不到主应用的 CSS，
 * 必须把 KaTeX CSS 作为字符串注入到它们的 `<style>` 里。
 *
 * 因此这里把 katex.min.css 当字符串读入，拆成两部分：
 * - KATEX_STYLE_CSS：去掉所有 `@font-face` 后的「样式规则」（布局/定位），两者都要
 * - KATEX_FONT_CSS：仅 `@font-face` 规则，字体已替换成构建期内联的 woff2 data URI
 *
 * 用法：
 * - 预览（screen:true）：两份都注入（data URI，无网络请求）
 * - 导出栅格化（screen:false）：只注入 KATEX_STYLE_CSS，字体改由 embedFontsInSvg
 *   以 data-URI 注入，避免 SVG(data:) 上下文里无法解析绝对 URL 的字体。
 */
import katexCssRaw from './katex-bundled.css.txt?raw'
import { KATEX_FONT_ASSETS } from '@op/core/fonts/assets'
import type { FontFaceDef } from '@op/core/export-engine/fonts'

/** 每个 @font-face 只保留 woff2 data URI（去掉原 CSS 里的 woff/ttf 回退 URL） */
const KATEX_FONT_FACE_CSS = (katexCssRaw.match(/@font-face\s*\{[^}]*\}/g) ?? [])
  .map((block) => {
    const file = /fonts\/([^)"']+\.woff2)/.exec(block)?.[1]
    const dataUri = file ? KATEX_FONT_ASSETS[file] : undefined
    if (!dataUri) return block
    const family = /font-family:([^;]+)/.exec(block)?.[1]?.trim()
    const style = /font-style:([^;]+)/.exec(block)?.[1]?.trim() ?? 'normal'
    const weight = /font-weight:([^;]+)/.exec(block)?.[1]?.trim() ?? '400'
    const display = /font-display:([^;]+)/.exec(block)?.[1]?.trim() ?? 'block'
    return (
      `@font-face{font-display:${display};font-family:${family};` +
      `font-style:${style};font-weight:${weight};` +
      `src:url("${dataUri}") format("woff2")}`
    )
  })
  .join('\n')

/** KaTeX 样式规则（不含 @font-face）：预览 + 导出栅格化都要 */
export const KATEX_STYLE_CSS = katexCssRaw.replace(/@font-face\s*\{[^}]*\}/g, '')

/** KaTeX @font-face 规则（字体为内联 data URI）：仅预览（同源 iframe）使用 */
export const KATEX_FONT_CSS = KATEX_FONT_FACE_CSS

/** 导出栅格化时注入的 KaTeX 字体清单（内联 woff2 data URI，由 embedFontsInSvg 直接复用） */
export const KATEX_FONT_DEFS: FontFaceDef[] = [
  { family: 'KaTeX_AMS', src: KATEX_FONT_ASSETS['KaTeX_AMS-Regular.woff2']! },
  { family: 'KaTeX_Caligraphic', src: KATEX_FONT_ASSETS['KaTeX_Caligraphic-Bold.woff2']!, weight: 'bold' },
  { family: 'KaTeX_Caligraphic', src: KATEX_FONT_ASSETS['KaTeX_Caligraphic-Regular.woff2']! },
  { family: 'KaTeX_Fraktur', src: KATEX_FONT_ASSETS['KaTeX_Fraktur-Bold.woff2']!, weight: 'bold' },
  { family: 'KaTeX_Fraktur', src: KATEX_FONT_ASSETS['KaTeX_Fraktur-Regular.woff2']! },
  { family: 'KaTeX_Main', src: KATEX_FONT_ASSETS['KaTeX_Main-Bold.woff2']!, weight: 'bold' },
  { family: 'KaTeX_Main', src: KATEX_FONT_ASSETS['KaTeX_Main-BoldItalic.woff2']!, weight: 'bold', style: 'italic' },
  { family: 'KaTeX_Main', src: KATEX_FONT_ASSETS['KaTeX_Main-Italic.woff2']!, style: 'italic' },
  { family: 'KaTeX_Main', src: KATEX_FONT_ASSETS['KaTeX_Main-Regular.woff2']! },
  { family: 'KaTeX_Math', src: KATEX_FONT_ASSETS['KaTeX_Math-BoldItalic.woff2']!, weight: 'bold', style: 'italic' },
  { family: 'KaTeX_Math', src: KATEX_FONT_ASSETS['KaTeX_Math-Italic.woff2']!, style: 'italic' },
  { family: 'KaTeX_SansSerif', src: KATEX_FONT_ASSETS['KaTeX_SansSerif-Bold.woff2']!, weight: 'bold' },
  { family: 'KaTeX_SansSerif', src: KATEX_FONT_ASSETS['KaTeX_SansSerif-Italic.woff2']!, style: 'italic' },
  { family: 'KaTeX_SansSerif', src: KATEX_FONT_ASSETS['KaTeX_SansSerif-Regular.woff2']! },
  { family: 'KaTeX_Script', src: KATEX_FONT_ASSETS['KaTeX_Script-Regular.woff2']! },
  { family: 'KaTeX_Size1', src: KATEX_FONT_ASSETS['KaTeX_Size1-Regular.woff2']! },
  { family: 'KaTeX_Size2', src: KATEX_FONT_ASSETS['KaTeX_Size2-Regular.woff2']! },
  { family: 'KaTeX_Size3', src: KATEX_FONT_ASSETS['KaTeX_Size3-Regular.woff2']! },
  { family: 'KaTeX_Size4', src: KATEX_FONT_ASSETS['KaTeX_Size4-Regular.woff2']! },
  { family: 'KaTeX_Typewriter', src: KATEX_FONT_ASSETS['KaTeX_Typewriter-Regular.woff2']! },
]
