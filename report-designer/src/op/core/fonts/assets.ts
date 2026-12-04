/**
 * 字体二进制资源（构建期以 data URI 内联进 bundle）
 *
 * ## 为什么内联
 * 内置字体原先放在 `public/fonts/`，运行时按 `/fonts/xxx` 发 HTTP 请求。宿主项目
 * 必须把整个 fonts 目录复制进自己的 public 才不会 404；部署在子路径（base: './'）
 * 时绝对路径还会打偏。用 Vite 的 `?inline` 导入后，字体变成
 * `data:font/woff2;base64,...` 字符串直接进 es.js：
 *   - 宿主零复制、零配置，任意部署路径都可用；
 *   - 预览 iframe / 无头打印 / PDF 导出 / 图表文字转路径全部自带字体。
 *
 * 代价是 bundle 文本增大约 4.7 MB（gzip 后≈字体原始体积 3.3 MB）。
 *
 * ## 注意
 * 这些是构建期资源，**不要**在 Node 脚本里直接 import 本文件（`?inline` 只在
 * Vite/Vitest 管线里解析）。
 */
import chillKai from './files/ChillKai.woff2?inline'
import hedvigLettersSans from './files/HedvigLettersSans-Regular.woff2?inline'
import liberationSerifBold from './files/LiberationSerif-Bold.woff2?inline'
import liberationSerifItalic from './files/LiberationSerif-Italic.woff2?inline'
import liberationSerifRegular from './files/LiberationSerif-Regular.woff2?inline'
import sourceHanSans from './files/SourceHanSansCN-Normal.woff2?inline'
import sourceHanSerif from './files/SourceHanSerifCN-Regular.ttf?inline'

import katexAmsRegular from './files/katex/KaTeX_AMS-Regular.woff2?inline'
import katexCaligraphicBold from './files/katex/KaTeX_Caligraphic-Bold.woff2?inline'
import katexCaligraphicRegular from './files/katex/KaTeX_Caligraphic-Regular.woff2?inline'
import katexFrakturBold from './files/katex/KaTeX_Fraktur-Bold.woff2?inline'
import katexFrakturRegular from './files/katex/KaTeX_Fraktur-Regular.woff2?inline'
import katexMainBold from './files/katex/KaTeX_Main-Bold.woff2?inline'
import katexMainBoldItalic from './files/katex/KaTeX_Main-BoldItalic.woff2?inline'
import katexMainItalic from './files/katex/KaTeX_Main-Italic.woff2?inline'
import katexMainRegular from './files/katex/KaTeX_Main-Regular.woff2?inline'
import katexMathBoldItalic from './files/katex/KaTeX_Math-BoldItalic.woff2?inline'
import katexMathItalic from './files/katex/KaTeX_Math-Italic.woff2?inline'
import katexSansSerifBold from './files/katex/KaTeX_SansSerif-Bold.woff2?inline'
import katexSansSerifItalic from './files/katex/KaTeX_SansSerif-Italic.woff2?inline'
import katexSansSerifRegular from './files/katex/KaTeX_SansSerif-Regular.woff2?inline'
import katexScriptRegular from './files/katex/KaTeX_Script-Regular.woff2?inline'
import katexSize1Regular from './files/katex/KaTeX_Size1-Regular.woff2?inline'
import katexSize2Regular from './files/katex/KaTeX_Size2-Regular.woff2?inline'
import katexSize3Regular from './files/katex/KaTeX_Size3-Regular.woff2?inline'
import katexSize4Regular from './files/katex/KaTeX_Size4-Regular.woff2?inline'
import katexTypewriterRegular from './files/katex/KaTeX_Typewriter-Regular.woff2?inline'

/** 内置字体 data URI（key 与 catalog 中的文件名语义对应） */
export const FONT_ASSETS = {
  chillKai,
  hedvigLettersSans,
  liberationSerifBold,
  liberationSerifItalic,
  liberationSerifRegular,
  sourceHanSans,
  sourceHanSerif,
} as const

/** KaTeX woff2 字体 data URI，key = CSS 里的原始文件名 */
export const KATEX_FONT_ASSETS: Record<string, string> = {
  'KaTeX_AMS-Regular.woff2': katexAmsRegular,
  'KaTeX_Caligraphic-Bold.woff2': katexCaligraphicBold,
  'KaTeX_Caligraphic-Regular.woff2': katexCaligraphicRegular,
  'KaTeX_Fraktur-Bold.woff2': katexFrakturBold,
  'KaTeX_Fraktur-Regular.woff2': katexFrakturRegular,
  'KaTeX_Main-Bold.woff2': katexMainBold,
  'KaTeX_Main-BoldItalic.woff2': katexMainBoldItalic,
  'KaTeX_Main-Italic.woff2': katexMainItalic,
  'KaTeX_Main-Regular.woff2': katexMainRegular,
  'KaTeX_Math-BoldItalic.woff2': katexMathBoldItalic,
  'KaTeX_Math-Italic.woff2': katexMathItalic,
  'KaTeX_SansSerif-Bold.woff2': katexSansSerifBold,
  'KaTeX_SansSerif-Italic.woff2': katexSansSerifItalic,
  'KaTeX_SansSerif-Regular.woff2': katexSansSerifRegular,
  'KaTeX_Script-Regular.woff2': katexScriptRegular,
  'KaTeX_Size1-Regular.woff2': katexSize1Regular,
  'KaTeX_Size2-Regular.woff2': katexSize2Regular,
  'KaTeX_Size3-Regular.woff2': katexSize3Regular,
  'KaTeX_Size4-Regular.woff2': katexSize4Regular,
  'KaTeX_Typewriter-Regular.woff2': katexTypewriterRegular,
}

/** 从 src 推断 CSS `format()` 值；兼容普通路径与 data URI */
export function fontFormatOf(src: string): string {
  const dataMime = /^data:font\/([a-z0-9-]+)/i.exec(src)?.[1]?.toLowerCase()
  if (dataMime === 'ttf' || dataMime === 'truetype') return 'truetype'
  if (dataMime === 'otf' || dataMime === 'opentype') return 'opentype'
  if (dataMime === 'woff2') return 'woff2'
  if (dataMime === 'woff') return 'woff'
  if (dataMime === 'collection') return 'collection'
  const ext = (src.split('?')[0] ?? '').split('.').pop()?.toLowerCase()
  if (ext === 'ttf') return 'truetype'
  if (ext === 'otf') return 'opentype'
  if (ext === 'woff2') return 'woff2'
  if (ext === 'eot') return 'embedded-opentype'
  return 'woff'
}
