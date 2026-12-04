# OpenPrint Render (.NET) — PoC

独立 .NET 服务端渲染 PoC：用 **Jint** 执行现有 TypeScript 布局引擎（`layout.bundle.js`），用 **SkiaSharp** 绘制并输出 PNG/JPEG；运行期不依赖 Node、Chromium 或系统字体。

- Gate A–F 方法、结果与复现命令：[poc/README.md](poc/README.md)
- 源码：`poc/JintGateA`、`poc/GateB`、`poc/GateC`、`poc/GateD`（C#）；`poc/gate-*`（bundle 构建与对照脚本）
- 字体基线：`runtime/fonts/manifest.json`（OFL-1.1；字体二进制不入库，见 [runtime/fonts/README.md](runtime/fonts/README.md)）
- HTTP 宿主：`src/OpenPrint.Render.Api`（HMAC 签名的 `/healthz`、`/render`、`/preview`；无匿名端点；队列/超时/去抖/取代/缓存/能力校验；失败即失败，无浏览器回退）
- 宿主烟测：`src/OpenPrint.Render.Api/smoke/smoke.mjs`（签名、鉴权、缓存/304、preview 取代、rowSpan 能力校验、多页/JPEG、并发、kill switch、请求体上限）
- 当前状态（2026-11-27）：Gate A/B/C 通过，Gate D 部分通过，Gate E/F 通过；自包含 win-x64 与 linux-x64 发布各通过 43 项签名烟测；UMC 副本（`260817/261102`）`POST /api/Print/RenderImage` 端到端已跑通（含条码模板、auto 匹配、404/400/500、kill switch）。

构建期允许 Node（生成 bundle / oracle）；运行期无 Node。

## 宿主运行

```bash
export OPENPRINT_HMAC_SECRET=...          # ≥32 字符，必填（否则拒绝启动）
export OPENPRINT_URLS=http://127.0.0.1:18500
# 可选：OPENPRINT_FONT_DIR / OPENPRINT_FONT_MAP / OPENPRINT_LAYOUT_BUNDLE
dotnet run --project src/OpenPrint.Render.Api -c Release
```

启动时校验 bundle SHA-256（`runtime/layout/layout.bundle.sha256` 或 `OPENPRINT_LAYOUT_BUNDLE_SHA256`）与字体清单（4 个 Noto CJK + `manifest.json`），缺失即失败退出。

常用环境变量：`OPENPRINT_RENDER_ENABLED`（kill switch）、`OPENPRINT_RENDER_TIMEOUT_MS` / `OPENPRINT_PREVIEW_TIMEOUT_MS`、`OPENPRINT_PREVIEW_DEBOUNCE_MS`、`OPENPRINT_RENDER_CONCURRENCY` / `OPENPRINT_PREVIEW_CONCURRENCY`、`OPENPRINT_RENDER_QUEUE` / `OPENPRINT_PREVIEW_QUEUE`、`OPENPRINT_MAX_BODY_BYTES`、`*_CACHE_TTL_MS` / `*_CACHE_MAX_ENTRIES` / `*_CACHE_MAX_BYTES`。

```bash
# 签名烟测（43 项）/ 单模板手动出图 / 有界压测
OPENPRINT_HMAC_SECRET=... node src/OpenPrint.Render.Api/smoke/smoke.mjs
OPENPRINT_HMAC_SECRET=... node src/OpenPrint.Render.Api/smoke/render-one.mjs poc/gate-f/cases/empty.json out.png --dpi 192 --page 0
OPENPRINT_HMAC_SECRET=... SOAK_BASE=http://127.0.0.1:18502 SOAK_SECONDS=60 node src/OpenPrint.Render.Api/smoke/soak.mjs
```
