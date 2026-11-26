# OpenPrint Render (.NET) — PoC

独立 .NET 服务端渲染 PoC：用 **Jint** 执行现有 TypeScript 布局引擎（`layout.bundle.js`），用 **SkiaSharp** 绘制并输出 PNG/JPEG；运行期不依赖 Node、Chromium 或系统字体。

- Gate A–F 方法、结果与复现命令：[poc/README.md](poc/README.md)
- 源码：`poc/JintGateA`、`poc/GateB`、`poc/GateC`、`poc/GateD`（C#）；`poc/gate-*`（bundle 构建与对照脚本）
- 字体基线：`runtime/fonts/manifest.json`（OFL-1.1；字体二进制不入库，见 [runtime/fonts/README.md](runtime/fonts/README.md)）
- 当前状态（2026-11-26）：Gate A/B/C 通过，Gate D 部分通过，Gate E/F 通过；生产化 HTTP 服务尚未开始。

构建期允许 Node（生成 bundle / oracle）；运行期无 Node。
