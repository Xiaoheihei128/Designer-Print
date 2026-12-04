/**
 * 模板仓库契约 —— 《实施指南》§2 repository 层 / 《后端对接规范》§4.1
 *
 * 铁律（2026-08-08 主任定）：
 * - 设计器内一切操作**纯本地**，不触发任何后端写入
 * - 只有用户手动点击「保存模板」才调用 save()
 * - 未配置后端接口时，使用 createLocalRepository（localStorage），功能不受影响
 */
import type { AnyControl } from '@op/types/control'
import type { MatchRule, TemplateData } from '@op/types/template'

/** 模板记录 = 协议数据 + 管理元信息 */
export interface TemplateRecord {
  id: string
  name: string
  /**
   * 模板类型 = 后端 PrintTemplate.Category（UMC 独立列）。
   * 业务打印时先按它过滤候选模板，再在候选内跑 MatchRules 自动匹配
   * （RenderPost / RenderGet / RenderImage 的 templateType 参数）。
   */
  category?: string
  /** 权限（云端返回；本地实现恒为可编辑可删除） */
  editable?: boolean
  deletable?: boolean
  updatedAt?: string
  data: TemplateData<AnyControl>
  /**
   * 匹配规则顶层副本（与 data.matchRules 镜像）。
   * 顶层存在是为了让 `repository.update(id, { matchRules })` 单独 patch 时不必
   * 把整个 TemplateData 都传过来（data 体积大）。读取时优先取 data.matchRules。
   */
  matchRules?: MatchRule[]
}

export interface TemplateSummary {
  id: string
  name: string
  /** 模板类型（后端 PrintTemplate.Category），列表展示/筛选用 */
  category?: string
  editable?: boolean
  deletable?: boolean
  updatedAt?: string
}

/** 纯 CRUD 五项（对齐后端 /api/print/templates） */
export interface TemplateRepository {
  list(): Promise<TemplateSummary[]>
  get(id: string): Promise<TemplateRecord | null>
  create(record: Omit<TemplateRecord, 'id' | 'updatedAt'>): Promise<TemplateRecord>
  update(id: string, record: Partial<Omit<TemplateRecord, 'id'>>): Promise<TemplateRecord>
  remove(id: string): Promise<void>
}

/** 数据源仓库契约（Phase 5 实现） */
export type { DataSourceRepository } from '@op/types/datasource'
