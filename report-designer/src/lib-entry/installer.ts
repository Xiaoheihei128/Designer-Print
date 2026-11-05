/**
 * Host-Integration facade —— 一行把设计器接到宿主 Vue 应用上
 *
 * 宿主用法:
 *   import { createApp } from 'vue'
 *   import { createPinia } from 'pinia'
 *   import OpenPrintDesigner, {
 *     installReportDesigner,
 *     createHttpRepository,
 *     createDataSourceHttp,
 *   } from 'report-designer-designer'
 *   import 'report-designer-designer/style.css'
 *
 *   const app = createApp(...)
 *   const pinia = createPinia()
 *   app.use(pinia)                          // ★ 必须先 app.use() !!!
 *   installReportDesigner({
 *     pinia,
 *     template: createHttpRepository({ baseUrl: '/api/print', token: getJWT() }),
 *     dataSource: createDataSourceHttp({ baseUrl: '/api/print', token: getJWT() }),
 *     mode: 'cloud',
 *   })
 *   // 之后 app 内任何地方挂 <OpenPrintDesigner /> 都已自动接入仓库
 *
 * 复用既有契约,不复造 Pinia:
 * - useDesignerStore.setRepository(repo, mode)        @ src/op/design/stores/designer.ts:1036
 * - useFieldCatalogStore.setRepository(repo)         @ src/op/design/stores/fieldCatalog.ts:97
 */
import { setActivePinia, type Pinia } from 'pinia'
import { useDesignerStore } from '@op/design/stores/designer'
import { useFieldCatalogStore } from '@op/design/stores/fieldCatalog'
import { createLocalRepository } from '@op/repository/local-repo'
import type { TemplateRepository } from '@op/repository/types'
import type { DataSourceRepository } from '@op/types/datasource'

export interface InstallReportDesignerOptions {
  /** 宿主创建的 pinia(必须已 app.use(createPinia())) */
  pinia: Pinia
  /** 模板仓库;不传则用 createLocalRepository() 兜底(开发期 OK,生产期会丢数据) */
  template?: TemplateRepository
  /** 数据源仓库;不传则保留 fieldCatalog 默认行为 */
  dataSource?: DataSourceRepository
  /** 持久化模式,默认 'cloud' */
  mode?: 'local' | 'cloud'
}

/**
 * 一键安装设计器到宿主 Vue 应用。
 * 内部调用 useDesignerStore.setRepository() + (若传 dataSource)useFieldCatalogStore.setRepository()。
 * 在 app.mount() 之前调用。
 */
export function installReportDesigner(opts: InstallReportDesignerOptions): void {
  if (!opts?.pinia) {
    throw new Error(
      'installReportDesigner: pinia is required (host must app.use(createPinia()) first)',
    )
  }
  // 兜底:部分宿主创建了 pinia 但忘了激活(app.use 会自动激活,但保险起见)
  setActivePinia(opts.pinia)
  const designer = useDesignerStore()
  designer.setRepository(opts.template ?? createLocalRepository(), opts.mode ?? 'cloud')
  if (opts.dataSource) {
    useFieldCatalogStore().setRepository(opts.dataSource)
  }
}

/** 只想 Set template 的宿主(精细控制场景) */
export function setTemplateRepository(
  repo: TemplateRepository,
  mode: 'local' | 'cloud' = 'cloud',
): void {
  useDesignerStore().setRepository(repo, mode)
}

/** 只想 Set dataSource 的宿主(精细控制场景) */
export function setDataSourceRepository(repo: DataSourceRepository): void {
  useFieldCatalogStore().setRepository(repo)
}

// 让 installer 自带仓库创建器(避免宿主再多引一个文件)
export { createHttpRepository, createDataSourceHttp } from './repository'
export type { HttpOptions } from './repository'