/**
 * Layout Engine 内部页面模型 —— 《OpenPrint-设计方案.md》§7.3 的类型化扩展
 *
 * 设计要点：
 * 1. 引擎内部一律用 **mm** 参与排版（协议层 in/pt 在入口换算，见 core/units.ts）。
 * 2. 输出是「已定位、已绑定、已测量」的纯数据，不含任何 DOM / Fabric 依赖，
 *    因此 renderer-html 可被替换为 renderer-svg / renderer-pdf 而无需改引擎。
 * 3. 坐标系：PlacedNode.left/top 相对**所属 section 左上角**（与协议一致）。
 */
import type { AnyControl, HAlign, TableColumn, TableControl } from '@op/types/control'
import type { PageSetup } from '@op/types/template'

/* -------------------------------- 几何 -------------------------------- */

/** 矩形盒（mm） */
export interface Box {
  left: number
  top: number
  width: number
  height: number
}

/* ------------------------------ 渲染就绪内容 ------------------------------ */

/**
 * 控件绑定数据后的「渲染就绪内容」。
 * 到这一步所有异步资源（二维码/条码 SVG）已解析完成，渲染器只做字符串拼装。
 */
export type ResolvedContent =
  | { kind: 'text'; text: string }
  /** 富文本：已经过 DOMPurify 消毒的 HTML */
  | { kind: 'html'; html: string }
  | { kind: 'image'; src: string }
  /** 条码 / 二维码矢量输出（打印必须矢量，位图会糊） */
  | { kind: 'svg'; svg: string }
  /** 纯形状（矩形 / 线条），样式由 control 决定 */
  | { kind: 'shape' }
  /** 解析失败的占位（渲染为虚线框 + 提示文字，不静默吞掉） */
  | { kind: 'placeholder'; label: string }

/* ------------------------------- 已定位节点 ------------------------------- */

export interface PlacedControl extends Box {
  kind: 'control'
  id: string
  angle?: number
  content: ResolvedContent
  /** 原始控件，渲染器据此取样式（fill/stroke/fontSize…） */
  control: AnyControl
}

/**
 * 表格行类型：决定样式（加粗/底色）与分页时能否被切开。
 * `static` = 设计期填写的静态行（布局网格正文行、数据表静态尾行如备注/签字栏）。
 * `blank`  = P0-2 按纸张补空行：内容为空、无边框、不参与聚合。
 */
export type RenderRowKind = 'header' | 'data' | 'group' | 'subtotal' | 'summary' | 'static' | 'blank'

export interface RenderCell {
  text: string
  align: HAlign
  /** 跨列（组头行 / 合计行用） */
  colSpan?: number
  /** 跨行（表头 / 静态 / 布局网格单元格合并用） */
  rowSpan?: number
  /**
   * vMerge 占用标记：true 时渲染器不输出 <td>（上方锚行的 rowspan 已"吞掉"此格位）。
   * 同行其他列照常输出 td —— 这是 vMerge 同列纵向合并的视觉机制：
   * 让相邻行的"非 vMerge 列"仍按自己的数据渲染。
   */
  consumed?: true
  /**
   * ★ PR-B:cell 内含不可分割内容(svg/image part)。仅在 row.cantSplit=true 时被
   * sliceTable 用于决定"整行下推"或"拆 cell"。混排(text+svg)cell 也设 true,
   * 但 row.cantSplit 走混排路径(可切),实际不会强制下推整行。
   */
  hasCode?: true
  background?: string
  bold?: boolean
  /** 字号（pt） */
  fontSize?: number
  fontFamily?: string
  italic?: boolean
  underline?: boolean
  color?: string
  valign?: 'top' | 'middle' | 'bottom'
  /** 单元格斜线（课表角标等）：none / down(左上→右下) / up(左下→右上) */
  diagonal?: 'none' | 'down' | 'up'
  /**
   * ★ 长文本溢出策略（来自 TableCell.textOverflow）：
   * - 'wrap'（缺省）：换行，多行撑高
   * - 'shrink'：字号已由引擎压进固定行高
   * - 'clip'：渲染器按行高裁切
   */
  textOverflow?: 'wrap' | 'shrink' | 'clip'
  /** clip 模式渲染器的裁切高度（mm）= 行高；rowSpan 合并格 = 合并组总高 */
  clipHeightMm?: number
  /** 尾行聚合：该单元格是否为聚合 token（{{#totalSum}} 等） */
  isAgg?: boolean
  /** 聚合 token 类型（isAgg 为真时有效） */
  tokenKind?: import('./aggregate').AggKind
  /** 聚合对应的数据字段键（已去 items[]. 前缀）；isAgg 为真时有效 */
  aggField?: string
  /**
   * ★ 段级渲染分段：cell 内的多形态内容(text/svg/image)按段输出。
   * 旧路径无 parts 时,渲染器用 cell.text;有 parts 时按 part.kind 分支输出。
   * text 段走 escapeHtml,svg 段内联(raw,不转义),image 段输出 <img>。
   * 向后兼容:无 parts → 用 cell.text(老路径)
   */
  parts?: RenderPart[]
}

/**
 * 段级渲染单元 —— 表格 cell 内一个 segment 的最终形态。
 * 由 resolveSegments 在 field 段识别 seg.format.kind 时产出,
 * svg 段的具体内容由 precomputeCodeSvgs 预生成后塞回(Commit 4/6)。
 */
export type RenderPart =
  | { kind: 'text'; text: string }
  | {
      kind: 'svg'
      svg: string
      meta?: {
        display?: import('@op/types/control').SegmentDisplayOpts
        /** ★ PR-C.5:绑定的字段路径,供 measurer 查 naturalDims 缓存 */
        field?: string
        /** ★ PR-C.5:当前字段值,key 第二段 */
        value?: string
        /** ★ PR-C.5:形态段类型(qrcode/barcode),决定 naturalDims 行为 */
        formatKind?: 'qrcode' | 'barcode'
        /** ★ PR-C.5:条码类型(CODE128/EAN13...),区分同 path 不同 bcid 的 cache key */
        bcid?: string
        /** ★ PR-C.5:二维码纠错等级(L/M/Q/H),区分同 path 不同纠错级的 cache key */
        errorLevel?: 'L' | 'M' | 'Q' | 'H'
        /** ★ 是否在码下方显示文本（barcode 默认 true / qrcode 默认 false 由调用方决定） */
        showText?: boolean
        /**
         * ★ PR-C:measurer 算出的最终渲染宽度(mm),已 clamp 到 colWidth-4mm。
         * renderer 在 lockRatio=true + widthMm 设了但 heightMm 没设时,
         * 用此值 + computedH 输出精确尺寸;lockRatio=false 或都设了时,renderer 直接用 display。
         * 未 clamp 时(userWidth ≤ colWidth-padding)等同于 userWidth。
         */
        computedW?: number
        /**
         * ★ PR-C:measurer 算出的最终渲染高度(mm)。
         * lockRatio=true + 仅设 widthMm 时 = computedW / aspect(精确匹配 barcode 自然比例)
         * lockRatio=false + 仅设 widthMm 时 = naturalHeightMm(bwip-js 默认)
         * 设了 heightMm 时 = heightMm(直接用)
         */
        computedH?: number
        /** ★ PR-C:naturalDims aspect(供 renderer 参考,renderer 一般不直接用,因为 computedW/computedH 已包含) */
        aspect?: number
        /**
         * ★ 固定行高 + rowSpan 合并组 clamp 后的最终尺寸(mm)。
         * 存在时 renderer 必须优先于 display.widthMm/heightMm 与 computedW/computedH 使用，
         * 保证合并单元格不会把行撑高（行为语义见 TableCell.textOverflow / rowSpan 修复）。
         */
        clampedW?: number
        clampedH?: number
      }
    }
  | {
      kind: 'image'
      src: string
      alt?: string
      meta?: {
        display?: import('@op/types/control').SegmentDisplayOpts
        fit?: 'contain' | 'cover' | 'fill' | 'none'
        /** ★ PR-C.5:绑定的字段路径(图片暂未用,但与 svg 对齐) */
        field?: string
        /** ★ PR-C.5:当前字段值 */
        value?: string
        /** ★ PR-C:图片最终渲染宽度(mm) */
        computedW?: number
        /** ★ PR-C:图片最终渲染高度(mm) */
        computedH?: number
        /** ★ 固定行高 + rowSpan 合并组 clamp 后的最终尺寸(mm)，与 svg 段语义一致 */
        clampedW?: number
        clampedH?: number
      }
    }

export interface RenderRow {
  kind: RenderRowKind
  /** 行高（mm），已由 TableEngine 测量 */
  height: number
  /**
   * 内容高（mm）= 最大单元格文本/形态高 + 上下内边距，**不含单元格边框**。
   *
   * 行高来自两类来源：
   * - `measureRowHeight`（数据/表头/尾行）：返回值 = contentHeight，边框由 renderer 的
   *   `td { border-top }` 另行撑高；
   * - 设计行高（布局网格 / `rowHeights`）：可能远大于 contentHeight，行高即渲染高。
   *
   * sliceTable 用 `max(height, contentHeight + 边框渲染宽)` 还原浏览器真实行高，
   * 让「本片占高」与 DOM 一致（此前按行预扣 0.2mm，在行高压缩后反而高估）。
   * 手写模型（测试）缺省时按 height 处理；补空行 contentHeight=0。
   */
  contentHeight?: number
  cells: RenderCell[]
  /** 数据行在原数组中的下标（供 striped 斑马纹判定） */
  dataIndex?: number
  /** 表尾块内语义：本页合计 / 总计 / 大写金额 / 静态尾行（仅 footerRows 有意义） */
  footerKind?: 'pageSubtotal' | 'grandTotal' | 'capital' | 'static'
  /**
   * ★ PR-B:整行不可切(纯 svg/image cell 触发)。
   * - true 时 sliceTable 把整行下推到下一页,避免条形码被切成两半
   * - false 时按既有 budget 逻辑正常切(混排 cell 走此路径)
   *
   * 判定规则:buildTableModel 在 buildRow 检测 cell.parts,只有"所有非空 cell
   * 都只有 svg/image part(无 text part)"时 row.cantSplit=true。文字+条码
   * 混排时 hasCode=true(标注 cell),但 row.cantSplit=false(允许切文字)。
   */
  cantSplit?: true
}

/** 表格在某一页上的切片 */
export interface PlacedTable extends Box {
  kind: 'table'
  id: string
  control: TableControl
  columns: TableColumn[]
  /** 归一化后的各列实际宽度（mm，合计 === 表格宽度），渲染器直接用，不再二次推算 */
  columnWidths: number[]
  /** 本页表头（可多行；repeatHeader=false 时仅首片有值） */
  headerRows: RenderRow[]
  /** 本页数据行切片 */
  rows: RenderRow[]
  /** 本页表尾块：合计行 + 静态尾行（repeatFooter=false 时仅末片有值） */
  footerRows: RenderRow[]
  /** 是否为该表格的最后一片（渲染器可据此决定收口边框） */
  isLastSlice: boolean
}

export type PlacedNode = PlacedControl | PlacedTable

/* --------------------------------- 页 --------------------------------- */

/**
 * 标签网格参考线（渲染期装饰层，非真实控件）。
 * 坐标 mm，相对该页「内容区左上角」（与 PlacedNode 同一坐标系），
 * 由分页引擎在展开标签网格时按页算出，保证设计画布与预览/导出像素级一致（所见即所得）。
 */
export interface GridLine {
  /** 左（mm，内容区绝对 X，无页偏移） */
  left: number
  /** 上（mm，相对所在页内容区顶，非跨页绝对坐标） */
  top: number
  width: number
  height: number
  /** true=实线 false=虚线 */
  solid: boolean
}

export interface LayoutPage {
  /** 0-based 索引 */
  index: number
  /** 1-based 页码（页码变量 {{page}} 的值） */
  pageNo: number
  header: PlacedControl[]
  body: PlacedNode[]
  footer: PlacedControl[]
  /** 标签网格参考线（容器 + 卡片边框），按页切分，设计即打印 */
  gridLines?: GridLine[]
}

/* -------------------------------- 页面度量 ------------------------------- */

/**
 * 一页的实际可用区域（全部 mm，width/height 为物理尺寸，横向时宽>高）。
 * 这是分页算法的唯一尺寸真理源。
 */
export interface PageMetrics {
  /** 纸张实际宽高（物理尺寸，不随 orientation 再交换） */
  pageWidth: number
  pageHeight: number
  margin: { top: number; right: number; bottom: number; left: number }
  /** 页边距内的内容区宽度 */
  contentWidth: number
  /** 页边距内的内容区高度（含页眉页脚） */
  contentHeight: number
  headerHeight: number
  footerHeight: number
  /**
   * 流式表格切页预算基准 = contentHeight（页高 - 上下边距）。
   * 页眉/页脚色带占位（headerHeight/footerHeight）由分页引擎在切片时按页裁剪
   * （非首页从页眉下方起、每页可用高 = 页高 - 页眉 - 页脚），见 paginateFlowTable。
   */
  bodyHeight: number
}

/* -------------------------------- 警告 -------------------------------- */

export type WarningCode =
  | 'BINDING_MISSING' // 绑定路径在数据中不存在
  | 'EXPRESSION_ERROR' // 表达式求值失败
  | 'DATASOURCE_NOT_ARRAY' // 表格 dataSource 不是数组
  | 'DATASOURCE_EMPTY' // 表格数据为空
  | 'DATASOURCE_MISSING' // 表格未设置 dataSource
  | 'CONTENT_OVERFLOW' // 内容超出可用高度被截断
  | 'TABLE_USER_HEIGHT_MISMATCH' // 用户设的表格高度远小于/大于实际渲染高度,导致下方/内部控件被错分
  | 'IMAGE_UNRESOLVED' // 图片无法解析
  | 'BARCODE_FAILED' // 条码/二维码生成失败
  | 'CHART_FAILED' // 图表 SVG 生成失败
  | 'MATH_FAILED' // 公式渲染失败
  | 'SIGNATURE_EMPTY' // 签名为空（未手写）
  | 'PAGE_LIMIT_REACHED' // 触发最大页数保护
  | 'ROW_TOO_TALL' // 单行高于整页可用高度
  | 'ROWSPAN_TRUNCATED' // rowSpan 跨出所在行区（表头/正文/表尾分段存储），已收敛
  | 'ROW_HAS_CODE_NOTSPLIT' // ★ PR-B:行含不可分割内容(条形码/二维码)被强制下推到下一页
  | 'CODE_NATURAL_DIMS_RUNTIME_FALLBACK' // ★ PR-C.5:naturalDims cache miss,运行时同步补码成功
  | 'CODE_NATURAL_DIMS_FAILED' // ★ PR-C.5:naturalDims cache miss,运行时同步补码失败(bwip-js 抛错)
  | 'PAGE_ROWS_CONFLICT' // fixBottomRows 与 pageRows 同时设置（pageRows 优先）
  | 'LABEL_GRID_DATA_MISSING' // 标签网格 dataSource 不存在或不是数组（回退纯布局平铺）
  | 'LABEL_GRID_DATA_EMPTY' // 标签网格 dataSource 为空数组（回退纯布局平铺）
  | 'LABEL_GRID_TRUNCATED' // 标签网格 maxItems 限制生效,卡片被截断
  | 'DATASOURCE_AUTO_EXPANDED' // ★ 第十轮 v2:dataSource 被自动延伸(由列字段推断)
  | 'DATASOURCE_AUTO_FALLBACK' // ★ 第十轮 v2:自动展开走不通(老数据),降级回原 dataSource
  | 'DATASOURCE_PATH_BROKEN' // ★ 第十轮:dataSource 路径中间层 missing 字段或非数组
  | 'DYNAMIC_COLUMNS_INVALID' // 动态列配置无效（占位列/dataSource/字段缺失，已跳过展开）
  | 'DYNAMIC_COLUMNS_EMPTY' // 动态列未收集到任何列 key（退化为 1 个空列）
  | 'DYNAMIC_COLUMNS_TRUNCATED' // 动态列数超过 maxColumns，被截断
  | 'DYNAMIC_COLUMNS_CONFLICT' // 同一列 key 对应多条 requirement 且值不一致（取首个非空值）
  | 'DYNAMIC_COLUMNS_SPAN_UNSUPPORTED' // 占位列存在不支持的 rowSpan / 跨带合并
  | 'DYNAMIC_COLUMNS_NESTED_UNSUPPORTED' // 动态列只支持 body 顶层表格，labelgrid/zone 内表格已跳过
  | 'DYNAMIC_COLUMNS_MULTI_FLOW_UNSUPPORTED' // 多数据表 + 分带：静态表头/尾行带可能被多流分页误排（信息级）

export interface RenderWarning {
  code: WarningCode
  message: string
  controlId?: string
}

/* ------------------------------- 引擎产物 ------------------------------- */

/**
 * 布局契约版本。原生/无浏览器渲染器必须按该版本解释 RenderRow.height：
 * - 1.1：rowSpan 锚点内容差额已均分回被跨行（LayoutOptions.rowSpanHeight='expand'）
 * - 1.0：旧模型，rowSpan 只写属性，行高不展开（'model'，仅兼容逃生）
 */
export const LAYOUT_SPEC_VERSION = '1.1'

/** rowSpan 高度展开策略 */
export type RowSpanHeightMode = 'model' | 'expand'

export interface LayoutResult {
  pages: LayoutPage[]
  metrics: PageMetrics
  page: PageSetup
  warnings: RenderWarning[]
  /** 见 LAYOUT_SPEC_VERSION */
  layoutSpecVersion?: string
}

/** 求值上下文：数据根 + 行上下文 + 页码变量 */
export interface EvalContext {
  /** 业务数据根对象 */
  data: Record<string, unknown>
  /** 当前行（表格单元格求值时注入） */
  row?: Record<string, unknown>
  /** 当前行下标（0-based） */
  rowIndex?: number
  /** 当前页码（1-based） */
  page?: number
  /** 总页数 */
  pages?: number
  /**
   * ★ 2026-10-16 第十轮:父级链(嵌套数组行扩展)
   * dataSource 写到最深层(如 ReportItems[].TestRecord[])时,引擎把它摊成 N 行 leaf,
   * 每行带 parent chain(从 root 下一层到 row 上一层,顺序: [firstParent, ..., deepestParent])。
   * resolveBinding 在 row context 优先用 parent chain 走路径:
   *   path `ReportItems[].X` (1 个 `[]`) → parentRows[0].X
   *   path `ReportItems[].TestRecord[].X` (2 个 `[]`,匹配 rowDepth) → row.X
   *   path `ReportItems[].TestRecord[].SubRecord[].X` (3 个 `[]`,rowDepth=2) → undefined (path 深于 row)
   * 命名 `__` 前缀:内部用,不暴露给表达式本身。
   */
  __parentRows?: unknown[]
  /**
   * 动态列「嵌套数组下钻」生成的带内行：行对象已把祖先行字段平铺进来。
   * 带 `[]` 的路径若首段就在本行上（如 `testPicture[]`），优先按本行做
   * 老语义展开 —— 保证替换范围外的固定列取值和「原数据源行」完全一致；
   * 首段不在本行上的路径（如 `stabilityTestItems[].itemSeq`）仍走父级链 sticky。
   */
  __rowFirstPaths?: boolean
}

/** 分页保护上限：防止死循环 / 恶意数据把浏览器打爆 */
export const MAX_PAGES = 500
