/**
 * Repository-only sub-entry —— 仅仓库创建器 + HTTP 客户端 + 类型(~10KB)
 *
 * 同一份源码被 designer/main、headless/main、installer 三处 re-export,避免双份维护。
 *
 * 宿主用法(任选其一):
 *   import { createHttpRepository, createDataSourceHttp } from 'report-designer-designer/repository'
 *   import { createHttpRepository, createDataSourceHttp } from 'report-designer-headless/repository'
 *
 * 没有 Vue/Pinia 依赖,可被任意宿主框架(React/Angular/vanilla)直接消费。
 */

export { createHttpRepository } from '@op/repository/http-repo'
export { HttpClient, HttpError } from '@op/repository/http-client'
export { createDataSourceHttp } from '@op/repository/http-datasource'
// UMC PrintTemplate 适配（PascalCase + iany 三头鉴权 /api/PrintTemplate）
export { createUMCRepository, UMCError } from '@op/repository/http-repo-umc'
// UMC PrintDataSource 适配（PascalCase + iany 三头鉴权 /api/PrintDataSource，只读）
export { createUMCDataSourceRepository, UMCDataSourceError } from '@op/repository/datasource-umc'
export type { HttpOptions, ApiEnvelope, ApiErrorBody } from '@op/repository/http-client'
export type { UMCRepositoryOptions } from '@op/repository/http-repo-umc'
export type { UMCDataSourceOptions } from '@op/repository/datasource-umc'
export type {
  TemplateRepository, TemplateRecord, TemplateSummary,
  DataSourceRepository, DataSourceMeta, FieldDef, TableMeta,
} from '@op/repository/types'