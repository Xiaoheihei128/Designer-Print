/**
 * Headless ESM entry —— 框架无关的 render/export/repository 契约
 *
 * 不打包 vue/pinia/naive-ui/element-plus。
 * 不导出 createLocalRepository(localStorage 依赖,在 Node 会炸)。
 * silentPrint 仅限浏览器(document.createElement);服务端请用 exportDocument + jsdom。
 *
 * 宿主用法:
 *   import {
 *     createHeadless, render, renderDocument,
 *     exportDocument, createHttpRepository, createDataSourceHttp,
 *     HttpError, loadFonts, embedFontsInHtml, embedFontsInSvg,
 *     type TemplateRepository, type RenderRequest, type FontFaceDef,
 *   } from 'report-designer-headless'
 *
 *   const hl = createHeadless({
 *     repository: createHttpRepository({ baseUrl: '/api/print', token: getJWT() }),
 *     fonts: [{ family: 'SourceHanSerif', src: '/fonts/SourceHanSerif.woff2', weight: 400 }],
 *   })
 *   const { blobs, filenames } = await hl.exportPdf({ template, data }, { scale: 2 })
 *   hl.dispose()
 */

// core render
export { render, renderDocument, dispose } from '@op/core/sdk'
export type {
  RenderRequest, RenderResponse, LayoutOptions, LayoutResult, RenderWarning, RenderHtmlOptions,
} from '@op/core/sdk'

// headless factory
export { createHeadless } from '@op/core/headless'
export type {
  HeadlessOptions, HeadlessRequest, HeadlessInstance, HeadlessExportOptions,
} from '@op/core/headless'

// font helpers
export { loadFonts } from '@op/core/headless/loader'
export { loadBuiltinFonts, BUILTIN_FONT_DEFS } from '@op/core/fonts/loader'
export { embedFontsInHtml, embedFontsInSvg } from '@op/core/export-engine/fonts'
export type { FontFaceDef } from '@op/core/export-engine/fonts'

// export engine (PDF / JPG / SVG)
export {
  exportDocument,
  documentToPdf, documentToSvgString, pageToJpg,
  downloadBlob,
} from '@op/core/export-engine'
export type {
  ExportFormat, ExportOptions, ExportOutcome,
  ExportPdfOptions,
} from '@op/core/export-engine'

// 仓库创建器: 从 ./repository 拿,确保与 designer 子入口同一份实现
export {
  createHttpRepository, createDataSourceHttp,
} from './repository'
export { HttpClient, HttpError } from './repository'
export type { HttpOptions, ApiEnvelope, ApiErrorBody } from './repository'

// repository contracts (interfaces only)
export type {
  TemplateRepository, TemplateRecord, TemplateSummary,
  DataSourceRepository, DataSourceMeta, FieldDef, TableMeta,
} from '@op/repository/types'

// public template + control types
export type { TemplateData, PageSetup, WatermarkConfig, GridConfig } from '@op/types/template'
export type { AnyControl } from '@op/types/control'

// 模板匹配纯函数(无 UI 依赖,宿主可独立调)
export { findBestMatch, getAllMatchResults, isExactMatch, getMatchDiagnosis } from '@/services/templateMatcher'
export type { MatchResult, MatchedRule } from '@/services/templateMatcher'