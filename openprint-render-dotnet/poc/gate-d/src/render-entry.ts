/**
 * Gate D Node 基线入口：只导出绘制能力（不重新布局）。
 * LayoutResult 由 C# Jint 输出（Gate C 已证明两侧布局逐字节一致），
 * 两侧绘制同一份 JSON，把差异限制在「绘制层」。
 */
export { renderLayout, encodePage } from '@native/render/page'
export type { RenderedPage, RenderOptions, ImageFormat } from '@native/render/page'
export {
  assertFontsAvailable,
  fontCapabilities,
  fontCheck,
  fontRegistrations,
  resolveFontFamily,
  classifyFontFamily,
} from './noto-fonts'
