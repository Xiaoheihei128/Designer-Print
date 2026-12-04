# openprint-native-renderer

OpenPrint 报表的**无浏览器原生渲染后端**：`模板 + 数据 → LayoutResult（mm） → node-canvas → PNG/JPEG 字节流`。

与 `report-designer`（设计器 / 浏览器预览）共用**同一套布局引擎**，只把 `TextMeasurer` 换成 node-canvas 的实现。契约冻结在 [`docs/native-renderer-spec.md`](../docs/native-renderer-spec.md)。

## 硬约束

- **不拉起任何浏览器 / WebView / worker**。原生渲染失败即失败，不回退浏览器链路。
- 测量与绘制共用同一个断行实现（`src/text-layout.ts`）与同一份字体解析（`src/fonts.ts`）。
- 单元格只使用测量字体（决策 A）：`fontFamily` 自定义、`italic` 在发布期被拒绝。

## 目录

```
src/
  index.ts              公共 API：renderTemplate / RenderError / 版本号
  layout.ts             layoutTemplate()：layout() + CanvasMeasurer
  measurer.ts           CanvasMeasurer（TextMeasurer 的 node-canvas 实现）
  text-layout.ts        断行模型（Chrome 语义复刻，规格 §3.1）
  fonts.ts              系统字体注册 + §3.2 族名映射 + 缺失自检
  capability/validate.ts 发布期能力校验（规格 §4.2）
  render/
    page.ts             页面合成（背景/水印/页眉/正文/页脚/网格线）+ LayoutResult→canvas
    table.ts            表格：rowSpan/colSpan/consumed、5 种边框、行高压缩
    controls.ts         文本/图片/条码/二维码/形状/占位符
    text-draw.ts        文本绘制（行由 measurer.layout() 给出）
    images.ts           图片与内联 SVG（librsvg 尺寸改写 + 超采样 + 缓存）
    shape.ts            rect / line（px 单位换算、border-box、圆角/虚线）
  cli.ts                运维 CLI（fonts / validate / render / smoke / sign）
  server/
    main.ts             服务入口（dist/server.js，env 配置 + kill switch）
    http.ts             POST /preview + POST /render + GET /healthz（全部 HMAC 签名，无匿名端点）
    auth.ts             BFF + HMAC 签名/时间窗/nonce 重放
    preview-service.ts  会话串行、抖动合并、取代取消、超时、缓存（两条通道复用）
    cache.ts            TTL + LRU
test/                   单测 + 合成模板端到端 + 真实模板 golden 基线 + 预览服务
```

## 快速开始

```bash
cd native-renderer
npm install
npm run build

node dist/cli.js fonts        # 字体自检（Windows 服务器必须全 ✓）
node dist/cli.js smoke        # 10 个真实模板（空数据，96dpi）
npm test                      # 109 例：断行/字体/能力/端到端/语料 golden/预览+出图服务/图片策略
npm run typecheck             # 只对本仓库做类型门禁（上游预存错误单独计数）
```

## CLI

```bash
# 发布期校验：单个模板或 _index.json 集合
node dist/cli.js validate path/to/template.json
node dist/cli.js validate path/to/_index.json --name 成品检验报告

# 渲染：输出到目录（多页文件名带 .pN）
node dist/cli.js render template.json --data data.json --out out --dpi 192 --format png

# 全量冒烟（默认读仓库内 ReportDesigner.Api 的模板库，可用 --index 覆盖）
node dist/cli.js smoke --out out/all --dpi 96

# 预览服务请求签名（密钥取 PREVIEW_HMAC_SECRET，输出三个请求头 JSON）
node dist/cli.js sign --body '{"sessionId":"s","template":{}}'
```

## API

```ts
import { renderTemplate, RenderError, validateTemplate } from 'openprint-native-renderer'

const report = validateTemplate(template)          // 发布期：能力矩阵 + 字体告警
if (!report.ok) throw new Error(report.issues[0]!.message)

const result = await renderTemplate({
  template,                                        // TemplateData 或 JSON 字符串
  data,
  dpi: 192,                                        // 96 / 144 / 192 / 288 / 384
  format: 'png',                                   // 含条码/二维码时 jpeg 会被强制为 png
})
result.pages[0].bytes                              // Buffer（不落盘）
result.timings                                     // { layoutMs, renderMs }
```

错误码（`RenderError.code`）：`TEMPLATE_UNSUPPORTED` / `TEMPLATE_INVALID` / `RENDER_FAILED` / `PAGE_OVERFLOW`（保留）/ `RENDER_TOO_LARGE`。

硬上限：单边 ≤32767px、面积 ≤250MPx、字节 ≤20MB/页、页数 ≤50。超限直接报错，不降采样静默交付。

## 原生预览 / 出图服务

BFF/UMC 内网调用的原生端点（**无匿名端点**：必须 HMAC 签名；设计器/APP 鉴权在 BFF/UMC）。
契约、.NET Core 3.1 签名示例、错误码表见 [docs/native-preview-service.md](../docs/native-preview-service.md)；
APP 接入见 [docs/native-app-print-endpoint.md](../docs/native-app-print-endpoint.md)。

```bash
PREVIEW_HMAC_SECRET='<32+ 字符>' node dist/server.js
# [native-render] listening on http://127.0.0.1:18500 (enabled=true, fonts=required, channels=preview,render)
```

- `POST /preview` → 单页 PNG/JPEG；按 `sessionId` 串行，新请求取代旧请求（409 `SUPERSEDED`）。
  抖动合并 350ms（空闲会话首个请求立即执行）、超时 5s（含排队）、缓存 60s/LRU 64、ETag/304。
- `POST /render` → APP/打印出图；**无 `sessionId`、无抖动、无取代**，独立队列/缓存；
  默认超时 15s、并发 2、缓存 300s/LRU 128；响应头 `X-Render-Channel: print`。
- 两条通道完全独立；`NATIVE_RENDERER_ENABLED=false` → 两条都 503。
- 嵌入宿主：`import { createPreviewServer } from 'openprint-native-renderer/server'`。
- 已验收：签名预览与出图对同一真实模板 96dpi 输出**逐字节一致**（15649 字节 / sha256 `365eb1bb…`）。
- 图片来源白名单：只允许内联 SVG / `data:image` / `http(s)`；`file:`、裸路径、`blob:` 拒绝。
  `IMAGE_ALLOWED_HOSTS=host[:port],...` 可限定 http(s) 主机；留空=允许任意 http(s)（建议配合出口策略）。

环境变量（完整表见文档）：`PREVIEW_HMAC_SECRET`（必填）、`PREVIEW_HOST`（默认 127.0.0.1）、
`PREVIEW_PORT`（18500）、`PREVIEW_DEBOUNCE_MS`（350）、`PREVIEW_TIMEOUT_MS`（5000）、
`PREVIEW_MAX_CONCURRENCY`（1）、`PREVIEW_MAX_QUEUE`（64）、`PREVIEW_CACHE_TTL_MS`（60000）、
`PREVIEW_CACHE_MAX`（64）、`RENDER_TIMEOUT_MS`（15000）、`RENDER_MAX_CONCURRENCY`（2）、
`RENDER_MAX_QUEUE`（64）、`RENDER_CACHE_TTL_MS`（300000）、`RENDER_CACHE_MAX`（128）、
`PREVIEW_MAX_BODY_BYTES`（8MB，共用）、`PREVIEW_REQUIRE_FONTS`（true）、
`NATIVE_RENDERER_ENABLED`（true）、`IMAGE_ALLOWED_HOSTS`（空）。

## 字体（Windows 服务器）

| 文件 | 用途 |
| --- | --- |
| `msyh.ttc` / `msyhbd.ttc` / `msyhl.ttc` | Microsoft YaHei（必需） |
| `simsun.ttc` | SimSun |
| `simhei.ttf` | SimHei |

默认目录 `C:/Windows/Fonts`，用 `OPENPRINT_FONT_DIR` 覆盖。仓库自带的 WOFF2/OTTO 字体在 node-canvas 下不可用（规格 §3.2），**不要**尝试注册。

缺 `Microsoft YaHei` 时渲染入口直接抛错（`RENDER_FAILED`），不会静默出空字。

## 验证基线

| 门禁 | 位置 | 内容 |
| --- | --- | --- |
| 断行模型 | `test/text-layout.test.ts` | 12 例：`-` 断点、CJK、标点粘连、pre-wrap、超宽切分 |
| 字体映射 | `test/fonts.test.ts` | §3.2 全表 + 回退告警 |
| 能力校验 | `test/capability.test.ts` | italic/fontFamily/富文本/跨段 rowSpan/数据行 rowSpan/字体告警 |
| 端到端 | `test/render.test.ts` | 合并单元格 + 条码 + 二维码 + 形状；尺寸/格式/上限/错误码 |
| 真实语料 | `test/corpus.test.ts` | 10 个生产模板：能力校验全过 + 96dpi 输出逐字节 golden |
| 原生服务 | `test/preview-auth.test.ts` / `preview-service.test.ts` / `preview-http.test.ts` | HMAC/重放/时间窗、取代/抖动/并发/超时/缓存、401/503/304/413/422/429 |
| APP 出图 | `test/render-http.test.ts` | `/render` 无 sessionId、无取代、独立缓存、打印响应头、kill switch、真实渲染 |
| 图片策略 | `test/images-policy.test.ts` | 只放行 SVG/data:image/http(s)；`file:`/裸路径/blob: 拒绝；主机白名单 |

语料基线 `test/fixtures/corpus-golden.json` 记录每个模板首页 PNG 的 sha256 与字节数。
变更基线必须显式执行并说明原因：

```bash
UPDATE_GOLDEN=1 npx vitest run test/corpus.test.ts
```

（当前基线 = 从 POC 逐模块拆分重构前的输出，10/10 逐字节一致，证明移植无像素漂移。）

测量精度基线（1191 例 vs Edge oracle）见规格 §3.3：真实单元格宽 ≥10mm 行数一致率 99.60%、差 ≤1 行 100%、MAE 0.022mm。Edge oracle 只在开发机的对比脚本里跑，运行时零浏览器。

## 与 report-designer 的关系

`report-designer` 包没有 `main`/`exports` 入口，`lib-entry/headless.ts` 也未导出 `layout()`，因此本项目通过 Vite 别名直接编译其源码：

- `@op/*` → `../report-designer/src/op/*`
- `@/*` → `../report-designer/src/*`

产物是自包含 ESM（`canvas` 保持 external），`dist/index.js` 约 3MB。升级 report-designer 后必须重跑 `npm test`（语料 golden 会拦截像素偏移）。

## 待办

- BFF（ReportDesigner.Api）侧 `/preview` 端点与设计器会话鉴权对接（契约见 `docs/native-preview-service.md`）。
- UMC `PrintImageController` / `NativeRenderClient` 已在 `261102-UMC` 工作副本落地，
  需在 Windows + .NET Core 3.1 构建机编译并做端到端验收（清单见 `docs/native-app-print-endpoint.md` §8）。
- 条码可扫性门禁（ZXing/jsQR）并入 CI（当前为独立脚本）。
- 输出契约最终值（格式/dpi/字节上限）待用户拍板（规格 §5 默认值已落地）。
