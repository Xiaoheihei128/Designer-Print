# OpenPrint 报表平台技术总览

> **范围**：`report-designer`、`native-renderer`、`openprint-render-dotnet` 三个项目
> **代码位置**：`d:\工作目录\260817\`
> **基线**：分支 `feature/report-designer-snapshot`，HEAD `9963bec`（2026-12-04 检查）
> **用途**：三个子系统的定位、架构、核心模块、契约、构建运行方式与集成关系速查；详细契约以 `docs/` 下各专题文档为准。

---

## 目录

1. [总览：三个项目如何配合](#1-总览三个项目如何配合)
2. [report-designer：设计器与共享布局引擎](#2-report-designer设计器与共享布局引擎)
3. [native-renderer：Node 原生渲染服务](#3-native-renderernode-原生渲染服务)
4. [openprint-render-dotnet：.NET 原生渲染服务](#4-openprint-render-dotnetnet-原生渲染服务)
5. [三系统协同与宿主集成](#5-三系统协同与宿主集成)
6. [构建、运行、测试速查](#6-构建运行测试速查)
7. [质量门禁与验证资产](#7-质量门禁与验证资产)
8. [现状、风险与待办](#8-现状风险与待办)
9. [关联文档索引](#9-关联文档索引)

---

## 1. 总览：三个项目如何配合

### 1.1 一句话定位

| 项目 | 定位 | 运行形态 | 核心产物 |
| --- | --- | --- | --- |
| `report-designer` | 模板设计器 + **布局引擎真理源** + 浏览器内渲染/打印/导出 | Vue 3 前端应用；同时以 6 个库入口嵌入宿主 | 模板设计 UI、`layout()`、HTML/PDF/SVG/JPG/XLSX、headless SDK |
| `native-renderer` | **无浏览器**的 Node 原生渲染后端（`node-canvas`） | 独立 Node 服务 / 嵌入库 / CLI | `template + data → LayoutResult → PNG/JPEG`；`/preview`、`/render` |
| `openprint-render-dotnet` | **.NET 版**无浏览器渲染（Jint 执行布局 bundle + SkiaSharp 绘制） | 独立 Kestrel 服务 `OpenPrint.Render.Api` | 同样的 `LayoutResult → PNG/JPEG`；供 UMC/IIS 体系内嵌部署 |

三个项目的共同思想：**布局只算一次（mm 坐标的 `LayoutResult`），渲染后端可以替换**。浏览器、Node、.NET 三条链路消费同一套模板协议与同一份布局结果，像素差异被限制在绘制层。

### 1.2 系统关系图

```
                      ┌──────────────────────────────────────────────┐
                      │ report-designer (Vue 3 + TS)                 │
   模板 JSON + 业务数据 │  ├─ op/design   可视化设计器（Fabric 画布）   │
   ──────────────────▶│  ├─ op/core/layout-engine   layout() 布局引擎 │
                      │  ├─ op/core/renderer-html   LayoutResult→HTML │
                      │  └─ op/core/export-engine   PDF/SVG/JPG/XLSX  │
                      └───────┬───────────────┬──────────────────────┘
                              │ HTML           │ LayoutResult（mm, spec 1.1）
                              ▼                │
                     浏览器预览 / window.print() │
                                               ├───────────────▶ native-renderer（Node 22 + node-canvas）
                                               │                 layout() + CanvasMeasurer → PNG/JPEG
                                               │                 HTTP: /preview（设计器） /render（APP/打印）
                                               │
                                               └───────────────▶ openprint-render-dotnet（.NET + Jint + SkiaSharp）
                                                                 同一 layout.bundle.js → LayoutResult → PNG/JPEG
                                                                 HTTP: /preview /render /healthz（HMAC）
```

两条原生链路的源码耦合方式不同，但契约相同：

- `native-renderer` 通过 Vite 别名 **直接编译** `report-designer/src`（`@op/*`、`@/*`），只替换 `TextMeasurer` 为 `CanvasMeasurer`。
- `openprint-render-dotnet` 通过 esbuild 把同一布局引擎打成 **IIFE bundle**（`runtime/layout/layout.bundle.js`），运行期用 Jint 执行，SkiaSharp 负责测量与绘制。

### 1.3 共同契约速查

| 契约 | 定义位置 | 要点 |
| --- | --- | --- |
| 模板协议 `TemplateData` | `report-designer/src/op/types/template.ts` | `{ version, document, matchRules? }`；`document = { page, sections[header/body/footer] }`；页面存精确 `mm/in/pt` |
| 控件协议 | `report-designer/src/op/types/control.ts` | 13 类：text / image / table / barcode / qrcode / richtext / rect / line / chart / math / signature / zone / labelgrid |
| 布局结果 `LayoutResult` | `report-designer/src/op/core/layout-engine/types.ts:346` | `pages[]`（header/body/footer）、`metrics`、`warnings`、`layoutSpecVersion`；全部 mm |
| 布局规格 `LAYOUT_SPEC_VERSION` | 同文件 `:344`，当前 **1.1** | 行高公式、压缩、rowSpan 展开、边框预算；改像素/行高必须升版本 |
| 能力矩阵 | `docs/native-renderer-spec.md` §4 | 支持纯文本/表格/rowSpan/colSpan/vMerge/图片/码/形状；不支持富文本 HTML、公式、图表、签名、自定义 cell 字体、italic |
| 输出契约 | `docs/native-renderer-spec.md` §5 | 默认 PNG、不透明白底；APP 192dpi / 打印 288dpi；硬上限：单边 ≤32767px、面积 ≤250MPx、≤20MB/页、≤50 页；含码强制 PNG |
| 原生服务契约 | `docs/native-preview-service.md` | 全部端点 HMAC-SHA256；`/preview` 会话串行 + 去抖 + 取代；`/render` 独立队列 |

### 1.4 两条原生链路对照（速览）

| 维度 | native-renderer | openprint-render-dotnet |
| --- | --- | --- |
| 运行期依赖 | Node 22+、`canvas`（Pango/FreeType/Cairo） | .NET 10（当前 PoC）→ 宿主 Kestrel；无 Node/Chromium |
| 布局引擎 | 直接编译 report-designer 源码 | 构建期 esbuild 打成 `layout.bundle.js`，Jint 执行 |
| 字体 | Windows 系统字体（Microsoft YaHei / SimSun / SimHei） | 仓库自带 4 款 Noto CJK（OFL），不读系统字体 |
| 测量 | node-canvas `measureText`（Pango） | SkiaSharp + HarfBuzz shaping（与 Pango 基线对齐） |
| 绘制 | node-canvas 2D + librsvg | SkiaSharp（含自研 `SvgMini`） |
| 状态 | 已验收，109 例单测 + 语料 golden | Gate A/B/C/E/F 通过，Gate D 部分通过 |
| 主要用途 | 设计器预览、APP/打印出图 | UMC/IIS 体系内的同能力替代，去掉 Node 运行时依赖 |

---

## 2. report-designer：设计器与共享布局引擎

### 2.1 技术栈

| 层 | 选型 |
| --- | --- |
| 框架 | Vue 3.5、Vite 8、TypeScript ~6.0、Pinia 4、Vue Router 5 |
| UI | **双栈**：设计器用 Naive UI 2.44（亮/暗/SVIP 主题，`src/op/theme/naive-theme.ts`）；模板管理/匹配/打印页用 Element Plus 2.14 |
| 画布 | Fabric 7（`src/op/design/canvas/CanvasDesigner.ts`）；Konva 仅保留依赖 |
| 富文本/代码 | Tiptap 3、CodeMirror 6 |
| 校验 | Ajv 8 + `src/op/core/spec/template.schema.json` |
| 码/公式 | bwip-js、jsbarcode、qrcode、KaTeX |
| 导出 | jsPDF 4、svg2pdf.js、html2canvas、opentype.js、exceljs、xlsx |
| 样式 | UnoCSS 66（presetWind4 + carbon 图标） |

### 2.2 目录地图

| 目录 | 职责 |
| --- | --- |
| `src/op/core/layout-engine/` | **布局引擎**：排版、分页、表格、合并、表达式、分组、标签网格、动态列 |
| `src/op/core/renderer-html/` | `LayoutResult → HTML/CSS`（`html-renderer.ts`、`css-generator.ts`、`richtext.ts`） |
| `src/op/core/export-engine/` | PDF / SVG / JPG / XLSX、字体嵌入、HTML 栅格化（`export-pdf.ts`、`rasterize.ts`、`fonts.ts`） |
| `src/op/core/fonts/` | 内置字体目录、字体加载器、系统字体探测（构建期以 data URI 内联） |
| `src/op/core/print-client/` | 浏览器/本机打印客户端：dpi、方向、payload（PDF base64 → `127.0.0.1:18888/print`） |
| `src/op/core/headless/`、`sdk/` | 无框架 `render/renderDocument/exportDocument` 与 `createHeadless()` 工厂 |
| `src/op/core/spec/` | 模板 JSON Schema 与发布期校验 |
| `src/op/core/chartkit/`、`mathkit/` | 图表与公式（浏览器链路能力，原生链路不支持） |
| `src/op/design/` | 设计器 UI 与状态：`canvas/`、`panels/`、`toolbar/`、`modals/`、`preview/`、`stores/`、`ai/` |
| `src/op/repository/` | 模板/数据源仓库：local、http、UMC 适配、客户端数据库 |
| `src/op/types/` | `TemplateData`、控件、数据源、绑定协议 |
| `src/views/` | 4 个宿主页面：`openprint-designer` / `print` / `report-templates` / `template-matcher` |
| `src/lib-entry/` | 6 个库入口 + `installer.ts` + `repository.ts` 子入口 |
| `src/services/` | 模板匹配纯函数、打印 URL 编解码、mock 数据 |

### 2.3 布局引擎（`src/op/core/layout-engine`）

入口：

```ts
layout(template: TemplateData, data: Record<string, unknown>, options?: LayoutOptions): Promise<LayoutResult>
// 位置：pagination-engine.ts:597
// options: { measurer?, maxPages?, rowSpanHeight?: 'expand' | 'model' }
```

主流水线（简化）：

1. **动态列物化** `materializeDynamicColumns()`（`dynamic-columns.ts:693`）：把「行转列」占位列展开成 N 个真实列；v2 支持按行分带 head/数据/尾三段与嵌套数组下钻。
2. **标签网格展开** `expandLabelGrids()`：把 labelgrid（附录图片墙/标签）摊平成绝对定位控件，卡片不跨页，按页产出 `gridLines`。
3. **页面度量** `computePageMetrics()`（`header-footer.ts`）：页宽/页高/边距/内容区/页眉页脚高，分页的唯一尺寸真理源。
4. **表格建模** `buildTableModel()`（`table-engine.ts:1402`）：数据绑定、行展开（含嵌套数组 parent chain）、vMerge、rowSpan、码 SVG 预生成与 naturalDims。
5. **正文分析** `analyzeBody()`：把控件分为「表上方 / 表内 / 表下方」，为多流式分带建立锚点。
6. **分页** `paginateFlowTable()`（`:437`）+ `sliceTable()`（`table-engine.ts:1950`）：表头重复、每页合计/总计/大写金额、`pageRows`、`fixBottomRows`、keepTogether、跨页切片与预算。
7. **产出** `LayoutPage[]`（header/body/footer + gridLines）、`warnings`、`layoutSpecVersion='1.1'`。

关键模块：

| 模块 | 职责 |
| --- | --- |
| `expression.ts` | 自研 Pratt 表达式求值器（无 `eval`），过滤器 `currency/number/percent/date`，内置函数；`resolveBinding` / `interpolate` |
| `data-binder.ts` | 绑定解析、条件渲染、行上下文 |
| `dynamic-columns.ts` | 动态列（行转列）物化、嵌套数组下钻 |
| `dynamic-rowband.ts` | 分带/行带物化与多流式分带锚定 |
| `span-height.ts` | rowSpan 高度展开：差额均分、只增不减、向上量化 0.01mm、最多 8 轮 |
| `vmerge.ts` | 同值纵向合并（`consumed` 标记 + 锚点 rowSpan） |
| `table-cells.ts` | 行高三档（auto/fixed/表头）、`compactCellStyle` 压缩 |
| `group-engine.ts` | 分组 RowPlan（group/subtotal/summary 行） |
| `pagination-engine.ts` / `table-engine.ts` | 分页、切片、边框预算、跨页决策 |
| `label-grid.ts` | 标签网格/附录图片墙 |
| `aggregate.ts` | 聚合 token：`{{#pageSum}}` / `{{#totalSum}}` / `{{#pageCap}}` 等 |
| `segments.ts` / `code-render.ts` / `qr-scale.ts` | 单元格内多形态段（text/svg/image）、条码/二维码生成与尺寸 |
| `header-footer.ts` | 页面度量与页眉页脚 |
| `types.ts` | `LayoutResult` / `LayoutPage` / `PageMetrics` / `RenderRow` / `RenderCell` / `WarningCode` |

表达式与数据绑定：

- 路径：`Header.ReportNo`、`ReportItems[].Item`、`ReportItems[].TestRecord[].Value`。
- 嵌套数组行扩展（第十轮）：`FlatRow` 行对象带父级链 `__parentRows`，父级字段 sticky 重复，本行字段取自身。
- 聚合 token 在尾行按页/总计求值；`isAgg/tokenKind/aggField` 随 `RenderCell` 传给渲染器。
- `WarningCode` 覆盖绑定缺失、表达式错误、数据源为空、内容溢出、条码失败、rowSpan 截断、动态列冲突等 30 余种；**不静默吞错**。

### 2.4 设计器 UI（`src/op/design` + `src/views`）

- **画布**：`CanvasDesigner.ts` / `CanvasStage.vue`、标尺、参考线、多页画布、页间距、缩放；`TableViewLayer`、`ChartViewLayer`、`MathViewLayer`、`gridLines`。
- **面板**：控件库（13 类 + 圆形/页眉页脚/页码/标签网格/附录图片墙）、数据源树、数据库探索器、图层、属性面板、快速面板、签名板。
- **工具栏/弹窗**：`TopToolbar`、`ExportDialog`、`DataImportModal`、`TemplateModal`、`TemplateRuleModal`、`TableStylePickerModal`、`PrintDialog`、`SettingsModal`、`TemplateMarket`、`JsonViewerModal`、`FlowLabelModal`。
- **状态**：`stores/designer.ts`（约 1970 行，模板/选中/历史/仓库）、`fieldCatalog`、`businessData`、`clientDb`、`history`、`ui`、`previewData`。
- **页面路由**：`/templates`（模板管理 CRUD）、`/designer`（OpenPrint 设计器）、`/matcher`（模板匹配演示）、`/print`（MES 嵌入打印预览，URL 契约 `mode/templateId/data/jobId/ts/token/autoPrint`）。
- **隐藏功能**：模板市场/流水标签/打印机自测/AI 助手等由 `ui-features.ts` 的 `DEFAULT_HIDDEN_FEATURES` 默认关闭。

### 2.5 模板协议

```ts
TemplateData {
  version: string
  document: {
    type: 'report'
    page: { width, height, unit: 'mm'|'in'|'pt', orientation, margin, backgroundColor?, watermark?, minPages? }
    sections: [{ type: 'header'|'body'|'footer', height?, repeat?, components: Control[] }]
  }
  matchRules?: [{ field, operator, value, priority }]
}
```

控件公共字段：`id / left / top / width / height / angle / printable / visibleIf`；表格控件另含 `dataSource`、`columns`、`cells` 网格、`options`（`repeatHeader/pageRows/vMerge/tableStyle/summaryRow`）、`dynamicColumns`。

数据约定：业务数据常用 `{ Header, ReportItems, Footer }` 三段；表格数据源路径 `ReportItems[].xxx`；导入业务 JSON 时保留 envelope，Header/Footer 字段也进字段树。

### 2.6 渲染、打印、导出链路

| 链路 | 入口 | 说明 |
| --- | --- | --- |
| HTML 渲染 | `render()`（`sdk/index.ts:47`）→ `renderDocument` → `layout()` → `renderHtml()` | `output.screen=true` 用于屏幕预览 |
| 浏览器打印 | 预览 iframe srcdoc → `PreviewPanel.doPrint()`；`/print` 页 `usePrintController` | 等字体 → 重置缩放 → `iframe.print()` |
| PDF | `exportDocument()`（`export-engine/index.ts:58`）→ `documentToPdf` | 逐页 HTML→SVG foreignObject→canvas→jsPDF；图表走矢量叠加 |
| JPG / SVG / XLSX | 同 export-engine | `exportJpg` 每页一张、`exportSvg` 多页矢量、`exportXlsx` |
| 本机打印客户端 | `buildPrintPayload()` → `POST 127.0.0.1:18888/print` | 统一 PDF base64；`/health`、`/printers`、字体接口 |
| Headless | `createHeadless()`（`headless/createHeadless.ts:76`） | `render / exportPdf / exportJpg / exportSvg / print / buildRequest / dispose` |

内置字体（思源黑体/思源宋体/寒蝉正楷体/Liberation Serif/KaTeX 等）随构建以 `data:font/...;base64` 内联进 designer 与 headless 产物，宿主**无需复制 `public/fonts`**。

### 2.7 六个库入口与构建

| 入口（`src/lib-entry/`） | 产物（`dist-lib-*`） | 内容 | 当前体积（本次检查） |
| --- | --- | --- | --- |
| `designer.ts` | `dist-lib-designer` | `<OpenPrintDesigner />` + `installReportDesigner` + 仓库创建器 + UI 开关 | es.js 12.4MB / css 1.65MB |
| `headless.ts` | `dist-lib-headless` | 零 Vue 渲染：`render / exportPdf / exportJpg / exportSvg / print` | es.js 9.5MB / css 1.46MB |
| `print.ts` | `dist-lib-print` | `<PrintPreview />`（`/print` 页） | es.js 1.89MB / css 1.83MB |
| `templates.ts` | `dist-lib-templates` | `<TemplateList />` | es.js 145KB / css 369KB |
| `matcher.ts` | `dist-lib-matcher` | `<TemplateMatcher />` | es.js 97KB / css 372KB |
| `all.ts` | `dist-lib-all` | 4 个视图聚合入口 | — |
| `repository.ts` | （子入口，不单独构建） | 仓库创建器 + HTTP 客户端 + 类型，~10KB | — |

构建脚本（`package.json`）：

```bash
pnpm build:lib:print
pnpm build:lib:templates
pnpm build:lib:matcher
pnpm build:lib:designer    # 之后跑 post-merge-icons / scope-preflight-css / copy-css-to-fronts / copy-esm-to-ifms-openprint
pnpm build:lib:headless    # 之后跑 copy-headless-to-hosts
pnpm build:lib:all
pnpm build:lib             # 串行执行以上全部
```

关键构建约定：

- **Externals**：designer 入口外置 `vue/vue-router/pinia/naive-ui/@vueuse/element-plus` 等；print/templates/matcher/all 只外置 `vue/pinia`；headless 全内联、不装 Vue。宿主必须提供匹配的 peer 版本（尤其 `vue-router 5.x`）。
- **CSS 隔离**：`scope-preflight-css.mjs` 把 UnoCSS preflight 限定在 `:where(.openprint-shell)` 下，避免裸 `svg`/元素规则污染宿主（2026-12-02 修复 front-main 图标下移、整站居中问题）。
- **禁止全局 demo 样式**：`lib-entry/*` 不得 `import '../style.css'`（`#app` 居中/flex 等），该文件只供独立 demo。
- **字体内联**：构建期把字体转 data URI，产物自包含；宿主只需 `<link>` 引入对应 `report-designer-*.css`。
- **分发壳**：`ifms-report-designer`（Front1103）/ `ifms-openprint`（Front）是薄壳，实际指向 `dist-lib-*`；构建后由 `copy-*` 脚本同步到各宿主 `public/lib`。

### 2.8 宿主集成 Facade

```ts
import { installReportDesigner, createUMCRepository } from 'report-designer-designer'

// app.use(pinia) 之后、app.mount() 之前
installReportDesigner({
  pinia,
  template: createUMCRepository({
    baseUrl: '/umcapi',
    appId: 'XYSrvUmc',
    getAuthHeaders: () => ({ AuthUserToken: ..., SysAuthToken: ... }),
  }),
  mode: 'cloud',
})
```

仓库适配：

| 工厂 | 后端契约 | 说明 |
| --- | --- | --- |
| `createHttpRepository` | `GET/POST/PUT/DELETE /api/print/templates` | 通用 REST；兼容 `content/spec/data` 三种字段名 |
| `createUMCRepository` | `/api/PrintTemplate`（PascalCase + iany 三头鉴权） | camelCase `data.items` 信封、Id/Name/MatchRules/Content 映射 |
| `createUMCDataSourceRepository` | `/api/PrintDataSource`（只读） | 设计器字段树 |
| `createLocalRepository` | localStorage | 仅开发兜底；生产会丢数据 |

### 2.9 测试与构建状况

- 共 **95 个 `*.spec.ts`**（layout-engine 22、stores 10、renderer-html 5、export-engine 5、print-client 5 等），但 `package.json` **没有 `test` 脚本、也没有 vitest 配置**；`tsconfig.app.json` 排除 spec。日常回归主要依赖 `native-renderer` 的测试（它直接编译本包源码）。
- 构建命令 `dev` / `build` / `build:typecheck`（`vue-tsc -b && vite build`）/ `build:lib:*`。
- 截至本次检查：`dist-lib-designer`、`dist-lib-headless` 为 2026-12-03/04 新构建；`print/templates/matcher` 仍是 2026-09-21 旧构建，**做全量分发前需重跑 `build:lib`**。
- 工作区有 130 项未提交改动（含未跟踪的 `ui-features`、字体资源、控件剪贴板、`scope-preflight-css` 等），对应分支为快照分支。

---

## 3. native-renderer：Node 原生渲染服务

### 3.1 定位与硬约束

**模板 + 数据 → `LayoutResult`（mm） → node-canvas → PNG/JPEG 字节流**。与设计器/浏览器预览共用同一套布局引擎，只把 `TextMeasurer` 换成 `CanvasMeasurer`。

硬约束（`docs/native-renderer-spec.md`）：

- 运行期**不拉起任何浏览器 / WebView / worker**；原生渲染失败即失败，不回退浏览器链路。
- 测量与绘制共用同一个断行实现（`src/text-layout.ts`）与同一份字体解析（`src/fonts.ts`）。
- 单元格只使用测量字体：自定义 `fontFamily` 与 `italic` 在发布期被拒绝（决策 A）。

### 3.2 数据流

```
template(JSON) + data
      │  validateTemplate()（能力矩阵/字体告警）
      ▼
layoutTemplate()  →  @op/core/layout-engine/pagination-engine.layout()
      │                 measurer = CanvasMeasurer（node-canvas/Pango）
      ▼
LayoutResult（pages/header/body/footer, mm, spec 1.1）
      │  assertOutputBudget（单边/面积/页数/字节）
      ▼
renderLayout() → node-canvas 逐页绘制（page/table/controls/images/shape）
      │  含码强制 PNG
      ▼
encodePage() → PNG/JPEG Buffer（不落盘）
```

### 3.3 模块职责

| 文件/目录 | 职责 |
| --- | --- |
| `src/index.ts` | 公共 API：`renderTemplate`、`RenderError`、版本号、`LAYOUT_SPEC_VERSION` |
| `src/layout.ts` | `layoutTemplate()`：`layout()` + `CanvasMeasurer`，默认 `rowSpanHeight='expand'` |
| `src/measurer.ts` | `CanvasMeasurer`（`TextMeasurer` 的 node-canvas 实现）、`rawMeasure` |
| `src/text-layout.ts` | 断行模型（Chrome 语义复刻：`pre-wrap`、`break-word`、`-` 断点、CJK 禁则、超宽按字素切分） |
| `src/fonts.ts` | 系统字体注册（msyh/msyhbd/msyhl/simsun/simhei）、§3.2 族名映射、缺失自检 |
| `src/capability/validate.ts` | 发布期能力校验（italic/fontFamily/富文本/跨段 rowSpan/图片尺寸） |
| `src/render/page.ts` | 页面合成：背景/水印/页眉/正文/页脚/gridLines；`LayoutResult → canvas`；`encodePage` |
| `src/render/table.ts` | 表格：rowSpan/colSpan/consumed、5 种边框、行高压缩、单元格段 |
| `src/render/controls.ts` | 文本/图片/条码/二维码/形状/占位符 |
| `src/render/text-draw.ts` | 按 `measurer.layout()` 给出的行逐行绘制 |
| `src/render/images.ts` | 图片与内联 SVG：librsvg 尺寸改写、超采样、缓存、来源白名单 |
| `src/render/shape.ts` | rect/line：px→mm、border-box、圆角/虚线 |
| `src/cli.ts` | 运维 CLI：`fonts / validate / render / smoke / sign` |
| `src/server/*` | 预览/出图服务：入口、HTTP、HMAC、调度、缓存 |

### 3.4 文本与绘制要点

- **行高三档**（spec §1.2）：auto `max(6, contentHeight)`；表头 fixed `max(7.08625, userH)`；正文 fixed `max(3, userH)`。
- **行高压缩**：fixed 且 `userH < NATURAL_H(7.08625mm)` 时按 `compactCellStyle` 同步缩放字号/行高/内边距，浏览器预览与原生渲染必须一致。
- **rowSpan**：`expandRowSpanHeights` 差额均分、只增不减、向上量化 0.01mm、最多 8 轮；跨段/跨页不支持，跨段截断并告警 `ROWSPAN_TRUNCATED`。
- **字体**：Windows 服务器用 `Microsoft YaHei / SimSun / SimHei`；`Source Han Sans CN`/`PingFang SC` 回退到 Microsoft YaHei，`思源宋体/宋体` 回退 SimSun。缺 Microsoft YaHei 时启动直接失败（`RENDER_FAILED`）。
- **SVG（条码/QR）**：librsvg 不接受 `width=100%`，加载前按 `viewBox` 改写为绝对像素；超采样到 288dpi 等效；`preserveAspectRatio="none"` 拉伸铺满，其余 contain。
- **图片**：只允许内联 SVG / `data:image` / `http(s)`；`file:`、裸路径、`blob:` 拒绝；`IMAGE_ALLOWED_HOSTS` 可限定主机。
- **形状**：`strokeWidth/cornerRadius/strokeDashArray` 单位是 px，需 `×25.4/96`；`circle` → 椭圆；`fill:'transparent'` 不填充。

### 3.5 预览/出图服务（`src/server/`）

| 端点 | 用途 | 行为 |
| --- | --- | --- |
| `POST /preview` | 设计器预览 | 必填 `sessionId`；同会话串行、新请求取代旧请求（409 `SUPERSEDED`）；忙时 350ms 抖动合并；超时 5s（含排队）；缓存 60s/LRU 64 |
| `POST /render` | APP/打印出图 | 无 `sessionId`、无去抖、无取代；独立队列/缓存；超时 15s、并发 2、队列 64、缓存 300s/LRU 128；响应头 `X-Render-Channel: print` |
| `GET /healthz` | 健康检查 | 签名后返回 enabled/版本/字体/两条队列与缓存状态 |

- **鉴权**：全部端点 HMAC-SHA256；头 `X-OpenPrint-Timestamp / Nonce / Signature`；签名串 `${timestamp}\n${nonce}\nsha256(body)`；时间窗 ±5 分钟 + nonce 重放拒绝。**无匿名端点**。
- **kill switch**：`NATIVE_RENDERER_ENABLED=false` → `/preview` 与 `/render` 均 503 `DISABLED`。
- **默认监听** `127.0.0.1:18500`；设计器/APP 鉴权在 BFF/UMC，原生服务不存用户态。
- **缓存**：键 = 模板快照 + 数据 + 输出参数 + renderer/spec 版本；`ETag`/`If-None-Match` → 304 不触发渲染。
- **错误码**：400 BAD_REQUEST、401 AUTH_*、409 SUPERSEDED/CANCELLED、413 BODY_TOO_LARGE/RENDER_TOO_LARGE、422 TEMPLATE_*、429 BUSY、500 RENDER_FAILED、503 DISABLED、504 TIMEOUT。

依赖 `PREVIEW_HMAC_SECRET`（≥32 字符，必填）；其余 `PREVIEW_*` / `RENDER_*` 环境变量完整表见 `docs/native-preview-service.md` §5。

### 3.6 测试与验证基线

| 门禁 | 内容 |
| --- | --- |
| 单测 **109 例** | 断行模型、字体映射、能力校验、端到端（合并/码/形状/尺寸/上限/错误码）、语料 golden、预览/出图服务（HMAC/重放/取代/去抖/缓存/超时/413/429）、图片策略 |
| 语料 golden | 10 个真实模板 96dpi 首页 PNG 逐字节 sha256 比对（`test/fixtures/corpus-golden.json`）；POC 拆分重构后 10/10 一致 |
| 测量基线 | 1191 例 vs Edge oracle：行数一致 98.99%，差 ≤1 行 100%，MAE 0.051mm；真实单元格宽 ≥10mm 一致率 99.60% |
| 可扫性 | CODE128 → ZXing、QR → jsQR；192dpi 实测解码正确 |
| 服务验收 | 签名 `/preview` 与 `/render` 对「1. 成品检验报告」96dpi 输出均为 15649 字节 / sha256 `365eb1bb…`，与语料 golden 逐字节一致 |

### 3.7 与上游 report-designer 的耦合

`native-renderer/vite.config.mjs`：

```js
resolve: { alias: { '@op': '../report-designer/src/op', '@': '../report-designer/src' } }
build: { ssr: true, target: 'node22', external: ['canvas'], rollupOptions: { input: { index, cli, server, 'server-api' } } }
```

因为 `report-designer` 包没有 `main/exports`，headless 入口也没导出 `layout()`，所以只能直接编译其源码。**升级 report-designer 后必须重跑 `npm test`**（语料 golden 会拦截像素偏移）。

---

## 4. openprint-render-dotnet：.NET 原生渲染服务

### 4.1 定位与原理

独立 .NET 服务端渲染 PoC：运行期 **不依赖 Node、Chromium、系统字体**。

- **构建期允许 Node**：用 esbuild 把 `report-designer` 的布局引擎打成 `layout.bundle.js`（约 2.0MB IIFE，target es2015）。
- **运行期 .NET**：Jint 4.18 执行 bundle 得到 `LayoutResult`，SkiaSharp 3 + HarfBuzz 测量与绘制，输出 PNG/JPEG。
- **字体**：只用 `runtime/fonts/` 下 4 款 Noto CJK SC（OFL-1.1，SHA-256 冻结），不读系统字体目录；`profileHash` 进入缓存键与 `/healthz`。

关键工程处理：

- **同步 Promise polyfill**：布局路径唯一的真实异步点是二维码 SVG；bundle 注入同步 Promise + 确定性 id（固定时钟 + LCG），保证 `LayoutResult` 可重复、缓存键/golden 稳定。
- **TextEncoder polyfill**：Jint 没有 `TextEncoder`，bundle 自带最小 UTF-8 实现，否则 QR 会降级 `BARCODE_FAILED`。
- **qrcode 取 browser 构建**：neutral 平台不会应用 `browser` 字段映射，必须显式 alias 到 `lib/browser.js`。
- **真实条码库**：Gate C 起 `@bwip-js/generic` 为真实 ESM；`dompurify/chartkit/mathkit` 仍为桩（能力矩阵外）。
- **失败即失败**：bundle/SHA-256/字体清单缺失 → 启动失败退出；渲染异常不匿名降级。

### 4.2 Gate A–F 验证结果

| Gate | 验证内容 | 结果 |
| --- | --- | --- |
| **A** | Jint 执行 bundle 与 Node oracle 的 LayoutResult 一致性 | **通过**：34/34 结构一致、34/34 原始 JSON 逐字节一致；含 60 行 stress（312KB LayoutResult）；Jint 单次 p50 43ms / p95 65ms；异步桥 fail-closed |
| **B** | 开源字体文本度量 vs Pango oracle | **通过**：1191 例（覆盖内 1176），行数 100% 一致、高度 MAE 0.0000mm、宽度 p99 0.192%（行级 0.265%）/max 0.280%；15 例 emoji 越界探针不计阈值；4 款 Noto 字体 SHA-256 冻结 |
| **C** | 真实字体度量下的完整布局（真实 bwip/qrcode） | **通过**：34/34 LayoutResult 逐字节一致（78 页 / 336 节点 / 1003 行 / 3576 cell）；旧 Microsoft 字体基线与本批结果也逐字节一致 |
| **D** | Skia 绘制 + 像素 + 可扫性 + 图片策略 | **部分通过**：页面尺寸 30/30 精确相等；像素阈值 23/30（96dpi 11/15、192dpi 12/15；最差 delta 8.43%、SSIM 0.9047、墨迹 bbox 2px）；扫码 26/44；策略 28/28；失败集中在字体栅格化 hinting 与水印抗锯齿，扫码缺口为 96dpi 物理下限与 ZXing 每页最多报 4 码的检测器上限 |
| **E** | Windows / Linux 双平台 | **通过**：Gate C 34/34、Gate D 尺寸 30/30、解码集合 12/12 一致；发布物递归扫描无 node；Linux 用 WSL2（非容器） |
| **F** | 性能与内存 | **通过**：空模板 layout p95 82.4/91.0ms；120 行 A4 5 页 60.7/59.4ms；192dpi render p95 100.3/97.2ms；`/preview` 端到端最差 873.7/855.9ms；并发 2 请求 40/40、峰值 433/561MiB；冷启动 2.38/2.25s |

Gate D 已修复的上游引擎缺陷（2026-11-27）：

1. **同字段 QR + 条码缓存键冲突**：`precomputeCodeSvgsForCells` 的 key 补 `fmt/kind/showText/display` 等，QR 结果不再覆盖同键条码。
2. **bwip-js 传 `width` 导致非整数 module**：条码绘制不再传 `width`，容器宽度交给 SVG 拉伸。
3. **空文本单元格挤压视觉段**：仅 .NET 绘制层修正（`cell.Text` 空白时 `textH=0`）；`native-renderer/src/render/table.ts` 存在同样缺陷但按只读约定未改。

> 详细数据、复现命令与阈值见 `openprint-render-dotnet/poc/README.md`。

### 4.3 宿主 `OpenPrint.Render.Api`

| 组件 | 职责 |
| --- | --- |
| `Program.cs` | WebApplication 启动：HostOptions → LayoutScript → HmacAuthenticator → RenderHost；中间件顺序 ErrorHandling → RawBody（8MB 上限）→ Hmac；端点映射 |
| `HostOptions.cs` | 环境变量/路径校验：`OPENPRINT_HMAC_SECRET`（≥32）、`OPENPRINT_URLS`、bundle 路径与 SHA-256、字体目录/映射、队列/超时/缓存/并发 |
| `Contracts/` | `RenderRequest`、`StableJson`（确定性序列化）、`TemplateValidator`（发布期能力校验） |
| `Hmac/HmacAuthenticator.cs` | 与 Node 服务同构的 HMAC 校验（时间窗 + nonce 重放） |
| `Rendering/LayoutScript.cs` | 加载 bundle、校验 SHA-256、Jint Engine/PrepareScript 管理 |
| `Rendering/RenderHost.cs` | 布局 + 绘制的总编排 |
| `Rendering/RenderQueue.cs` / `PreviewScheduler.cs` | `/render` 队列与 `/preview` 会话调度（去抖/取代） |
| `Rendering/RenderCache.cs` | TTL + LRU + 字节上限，ETag/304 |
| `Rendering/RenderWorker.cs` / `RenderTypes.cs` | 绘制 worker 与结果类型 |
| `Http/RenderEndpoints.cs` | `POST /render`、`POST /preview`、`GET /healthz`，全部在 HMAC 之后 |
| `VersionInfo.cs` | `0.1.0-dotnet`；`LAYOUT_SPEC_VERSION=1.1`；默认 `{maxPages:50,rowSpanHeight:'expand'}`；dpi 96/144/192/288/384 |

启动：

```bash
export OPENPRINT_HMAC_SECRET=...          # ≥32 字符，必填
export OPENPRINT_URLS=http://127.0.0.1:18500
dotnet run --project src/OpenPrint.Render.Api -c Release
```

启动时校验 bundle SHA-256 与字体清单，缺失即失败退出。常用环境变量：`OPENPRINT_RENDER_ENABLED`（kill switch）、`OPENPRINT_RENDER_TIMEOUT_MS` / `OPENPRINT_PREVIEW_TIMEOUT_MS`、`OPENPRINT_PREVIEW_DEBOUNCE_MS`、`OPENPRINT_RENDER_CONCURRENCY` / `OPENPRINT_PREVIEW_CONCURRENCY`、`OPENPRINT_RENDER_QUEUE` / `OPENPRINT_PREVIEW_QUEUE`、`OPENPRINT_MAX_BODY_BYTES`、`*_CACHE_TTL_MS` / `*_CACHE_MAX_ENTRIES` / `*_CACHE_MAX_BYTES`。

### 4.4 runtime 资源与 bundle 同步

```
runtime/
  font-map.json                 族名 → Noto 字体映射
  fonts/
    manifest.json               4 款字体 + SHA-256 + profileHash
    NotoSansCJKsc-Regular.otf   16.4MB
    NotoSansCJKsc-Bold.otf      17.0MB
    NotoSerifCJKsc-Regular.otf  24.5MB
    NotoSerifCJKsc-Bold.otf     25.5MB
    LICENSE.txt                 OFL-1.1
  layout/
    layout.bundle.js            ~2.0MB，当前 SHA-256 57eba954…（2026-12-03）
    layout.bundle.sha256
```

- **bundle 生成**：`poc/gate-c/build.mjs`（esbuild IIFE es2015、同步 Promise、确定性 id、TextEncoder polyfill、真实 bwip/qrcode）。
- **同步纪律**：`report-designer` 布局引擎有改动（行高/合并/QR showText/textOverflow 等）时必须重新 build bundle、更新 `layout.bundle.sha256`，并重跑 Gate A/C 与宿主烟测；当前 bundle 为 2026-12-03 版本（固定行高/合并/QR showText/textOverflow 已同步）。

### 4.5 与 native-renderer 的差异

| 维度 | native-renderer | openprint-render-dotnet |
| --- | --- | --- |
| 字体来源 | Windows 系统字体 | 仓库自带 Noto CJK，**不读系统字体** |
| 测量 | node-canvas/Pango | SkiaSharp + HarfBuzz，按 Unicode script 分段 shaping、tab→空格 |
| 条码/QR | bwip-js/qrcode + librsvg | 同一 bundle 内真实库 + 自研 `SvgMini` 绘制 |
| 字体宽度差异 | 与浏览器预览可能换行不同 | 冻结字体基线；与 Pango oracle 覆盖范围内行数/高度零差异，宽度 p99 0.192% |
| 部署 | 需要 Node 22 + native `canvas` 预编译 | self-contained win-x64/linux-x64，无 Node |
| 现状 | 生产可用（109 测试 + golden） | PoC → 服务已落地；Gate D 像素/扫码部分通过 |

### 4.6 已知限制

- **Gate D 部分通过**：96dpi 密集 CJK 受 FreeType hintslight vs Skia 栅格化差异影响；水印 AA 边缘使 bbox 偏差 2px（收紧阈值后一致）。不减阈值、不掩饰。
- **扫码 26/44**：08/11 在 96dpi 是模块像素物理下限（144dpi 起通过）；31 的缺口是 ZXing `DecodeMultiple` 每页最多 4 码的检测上限，条码本身已正确绘制。
- **Linux 来自 WSL2**，不是生产容器；上线前需在目标镜像重跑 Gate E/F。
- **`pageIndex`**（只取某页）：宿主 `RenderWorker` 已实现 0-based 取页（越界返回 500）；`poc/README.md` 里"服务层 P1"的字样已过时。
- tableStyle 还差 header-green、three-segment、timetable 三种预设；http(s) 图片仅策略验证，未做像素对照；JPEG 输出未做像素对照。

---

## 5. 三系统协同与宿主集成

### 5.1 运行时拓扑（设计器 + 打印预览 + 原生出图）

```
┌──────────────────────────── 浏览器 ────────────────────────────┐
│  业务页 Vue                     print.html（新 tab，headless）  │
│  - 表单/按钮                    - 读 sessionStorage            │
│  - sessionStorage 写             - POST MES/UMC Render*         │
│  - window.open 新 tab            - render({template,data})      │
└───────────┬───────────────────────────────┬────────────────────┘
            │ Vite/nginx proxy              │
            ▼                               ▼
   UMC XY.UserMgr.Service            MES XY.MES.Service（旧链路）
   /api/PrintTemplate CRUD           /api/Print/RenderPost
   /api/PrintDataSource              ├─ 拉 UMC 模板列表 → AutoMatch
   /api/Print/RenderPost（方案 A）    └─ 拉模板 Content → RenderResponse
   /api/Print/RenderImage（新）
            │ NativeRenderClient（HMAC）
            ▼
   native-renderer 127.0.0.1:18500
   /preview（设计器）  /render（APP/打印）
            │ layout() + node-canvas
            ▼
        PNG/JPEG bytes
```

> .NET 版把最下面一层整体替换为 `OpenPrint.Render.Api`（Jint + SkiaSharp），HTTP 契约与 HMAC 同构。

### 5.2 前端接入（三种典型路径）

1. **通用宿主**（`docs/host-integration-guide.md`）：拷贝 `dist-lib-*` 到宿主、配 Vite alias、`app.use(pinia)` → `installReportDesigner` → `<OpenPrintDesigner />`；5 个后端 REST 接口契约。
2. **front-main / Front1103**（`docs/report-designer-integration-guide.md`）：
   - 设计器 `/designer` 直连 UMC（Vite proxy `/umcapi`，**必须 `pathRewrite '^/umcapi'→''`**）。
   - 打印预览 `/print.html` 调 MES（`/api/print`）或 UMC（方案 A 后），headless SDK 渲染到 DOM，`window.print()`。
   - 生产环境 `baseUrl = VITE_APP_URL + '/umcapi'`（直打网关，无 proxy）；`ifms-report-designer` 分发壳；bundle externals 仅 `vue/vue-router/pinia/naive-ui`。
3. **独立运行**：`report-designer` 自带 demo 应用（`pnpm dev`），路由 `/templates`、`/designer`、`/matcher`、`/print`。

### 5.3 后端接入

| 系统 | 关键文件 | 说明 |
| --- | --- | --- |
| UMC 模板 CRUD | `XY.UserMgr.Service/Controllers/PrintModule/PrintTemplateController.cs` | 5 个端点；`[NoWrapResult]`；DI 需手动 `RegisterType<PrintTemplateService>()`（iany 只扫 `IInject`） |
| UMC 数据源 | `PrintDataSourceController.cs` | 字段树目录 |
| UMC 旧渲染（方案 A） | `PrintRenderController.cs` | 本地调 `IPrintTemplateService`；数组包装、无 Header 分流、表格行字段匹配、9 操作符、大小写不敏感 |
| UMC APP 出图（原生） | `PrintImageController.cs` + `PrintTemplateResolver.cs` + `Infrastructure/NativeRenderClient.cs` | 受 iany AuthFilter 保护；表单 `dataBase64` 优先；HMAC 调 `/render`；透传图片字节与 `X-Page-*`/ETag |
| MES 旧链路 | `XY.MES.Service/Controllers/PrintModule/PrintRenderController.cs` + `Middleware/RenderCleanupMiddleware.cs` | 中间层 + 3 层 iany 编码兜底（POST form / GBK 逆向 / 手工 JSON） |
| 设计器预览 BFF | `ReportDesigner.Api`（规划） | `/preview` 端点与设计器会话鉴权仍待接 |

UMC 配置：

```json
{
  "NativeRender": {
    "BaseUrl": "http://127.0.0.1:18500",
    "HmacSecret": "<与原生服务 PREVIEW_HMAC_SECRET 相同，≥32 字符>",
    "TimeoutMs": 20000
  }
}
```

**`BaseUrl` 必须直连原生服务**（如 `http://127.0.0.1:18500`），不能指向网关（如 `http://192.168.0.128:28080/PrintRender`）——网关会返回 200 + 业务错误 JSON，`NativeRenderClient` 会把 JSON 当图片，表现为 1102/空图。

工作区有两份 UMC 副本：`260817/261102`（2026-11-27 `RenderImage` 端到端联调所用）与 `261102-UMC`（另一工作副本，上面的 appsettings 示例取自后者）；两者改动需手动保持一致。

### 5.4 端口与地址速查

| 服务 | 地址/端口 | 备注 |
| --- | --- | --- |
| report-designer dev | `localhost:5173`（Vite 默认） | `pnpm dev` |
| Front 业务前端 dev | `localhost:8899` | Vite proxy |
| UMC dev | `localhost:5000` | `XY.UserMgr.Service` |
| UMC 生产网关 | `192.168.0.128:28097` / `192.168.0.225:28097` | IIS in-process，不重写 URL |
| MES dev | `localhost:5100` | `XY.MES.Service` |
| native-renderer | `127.0.0.1:18500` | 只监听回环 |
| openprint-render-dotnet | `127.0.0.1:18500`（`OPENPRINT_URLS`） | 与 Node 版二选一 |
| 本机打印客户端 | `127.0.0.1:18888` | `report-designer` print-client |

### 5.5 跨系统关键坑（来自实战）

| 现象 | 根因 | 处理 |
| --- | --- | --- |
| 设计器表格空框/按钮失效 | vue/vue-router/naive-ui 版本不匹配 | `vue-router` 必须 5.x；pinia 必须先 `app.use` |
| 设计器保存 404/302 | Vite proxy 没剥 `/umcapi` 前缀 | `pathRewrite {'^/umcapi':''}`；UMC `[HttpPathPrefix]` |
| 中文变 `%B5%C2…` | iany GBK/URL 编码 | POST + form；`RenderCleanupMiddleware`；`dataBase64` |
| 431 Request Header Too Large | GET URL 塞大 JSON + 登录 cookie 超 Vite 16KB | 改 POST + form body |
| 生产打印 `1103 解析Token失败` | `token` cookie 是 sessionId(GUID)，被当 JWT 塞 `AuthUserToken` | GUID 正则命中时不发 header，交给同源 HttpOnly cookie |
| 宿主整站居中/图标下移 | designer 库带出 demo `style.css`/UnoCSS preflight | 构建期 `scope-preflight-css`；`lib-entry` 禁止 import demo 样式 |
| ReportItems 路径全空 | headless bundle 过期（缺 `[]` 路径解析） | 重新 build + 复制到宿主 `public/lib` |
| 原生出图 1102/空图 | `NativeRender:BaseUrl` 指向网关 | 直连原生服务端口 |
| UMC PUT 500 | 缺 UnitOfWork / Name NOT NULL | `StartWorkUnit` + `IsNullOrWhiteSpace` 兜底 |
| DI 激活失败 | iany `RegisterAssemblyDefault` 只扫 `IInject` | `ApplicationModule` 手动 `RegisterType` |

---

## 6. 构建、运行、测试速查

### 6.1 report-designer

```bash
cd report-designer
pnpm install
pnpm dev                    # 独立 demo
pnpm build                  # 应用构建
pnpm build:typecheck        # vue-tsc -b && vite build
pnpm build:lib              # 全部库入口 + 同步脚本
```

### 6.2 native-renderer

```bash
cd native-renderer
npm install
npm run build

node dist/cli.js fonts      # 字体自检（Windows 必须全 ✓）
node dist/cli.js smoke      # 10 个真实模板空数据冒烟
npm test                    # 109 例
npm run typecheck

# 预览/出图服务
PREVIEW_HMAC_SECRET='<32+ 字符>' node dist/server.js
# → http://127.0.0.1:18500（enabled=true, fonts=required, channels=preview,render）
```

CLI：

```bash
node dist/cli.js validate path/to/template.json
node dist/cli.js render template.json --data data.json --out out --dpi 192 --format png
node dist/cli.js smoke --out out/all --dpi 96
node dist/cli.js sign --body '{"sessionId":"s","template":{}}'
```

### 6.3 openprint-render-dotnet

```bash
cd openprint-render-dotnet

# 宿主
export OPENPRINT_HMAC_SECRET=...          # ≥32 字符
export OPENPRINT_URLS=http://127.0.0.1:18500
dotnet run --project src/OpenPrint.Render.Api -c Release

# 烟测 / 单模板 / 压测
OPENPRINT_HMAC_SECRET=... node src/OpenPrint.Render.Api/smoke/smoke.mjs
OPENPRINT_HMAC_SECRET=... node src/OpenPrint.Render.Api/smoke/render-one.mjs poc/gate-f/cases/empty.json out.png --dpi 192 --page 0
OPENPRINT_HMAC_SECRET=... SOAK_BASE=http://127.0.0.1:18502 SOAK_SECONDS=60 node src/OpenPrint.Render.Api/smoke/soak.mjs

# Gate 复现
cd poc/gate-c && node build.mjs           # 重新生成 layout.bundle.js
dotnet run --project poc/GateC -c Release -- --cases poc/gate-a/out/cases --out poc/gate-c/out/csharp-cases --bundle poc/gate-c/dist/layout.bundle.js --fonts runtime/fonts
```

### 6.4 集成链路（dev）

```bash
# 1) UMC 5000
# 2) MES 5100（如有旧链路）
# 3) 原生服务 18500
# 4) 前端 Vite（Front 8899 / report-designer demo）
# 5) vite proxy：/umcapi → UMC（剥前缀）、/api/print → MES/UMC
```

---

## 7. 质量门禁与验证资产

| 资产 | 位置 | 说明 |
| --- | --- | --- |
| 布局规格 | `docs/native-renderer-spec.md` | 冻结 v1（spec 1.1）；行高/压缩/rowSpan/断行/能力矩阵/输出上限 |
| 渲染服务契约 | `docs/native-preview-service.md` | HMAC、端点、错误码、环境变量、BFF/APP 建议 |
| APP 出图端点 | `docs/native-app-print-endpoint.md` | UMC `RenderImage` 表单契约、错误映射、验收清单 |
| 原生语料 golden | `native-renderer/test/fixtures/corpus-golden.json` | 10 模板 96dpi 首页 PNG sha256 + 字节数 |
| 测量基线 | `native-renderer/test/text-layout.test.ts` + spec §3.3 | 1191 例 vs Edge/Pango oracle |
| 服务单测 | `native-renderer/test/preview-*.test.ts` / `render-http.test.ts` / `images-policy.test.ts` | HMAC/重放/去抖/取代/缓存/413/429/503/图片来源 |
| .NET Gate | `openprint-render-dotnet/poc/README.md` | A–F 的方法、阈值、原始数据、复现命令 |
| .NET 宿主烟测 | `openprint-render-dotnet/src/OpenPrint.Render.Api/smoke/smoke.mjs` | 43 项签名烟测（鉴权/缓存 304/取代/能力校验/多页/JPEG/并发/kill switch/body 上限） |
| 集成验收清单 | `docs/report-designer-integration-guide.md` §9、`docs/native-app-print-endpoint.md` §8 | 12 项端到端 + APP 出图 15 项 |

更新 golden 基线必须显式执行并说明原因：

```bash
cd native-renderer
UPDATE_GOLDEN=1 npx vitest run test/corpus.test.ts
```

---

## 8. 现状、风险与待办

### 8.1 report-designer

- **测试基础设施**：95 个 spec 存在，但无 `test` 脚本、无 vitest 配置；`vue-tsc`/`vite build` 历史上出现过 OOM 与预存类型错误，CI 基线不稳定。
- **库产物不一致**：designer/headless 已新构建，print/templates/matcher 仍是旧构建；分发前需全量 `build:lib`。
- **工作区未提交改动多**：当前为快照分支（130 项改动），提交/发布需先确认快照范围。
- **CSS 泄漏**已通过 `scope-preflight-css` 收敛到 `.openprint-shell`；新增库入口时不要绕过该脚本。

### 8.2 native-renderer

- BFF（ReportDesigner.Api）的 `/preview` 端点与设计器会话鉴权仍待接（契约已定稿）。
- 可扫性门禁（ZXing/jsQR）仍是独立脚本，尚未并入 CI。
- 输出契约最终值（格式/dpi/字节上限）待用户拍板；当前按 spec §5 默认值 + 硬上限实现。
- 多页流式表格绘制链路未用真实流式模板验证（现有 10 模板在 120 行数据下均单页 auto-expand）。
- 单元格内「文字 + svg/image」混排按垂直堆叠近似（真实模板 0/313 命中）。
- 上游引擎条码路径有遗留 `console.log`（不影响输出）。

### 8.3 openprint-render-dotnet

- **Gate D 仍为部分通过**（像素 23/30、扫码 26/44）；缺口已定性，不在阈值上凑通过。
- Linux 验收用 WSL2，需在目标容器/CI 重跑 Gate E/F。
- 部分 tableStyle 预设（header-green / three-segment / timetable）、http(s) 图片像素对照、JPEG 像素对照仍待补；`pageIndex` 宿主已实现。
- 当前 `runtime/layout/layout.bundle.js` 为 2026-12-03 版，对应 bundle 与 C# 绘制层同步（固定行高/合并/QR showText/textOverflow）在当前工作树**尚未提交**；上游引擎再变必须重新 build + 重冻 golden + 重跑 Gate A/C。
- .NET 宿主目标运行时（UMC 为 .NET Core 3.1）与 PoC（.NET 10）不同，发布前需按宿主版本适配/验证。

### 8.4 集成侧

- `261102-UMC` 的旧 `PrintRenderController.IsMatched` 只有 4 个操作符，新端点用 9 个；建议旧控制器复用 `PrintTemplateResolver` 统一语义。
- UMC 三个新增 `.cs` 需在 Windows + VS / .NET Core 3.1 构建机编译并做端到端验收（本机只有 .NET 10 SDK，且部分 `.cs` 有 DLP 加密）。
- `NativeRender:BaseUrl` 必须直连原生服务，不能走网关。
- 多租户/模板权限（`Visibility`/`Permissions`）、SSRF 出口策略、UMC 侧限流仍待补。

---

## 9. 关联文档索引

| 文档 | 内容 |
| --- | --- |
| `docs/native-renderer-spec.md` | **原生渲染规格（冻结 v1）**：LayoutSpec 1.1、SpanSpec、TextSpec、CapabilitySpec、OutputSpec、CI 门禁 |
| `docs/native-preview-service.md` | 原生预览/出图服务：拓扑、HMAC、`/preview` `/render` `/healthz`、错误码、环境变量、部署 |
| `docs/native-app-print-endpoint.md` | APP 出图端点：UMC `POST /api/Print/RenderImage` 表单契约、错误映射、配置、验收清单 |
| `docs/report-designer-integration-guide.md` | 设计器 + 打印预览接入 6 步、5 系统拓扑、12 项验证、11 个常见坑 |
| `docs/host-integration-guide.md` | 通用宿主集成：库产物、installReportDesigner、5 个工作流、headless API 速查 |
| `docs/MES打印预览改造方案.md` | UMC 模板/数据源/渲染代码 + MES 中间层 + iany 三层兜底（历史方案） |
| `docs/report-designer-migration-plan-A.md` | 方案 A：渲染逻辑全部归 UMC 的完整代码迁移指南 |
| `docs/report-designer-migration-plan-A-261102-execution-summary.md` | 方案 A 在 261102 UMC 项目的执行总结与 8 个问题修复 |
| `docs/nginx-mes-print-deployment.md` | 生产 nginx 配置 |
| `native-renderer/README.md` | Node 原生渲染器：模块、API、CLI、服务、字体、测试基线 |
| `openprint-render-dotnet/README.md` | .NET 渲染 PoC：Gate 状态、宿主运行、烟测命令 |
| `openprint-render-dotnet/poc/README.md` | Gate A–F 完整实验记录：方法、阈值、结果、复现命令 |

---

*本文由代码与文档实际内容整理，生成于 2026-12-04。契约细节以 `docs/` 下专题文档为准。*
