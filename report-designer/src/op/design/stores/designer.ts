/**
 * designer store —— 当前模板 / 选中控件 / 画布状态（《实施指南》Phase 4 先行版）
 *
 * 数据流：
 * - 画布交互（拖拽/缩放手柄）→ CanvasDesigner 事件 → 更新本 store 的模型
 * - 属性面板编辑 → 本 store 更新模型 → 同步回 CanvasDesigner
 * - 模型坐标单位 = mm（协议层），画布层 px 换算由 CanvasDesigner 负责
 */
import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import type {
  AnyControl,
  ControlType,
  LabelGridControl,
  RectControl,
  TableCell,
  TableControl,
  TextControl,
  ZoneControl,
} from '@op/types/control'
import type { GridConfig, MatchRule, PageSetup, TemplateData, WatermarkConfig } from '@op/types/template'
import { CanvasDesigner, type ViewportState } from '@op/design/canvas/CanvasDesigner'
import { createLocalRepository } from '@op/repository/local-repo'
import type { TemplateRepository } from '@op/repository/types'
import { assertTemplate } from '@op/core/spec/validator'
import { genId } from '@op/utils/id'
import { useHistoryStore } from './history'
import { useFieldCatalogStore } from './fieldCatalog'
import { useBusinessDataStore } from './businessData'
import { useImportHistoryStore } from './importHistory'
import type { FieldDef } from '@op/types/datasource'
import {
  type ColumnBinding,
  type ImportColumn,
  hasEnvelopeContent,
} from '@op/design/utils/data-import'
import { useUiStore } from './ui'
import {
  clipboardHasItems,
  clipboardPayload,
  cloneControlTree,
  isSameSourceDocument,
  setControlClipboard,
  snapshotControl,
  type ControlClipboardItem,
} from '@op/design/utils/control-clipboard'
import {
  syncTableHeight,
  patchCell,
  ensureCells,
  buildDesignGrid,
  isDataTable,
  NATURAL_H,
  MIN_ROW_HEIGHT_FIXED,
} from '@op/core/layout-engine/table-cells'
import { migrateQrDisplay } from '@op/core/layout-engine/qr-scale'

/** 水印默认配置（开启后居中单个、45°、浅灰） */
export const DEFAULT_WATERMARK: WatermarkConfig = {
  enabled: false,
  text: 'OpenPrint',
  color: '#cccccc',
  fontSize: 16,
  rotation: 45,
  tile: false,
}

/** A4 纵向默认页面（§5.13 预设只活在 UI，协议存精确数字） */
const DEFAULT_PAGE: PageSetup = {
  width: 210,
  height: 297,
  unit: 'mm',
  orientation: 'portrait',
  margin: { top: 10, bottom: 10, left: 10, right: 10 },
  backgroundColor: '#ffffff',
  watermark: { ...DEFAULT_WATERMARK },
}

/** 画布网格默认配置（运行时视图状态，辅助设计，不持久化） */
const DEFAULT_GRID: GridConfig = { visible: false, sizeMm: 5, color: '#78829180' }

export const useDesignerStore = defineStore('designer', () => {
  /* ------------------------------- 状态 ------------------------------- */
  const templateName = ref('销售出库单模板')
  const pageSetup = ref<PageSetup>({ ...DEFAULT_PAGE })
  /** body 区控件模型（zone 子控件在 zones[].children 内） */
  const controls = ref<AnyControl[]>([])
  const zones = ref<ZoneControl[]>([])
  const selectedIds = ref<string[]>([])
  const dirty = ref(false)
  const lastSavedAt = ref<string | null>(null)
  /**
   * 模板匹配规则(随模板持久化)。编辑入口在 TemplateModal 的"规则"按钮;
   * 渲染时由 usePrintRender 读取以做自动选模板;此处只持有当前画布对应的规则。
   */
  const matchRules = ref<MatchRule[]>([])

  /**
   * 模板类型（后端 PrintTemplate.Category，随模板持久化）。
   * 编辑入口：顶栏「类型」按钮 / TemplateModal 的「类型」按钮。
   * 「复制模板」时随 create 一起写入新记录（副本继承类型）。
   */
  const category = ref('')

  /** 手动分页下限：物理页数至少为 N（0 = 完全由内容推导；随模板持久化） */
  const minPages = ref(0)
  /** 当前有效物理页数（由画布推导后同步，右侧页面面板展示/导航用） */
  const pageCount = ref(1)
  /** 当前查看的页码（0 起，页码导航 chips 高亮用） */
  const activePage = ref(0)

  /** 画布内核（非响应式，避免深度代理 Fabric 对象） */
  const designer = shallowRef<CanvasDesigner | null>(null)
  const viewport = ref<ViewportState>({ zoom: 1, offsetX: 0, offsetY: 0 })

  /** 平移模式只读镜像：CanvasDesigner 内部 panMode 的 Vue 化。CanvasStage 监听后
   *  同步回 uiStore.panMode，让按钮高亮态与画布真实状态一致（用户选中控件退出平移）。 */
  const panMode = computed(() => designer.value?.panModeState ?? false)

  /**
   * 模板仓库：未配置后端时默认 localStorage（主任 2026-08-08 定：
   * 一切编辑纯本地，仅手动保存才持久化；后端 http-repo 经 setRepository 注入）。
   */
  const repository = shallowRef<TemplateRepository>(createLocalRepository())
  /** 当前模板在仓库中的 id（未保存过 = null） */
  const currentTemplateId = ref<string | null>(null)
  /**
   * 当前文档实例标识（非持久化）：loadTemplate / newBlankTemplate 时重新生成。
   * 控件剪贴板用它判断「是不是在同一个模板里粘贴」（同模板 +10mm，跨模板保持原坐标）。
   */
  const docKey = ref(genId('doc'))
  /** 持久化模式：local=本地存储 / cloud=云端（顶栏徽标 + 保存提示用） */
  const backendMode = ref<'local' | 'cloud'>('local')
  /** 画布网格配置（运行时视图状态，辅助设计，不持久化） */
  const gridConfig = ref<GridConfig>({ ...DEFAULT_GRID })
  /** 页边距锁定：默认开启，正文控件限制在边距内移动（设计安全区）；关闭后可自由移动（边距仅参考线） */
  const marginLocked = ref(true)

  /**
   * 当前正在双击编辑的单元格（方案 A：HTML overlay 原生 contenteditable 编辑）。
   * 为 null 时表示无编辑。
   */
  const editingCell = ref<{ controlId: string; row: number; col: number } | null>(null)
  /**
   * 当前等待绑定字段的单元格（左键单击进入"待绑态"）。
   * 与 editingCell 互斥：高亮虚线框，点击左栏字段即写入；
   * 右键 / Esc / 失焦会自动清空。
   */
  const pendingBindCell = ref<{ controlId: string; row: number; col: number } | null>(null)
  /** 画布变换版本号：Fabric 对象移动/缩放/旋转或视口变化时自增，驱动 overlay 重算定位 */
  const canvasTick = ref(0)

  /** 手写签名弹窗开关：组件库点「签名」→ 打开弹出画板，确认后插入主画布 */
  const signatureModalOpen = ref(false)
  /** 签名从控件库拖入画布时的落点（mm）；点击插入时为 null，回落到默认位置 */
  const pendingSignatureDrop = ref<{ leftMm: number; topMm: number } | null>(null)

  function openCellEditor(controlId: string, row: number, col: number): void {
    editingCell.value = { controlId, row, col }
    // 进入属性编辑 → 退出待绑态（互斥）
    if (pendingBindCell.value) pendingBindCell.value = null
  }
  function closeCellEditor(): void {
    editingCell.value = null
  }

  /** 进入待绑态：左键单击单元格 / 字段拖拽落到 canvas 时调用 */
  function setPendingBind(controlId: string, row: number, col: number): void {
    pendingBindCell.value = { controlId, row, col }
    // 进入待绑态 → 退出属性编辑（互斥）
    if (editingCell.value) closeCellEditor()
  }
  /** 退出待绑态：Esc / 点击别处 / 字段已绑 / 主动取消 */
  function closePendingBind(): void {
    pendingBindCell.value = null
  }
  /**
   * 把字段路径绑到指定单元格：contentType=variable，写 field，清 text/expression。
   * 用于拖拽绑定 + 待绑态点击绑定两个入口。
   *
   * 校验：
   * - 控件存在且是表格
   * - 不在 grid 边界外（patchCell 内部不会越界，但 row/col 越界则不写）
   * - 明细单元格绑了主表字段（标量）不阻断，但写一条 warning 提示用户（语义可能错）
   */
  function bindFieldToCell(controlId: string, row: number, col: number, path: string): void {
    const current = findControl(controlId)
    if (!current || current.type !== 'table') return
    const table = current as TableControl
    const grid = (table as unknown as { cells?: TableCell[][] }).cells
    if (!Array.isArray(grid) || row < 0 || col < 0 || row >= grid.length || col >= (grid[0]?.length ?? 0)) return
    // Plan B 步骤 2/5：拖字段绑到单元格**只写 segments**（单源） + 清老字段
    // 老 contentType/field 字段保留作为 v1 UI 状态（cellMode 派生用），但 segments 是唯一真源
    const next = patchCell(table, row, col, {
      segments: [{ kind: 'field', path }],
      text: undefined,
      field: undefined,
      expression: undefined,
      binding: undefined,
      value: undefined,
    } as Partial<TableCell>)
    // 走 updateControl：自带 history.push + 画布同步
    updateControl(controlId, next)
    // 绑完即退出待绑态
    pendingBindCell.value = null
  }
  function bumpCanvasTick(): void {
    canvasTick.value++
  }

  /**
   * 判定 store 中的 cells 是否需要用 Fabric 内存的 info.control 进行物化。
   * 仅当 store 里 cells 缺失（老模板首次打开）或与 grid 维度不匹配时才需要；
   * 否则 info.control 是从 Fabric.this.cells 浅引用读的，整张覆盖会把用户
   * 刚刚在 textarea 里删掉的 segments/field 复活。
   *
   * 不在首次之外的 cell click 里反向覆盖 store，是修复"重新点击单元格复活旧字段"bug 的关键。
   */
  function needsCellsMaterialize(id: string, infoControl: TableControl): boolean {
    const current = findControl(id) as TableControl | undefined
    if (!current) return false
    const ensured = ensureCells(current)
    // ensureCells 在 cells 已匹配 grid 时返回与 current 不同引用的对象（重算 headerRows 等派生字段），
    // 但 cells 引用不变。判断"是否需要替换 cells"要看 ensureCells 前后 cells 引用是否相同：
    return ensured.cells !== current.cells || current.cells === undefined
  }

  /** 打开手写签名弹窗 */
  function openSignaturePad(): void {
    signatureModalOpen.value = true
  }
  /** 关闭手写签名弹窗 */
  function closeSignaturePad(): void {
    signatureModalOpen.value = false
    pendingSignatureDrop.value = null
  }

  /* ------------------------------ computed ----------------------------- */
  const selectedControl = computed<AnyControl | null>(() => {
    const id = selectedIds.value[0]
    if (!id) return null
    return findControl(id) ?? null
  })

  const saveStateText = computed(() =>
    dirty.value ? '未保存' : lastSavedAt.value ? `已保存 ${lastSavedAt.value}` : '已保存',
  )

  /* ------------------------------- 查找 -------------------------------- */

  function findControl(id: string): AnyControl | undefined {
    const inBody = controls.value.find((c) => c.id === id)
    if (inBody) return inBody
    // 标签网格首卡子组件（画布可选中/编辑，属性面板路由到子组件）
    for (const g of controls.value) {
      if (g.type === 'labelgrid') {
        const child = (g as LabelGridControl).children.find((c) => c.id === id)
        if (child) return child
      }
    }
    for (const z of zones.value) {
      if (z.id === id) return z
      const child = z.children.find((c) => c.id === id)
      if (child) return child
    }
    return undefined
  }

  /**
   * 查找指定控件所属的 LabelGrid 宿主(仅直系,不支持嵌套)。
   *
   * 优先 `childOf` 字段(添加进 LabelGrid 时已写,见 line 711);失败回退遍历
   * `controls.value`(用于控件还没被 addControlIntoLabelGrid 处理的边界,以及
   * 第三方/老模板 JSON 直接加载的场景)。
   *
   * 用于 binding picker 在「首卡子控件 → row.* 字段」上下文里展示派生选项
   * (VariableModal.rowScopedFields)。
   *
   * @returns LabelGrid 控件本体;不属于任何网格时返回 null
   */
  function findAncestorLabelGrid(controlId: string): LabelGridControl | null {
    if (!controlId) return null
    // 路径 1:childOf 直查(快路径,O(1))
    const byChildOf = controls.value.find((c) => c.id === controlId)?.childOf
    if (byChildOf) {
      const host = controls.value.find((c) => c.id === byChildOf)
      if (host && host.type === 'labelgrid') return host as LabelGridControl
    }
    // 路径 2:遍历兜底(覆盖老模板或被直接编辑的场景)
    for (const g of controls.value) {
      if (g.type !== 'labelgrid') continue
      if ((g as LabelGridControl).children?.some((ch) => ch.id === controlId)) {
        return g as LabelGridControl
      }
    }
    return null
  }

  function replaceControl(updated: AnyControl): void {
    const i = controls.value.findIndex((c) => c.id === updated.id)
    if (i >= 0) {
      controls.value[i] = updated
      return
    }
    // 标签网格首卡子组件：替换所属网格 children 中的对应项
    for (let gi = 0; gi < controls.value.length; gi++) {
      const g = controls.value[gi]!
      if (g.type !== 'labelgrid') continue
      const grid = g as LabelGridControl
      const ci = (grid.children ?? []).findIndex((c) => c.id === updated.id)
      if (ci >= 0) {
        const next = (grid.children ?? []).slice()
        next[ci] = updated
        controls.value[gi] = { ...grid, children: next }
        return
      }
    }
    for (const z of zones.value) {
      if (z.id === updated.id && updated.type === 'zone') {
        const zi = zones.value.findIndex((x) => x.id === z.id)
        zones.value[zi] = updated as ZoneControl
        return
      }
      const ci = z.children.findIndex((c) => c.id === updated.id)
      if (ci >= 0) {
        z.children[ci] = updated
        return
      }
    }
  }

  /* ----------------------------- 画布挂载 ------------------------------ */

  function attachCanvas(el: HTMLCanvasElement, container: HTMLElement): void {
    const d = new CanvasDesigner()
    d.init(el, container, {
      onSelectionChange: (ids) => {
        selectedIds.value = ids
        // 选中切走 → 退出单元格编辑，避免 overlay 抢走画布指针
        if (editingCell.value && !ids.includes(editingCell.value.controlId)) closeCellEditor()
        // 选中切走 → 退出待绑态（避免虚线框挂在不可见表上）
        if (pendingBindCell.value && !ids.includes(pendingBindCell.value.controlId)) closePendingBind()
      },
      onObjectModified: (newControl) => {
        const old = findControl(newControl.id)
        let next = newControl
        // ★ 2026-10-28 行高压缩：fixed 模式数据表拖上下边框 → 从拖拽后高度反推
        //   rowHeight（表头/静态尾行保持 NATURAL_H 不压缩，余下均分给数据行），
        //   再 syncTableHeight 让控件高度 = 各行高之和（所见即所得）。
        //   旧逻辑只 replaceControl：拖小被 silent watch 撑回 sum(naturalH)，拖大则
        //   rowHeight 不变 → 高度反推无意义。布局网格 / auto 模式保持现状。
        const tc = next as TableControl
        if (
          tc.type === 'table' &&
          isDataTable(tc) &&
          tc.options?.rowHeightMode === 'fixed' &&
          tc.height
        ) {
          const grid = buildDesignGrid(tc)
          const headerStatic = grid.headerRows + grid.staticRows
          const dataRows = grid.rowCount - headerStatic
          if (dataRows > 0) {
            const userH = (tc.height - headerStatic * NATURAL_H) / dataRows
            const rowHeight = Math.max(MIN_ROW_HEIGHT_FIXED, userH)
            tc.options = { ...tc.options, rowHeight }
            next = syncTableHeight(tc)
          }
        }
        replaceControl(next)
        // 页眉/页脚拖拽改高后，正文区起点平移 → 重放正文控件
        if (next.type === 'zone') reflowBody()
        if (old) {
          const history = useHistoryStore()
          history.push({
            undo: () => {
              replaceControl(old)
              designer.value?.updateControl(old)
            },
            redo: () => {
              replaceControl(next)
              designer.value?.updateControl(next)
            },
            description: `移动/缩放 ${next.type}`,
          })
        }
        dirty.value = true
      },
      onViewportChange: (vp) => {
        viewport.value = vp
      },
      onTransformTick: () => {
        canvasTick.value++
      },
      onPageCountChange: (count) => {
        pageCount.value = count
        if (activePage.value >= count) activePage.value = Math.max(0, count - 1)
      },
      onCellEdit: (info) => {
        // ★ 仅在 cells 缺失或与 grid 不匹配时物化（旧模板首次打开等场景）。
        //   否则无条件 updateControlSilent 会把 Fabric 内存里的 this.cells
        //   整张反向写回 store —— 即使用户刚刚在 textarea 里删了字段，
        //   store.cell.segments=[] / cell.field=undefined 也会被 info.control
        //   （来自 Fabric）覆盖，触发"重新点击单元格复活旧字段"的 bug。
        //   派生数据，不入撤销栈、不标脏。
        if (needsCellsMaterialize(info.controlId, info.control as TableControl)) {
          updateControlSilent(info.controlId, info.control as AnyControl)
        }
        openCellEditor(info.controlId, info.row, info.col)
      },
      onCellPendingBind: (info) => {
        // ★ 同 onCellEdit：仅物化时走 updateControlSilent
        if (needsCellsMaterialize(info.controlId, info.control as TableControl)) {
          updateControlSilent(info.controlId, info.control as AnyControl)
        }
        setPendingBind(info.controlId, info.row, info.col)
      },
      onLabelGridEdit: (controlId) => {
        // 右键标签网格 → 打开底部属性快速面板。targetId 显式记录,
        // 切换选中控件不关闭(数据仍归属最初右键的 grid); 控件被删/ Esc 由面板 watch + useHotkey 触发 close。
        useUiStore().openLabelGridQuickPanel(controlId)
      },
      onCanvasTextEdited: (info) => {
        // ★ 画布文本编辑退出反向同步（修修复：attachCanvasTextListener 此前零调用方）
        // store.segments 引用变 → 右侧 ContentValueEditor 的 watch(props.segments)
        // 触发回填 textarea → 画布与右侧保持一致。
        const cur = findControl(info.controlId) as TextControl | undefined
        if (!cur) return
        // 仅在 segments 真的变了时走 updateControl（避免画布 applyControlProps 触发
        // 后续 watch 路径里的"反向同步"竞争：保留 _origDisplayText 基线）
        const curSegs = cur.segments ?? []
        if (
          curSegs.length === info.segments.length &&
          curSegs.every((s, i) => {
            const n = info.segments[i]!
            return (
              s.kind === n.kind &&
              (s.kind === 'text' ? s.value === (n as { value: string }).value : true) &&
              (s.kind === 'field' ? s.path === (n as { path: string }).path : true) &&
              (s.kind === 'expr' ? s.src === (n as { src: string }).src : true)
            )
          })
        ) {
          return
        }
        updateControl(info.controlId, { segments: info.segments } as Partial<AnyControl>)
      },
    })
    d.setPage(pageSetup.value)
    designer.value = d
    viewport.value = d.getViewportState()
    pageCount.value = d.effectivePageCount
    d.setPageBackground(pageSetup.value.backgroundColor ?? '#ffffff')
    d.setWatermark(pageSetup.value.watermark)
    // ★ Bug1 历史对象恢复：旧版 clampToContentArea 在 X 方向叠加了 pageTop，
    //   把第 2 页及以后控件的 left 钳到异常位置（偶发"绑定后拖不动"的根因之一——
    //   控件本身是好的，但内存里 Fabric 对象的 left 已被旧版本写脏，aCoords 跟着
    //   偏移到画布边缘外，hit-test 自然不命中）。
    //   attachCanvas 末尾强制把所有正文控件走一遍修复后的钳制逻辑，把脏对象
    //   重新对齐到当前所在页的内容区，避免用户手动操作恢复。
    if (marginLocked.value) d.setMarginLocked(true)
  }

  function detachCanvas(): void {
    designer.value?.dispose()
    designer.value = null
  }

  /* ----------------------------- 控件操作 ------------------------------ */

  /** 从控件库拖入：在给定位置（相对内容区 mm）创建控件；init 允许控件库注入额外初始属性（如圆形 shape） */
  function addControlOfType(
    type: ControlType,
    at: { leftMm: number; topMm: number },
    init?: Partial<AnyControl>,
    zoneHostId?: string,
    /**
     * 工厂级初始化(Step 2 Commit 8):透传给 createDefaultControl 的 init 参数。
     * 仅 labelgrid 在 mode='appendix' 时消费;其它控件忽略。
     */
    factoryInit?: Parameters<typeof createDefaultControl>[2],
  ): void {
    const base = createDefaultControl(type, at, factoryInit)
    if (!base) return
    let control = init ? ({ ...base, ...init } as AnyControl) : base
    // 圆形默认正圆：确保外接框为正方形（宽=高），避免默认矩形尺寸导致椭圆
    if (control.type === 'rect' && (control as RectControl).shape === 'circle') {
      const r = control as RectControl
      if (r.width !== r.height) {
        const size = Math.max(r.width, r.height)
        r.width = size
        r.height = size
      }
    }
    // 表格：控件高度 = 行高之和（所见即所得）。覆盖默认 60mm 或拖入时 init.height；
    // 布局网格同样适用 —— 用户设 designRows=0 后画布框必须收紧到自然占位高度，否则下方空 50mm 假正文
    if (control.type === 'table') {
      const synced = syncTableHeight(control as TableControl)
      if (synced !== control) control = synced as unknown as AnyControl
    }
    if (control.type === 'zone') {
      // 拖入页眉/页脚区域控件本身
      if (zones.value.some((z) => z.zone === control.zone)) {
        selectControl(zones.value.find((z) => z.zone === control.zone)!.id)
        return
      }
      zones.value.push(control)
      designer.value?.addControl(control)
    } else if (zoneHostId) {
      // 拖入页眉/页脚区域内的子控件
      const host = zones.value.find((z) => z.id === zoneHostId)
      if (host) {
        host.children.push(control)
        designer.value?.addControl(control, { zoneHostId })
      } else {
        // zone 已不存在，降级到 body
        controls.value.push(control)
        designer.value?.addControl(control)
      }
    } else {
      controls.value.push(control)
      designer.value?.addControl(control)
    }
    // 撤销 = 删除此控件
    const history = useHistoryStore()
    const createdId = control.id
    const hostId = zoneHostId
    history.push({
      undo: () => removeControl(createdId),
      redo: () => {
        const c = findControl(createdId) ?? control
        if (!findControl(createdId)) {
          if (c.type === 'zone') zones.value.push(c as ZoneControl)
          else if (hostId) {
            const host = zones.value.find((z) => z.id === hostId)
            host?.children.push(c)
          } else controls.value.push(c)
        }
        designer.value?.addControl(c, { zoneHostId: hostId })
      },
      description: `添加 ${control.type}`,
    })
    dirty.value = true
  }

  /**
   * 导入数据 → 注册为 clientDb 风格的数据源,字段进字段树由用户拖到模板。
   *
   * 语义(2026-10-08 用户反馈:旧 importTable 自动建表格+自动绑列违背"数据/模板解耦"心智;
   *       2026-10-09 反馈:不要丢掉 Header/Footer 字段):
   * - envelope 来自 parseDataFile,业务信封场景直接保留原始 {Header, ReportItems, Footer},
   *   顶层数组场景已经包成 {ReportItems: rows} —— introspectJson 两种都吃,
   *   字段路径形如 `ReportItems[].Item` / `Header.ReportNo`(与 clientDb / 后端 catalog 一致)
   * - 同一份 envelope 作为 businessData.data 喂给预览,渲染时直接解析 `{{ReportItems[].xxx}}` / `{{Header.ReportNo}}`
   * - 列标题改名 → 透传为字段 label(introspectJson existingFields 保留语义)
   * - 不创建任何 TableControl;不写 history;画布保持原样
   * - activeSourceId 切到本次导入的 sourceId(独立时间戳,不会与上次冲突)
   *
   * 【2026-11-16】第三种合法形态:纯标量根对象 `{a:1,b:'x'}`(无明细行、无表头对象)。
   *   此时 columnBinding = { tableId:'__root__', pathPrefix:'' },列 key 是裸字段名,
   *   与 introspect-json 的 __root__ 表(path 也是裸键名)逐字对齐,渲染侧直接
   *   `{{a}}` / `{{b}}` 取值。⚠ header/root 模式下调用方**必须**透传 columnBinding
   *   (来自 parseDataFile),省略会退回下面 'ReportItems[].' 默认值,改名静默失效。
   *
   * 设计意图:数据与模板彻底解耦,模板复用更灵活;代价是用户必须主动把字段拖到模板/表格。
   * 旧 __embedded__ 内嵌表格入口(自动建表)已删除,见 git 历史 commit。
   *
   * @returns 注入统计 { sourceId, fieldCount, recordCount }
   */
  function importAsFieldSource(payload: {
    columns: ImportColumn[]
    records: Array<Record<string, unknown>>
    envelope: Record<string, unknown>
    sourceName?: string
    /** 列归属(前缀)。2026-10-21 新增:以前这里写死 'ReportItems[].',导致明细数组
     *  真叫 dataSource / listData 的文件列改名全部静默失效(实测命中 0/29、0/54)。 */
    columnBinding?: ColumnBinding
  }): { sourceId: string; fieldCount: number; recordCount: number } {
    const records = payload.records
    // ★ 2026-10-21:rows 为空不再等于「没东西可导入」。
    //   {Header:{...}} 这种单实体单据(秤具标识卡)本来就没有明细行,判据必须是
    //   「rows 空 且 envelope 里也没有可绑定的字段」。后者才是真的删光了。
    // ★ 2026-11-16:纯标量根对象 {a:1,b:'x'} 同样放行(hasEnvelopeContent 认可标量)。
    if (records.length === 0 && !hasEnvelopeContent(payload.envelope)) {
      throw new Error('没有可导入的数据行(可能全部被删除),且信封里也没有任何可绑定的字段')
    }
    if (!payload.envelope || typeof payload.envelope !== 'object') {
      throw new Error('envelope 缺失,无法推导字段目录')
    }

    const catalog = useFieldCatalogStore()
    const biz = useBusinessDataStore()

    // 1) sourceId: 每次导入独立 id,避免与上一次注入冲突;
    //    sourceName: 文件名去后缀,作为数据源展示名
    const sourceId = `imported-${Date.now()}`
    const displayName =
      payload.sourceName?.replace(/\.[^.]+$/, '').trim() || '导入数据'

    // 2) 列改名 → 透传为 label: 把 `{<pathPrefix><key>: label}` 当作 existingFields
    //    喂给 introspectJson,标注优先,新字段也能拿到 title 改名
    //    ⚠ 前缀必须来自 payload.columnBinding(= 文件里明细数组的真实键名),
    //      不能写死 'ReportItems[].' —— introspect-json 用的是真实 topKey
    //      (introspect-json.ts: `${topKey}[].`),写死会让两边命名空间错开、
    //      existingByPath 查不中 → label 静默回落成 key,改名无声失败。
    const binding: ColumnBinding = payload.columnBinding ?? {
      tableId: 'ReportItems',
      pathPrefix: 'ReportItems[].',
    }
    const existingFields: FieldDef[] = payload.columns
      .filter((c) => c.key)
      .map<FieldDef>((c) => ({
        path: `${binding.pathPrefix}${c.key}`,
        label: c.title?.trim() || c.key,
        type: 'string',
        tableId: binding.tableId,
        group: '字段',
        sort: 0,
      }))

    // 3) envelope 直接喂 introspectJson(支持业务信封的 Header/ReportItems/Footer 全内省)
    const fieldCount = catalog.injectFromJson(payload.envelope, {
      sourceId,
      sourceName: displayName,
      existingFields,
    })

    // 4) 业务数据同步:同一份 envelope,渲染时 resolveBinding 走 ReportItems[].xxx / Header.xxx
    biz.setFromMatcher(payload.envelope)

    // 5) 写入本地导入历史(localStorage LRU 20)
    //    - 让用户切换其他数据源后,还能在 dropdown 切回这份
    //    - 刷新页面后由 fieldCatalog.init() 调 importHistory.restoreInjections() 重建字段目录
    //    - 不阻塞主流程:localStorage 写入失败只 console.warn
    useImportHistoryStore().add({
      sourceId,
      sourceName: displayName,
      envelope: payload.envelope,
      fieldCount,
      recordCount: records.length,
      importedAt: Date.now(),
    })

    return { sourceId, fieldCount, recordCount: records.length }
  }

  /** 插入页眉/页脚区域控件（§5.14：单例，重复点击聚焦已有色带） */
  function addZone(zone: 'header' | 'footer'): void {
    const existing = zones.value.find((z) => z.zone === zone)
    if (existing) {
      selectControl(existing.id)
      return
    }
    const control: ZoneControl = {
      id: genId('zone'),
      type: 'zone',
      zone,
      left: 0,
      top: 0,
      width: pageSetup.value.width,
      height: zone === 'header' ? 20 : 14,
      zoneHeight: zone === 'header' ? 20 : 14,
      repeat: true,
      printable: true,
      children: [],
    }
    zones.value.push(control)
    designer.value?.addControl(control)
    // 撤销 = 删除 zone
    const history = useHistoryStore()
    const zoneId = control.id
    history.push({
      undo: () => removeControl(zoneId),
      redo: () => {
        if (!zones.value.some((z) => z.id === zoneId)) zones.value.push(control)
        designer.value?.addControl(control)
      },
      description: `添加${zone === 'header' ? '页眉' : '页脚'}`,
    })
    dirty.value = true
  }

  /* --------------------------- 标签网格（多列重复） --------------------------- */

  /** 当前选中是否可以「转为标签网格」：至少 1 个正文控件，且不含 zone / 已有网格 */
  const canMakeLabelGrid = computed(() => {
    const picked = selectedIds.value
      .map((id) => controls.value.find((c) => c.id === id))
      .filter((c): c is AnyControl => !!c)
    return (
      picked.length > 0 &&
      picked.length === selectedIds.value.length &&
      picked.every((c) => c.type !== 'zone' && c.type !== 'labelgrid')
    )
  })

  /**
   * 把选中的一组控件「转为标签网格」（一张纸平铺 N 张标签的核心入口）。
   *
   * 选中的控件被当作**一张卡片模板**：坐标归一到包围盒左上角写进 children，
   * 原控件从正文移除，替换为一个 labelgrid。标签网格是纯布局组件，不带数据源；
   * 列数按内容区宽度自动铺满，行数按剩余高度铺满（渲染期多行会自动继续跨页）。
   */
  function convertSelectionToLabelGrid(): string | null {
    const ids = [...selectedIds.value]
    const picked = ids
      .map((id) => controls.value.find((c) => c.id === id))
      .filter((c): c is AnyControl => !!c && c.type !== 'zone' && c.type !== 'labelgrid')
    if (picked.length === 0) return null

    const r1 = (n: number): number => Math.round(n * 10) / 10
    const minLeft = r1(Math.min(...picked.map((c) => c.left)))
    const minTop = r1(Math.min(...picked.map((c) => c.top)))
    const maxRight = r1(Math.max(...picked.map((c) => c.left + c.width)))
    const maxBottom = r1(Math.max(...picked.map((c) => c.top + c.height)))
    const cardWidth = Math.max(1, r1(maxRight - minLeft))
    const cardHeight = Math.max(1, r1(maxBottom - minTop))

    const snapshot = JSON.parse(JSON.stringify(picked)) as AnyControl[]
    const children = snapshot.map((c) => ({
      ...c,
      left: r1(c.left - minLeft),
      top: r1(c.top - minTop),
    }))

    const gap = 3
    const ps = pageSetup.value
    const contentWidth = Math.max(1, ps.width - ps.margin.left - ps.margin.right)
    const contentHeight = Math.max(1, ps.height - ps.margin.top - ps.margin.bottom)
    const columns = Math.max(1, Math.floor((contentWidth - minLeft + gap) / (cardWidth + gap)))
    const rows = Math.max(1, Math.floor((contentHeight - minTop + gap) / (cardHeight + gap)))

    const grid: LabelGridControl = {
      id: genId('lgrid'),
      type: 'labelgrid',
      left: minLeft,
      top: minTop,
      width: r1(cardWidth * columns + gap * (columns - 1)),
      height: r1(cardHeight * rows + gap * (rows - 1)),
      printable: true,
      columns,
      gapX: gap,
      gapY: gap,
      cardWidth,
      cardHeight,
      children,
      name: `标签网格（${columns} 列）`,
    }

    // 移除原控件 → 插入网格
    for (const c of picked) {
      const i = controls.value.findIndex((x) => x.id === c.id)
      if (i >= 0) controls.value.splice(i, 1)
      designer.value?.removeControl(c.id)
    }
    controls.value.push(grid)
    designer.value?.addControl(grid)
    selectControl(grid.id)
    dirty.value = true

    const history = useHistoryStore()
    history.push({
      undo: () => {
        const i = controls.value.findIndex((x) => x.id === grid.id)
        if (i >= 0) controls.value.splice(i, 1)
        designer.value?.removeControl(grid.id)
        for (const c of snapshot) {
          if (!findControl(c.id)) controls.value.push(c)
          designer.value?.addControl(c)
        }
        selectedIds.value = snapshot.map((c) => c.id)
      },
      redo: () => {
        for (const c of snapshot) {
          const i = controls.value.findIndex((x) => x.id === c.id)
          if (i >= 0) controls.value.splice(i, 1)
          designer.value?.removeControl(c.id)
        }
        if (!findControl(grid.id)) controls.value.push(grid)
        designer.value?.addControl(grid)
        selectControl(grid.id)
      },
      description: '转为标签网格',
    })
    return grid.id
  }

  /**
   * 命中检测：点 (x,y)（相对内容区 mm）落在某个 labelgrid 容器内则返回其 id。
   * 用于「把控件拖进标签网格首卡」交互——容器即模板，落点决定子组件在首卡中的位置。
   */
  function hitLabelGridContainer(x: number, y: number): string | null {
    for (const c of controls.value) {
      if (c.type !== 'labelgrid') continue
      const g = c as LabelGridControl
      const left = g.left ?? 0
      const top = g.top ?? 0
      const right = left + (g.width ?? 0)
      const bottom = top + (g.height ?? 0)
      if (x >= left && x <= right && y >= top && y <= bottom) return g.id
    }
    return null
  }

  /** 写回某 labelgrid 的 children 并同步画布（网格位图 + 首卡子对象增删/重定位；不单独记历史，由调用方包 undo/redo） */
  function setLabelGridChildren(gridId: string, children: AnyControl[]): void {
    const i = controls.value.findIndex((c) => c.id === gridId)
    if (i < 0) return
    const updated = { ...(controls.value[i] as LabelGridControl), children }
    controls.value.splice(i, 1, updated)
    const obj = designer.value?.getControlById(gridId) as unknown as
      | { applyControlProps: (c: AnyControl) => void }
      | undefined
    obj?.applyControlProps(updated)
    // 首卡子组件以真实 Fabric 对象呈现：新增/更新/删除三向同步
    designer.value?.syncGridChildren(updated)
    dirty.value = true
  }

  /**
   * 把控件库拖入的控件作为「首卡子组件」加入标签网格：
   * 落点（内容区 mm）换算为首卡相对坐标写进 children，其余卡片在渲染 / 导出时由
   * expandLabelGrids 自动复制。即「设计第一张 = 设计全部」，预览 / 打印 1:1 复刻。
   */
  function addControlIntoLabelGrid(
    gridId: string,
    type: ControlType,
    atAbsolute: { leftMm: number; topMm: number },
    init?: Partial<AnyControl>,
  ): void {
    const cur = controls.value.find((c) => c.id === gridId) as LabelGridControl | undefined
    if (!cur) return
    // ★ appendix 模式首卡 children 完全可编辑(与 standard 一致),不再拒绝添加
    const cardLeft = Math.max(0, atAbsolute.leftMm - (cur.left ?? 0))
    const cardTop = Math.max(0, atAbsolute.topMm - (cur.top ?? 0))
    let child = createDefaultControl(type, { leftMm: cardLeft, topMm: cardTop })
    if (!child) return
    if (init) child = { ...child, ...init } as AnyControl
    // 标记归属：作为所属网格的首卡子组件（画布对象 childOf + 模型 childOf 一致）
    child.childOf = gridId
    // 圆形默认正圆：宽 = 高
    if (child.type === 'rect' && (child as RectControl).shape === 'circle') {
      const r = child as RectControl
      if (r.width !== r.height) {
        const size = Math.max(r.width, r.height)
        r.width = size
        r.height = size
      }
    }
    // 表格：高度跟随行高之和（所见即所得）；布局网格 designRows=0 时画布框也要收紧
    if (child.type === 'table') {
      const synced = syncTableHeight(child as TableControl)
      if (synced !== child) child = synced as unknown as AnyControl
    }
    const prev = cur.children ?? []
    const next = [...prev, child]
    setLabelGridChildren(gridId, next)
    const history = useHistoryStore()
    history.push({
      undo: () => setLabelGridChildren(gridId, prev),
      redo: () => setLabelGridChildren(gridId, next),
      description: '添加组件到标签网格首卡',
    })
    selectControl(gridId)
  }

  /** 删除首卡中的某个子组件 */
  function removeLabelGridChild(gridId: string, childId: string): void {
    const cur = controls.value.find((c) => c.id === gridId) as LabelGridControl | undefined
    if (!cur) return
    // ★ appendix 模式首卡 children 完全可编辑(与 standard 一致),不再拒绝删除
    const prev = cur.children ?? []
    const next = prev.filter((c) => c.id !== childId)
    if (next.length === prev.length) return
    setLabelGridChildren(gridId, next)
    const history = useHistoryStore()
    history.push({
      undo: () => setLabelGridChildren(gridId, prev),
      redo: () => setLabelGridChildren(gridId, next),
      description: '删除标签网格子组件',
    })
  }

  /** 清空首卡内容（删除所有 children） */
  function clearLabelGridChildren(gridId: string): void {
    const cur = controls.value.find((c) => c.id === gridId) as LabelGridControl | undefined
    if (!cur || (cur.children?.length ?? 0) === 0) return
    // ★ appendix 模式首卡 children 完全可编辑(与 standard 一致),不再拒绝清空
    const prev = cur.children ?? []
    setLabelGridChildren(gridId, [])
    const history = useHistoryStore()
    history.push({
      undo: () => setLabelGridChildren(gridId, prev),
      redo: () => setLabelGridChildren(gridId, []),
      description: '清空标签网格首卡',
    })
  }

  /** 属性面板编辑：更新模型并同步画布 */
  function updateControl(id: string, patch: Partial<AnyControl>): void {
    const current = findControl(id)
    if (!current) return
    const old = JSON.parse(JSON.stringify(current)) as AnyControl // 深拷贝旧状态
    let merged = { ...current, ...patch, id: current.id, type: current.type } as AnyControl
    // 表格：控件高度跟随行高之和（画布包围盒 = 渲染尺寸，所见即所得）；布局网格 designRows=0 时也要收紧
    if (merged.type === 'table') {
      const synced = syncTableHeight(merged as TableControl)
      if (synced !== merged) merged = synced as unknown as AnyControl
    }
    replaceControl(merged)
    designer.value?.updateControl(merged)
    // 页眉/页脚高度变化 → 正文区起点平移，重放正文控件保持所见即所得
    if (merged.type === 'zone') reflowBody()
    const history = useHistoryStore()
    history.push({
      undo: () => {
        replaceControl(old)
        designer.value?.updateControl(old)
        if (selectedIds.value.includes(id)) selectedIds.value = [id]
      },
      redo: () => {
        replaceControl(merged)
        designer.value?.updateControl(merged)
      },
      description: `编辑 ${current.type}`,
    })
    dirty.value = true
  }

  /**
   * 静默更新：只同步模型与画布，**不入撤销栈、不标脏**。
   * 仅用于派生数据物化（如首次双击表格时把列配置展开成 cells 网格），
   * 用户可感知的编辑一律走 updateControl。
   */
  function updateControlSilent(id: string, patch: Partial<AnyControl>): void {
    const current = findControl(id)
    if (!current) return
    let merged = { ...current, ...patch, id: current.id, type: current.type } as AnyControl
    // 表格：控件高度跟随行高之和（画布包围盒 = 渲染尺寸，所见即所得）；布局网格 designRows=0 时也要收紧
    if (merged.type === 'table') {
      const synced = syncTableHeight(merged as TableControl)
      if (synced !== merged) merged = synced as unknown as AnyControl
    }
    replaceControl(merged)
    designer.value?.updateControl(merged)
  }

  /**
   * 页眉/页脚高度或页边距变化后，按模型重放正文控件位置。
   * 正文控件模型 top 不变（相对正文区），仅画布绝对 y 随正文区起点平移，保持与渲染端 WYSIWYG。
   */
  function reflowBody(): void {
    for (const c of controls.value) designer.value?.updateControl(c)
  }

  function removeControl(id: string): void {
    // 标签网格首卡子组件：从所属网格 children 移除（syncGridChildren 会一并删画布对象）
    const hostGrid = controls.value.find(
      (c) => c.type === 'labelgrid' && (c as LabelGridControl).children?.some((ch) => ch.id === id),
    )
    if (hostGrid) {
      const grid = hostGrid as LabelGridControl
      const child = grid.children?.find((c) => c.id === id)
      if (!child) return
      const prev = (grid.children ?? []).slice()
      const next = prev.filter((c) => c.id !== id)
      setLabelGridChildren(grid.id, next)
      if (selectedIds.value.includes(id)) selectedIds.value = []
      const history = useHistoryStore()
      history.push({
        undo: () => setLabelGridChildren(grid.id, prev),
        redo: () => setLabelGridChildren(grid.id, next),
        description: `删除 ${child.type}`,
      })
      dirty.value = true
      return
    }
    const current = findControl(id)
    if (!current) return
    if (editingCell.value?.controlId === id) closeCellEditor()
    const old = JSON.parse(JSON.stringify(current)) as AnyControl
    let zoneHostId: string | undefined
    const i = controls.value.findIndex((c) => c.id === id)
    if (i >= 0) controls.value.splice(i, 1)
    else {
      for (const z of zones.value) {
        const ci = z.children.findIndex((c) => c.id === id)
        if (ci >= 0) { zoneHostId = z.id; z.children.splice(ci, 1); break }
      }
      const zi = zones.value.findIndex((z) => z.id === id)
      if (zi >= 0) zones.value.splice(zi, 1)
    }
    designer.value?.removeControl(id)
    if (selectedIds.value.includes(id)) selectedIds.value = []
    const history = useHistoryStore()
    // 撤销 = 重新添加（含 zone 宿主归属）
    const hostId = zoneHostId
    history.push({
      undo: () => {
        if (old.type === 'zone') zones.value.push(old as ZoneControl)
        else controls.value.push(old)
        designer.value?.addControl(old, { zoneHostId: hostId })
      },
      redo: () => {
        const idx = controls.value.findIndex((c) => c.id === id)
        if (idx >= 0) controls.value.splice(idx, 1)
        designer.value?.removeControl(id)
      },
      description: `删除 ${current.type}`,
    })
    dirty.value = true
  }

  /** 调整正文控件层级（解决组件相互覆盖）：dir='up' 上移一层（更靠前/更可见），'down' 下移一层 */
  function moveControl(id: string, dir: 'up' | 'down'): void {
    const i = controls.value.findIndex((c) => c.id === id)
    if (i < 0) return
    const j = dir === 'up' ? i + 1 : i - 1
    if (j < 0 || j >= controls.value.length) return
    const apply = (arr: AnyControl[]) => {
      controls.value = arr
      designer.value?.syncZOrder(controls.value.map((c) => c.id))
    }
    const before = controls.value.slice()
    const swapped = before.slice()
    const [moved] = swapped.splice(i, 1)
    swapped.splice(j, 0, moved!)
    apply(swapped)
    const history = useHistoryStore()
    history.push({
      undo: () => apply(before.slice()),
      redo: () => apply(swapped.slice()),
      description: `调整层级 ${dir === 'up' ? '上移' : '下移'}`,
    })
    dirty.value = true
  }

  function selectControl(id: string | null): void {
    selectedIds.value = id ? [id] : []
    designer.value?.setActiveControl(id)
  }

  /* --------------------------- 控件复制 / 粘贴 --------------------------- */

  /** 一次插入动作的成品控件（已换新 id、已确定目标区域） */
  interface PlannedInsertion {
    control: AnyControl
    zoneHostId?: string
  }

  interface CopySelectionResult {
    ok: boolean
    count: number
    skipped: number
  }

  interface PasteControlsResult {
    ok: boolean
    count: number
    skipped: number
    fallbackToBody: number
    sourceName: string | null
  }

  /** 把控件树（含标签网格 children）的全部 id 标记为「已在本次选中里处理」，避免重复计数 */
  function consumeTreeIds(control: AnyControl, consumed: Set<string>): void {
    consumed.add(control.id)
    if (control.type === 'labelgrid') {
      for (const child of (control as LabelGridControl).children ?? []) {
        consumeTreeIds(child, consumed)
      }
    }
  }

  /**
   * 收集当前选中的可复制控件（按文档顺序，保证粘贴后的 z-order 与复制前一致）。
   *
   * - body 顶层控件：整棵复制（标签网格 children 已在快照里）；
   * - 页眉 / 页脚子控件：记录 zoneType，粘贴时找目标模板同类型色带；
   * - zone 本体、标签网格卡片内的单个子控件：不支持，计入 skipped。
   */
  function collectClipboardItems(): { items: ControlClipboardItem[]; skipped: number } {
    const selected = new Set(selectedIds.value)
    const consumed = new Set<string>()
    const items: ControlClipboardItem[] = []
    let skipped = 0

    for (const c of controls.value) {
      if (selected.has(c.id)) {
        items.push({ control: snapshotControl(c) })
        consumeTreeIds(c, consumed)
        continue
      }
      if (c.type !== 'labelgrid') continue
      for (const child of (c as LabelGridControl).children ?? []) {
        if (!selected.has(child.id)) continue
        consumeTreeIds(child, consumed)
        skipped++
      }
    }

    for (const z of zones.value) {
      if (selected.has(z.id)) {
        consumed.add(z.id)
        skipped++
        continue
      }
      for (const child of z.children) {
        if (!selected.has(child.id)) continue
        items.push({ control: snapshotControl(child), zoneType: z.zone })
        consumeTreeIds(child, consumed)
      }
    }

    // 选中了但已经不存在（或不属于任何可复制区域）的残留 id
    for (const id of selected) {
      if (!consumed.has(id)) skipped++
    }
    return { items, skipped }
  }

  /**
   * 复制当前选中控件到模块级剪贴板。不标脏、不进撤销栈 —— 复制本身不修改文档。
   * 没有可复制项时保留旧剪贴板（避免一次误选把用户刚复制的内容清空）。
   */
  function copySelection(): CopySelectionResult {
    const { items, skipped } = collectClipboardItems()
    if (items.length === 0) return { ok: false, count: 0, skipped }
    setControlClipboard({
      version: 1,
      at: Date.now(),
      source: {
        templateId: currentTemplateId.value,
        templateName: templateName.value,
        docKey: docKey.value,
      },
      items,
    })
    return { ok: true, count: items.length, skipped }
  }

  /**
   * 插入一个成品控件（store 模型 + 画布 + 撤销栈各一步）。
   * zoneHostId 不存在时降级到 body（例如目标模板没有页眉 / 页脚色带）。
   */
  function insertPrebuiltControl(control: AnyControl, zoneHostId?: string): void {
    if (control.type === 'zone') return
    const host = zoneHostId ? zones.value.find((z) => z.id === zoneHostId) : undefined
    if (host) {
      host.children.push(control)
      designer.value?.addControl(control, { select: false, zoneHostId: host.id })
    } else {
      controls.value.push(control)
      designer.value?.addControl(control, { select: false })
    }

    const id = control.id
    const history = useHistoryStore()
    history.push({
      undo: () => removeControl(id),
      redo: () => {
        if (findControl(id)) return
        const stillHost = host ? zones.value.find((z) => z.id === host.id) : undefined
        if (stillHost) stillHost.children.push(control)
        else controls.value.push(control)
        designer.value?.addControl(
          control,
          stillHost ? { select: false, zoneHostId: stillHost.id } : { select: false },
        )
      },
      description: `粘贴 ${control.type}`,
    })
    dirty.value = true
  }

  /**
   * 批量插入并合并为一步撤销；完成后选中第一个新控件。
   * 必须在 beginBatch / endBatch 之间调用 insertPrebuiltControl，否则一次粘贴会拆成 N 步历史。
   */
  function insertPlanned(planned: PlannedInsertion[], description: string): void {
    if (planned.length === 0) return
    const history = useHistoryStore()
    history.beginBatch()
    try {
      for (const p of planned) insertPrebuiltControl(p.control, p.zoneHostId)
    } finally {
      history.endBatch(description)
    }
    selectControl(planned[0]!.control.id)
  }

  /** 粘贴剪贴板内容：同模板 +10mm、跨模板保持原坐标；zone 子控件找不到宿主则落到 body */
  function pasteControls(): PasteControlsResult {
    const payload = clipboardPayload.value
    if (!payload || payload.items.length === 0) {
      return { ok: false, count: 0, skipped: 0, fallbackToBody: 0, sourceName: null }
    }
    const sameDoc = isSameSourceDocument(payload.source, {
      docKey: docKey.value,
      templateId: currentTemplateId.value,
    })
    let fallbackToBody = 0
    const planned: PlannedInsertion[] = payload.items.map((item) => {
      const control = cloneControlTree(item.control)
      if (sameDoc) {
        control.left = (control.left ?? 0) + 10
        control.top = (control.top ?? 0) + 10
      }
      let zoneHostId: string | undefined
      if (item.zoneType) {
        const host = zones.value.find((z) => z.zone === item.zoneType)
        if (host) zoneHostId = host.id
        else fallbackToBody++
      }
      return { control, zoneHostId }
    })
    insertPlanned(planned, `粘贴 ${planned.length} 个控件`)
    return {
      ok: true,
      count: planned.length,
      skipped: 0,
      fallbackToBody,
      sourceName: payload.source.templateName,
    }
  }

  /**
   * 再制（Ctrl+D）：不经过剪贴板，直接克隆当前选中并偏移 10mm。
   * 与粘贴共用插入 / 历史链路，因此可撤销、会标脏（旧实现两者都缺）。
   */
  function duplicateSelection(): CopySelectionResult {
    const { items, skipped } = collectClipboardItems()
    if (items.length === 0) return { ok: false, count: 0, skipped }
    const planned: PlannedInsertion[] = items.map((item) => {
      const control = cloneControlTree(item.control)
      control.left = (control.left ?? 0) + 10
      control.top = (control.top ?? 0) + 10
      const zoneHostId = item.zoneType
        ? zones.value.find((z) => z.zone === item.zoneType)?.id
        : undefined
      return { control, zoneHostId }
    })
    insertPlanned(planned, `再制 ${planned.length} 个控件`)
    return { ok: true, count: planned.length, skipped }
  }

  const canPaste = computed(() => clipboardHasItems())
  const clipboardItemCount = computed(() => clipboardPayload.value?.items.length ?? 0)
  const clipboardSourceName = computed(
    () => clipboardPayload.value?.source.templateName ?? null,
  )

  /* ----------------------------- 保存/加载 ----------------------------- */

  /** 从画布序列化出完整 template.json（协议结构） */
  function buildTemplate(): TemplateData<AnyControl> {
    // ★ safety net:fabric 序列化只覆盖几何字段(PrintLabelGrid.toControl 已加
    // appendixTitle/maxItems/titleRepeat/pageBreak,但用户浏览器可能仍在用旧实例)。
    // 在用 synced.body 覆盖 store 前,从旧 store 备份这些"非几何配置字段"并补回去,
    // 保证面板输入永远不会因 fabric 反序列化被静默丢。
    //
    // ★ 不再写回 controls.value:PreviewPanel 的 deep watch 会因 controls.value 整体替换
    // 再次触发 doRender → buildTemplate → 覆盖 → 死循环 → 浏览器崩溃。
    // buildTemplate 是「读」语义,直接消费 merged body 出 template 即可。
    const configBackup = new Map<string, Partial<AnyControl>>()
    for (const c of controls.value) {
      if (c.type === 'labelgrid') {
        const lg = c as LabelGridControl
        configBackup.set(c.id, {
          appendixTitle: lg.appendixTitle,
          maxItems: lg.maxItems,
          titleRepeat: lg.titleRepeat,
          pageBreak: lg.pageBreak,
        })
      }
    }
    const synced = designer.value?.serialize()
    let body: AnyControl[]
    // 局部变量名避开外层 ref `zones`,否则遮蔽后 zones.value 无法被 TS 推断
    let zonesOut: ZoneControl[]
    if (synced) {
      body = synced.body.map((c) => {
        const backup = configBackup.get(c.id)
        if (!backup) return c
        if (c.type === 'labelgrid') {
          return { ...c, ...backup } as AnyControl
        }
        return c
      })
      zonesOut = synced.zones
    } else {
      body = controls.value
      zonesOut = zones.value
    }
    const zoneArr: ZoneControl[] = zonesOut
    const sections: TemplateData<AnyControl>['document']['sections'] = []
    const header = zoneArr.find((z) => z.zone === 'header')
    const footer = zoneArr.find((z) => z.zone === 'footer')
    if (header) {
      sections.push({
        type: 'header',
        height: header.zoneHeight,
        repeat: header.repeat ?? true,
        components: header.children,
      })
    }
    sections.push({ type: 'body', components: body })
    if (footer) {
      sections.push({
        type: 'footer',
        height: footer.zoneHeight,
        repeat: footer.repeat ?? true,
        components: footer.children,
      })
    }
    return {
      version: '1.0',
      document: {
        type: 'report',
        page: { ...pageSetup.value, minPages: minPages.value || undefined },
        sections,
      },
      matchRules: matchRules.value.map((r) => ({ ...r })),
    }
  }

  function markSaved(): void {
    dirty.value = false
    lastSavedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
  }

  /** 注入后端仓库（Phase 6：createHttpRepository）；mode 标记持久化模式（默认 cloud） */
  function setRepository(repo: TemplateRepository, mode: 'local' | 'cloud' = 'cloud'): void {
    repository.value = repo
    backendMode.value = mode
  }

  /** 设置画布网格（开关 / 间距）。仅运行时视图状态，应用到 SmartGuides；不标记 dirty、不持久化 */
  function setGrid(patch: Partial<GridConfig>): void {
    const next = { ...gridConfig.value, ...patch }
    if (next.sizeMm <= 0) next.sizeMm = DEFAULT_GRID.sizeMm
    gridConfig.value = next
    const d = designer.value
    if (d) {
      d.setGridVisible(next.visible)
      d.setGridSize(next.sizeMm)
      d.setGridColor(next.color)
    }
  }

  /** 设置页边距锁定：锁定=正文控件限制在边距内移动（设计安全区）；关闭=可自由移动（边距仅参考线） */
  function setMarginLocked(locked: boolean): void {
    marginLocked.value = locked
    designer.value?.setMarginLocked(locked)
  }

  /**
   * 应用页面装饰（背景色 + 水印）到画布，并标记 dirty（随模板持久化）。
   * 右栏「页面外观」各组控件改完即调此方法即时预览。
   */
  function applyPageDecoration(): void {
    const d = designer.value
    if (d) {
      d.setPageBackground(pageSetup.value.backgroundColor ?? '#ffffff')
      d.setWatermark(pageSetup.value.watermark)
    }
    dirty.value = true
  }

  /* ----------------------------- 手动分页 ----------------------------- */

  /** 设置手动分页下限（floor，最小 0）并同步画布 */
  function setMinPages(n: number): void {
    const v = Math.max(0, Math.floor(Number.isFinite(n) ? n : 0) || 0)
    minPages.value = v
    designer.value?.setManualPageCount(v)
  }

  /** 加一页：物理页数 +1（minPages = max(内容推导, 当前下限) + 1） */
  function addPage(): void {
    const d = designer.value
    const content = d?.contentPageCount ?? 1
    setMinPages(Math.max(minPages.value, content) + 1)
  }

  /** 减一页：手动下限 -1（内容推导页数仍会兜底，不会少于内容所需页数） */
  function removePage(): void {
    setMinPages(Math.max(0, minPages.value - 1))
  }

  /** 跳转到第 index 页（0 起）：滚动画布视口并把页码高亮 */
  function goToPage(index: number): void {
    const i = Math.max(0, Math.min(index, pageCount.value - 1))
    activePage.value = i
    designer.value?.scrollToPage(i)
  }

  /** 新建空白模板：清空画布与模型，currentTemplateId 归零（保存时走 create） */
  function newBlankTemplate(): void {
    closeCellEditor()
    closePendingBind()
    docKey.value = genId('doc')
    currentTemplateId.value = null
    templateName.value = '未命名模板'
    pageSetup.value = { ...DEFAULT_PAGE }
    gridConfig.value = { ...DEFAULT_GRID }
    controls.value = []
    zones.value = []
    selectedIds.value = []
    minPages.value = 0
    pageCount.value = 1
    activePage.value = 0
    matchRules.value = []
    category.value = ''
    designer.value?.clearControls()
    designer.value?.setGridVisible(false)
    designer.value?.setGridSize(DEFAULT_GRID.sizeMm)
    designer.value?.setGridColor(DEFAULT_GRID.color)
    designer.value?.setPage(pageSetup.value)
    designer.value?.setManualPageCount(0)
    designer.value?.setPageBackground(pageSetup.value.backgroundColor ?? '#ffffff')
    designer.value?.setWatermark(pageSetup.value.watermark)
    useHistoryStore().clear()
    dirty.value = false
    lastSavedAt.value = null
  }

  /**
   * 全新空白画布 + 一张 3 列 4 行空白表格（1 表头 + 3 正文行）。
   * 替换默认启动行为：每次进入设计器都从这一张「空白 3×4 报表」开始，
   * 不再自动恢复上次保存的模板（避免误打开「销售出库单示例」之类历史模板）。
   * 历史栈清空、dirty=false —— 用户首次编辑才进入 undo 路径。
   *
   * 实现：直接复用 createDefaultControl('table') 的默认配置（保证拖表格组件、初始画布
   * 三处一致），不走 addControlOfType（它会推 undo 栈，初始空白不应有这一步历史）。
   */
  function newBlankWith3x4Table(): void {
    newBlankTemplate()
    const d = designer.value
    if (!d) return
    const table = createDefaultControl('table', { leftMm: 15, topMm: 20 }) as TableControl | null
    if (!table) return
    const synced = syncTableHeight(table)
    controls.value.push(synced)
    d.addControl(synced, { select: false })
    useHistoryStore().clear()
    dirty.value = false
  }

  /** 另存为：以新名称创建一份新模板（不清空当前画布，仅复制持久化） */
  async function saveTemplateAs(name: string): Promise<{ ok: boolean; error?: string }> {
    templateName.value = name
    currentTemplateId.value = null
    return saveTemplate()
  }

  /**
   * 手动保存：序列化 → 协议校验 → 写入仓库（唯一会触发持久化的入口）。
   * 已保存过 = update，首次 = create。
   */
  async function saveTemplate(): Promise<{ ok: boolean; error?: string }> {
    try {
      if (!templateName.value.trim()) templateName.value = '未命名模板'
      const template = buildTemplate()
      assertTemplate(template)
      // 类型为空时不发该字段：UMC PUT 整行覆盖语义下空 Category 会被后端忽略（保留原值），
      // 本地仓库则避免把已有 category 覆盖成 undefined。非空时随保存一起写回/写入副本。
      const cat = category.value.trim()
      const categoryPatch = cat ? { category: cat } : {}
      if (currentTemplateId.value) {
        await repository.value.update(currentTemplateId.value, {
          name: templateName.value,
          data: template,
          matchRules: matchRules.value.map((r) => ({ ...r })),
          ...categoryPatch,
        })
      } else {
        const record = await repository.value.create({
          name: templateName.value,
          editable: true,
          deletable: true,
          data: template,
          matchRules: matchRules.value.map((r) => ({ ...r })),
          ...categoryPatch,
        })
        currentTemplateId.value = record.id
      }
      markSaved()
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  /** 加载模板到画布（启动恢复 / 打开模板共用） */
  function loadTemplate(record: {
    id: string | null
    name: string
    data: TemplateData<AnyControl>
    matchRules?: MatchRule[]
    category?: string
  }): void {
    const d = designer.value
    if (!d) return
    assertTemplate(record.data)
    closeCellEditor()
    // 待绑态指向的是旧表格单元格，切模板后该控件已销毁
    closePendingBind()
    docKey.value = genId('doc')
    const doc = record.data.document

    currentTemplateId.value = record.id
    templateName.value = record.name
    // 匹配规则：优先顶层 record.matchRules,兜底 data.matchRules,再兜底 []
    matchRules.value = (
      record.matchRules ??
      record.data.matchRules ??
      []
    ).map((r) => ({ ...r }))
    // 模板类型（Category）：随记录加载；未设置 = ''
    category.value = record.category ?? ''
    // 保留默认背景/水印，旧模板缺字段时自动回退
    pageSetup.value = {
      ...DEFAULT_PAGE,
      ...doc.page,
      backgroundColor: doc.page.backgroundColor ?? DEFAULT_PAGE.backgroundColor,
      watermark: doc.page.watermark ?? { ...DEFAULT_WATERMARK },
    }
    minPages.value = doc.page.minPages ?? 0
    d.setPage(doc.page)
    d.setManualPageCount(minPages.value)
    d.setPageBackground(pageSetup.value.backgroundColor ?? '#ffffff')
    d.setWatermark(pageSetup.value.watermark)
    d.clearControls()
    pageCount.value = d.effectivePageCount
    activePage.value = 0

    zones.value = []
    controls.value = []

    // 先建 zone（子控件需要宿主坐标）
    for (const section of doc.sections) {
      if (section.type === 'header' || section.type === 'footer') {
        const zone: ZoneControl = {
          id: genId('zone'),
          type: 'zone',
          zone: section.type,
          left: 0,
          top: 0,
          width: doc.page.width,
          height: section.height ?? 20,
          zoneHeight: section.height ?? 20,
          repeat: section.repeat ?? true,
          printable: true,
          children: [],
        }
        zones.value.push(zone)
        d.addControl(zone, { select: false })
      }
    }
    // 载入时归一化：表格控件高度 = 行高之和（画布包围盒 = 渲染尺寸，所见即所得）；
    // 数据表与布局网格都走同一逻辑（designRows=0 时画布框也收紧到自然占位高度）。
    const loadNormalize = (c: AnyControl): AnyControl => {
      const base = { ...c, id: c.id || genId() }
      if (base.type === 'table') {
        return syncTableHeight(base as TableControl) as unknown as AnyControl
      }
      // ★ PR-D:老 QR 模板 display.widthMm → scaleFactor 自动迁移
      //  在画布/PDF 渲染前完成,确保所有 consumer 看到的是规范 shape
      //  只迁移顶层 qrcode;barcode 的 widthMm/heightMm 不动;cell 段级 QR 不在此处理
      if (base.type === 'qrcode' && base.display) {
        const migrated = migrateQrDisplay(base.display)
        if (migrated !== base.display) {
          return { ...base, display: migrated } as AnyControl
        }
      }
      return base
    }

    // 再装 body 与 zone 子控件
    for (const section of doc.sections) {
      if (section.type === 'body') {
        for (const c of section.components) {
          const control = loadNormalize(c)
          controls.value.push(control)
          d.addControl(control, { select: false })
        }
      } else {
        const host = zones.value.find((z) => z.zone === section.type)
        for (const c of section.components) {
          const control = loadNormalize(c)
          host?.children.push(control)
          d.addControl(control, { select: false, zoneHostId: host?.id })
        }
      }
    }
    dirty.value = false
    selectedIds.value = []
    useHistoryStore().clear()
  }

  /**
   * 载入外部导入的模板文件：视为「尚未入库的新模板」。
   *
   * ★ 不能给 currentTemplateId 塞假 id（原实现用 `import-${Date.now()}`）：
   *   saveTemplate 只要看到非空 id 就走 repository.update(假 id) ——
   *   本地仓库抛「模板不存在」，UMC 则 PUT 一个不存在的模板 ——
   *   导入的模板永远存不进 localStorage / 数据库。
   * 这里 id 置空 + 标脏：保存时走 create（本地写 localStorage，云模式 POST 入库）。
   */
  function loadImportedTemplate(name: string, data: TemplateData<AnyControl>): void {
    loadTemplate({ id: null, name, data })
    dirty.value = true
    lastSavedAt.value = null
  }

  async function restoreLastTemplate(): Promise<boolean> {
    try {
      const list = await repository.value.list()
      const latest = [...list].sort((a, b) =>
        (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''),
      )[0]
      if (!latest) return false
      const record = await repository.value.get(latest.id)
      if (!record) return false
      loadTemplate(record)
      markSaved()
      return true
    } catch {
      return false
    }
  }

  /* ------------------------------ 缩放代理 ------------------------------ */

  function setZoom(z: number): void {
    designer.value?.setZoom(z)
  }

  function fitCanvas(): void {
    const container = document.querySelector<HTMLElement>('.canvas-stage')
    if (container) designer.value?.fitToContainer(container)
  }

  return {
    templateName,
    pageSetup,
    controls,
    zones,
    selectedIds,
    selectedControl,
    dirty,
    lastSavedAt,
    saveStateText,
    designer,
    viewport,
    panMode,
    repository,
    backendMode,
    gridConfig,
    editingCell,
    pendingBindCell,
    canvasTick,
    minPages,
    pageCount,
    activePage,
    matchRules,
    category,
    /**
     * 替换整组匹配规则（TemplateModal 的"规则"对话框保存时调用）。
     * 自动标 dirty 让顶栏变 "未保存",与控件编辑同等待遇。
     */
    setMatchRules(rules: MatchRule[]): void {
      matchRules.value = rules.map((r) => ({ ...r }))
      dirty.value = true
    },
    /** 设置模板类型（顶栏「类型」入口），标 dirty，保存模板时写回 */
    setCategory(value: string): void {
      category.value = value.trim()
      dirty.value = true
    },
    setMinPages,
    addPage,
    removePage,
    goToPage,
    openCellEditor,
    closeCellEditor,
    setPendingBind,
    closePendingBind,
    bindFieldToCell,
    bumpCanvasTick,
  signatureModalOpen,
  pendingSignatureDrop,
  openSignaturePad,
  closeSignaturePad,
    setGrid,
    marginLocked,
    setMarginLocked,
    attachCanvas,
    detachCanvas,
    addControlOfType,
    importAsFieldSource,
    addZone,
    canMakeLabelGrid,
    convertSelectionToLabelGrid,
    hitLabelGridContainer,
    addControlIntoLabelGrid,
    removeLabelGridChild,
    clearLabelGridChildren,
    findAncestorLabelGrid,
    updateControl,
    updateControlSilent,
    reflowBody,
    removeControl,
    moveControl,
    selectControl,
    copySelection,
    pasteControls,
    duplicateSelection,
    canPaste,
    clipboardItemCount,
    clipboardSourceName,
    buildTemplate,
    markSaved,
    currentTemplateId,
    setRepository,
    newBlankTemplate,
    newBlankWith3x4Table,
    saveTemplateAs,
    saveTemplate,
    loadTemplate,
    loadImportedTemplate,
    restoreLastTemplate,
    applyPageDecoration,
    setZoom,
    fitCanvas,

    // 撤销/重做委托
    undo: () => useHistoryStore().undo(),
    redo: () => useHistoryStore().redo(),
    canUndo: computed(() => useHistoryStore().canUndo),
    canRedo: computed(() => useHistoryStore().canRedo),
  }
})

/* --------------------------- 默认控件工厂 --------------------------- */

/** 暴露给测试 & ControlLibrary:内部 init 工厂(不写 undo / 不广播 dirty)。
 *  生产路径仍走 `addControlOfType` 走 store.addControl 链路。 */
export function createDefaultControl(
  type: ControlType,
  at: { leftMm: number; topMm: number },
  /**
   * 初始化选项（Step 2 Commit 5 引入）：
   * - `mode: 'appendix'` 时 labelgrid 自动塞入三件套 children + 配 dataSource
   * - `photoField` / `titleField` 指定 row.* 字段路径(默认 'Photo' / 'AnalysisItem')
   * - `appendixHeader` 非空时不在 createDefaultControl 阶段插 body(由 caller 后续追加 TextControl)
   *
   * 不传 init → 现状行为,完全不变。
   */
  init?: { mode?: 'standard' | 'appendix'; photoField?: string; titleField?: string; appendixHeader?: string },
): AnyControl | null {
  const id = genId()
  // 坐标兜底：at.leftMm/topMm 可能因上游时序（如拖拽时 viewport 未就绪）为 NaN/undefined，
  // Math.max(0, Math.round(NaN*100)/100) 会得到 NaN，写进 store 后 NInputNumber 会渲染删除线。
  // 这里强制收敛为有限数字，保证几何字段永远是有效数字。
  const safeMm = (v: unknown): number => {
    // 坐标统一收敛到 0.1mm（与属性面板 precision=1、step=0.1 一致）。
    // 关键：Naive UI 的 NInputNumber 设了 step 后会校验值是否为 step 网格（0.1 整数倍），
    // 非倍数会被判 displayedValueInvalid 并画删除线。任意坐标（如 139.82）必须 snap 到
    // 0.1 倍数，否则 XY 一进画布就显示删除线（这就是“默认划横线”的真因，与 NaN 无关）。
    const n = Math.round((typeof v === 'number' && Number.isFinite(v) ? v : 0) * 10) / 10
    return n < 0 ? 0 : n
  }
  const base = {
    id,
    left: safeMm(at.leftMm),
    top: safeMm(at.topMm),
    printable: true,
  }
  switch (type) {
    case 'text':
      return { ...base, type, width: 50, height: 8, contentType: 'fixed', value: '文本', style: { fontSize: 12 } }
    case 'image':
      return { ...base, type, width: 40, height: 25, value: { mode: 'inline', content: '' }, fit: 'contain' }
    case 'table':
      // 默认 3 列 × 4 行的空白布局网格：1 行表头 + 3 行正文，无数据源 / 无示例数据。
      // 用户可手动加列、绑字段、设对齐 —— 与「新建空白报表」的初始体感一致，
      // 避免拖出表格就被「序号/名称/数量/单价/金额」+ 嵌入示例数据 + 本页合计占满画布。
      // 历史说明：早期版本默认带 5 列示例商品表 + 三行尾结构，方便预览/打印看效果；
      // 但用户反馈「拉表格都是销售报表」体验不佳，改为空白网格起点（2026-08-27）。
      return {
        ...base,
        type,
        width: 180,
        height: 30,
        columns: [
          { id: genId('col'), title: '列 1', width: 60, align: 'center', headerAlign: 'center' },
          { id: genId('col'), title: '列 2', width: 60, align: 'center', headerAlign: 'center' },
          { id: genId('col'), title: '列 3', width: 60, align: 'center', headerAlign: 'center' },
        ],
        headerRows: 1,
        designRows: 3,
        options: {
          repeatHeader: true,
          repeatFooter: false,
          pageRows: 'auto',
          borders: 'all',
          verticalAlign: 'middle',
          defaultCellStyle: { align: 'center' },
        },
      }
    case 'barcode':
      // 高度 30mm ≈ 113px：足够容纳 bwip-js 条码条（约 21mm）+ 文字行 + 上下留白，
      // 避免默认 15mm 时文字行被 scaleY 压扁到看不见。
      return { ...base, type, width: 60, height: 30, contentType: 'fixed', format: 'CODE128', showText: true }
    case 'qrcode':
      return { ...base, type, width: 25, height: 25, contentType: 'fixed', errorLevel: 'M' }
    case 'rect':
      return { ...base, type, width: 40, height: 25, fill: 'transparent', stroke: '#000000', strokeWidth: 1 }
    case 'line':
      return { ...base, type, width: 60, height: 0, stroke: '#000000', strokeWidth: 1 }
    case 'zone':
      // zone 由面板显式指定 header/footer，拖入默认 header
      return { ...base, type, width: 210, height: 20, zone: 'header', zoneHeight: 20, repeat: true, children: [] }
    case 'richtext':
      return {
        ...base,
        type,
        width: 80,
        height: 24,
        value: '<h3>标题</h3><p>在这里输入<strong>富文本</strong>内容，支持列表、加粗等排版。</p>',
      }
    case 'chart':
      return {
        ...base,
        type,
        width: 90,
        height: 60,
        kind: 'bar',
        categories: ['一月', '二月', '三月', '四月'],
        series: [
          { name: '销量', data: [120, 200, 150, 80] },
          { name: '退货', data: [20, 35, 15, 10] },
        ],
        options: { showAxis: true, showGrid: true, showLegend: true, valueLabel: false },
      }
    case 'math':
      return {
        ...base,
        type,
        width: 80,
        height: 25,
        latex: 'c = \\pm\\sqrt{a^2 + b^2}',
        displayMode: true,
        fontSize: 16,
        color: '#000000',
      }
    case 'signature':
      return {
        ...base,
        type,
        width: 60,
        height: 30,
        src: '',
        penWidth: 1,
        color: '#000000',
      }
    case 'labelgrid': {
      // 起手是一个**空网格**：列数 / 间距 / 卡片尺寸给合理默认值，内容由用户自行放入
      // （框选一组控件「转为标签网格」，或从控件库拖入后编辑首卡）。标签网格是纯布局组件，
      // 不带数据源——每张卡印什么由放进卡里的其他数据组件决定。
      const cardW = 58
      const cardH = 30
      const cols = 3
      const gap = 3
      const rows = 3

      /* ---- appendix 模式：自动塞入首卡三件套 + dataSource ---- */
      // 触发条件：显式 init.mode === 'appendix'。
      // 三件套:ImageControl(row.photoField) + TextControl(rowIndex+1)号 +
      //         TextControl(row.titleField),坐标按 cardW/cardH 归一化。
      // dataSource:appendix 模式必填,默认 'ReportItems'(主流场景)。
      // 设计约束:appendix 模式下首卡 children 由本函数生成,**不应被用户自由编辑**
      // —— 由后续 LabelGridProps UI 在切回 standard 时弹 confirm 提示会清空三件套。
      if (init?.mode === 'appendix') {
        const photoId = genId('img')
        const noId = genId('txt')
        const titleId = genId('txt')
        // 三件套占首卡(用户拖入快捷模板;binding 留空由用户在子控件上自选变量):
        //   - 图片:卡片宽-6,卡高 65%,顶部 3mm
        //   - 编号:左下,卡宽 30%,卡高 25%(rowIndex 是内置变量,无需用户配置)
        //   - 标题:右下,卡宽 60%,卡高 25%
        const appendixChildren: AnyControl[] = [
          {
            id: photoId,
            type: 'image',
            left: 3,
            top: 3,
            width: cardW - 6,
            height: cardH * 0.65,
            childOf: id,
            value: { mode: 'binding', content: '' },
            fit: 'contain',
          },
          {
            id: noId,
            type: 'text',
            left: 3,
            top: cardH * 0.7,
            width: cardW * 0.3,
            height: cardH * 0.25,
            childOf: id,
            contentType: 'expression',
            expression: '{{rowIndex + 1}}号',
            style: { fontSize: 9, fontWeight: 'bold' },
          },
          {
            id: titleId,
            type: 'text',
            left: cardW * 0.35,
            top: cardH * 0.7,
            width: cardW * 0.6,
            height: cardH * 0.25,
            childOf: id,
            contentType: 'variable',
            binding: '',
            style: { fontSize: 9 },
          },
        ]
        return {
          ...base,
          type,
          width: cardW * cols + gap * (cols - 1),
          height: cardH * rows + gap * (rows - 1),
          columns: cols,
          gapX: gap,
          gapY: gap,
          cardWidth: cardW,
          cardHeight: cardH,
          showLines: true,
          children: appendixChildren,
          dataSource: 'ReportItems',
          mode: 'appendix',
          cardBorder: true,
          // ★ appendixHeader 旧字段映射到 appendixTitle.text(每页重复渲染)
          appendixTitle: init.appendixHeader ? { text: init.appendixHeader } : undefined,
          titleRepeat: true,
          name: '附录图片',
        }
      }

      return {
        ...base,
        type,
        width: cardW * cols + gap * (cols - 1),
        height: cardH * rows + gap * (rows - 1),
        columns: cols,
        gapX: gap,
        gapY: gap,
        cardWidth: cardW,
        cardHeight: cardH,
        showLines: true,
        children: [],
        // init.mode=standard → 显式写 mode 字段（语义清晰,序列化稳定）
        // 无 init / mode=undefined → 不写,保持老模板「mode 缺失走 standard」兼容路径
        mode: init?.mode,
        name: `标签网格（${cols} 列）`,
      }
    }
  }
}
