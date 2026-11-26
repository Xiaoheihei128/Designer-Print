# OpenPrint .NET 渲染服务 — PoC

本目录是**可丢弃原型**，只用于验证设计可行性；生产代码在 `src/`、`tools/`、`tests/`（尚未创建）。
依据计划：`C:\Users\Lenovo\.claude\plans\dreamy-yawning-toast.md`。

## 环境

| 组件 | 版本 |
| --- | --- |
| .NET SDK | 10.0.402（runtime 10.0.13） |
| Node（仅构建期） | v22.23.0 |
| esbuild | 0.25.x |
| Jint | 4.18.1（NuGet） |

## 目录

```text
poc/
  gate-a/                 # 构建期 Node：bundle + Node oracle + 对比器 + 用例生成
    src/entry.ts          # __op_layout 同步边界（同步 Promise + 确定性 id + host measure）
    src/sync-promise.js   # 同步 Promise polyfill（banner 注入）
    stubs/                # Gate A 桩：bwip/qrcode/dompurify/mathkit/chartkit
    build.mjs             # esbuild IIFE（es2015，platform=neutral）
    make-cases.mjs        # 34 个用例（empty/sample/stress/synth）
    node-oracle.mjs       # Node 侧跑同一 bundle，输出 LayoutResult JSON
    compare.mjs           # 结构对比（1e-9 容差；容忍随机 id）
    fail-closed-check.mjs # 异步桥 fail-closed 断言
  JintGateA/              # C# 侧：Jint 执行同一 bundle，输出 LayoutResult JSON
  gate-b/                 # Gate B 构建期 Node：语料 + Pango oracle + 对照 + 诊断
    make-corpus.mjs       # 1191 例语料（285 cell × 4 宽度档 / 74 control / 832 synthetic）
    build.mjs             # 打包 report-designer 的 text-layout.ts（与生产同一份断行代码）
    node-measure.mjs      # Node oracle（Pango + 冻结字体）
    compare.mjs           # 与 C# 结果对照（覆盖审计 + 阈值 + 逐条差异）
    oracle-probe.mjs      # Pango 逐串宽度诊断
  GateB/                  # C# 侧：TextLayout 移植 + SkiaSharp+HarfBuzz 度量
    SkiaMeasurer.cs       # shaping / 脚本分段 / 覆盖审计 / 冻结回退链
    TextLayout.cs         # text-layout.ts 逐条移植（字素/CJK 禁则/overflow-wrap）
  gate-c/                 # Gate C：真实库 bundle + 两侧完整布局对照
    build.mjs             # 真实 bwip-js/qrcode（browser）+ TextEncoder polyfill
    node-oracle.mjs       # 真实字体度量下的 Node 布局 oracle（WSL Pango）
    old-baseline.mjs      # 信息性：Windows Node + Microsoft 字体旧基线
    compare.mjs           # 页数/行高/几何/列宽/span/consumed 阈值对照
  GateC/                  # C# 侧：Jint + Skia 真实度量的完整布局
  gate-d/                 # Gate D：Node 绘制基线 + 像素/可扫性/策略脚本（WSL Pango + Noto）
    build-baseline.mjs    # 打包 native-renderer 绘制层（与生产同一份代码）
    render-baseline.mjs   # 按 C# 产出的 LayoutResult 逐页出 PNG（可选 dpi/用例）
    compare-pixels.mjs    # 页面尺寸 / delta / SSIM / 墨迹 bbox / 诊断（阈值即计划 §2.5）
    font-map.json         # 与 C# FontRegistry 同一份族名映射
    src/                  # 绘制侧 noto-fonts.ts 等打包补丁
  GateD/                  # C# 侧：Skia 绘制 + ZXing 解码 + 图片/SSRF/SVG 策略
    Drawing/              # Page/Text/Table/Image/Shape/SvgMini/Output/Scan/CssColor
```

## Gate A：Jint 执行 + LayoutResult 一致 —— **通过**

### 命令

```bash
# 1) 构建 bundle（运行期无 Node 依赖）
cd poc/gate-a && npm install && node build.mjs

# 2) 生成用例
node make-cases.mjs

# 3) Node oracle（同一 bundle / 同一 dummy measurer）
node node-oracle.mjs --cases out/cases

# 4) C# Jint
cd ../JintGateA && dotnet run -- --cases ../gate-a/out/cases

# 5) 结构对比
cd ../gate-a && node compare.mjs out/node-cases out/csharp-cases out/gate-a-cases-result.json
```

### 结果（2026-11-26）

| 项 | 结果 |
| --- | --- |
| 用例 | 34 = 10 空数据 + 10 样例数据（6 行，自动从模板 field/binding 推导） + 10 压力数据（60 行，含长文本） + 4 合成（多二维码表 / 嵌套数组 / 图片+富文本+签名混合 / 样式矩阵） |
| 结构对比 | **34/34 PASS**（页数、页眉/正文/页脚、控件顺序、表格行/cell、rowSpan/colSpan/consumed、warnings、layoutSpecVersion=1.1） |
| 原始 JSON | **34/34 逐字节一致**（确定性 id 后；含 18 页 stress 用例、312KB LayoutResult） |
| 异步桥 | 多二维码用例 4 行全部走 `qrcode.toString()` 异步路径并通过 |
| fail-closed | 反例 bundle（二维码 Promise 永不 settle）在 Node 与 Jint 两侧均抛 `ASYNC_BRIDGE_UNRESOLVED`，无半成品 |
| Jint 限制 | `LimitMemory(512MB)` / `MaxStatements(80M)` / `TimeoutInterval(3min)` |

### 性能（`dotnet run -c Release -- --bench 20`，空模板单页，dummy measurer）

| 阶段 | p50 | p95 | max |
| --- | --- | --- | --- |
| 新建 Engine + 执行 262KB bundle | 15ms | 25ms | 236ms（首次冷启动） |
| layout()（空数据模板 1） | 28ms | 40ms | 145ms |
| **合计（每请求）** | **43ms** | **65ms** | — |

托管堆 ~9MB。stress 用例（60 行 / 312KB 输出 / 12 页）Jint 单次 ≤203ms（Debug 构建）。
结论：Jint 性能距离 Gate F 的模板目标（空模板 p95 ≤600ms）有充足余量；真实字体度量接入后需重测。

### 关键结论 / 发现

1. **esbuild target=es2015 + 同步 Promise polyfill 可在 Jint 4.18.1 中完整执行**现有 TS 布局引擎（含 async/await 降级、`Promise.all`）。
2. 布局路径唯一真实异步点是二维码 SVG；bwip-js 同步；`precomputeCodeNaturalDims` 同步。
3. **随机性**：`genId`（`Date.now`/`Math.random`）只出现在动态生成列 id。已在 bundle 边界注入确定性实现（固定时钟 + LCG），调用后恢复；否则 LayoutResult 不可重复、缓存键/golden 失效。生产化时保留该边界。
4. 无 DOM 时 `table-cells.ts` 的静态设计行高走 `EstimateMeasurer`，Node 与 Jint 同路径，Gate A 因此天然一致；真实字体度量接入见 Gate B/C。
5. Gate A 的 `bwip-js` / `qrcode` 用**确定性桩**，真实第三方库的字节级差异留到 Gate C/D。

### 复现产物

- `gate-a/out/cases/` 34 个用例输入
- `gate-a/out/node-cases/`、`gate-a/out/csharp-cases/` 两侧 LayoutResult
- `gate-a/out/gate-a-cases-result.json` 对比报告
- `gate-a/dist/layout.bundle.js` 与 `layout.bundle.deferred.js`

## Gate B：开源字体文本度量 —— **通过**（2026-11-26）

### 字体基线（已冻结）

`runtime/fonts/manifest.json` 四款 Noto CJK SC（OFL-1.1，`LICENSE.txt`），显式 `SKTypeface.FromFile` 加载，**不读系统字体目录**：

| 文件 | 族 / 字重 | 字节 | SHA-256 |
| --- | --- | --- | --- |
| NotoSansCJKsc-Regular.otf | Noto Sans CJK SC / normal | 16,437,364 | `2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b` |
| NotoSansCJKsc-Bold.otf | Noto Sans CJK SC / bold | 17,002,248 | `b5f0d1a190a7f9b43c310a8850630af12553df32c4c050543f9059732d9b4c0a` |
| NotoSerifCJKsc-Regular.otf | Noto Serif CJK SC / normal | 24,543,080 | `2a2eae2628df83556c54018c41e20fa532c1b862c5256ae8b3f23feb918d12ca` |
| NotoSerifCJKsc-Bold.otf | Noto Serif CJK SC / bold | 25,521,460 | `8af07d4b6c2e82bcc72a30e066eaf295f11b9424f4aad2eaa9fe0e9c3b38fc73` |

- 来源 `github.com/notofonts/noto-cjk`（Serif/OTF/SimplifiedChinese、Sans/OTF/SimplifiedChinese）；直连 `raw.githubusercontent.com` 被断流，Serif Bold 经 `ghfast.top` 镜像取得，`OTTO` 魔数 + 字节数与上游一致。
- **profileHash** = `sha256(按文件名排序的 "<file> <sha256>\n" 串)` = `457aefda2a1c777f0d18ff2c23a4172e3a13244d590dc8c219ff2dce8f9c3c91`；进入缓存键与 `/healthz`，换字体即换基线。

### 对照方法

- **Node oracle（真值）**：WSL Ubuntu 26.04 + node-canvas 3.2.3（源码构建，Pango/fontconfig）+ 同一批 OTF + `report-designer` 的 `text-layout.ts`（esbuild 打包，与生产同一份断行代码）。`fontCheck` 用 sans/serif 栅格化「中」比对像素，相同即判注册失败并 fail closed。
  - Windows 侧不可用：node-canvas 的 PangoWin32 **无法加载自定义字体**（只能系统字体）；仓库内 `node_modules/canvas` 是 Windows 原生构建，WSL 加载报 `invalid ELF header`。故 oracle 固定 WSL + `/home/lenovo/gate-b` 的 Linux 构建。
- **C# 侧**：SkiaSharp 3.119.2 + SkiaSharp.HarfBuzz 3.119.2（HarfBuzzSharp 8.3.1.3），同一批 OTF。
- 语料 1191 例：285 真实单元格 × 4 宽度档、74 文本控件、832 合成（CJK/拉丁混排、标点禁则、超长串、缺字）。两侧用同一断行实现，只比字体度量。
- 字体生效自检：sans vs serif「中」栅格差 1122 字节，通过。

### 度量契约（已固化在两侧实现，绘制必须沿用）

1. **HarfBuzz shaping，不是 advance 累加**。GPOS kerning 生效（`RPT-2026-0001` 与 Pango 差 0.001%）；ZWSP 等 default-ignorable 由 HarfBuzz 给 0 宽（朴素 `SKFont.MeasureText` 会给 1em）。
2. **制表符 U+0009 → 单空格**（CSS white-space 折叠语义）。Pango 原生把 tab 当 8 空格（tab stop），不归一化会多断行。C# `SkiaMeasurer.NormalizeForMeasure` 与 Node `rawMeasure` 同规则。
3. **按 Unicode script 分段 shaping**。中文+拉丁混排若整串 shaping，HarfBuzz 会被 Han 脚本影响，数字切到 Noto CJK 的比例字形（GID 17–23）；Pango 按 script itemization 用拉丁 tabular 数字（GID 63060+），宽度差 0.75%。分段后差 0.04%。Common（空格/标点/符号/组合记号）并入前一段，串首 Common 并入后一段。
4. **回退链只在冻结字体集合内**：选定 (family,weight) → 同族 regular → 另一族 → 其余冻结字体；全部缺失用 .notdef，并由覆盖审计拒绝。**不引入系统字体**。
5. **覆盖审计**：`primaryCovered`（选定字体本身）/ `covered`（回退链）。`U+00AD`、`U+200B–200F`、`U+202A–202E`、`U+2060–2064`、`U+2066–2069`、`U+FEFF`、变体选择符按零宽已覆盖；`CR/LF/U+2028/U+2029` 是结构换行，不参与覆盖。未覆盖字符 → **生产必须在模板校验阶段 fail closed**。
6. **Pango 的最后一层 hex box 关不掉**：实测 `FONTCONFIG_FILE` 只保留冻结字体目录（`fc-list=0`）时，U+1F642 仍给出 26.0px 的 hex box。因此 15 条含 `U+1F642` 的合成用例单独统计、不计入阈值；它们只是**验证覆盖审计/拒绝路径的探针**，emoji 不是产品需求（模板打印不要求表情符号）。
7. **确定性与基线自检**：同输入两次运行，去掉 `generatedAt/ms` 后 JSON 完全一致（`deterministic: true`）；`fallbackOnly=0`；四款齐全后 `substituted=0`。

### 结果（`out/gate-b-compare.json`，PASS=true）

| 子集 | n | 行数完全一致 | 行数差≤1 | 高度 MAE | 高度 max | 宽度 p99 | 宽度 max |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **inCoverage** | 1176 | 100.000% | 100.000% | 0.0000mm | 0.0000mm | 0.192% | 0.280% |
| cellReal（宽≥10mm） | 250 | 100.000% | 100.000% | 0.0000mm | 0.0000mm | 0.075% | 0.145% |
| cell | 285 | 100.000% | 100.000% | 0.0000mm | 0.0000mm | 0.075% | 0.145% |
| control | 74 | 100.000% | 100.000% | 0.0000mm | 0.0000mm | 0.067% | 0.067% |
| synthetic | 817 | 100.000% | 100.000% | 0.0000mm | 0.0000mm | 0.265% | 0.280% |
| outOfCoverage（不计阈值） | 15 | 80.000% | 100.000% | 1.1112mm | 5.5562mm | 7.588% | 7.588% |

- 阈值（计划 §2.3）：cellReal lineEq ≥99.5%、within1 100%、height MAE ≤0.15mm；inCoverage within1 100%、MAE ≤0.25mm、width p99 ≤0.5%、max ≤2% —— 全部满足。
- 覆盖范围内 **0 例**行数不一致、**0 例**宽度 >0.5%；行宽（逐行，非整串）p99 = 0.265%。
- outOfCoverage 的 3 例差 1 行全部是 `表情符号🙂与中文混排`：Pango 末级 hex box 26px vs Skia .notdef，属已声明的拒绝路径，不是度量缺陷。
- 耗时：Node oracle 406ms / C# 210ms（1191 例，含缓存）。

### 复现

```bash
# Node oracle（WSL；canvas 必须是源码构建的 Linux 版）
wsl -e bash -lc 'cd "/mnt/d/工作目录/260817/openprint-render-dotnet/poc/gate-b" && \
  GATE_B_CANVAS_ROOT=/home/lenovo/gate-b node node-measure.mjs \
  --canvas-root /home/lenovo/gate-b --fonts ../../runtime/fonts \
  --out out/node-results.json --label linux-wsl'

# C# 侧
cd openprint-render-dotnet
dotnet run --project poc/GateB -c Release -- \
  --corpus poc/gate-b/out/corpus.json --out poc/gate-b/out/csharp-results.json --fonts runtime/fonts

# 对照（阈值 + 覆盖审计 + 逐条差异）
cd poc/gate-b && node compare.mjs

# 诊断：shaped vs naive 宽度、覆盖；--trace 打印逐字形 GID/advance
dotnet run --project ../GateB -c Release -- --probe
dotnet run --project ../GateB -c Release -- --trace
GATE_B_CANVAS_ROOT=/home/lenovo/gate-b node oracle-probe.mjs
```

### 产物

- `gate-b/out/corpus.json`（1191 例）
- `gate-b/out/node-results.json` / `gate-b/out/csharp-results.json`
- `gate-b/out/gate-b-compare.json`（summary / coverage / lineMismatches / widthOutliers / outOfCoverageCases / rows）

## Gate C：真实字体度量下的完整布局 —— **通过**（2026-11-26）

### 方法

- **Bundle**：`gate-c/build.mjs` 沿用 Gate A 的同步边界（`__op_layout` / 同步 Promise / 确定性 id），但把码类依赖换成**真实库**：
  - `@bwip-js/generic` 真实 ESM（同步）；
  - `qrcode` 显式 alias 到 `lib/browser.js`（neutral 平台不应用 package.json 的 `browser` 字段映射；走 Node 入口会把 `pngjs`/`util`/`stream` 拖进来）；
  - `dompurify` / `chartkit` / `mathkit` 仍为桩（能力校验阶段拒绝）。
- **TextEncoder**：qrcode 的 byte-data 依赖全局 `TextEncoder`；Jint 没有，首跑 3 个 QR 用例降级为 `placeholder` + `BARCODE_FAILED`。bundle 内注入最小 UTF-8 polyfill（合法代理对 4 字节、孤立代理 → U+FFFD），Node 侧原生存在则自动跳过，两侧同一份 bundle。
- **两侧度量逐项一致**（`node-oracle.mjs` / `GateC/Program.cs`）：`fontPx = pt×96/72`；`widthPx = widthMm / (25.4/96)`；`lineHeight=1.35`；`letterSpacing=0`；空串按单空格测量；默认族名映射到 Noto Sans CJK SC；宽度入口同 Gate B 契约（tab→空格、脚本分段、HarfBuzz shaping）。
- **用例**：Gate A 的同一批 34 例 = 10 模板 ×（empty / sample / 60 行 stress）+ 4 合成（多二维码表 / 嵌套数组 / 图片+富文本+签名 / 样式矩阵）。
- **字体 profile 校验**：两侧 4 个文件的 SHA-256 必须完全一致，否则对照器拒绝比较。
- **旧基线（信息性）**：Windows Node + 系统 Microsoft YaHei/SimSun，同一 bundle、同一用例，用于回答“换开源字体后页数/行高变多少”。

### 结果（`out/gate-c-compare.json`，PASS=true）

| 项 | 结果 |
| --- | --- |
| 用例 | 34/34 成功（两侧） |
| **LayoutResult** | **34/34 逐字节一致**（78 页 / 336 节点 / 1003 行 / 3576 cell） |
| 页数 | 0 差异 |
| 表格行高 MAE / max | 0 / 0（阈值 0.25mm / 1mm） |
| 节点几何 max（left/top/width/height） | 0（阈值 0.05mm） |
| 列宽 / rowSpan / colSpan / consumed / cell 文本 / warnings | 0 差异 |
| 字体 profile | 两侧 4 文件 SHA-256 完全一致 |
| 旧 Microsoft 基线 vs 新开源基线 | **34/34 逐字节一致**，页数 0 变化（仅信息性） |

耗时（单进程、含每次 measure 的跨语言调用）：C# 34 例逐例合计 2581ms（max 681ms，含首例冷启动；2846 次 measure 调用）；Node oracle 逐例合计 314ms（max 39ms）。Gate F 再按场景压测。

### 关键发现

1. 布局高度只依赖 `lines × fontPx × lineHeight`，字体宽度差异只有在**改变断行数**时才影响结果；本语料（含 60 行 stress）中 Pango vs Skia 的 ≤0.28% 宽度差没有触发任何断行差异。
2. 因此旧 Microsoft 字体基线与新开源字体基线在这 34 个用例上 LayoutResult **完全一致**；换字体对分页/行高的影响在这批模板上为零，视觉差异留待 Gate D 像素对照。
3. `TextEncoder` 必须由 bundle 自带（Jint 无）；缺失时是 fail-closed 的 `BARCODE_FAILED`，不会出半成品。
4. `qrcode` 必须显式取 browser 构建；`mainFields=browser` 不足以让 neutral 平台应用 `browser` 字段的对象映射。

### 复现

```bash
# 1) bundle（真实 bwip/qrcode + TextEncoder polyfill）
cd poc/gate-c && node build.mjs

# 2) Node oracle（WSL Pango + 冻结字体）
wsl -e bash -lc 'cd "/mnt/d/工作目录/260817/openprint-render-dotnet/poc/gate-c" && \
  GATE_C_CANVAS_ROOT=/home/lenovo/gate-b node node-oracle.mjs \
  --canvas-root /home/lenovo/gate-b --fonts ../../runtime/fonts \
  --text-layout ../gate-b/dist/text-layout.mjs --cases ../gate-a/out/cases \
  --out out/node-cases'

# 3) C# Jint + Skia
cd openprint-render-dotnet
dotnet run --project poc/GateC -c Release -- \
  --cases poc/gate-a/out/cases --out poc/gate-c/out/csharp-cases \
  --bundle poc/gate-c/dist/layout.bundle.js --fonts runtime/fonts

# 4) 旧基线（Windows Node + Microsoft 字体，信息性）
cd poc/gate-c && node old-baseline.mjs

# 5) 对照（阈值 + 逐条差异 + 旧基线差异）
node compare.mjs
```

### 产物

- `gate-c/dist/layout.bundle.js`（真实库，约 2.0MB）
- `gate-c/out/node-cases/`、`gate-c/out/csharp-cases/`、`gate-c/out/old-cases/`（各 34 个 LayoutResult + `_meta.json`）
- `gate-c/out/gate-c-compare.json`

## Gate D：Skia 绘制 + 可扫性 + 图片策略 —— **部分通过**（2026-11-26）

### 方法

- **两侧输入同一份 LayoutResult**：C# 侧（Jint + Skia）先把 8 个用例的 LayoutResult 写入 `gate-c/out/csharp-cases`；Node 基线只做绘制——`render-baseline.mjs` 在 WSL 里用 node-canvas 3.2.3（Pango/FreeType）+ 同一批 Noto OTF 逐页出 PNG。布局差异在 Gate C 已归零，Gate D 剩下的全是绘制差异。
- **C# 绘制**：SkiaSharp 3.119.2 + SkiaSharp.HarfBuzz；字体同样 `SKTypeface.FromFile`，默认 `OPENPRINT_TEXT_HINT=Slight` 且开启水平亚像素定位（默认值依据见下文实验）。
- **采样**：每用例 96 / 192 dpi；页面尺寸必须精确相等。
- **判定与计划 §2.5 完全一致、未放宽**：任一通道 |Δ|>32 的像素占比 ≤5%；灰度 SSIM（8×8 窗口、步长 4）≥0.97；墨迹外接框（灰度 <240）四边偏差 ≤1px。另记录 1px 邻域容差后的 delta（`struct1px`）、墨迹质量比、质心（仅记录，不判定）。
- **用例**：02 sample-01（1 页）、03 stress-01（3 页）、07 empty-03（1 页）、08 sample-03（3 页）、11 sample-04（110×60mm，1 页）、31 synth-qr（2 页）、33 synth-mixed（1 页）、34 synth-style-matrix（3 页）= **8 用例 / 30 页**。计划要求 3–5 个代表模板，这里取 8 个。
- **可扫性**：3 个含码用例 × 96/144/192/288 dpi × 全部页 = 24 张图，ZXing.Net 解 CODE128/QR。期望值从表格 cell 的 `meta.formatKind/value` 与码控件 binding 推导，按 **(kind, value)** 去重配对（`qr` ↔ `QR_CODE`，`barcode` ↔ 非 QR 格式）；同一值既有 QR 又有条码时分别计分，不能只凭值算命中。固定值且无 binding 的码控件不进入期望（08 第 3 页 1 个固定值 CODE128 `0123456789` 计入 extra）；`pass` 只看 `missed`，`extra` 仅记录不判定。Node 同参数图逐张对照。
- **图片策略**：`--policy` 用进程内 stub HttpClient 验证白名单/SSRF/SVG/尺寸等 28 条。

### 覆盖

| 计划要求 | 证据（用例） | 结果 |
| --- | --- | --- |
| 页面背景 / 水印 | 34（`#FFFDF5` + 18mm/45° 水印） | 绘制与像素对照均覆盖；水印 AA 见下 |
| 页眉 / 页脚 | 07、08（header 37.51mm / footer 25.5mm；08 三页都有） | 覆盖 |
| 文本控件 | 全部用例；34 另有旋转文本、text+field segments 混排 | 覆盖 |
| 表格 auto / 压缩 | 03（60 行 stress，13 个压缩行，最大压 9.14mm）、08（10 个压缩行） | 覆盖 |
| 表格 fixed 分页 | 34（`pageRows:2` 强制每页 2 行 + repeatHeader） | 覆盖 |
| 表格 merge | 34（colSpan/rowSpan + `diagonal:'down'`/`'up'`） | 覆盖 |
| 边框 5 模式 | 34（all / horizontal / outline / three-line / none） | 覆盖 |
| tableStyle | 34（header / zebra / zebra-gray / zebra-blue / banded-cols / header-dark） | 覆盖 6 种（未覆盖见“遗留”） |
| 形状 | 34（矩形 / 圆 / 虚线 / 圆角 / 逐角圆角 / 15° 旋转） | 覆盖 |
| 图片 | 07、08（inline `data:image/png`，26.3×16.8mm）、33（1×1 inline png） | 像素对照覆盖 data URI；http(s) 仅策略测试 |
| 条码 / QR | 07（固定 CODE128×2）、08（CODE128×4 + 表格 cell 内 QR×3）、11（QR）、31（4 个 QR；另有 4 个声明 CODE128 的 cell 被上游缓存键冲突画成 QR，见下） | 绘制覆盖；可扫性见下 |
| 多页 pageIndex | 03/08/31/34 多页；逐页渲染并逐页对照 | 覆盖（服务级 pageIndex 契约留 P1） |

### 像素对照结果（`out/gate-d-report.json`）

| 用例 | dpi | 页 | 尺寸 | delta>32 | SSIM | bbox | struct1px | inkMass | 判定 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 02 | 192 | 1 | 1587×2245 | 0.46% | 0.9959 | 0 | 0.18% | 98.83% | ✅ |
| 02 | 96 | 1 | 794×1123 | 0.96% | 0.9930 | 0 | 0.21% | 99.54% | ✅ |
| 03 | 192 | 1 | 1587×2245 | 3.18% | 0.9759 | 0 | 1.22% | 95.13% | ✅ |
| 03 | 192 | 2 | 1587×2245 | 4.28% | 0.9678 | 0 | 1.66% | 95.27% | ❌ ssim 0.9678 < 0.97 |
| 03 | 192 | 3 | 1587×2245 | 2.20% | 0.9814 | 0 | 0.83% | 96.47% | ✅ |
| 03 | 96 | 1 | 794×1123 | 6.38% | 0.9298 | 0 | 1.56% | 95.17% | ❌ delta 6.38% >5%；ssim 0.9298 < 0.97 |
| 03 | 96 | 2 | 794×1123 | 8.43% | 0.9047 | 0 | 2.08% | 95.04% | ❌ delta 8.43% >5%；ssim 0.9047 < 0.97 |
| 03 | 96 | 3 | 794×1123 | 4.44% | 0.9520 | 0 | 1.06% | 96.32% | ❌ ssim 0.9520 < 0.97 |
| 07 | 192 | 1 | 1587×2245 | 0.49% | 0.9949 | 1 | 0.21% | 98.36% | ✅ |
| 07 | 96 | 1 | 794×1123 | 1.03% | 0.9902 | 1 | 0.31% | 98.52% | ✅ |
| 08 | 192 | 1 | 1587×2245 | 0.90% | 0.9920 | 1 | 0.36% | 97.35% | ✅ |
| 08 | 192 | 2 | 1587×2245 | 1.01% | 0.9907 | 1 | 0.39% | 97.41% | ✅ |
| 08 | 192 | 3 | 1587×2245 | 0.33% | 0.9964 | 1 | 0.14% | 98.14% | ✅ |
| 08 | 96 | 1 | 794×1123 | 2.18% | 0.9734 | 1 | 0.59% | 96.56% | ✅ |
| 08 | 96 | 2 | 794×1123 | 2.20% | 0.9773 | 1 | 0.65% | 97.55% | ✅ |
| 08 | 96 | 3 | 794×1123 | 0.78% | 0.9943 | 1 | 0.22% | 97.66% | ✅ |
| 11 | 192 | 1 | 831×454 | 1.87% | 0.9907 | 0 | 0.71% | 95.82% | ✅ |
| 11 | 96 | 1 | 416×227 | 4.69% | 0.9453 | 0 | 0.86% | 96.73% | ❌ ssim 0.9453 < 0.97 |
| 31 | 192 | 1 | 907×680 | 0.42% | 0.9965 | 0 | 0.15% | 99.39% | ✅ |
| 31 | 192 | 2 | 907×680 | 0.24% | 0.9985 | 0 | 0.09% | 98.73% | ✅ |
| 31 | 96 | 1 | 454×340 | 1.28% | 0.9867 | 0 | 0.38% | 100.47% | ✅ |
| 31 | 96 | 2 | 454×340 | 0.65% | 0.9941 | 0 | 0.10% | 99.37% | ✅ |
| 33 | 192 | 1 | 1587×2245 | 0.06% | 0.9994 | 1 | 0.02% | 98.94% | ✅ |
| 33 | 96 | 1 | 794×1123 | 0.38% | 0.9973 | 0 | 0.02% | 99.17% | ✅ |
| 34 | 192 | 1 | 1587×2245 | 1.04% | 0.9860 | 0 | 0.32% | 98.34% | ✅ |
| 34 | 192 | 2 | 1587×2245 | 0.08% | 0.9947 | 2 | 0.03% | 99.79% | ❌ inkBBox 2px >1px |
| 34 | 192 | 3 | 1587×2245 | 0.05% | 0.9952 | 2 | 0.01% | 99.93% | ❌ inkBBox 2px >1px |
| 34 | 96 | 1 | 794×1123 | 2.21% | 0.9754 | 1 | 0.48% | 98.27% | ✅ |
| 34 | 96 | 2 | 794×1123 | 0.34% | 0.9949 | 1 | 0.03% | 99.85% | ✅ |
| 34 | 96 | 3 | 794×1123 | 0.29% | 0.9953 | 1 | 0.01% | 100.18% | ✅ |

**汇总（对照器原始输出）**：`FAIL: 23/30 page(s), worst delta=8.43%, worst ssim=0.9047, worst bbox=2px, worst struct(1px)=2.08%, mass mean=97.94%`。
按 dpi：96dpi 11/15，192dpi 12/15。页面尺寸 30/30 精确相等。**未达到计划 §2.5 的字面阈值，Gate D 记为部分通过。**

7 个失败页分两类：

1. **字体栅格化差异（5 页，均为密集 CJK）**：03/96 三页、03/192 第 2 页、11/96。位置全部 ≤1px（bbox 0），失败在灰度分布。
   - 定量实验：**两侧同时关闭 hinting**（C# `OPENPRINT_TEXT_HINT=none`；Node 用 `out/experiments/fontconfig-nohint.conf` 强制 `hintnone`）后，03/11 的 8 页里 6 页通过：

     | 页 | 默认（C# Slight vs Node 默认） | 双侧 no-hint |
     | --- | --- | --- |
     | 03/192/1 | SSIM 0.9759，delta 3.18% | 0.9938，2.06% |
     | 03/192/2 | 0.9678 ❌，4.28% | 0.9918，2.71% |
     | 03/192/3 | 0.9814，2.20% | 0.9955，1.40% |
     | 03/96/1 | 0.9298 ❌，6.38% | 0.9567 ❌，5.64% |
     | 03/96/2 | 0.9047 ❌，8.43% | 0.9432 ❌，7.35% |
     | 03/96/3 | 0.9520 ❌，4.44% | 0.9708，3.92% |
     | 11/192 | 0.9907，1.87% | 0.9974，1.23% |
     | 11/96 | 0.9453 ❌，4.69% | 0.9923，2.58% |

   - 结论：主因是 **node-canvas/Pango 用 FreeType hintslight 栅格化字形，而 Skia 的 `SKFontHinting` 只影响 advance、不改变 1× 栅格**；两侧同时去掉 hinting 后大部分页差 0.6–0.9 个百分点以内，03/96 仍有两页不过（0.9567/0.9432），残差是 cairo「hinted 栅格 + 小数亚像素位置」与 Skia「unhinted + 亚像素 AA」的组合差异，公共 Skia API 无法复刻。
   - 反证：仅 C# 侧改 `none`、Node 保持默认时是 **21/30**（worst SSIM 0.9101、bbox 2px，`out/experiments/exp-cs-hintnone-vs-node.json`），比默认 23/30 更差 ⇒ 生产默认保持 `Slight`，不拿实验开关凑“通过”。
2. **水印抗锯齿（2 页）**：34/192 第 2、3 页 bbox 2px，但 delta 0.08%/0.05%、SSIM 0.9947/0.9952、struct1px 0.03%/0.01%。这两页内容稀疏，页级墨迹极值由 45° 水印末字的 AA 边缘决定；把阈值从 <240 收紧到 <200（水印色 `#E0E0E0` 不再计入）后，两侧 bbox **完全一致**（node 与 C# 都是 `l=0 t=0 r=695 b=151/100`），正文位置无误差。判定仍按 <240 记 FAIL，不放宽阈值。

### 条码 / QR 可扫性

| 用例 | 96dpi | 144dpi | 192dpi | 288dpi |
| --- | --- | --- | --- | --- |
| 08（CODE128 + QR） | **1/2** 缺 CODE128 `2026-11-26` | 2/2 | 2/2 | 2/2 |
| 11（中文 QR） | **0/1** 缺 QR | 1/1 | 1/1 | 1/1 |
| 31（4×QR + 4×声明 CODE128） | **4/8** 缺 4 个 barcode | **4/8** 同左 | **4/8** 同左 | **4/8** 同左 |

- 合计 **26/44 = 59.1%**，缺的 18 个分两类原因：
  1. **模块像素物理下限（2 个）**：08 的 CODE128 是 60mm 宽 / 267 模块 ≈0.85px/模块（144dpi 起 1.28px 即通过），11 的 QR 是 13.1mm / 29 格 ≈1.71px/格（144dpi 起 2.56px 即通过）。这是模板尺寸决定的分辨率下限，不是 C# 绘制错误。
  2. **上游布局引擎缓存键冲突（31 的 4 个 barcode × 4 个 dpi = 16 个）**：31 的“条码”列声明 `format.kind='barcode'`，但 LayoutResult 里该 cell 的 svg 实际是 QR。四个 dpi 都缺同一组 4 个条码，与模块像素无关。原因见下节。
- 31 的 QR 是 20mm 显示 / 21×21 模块 ≈3.6px/格（96dpi），四个 dpi 的 4 个 QR 全部解出（QR-0001…0004）。
- “96/144/192/288 全部解出原值”未达成，`--scan` 退出码 1（fail-closed），Gate D 该项记不通过。
- **与 Node 基线逐张一致**：`--decode` 分别解 C# 与 Node 的 24 张同参数图，逐张解码集合完全相同（`out/decode-csharp-4dpi.txt` / `out/decode-node-4dpi.txt`，除字体自检头外无差异）。96dpi 的 08/11 漏检是模块像素下限；31 的条码缺失是两侧共用的布局引擎产物，不是 C# 绘制缺陷。

### 发现的上游缺陷：同一字段同时配 QR 与条码 → 缓存键冲突

- 位置：`report-designer/src/op/core/layout-engine/code-render.ts:237`（`precomputeCodeSvgsForCells`）。缓存键是 `` `${seg.path}:${value}` ``，不含 `format.kind / bcid / showText / display`；同文件 212–213 行注释假设“码内容决定 svg”，但同一字段同一值分别配 `qrcode` 与 `barcode` 时内容并不相同。`code-runtime-fallback.ts:14–16` 的注释写着“precomputeCodeSvgsForCells 改用 makeCodeKey 生成 cache key”，但 `code-render.ts` 并未 import/使用 `makeCodeKey`——只有 `naturalDims` 缓存用了（含 `bcid/errorLevel`），所以行高按条码算、画出来却可能是二维码。
- 查表侧同样忽略格式：`pagination-engine.ts:340`（静态表共用一份缓存）与 `:692`（flow table 每表一份）的 `svgLookup` 实现都只按 `${path}:${value}` 取，`segIdx` 参数被 `_segIdx` 丢弃；只改生成端 key 不够，查表端必须同步。
- 触发顺序：QR 走异步 `renderQrcodeSvgSync(...).then(cache.set)`，条码同步 `cache.set`；`await Promise.all` 后 QR 的 set 最后执行，**覆盖**条码 SVG。之后所有引用同一 `(path, value)` 的 cell 都取到 QR。
- 证据（31）：`meta` 仍写 `{field:'ReportItems[].Code', value:'QR-0001', formatKind:'barcode', bcid:'CODE128'}`，但 svg 是 `viewBox="0 0 21 21"`、`preserveAspectRatio="xMidYMid meet"`，没有条码 SVG 的 `class="op-barcode-svg"` / `preserveAspectRatio="none"` —— 与相邻 QR cell 的 svg 完全相同。
- 影响面：浏览器设计器、旧 Node 渲染、本 .NET 渲染共用同一布局引擎，**都会出现**。示例：一个表同时显示“二维码”和“条码”两列且绑定同一字段值，两列都会变成二维码。
- 未在本 PoC 修复：计划 §11 把布局引擎列为只读参考；修复需要上游改动 + 重新构建 bundle + 重跑/重冻 Gate A/C。建议改法：生成端与查表端统一改用 `makeCodeKey`（或格式签名），并把 `segIdx`/格式传进 `svgLookup`；静态表跨表共用缓存时还要加表身份，避免不同表的同 `(path, value)` 继续撞车。是否修复由用户决定。

### 强制 PNG / 图片策略

- `--select 02,31 --format jpeg` → `case-02/.../page-000.jpg`，`case-31/.../page-000.png`、`page-001.png` ⇒ 含码模板强制 PNG（`out/force-png-check/`）。
- `--policy` → **28/28 PASS**（`out/csharp-png/_policy-report.json`）：允许 `data:image/png|svg`、inline SVG、http(s) 白名单与正常绘制；拒绝 `data:text/html`、`file:`、裸 Unix/Windows 路径、`blob:`、`javascript:`、环回/10/8/192.168/16/169.254/IPv6 环回/ULA、白名单未命中、错误 content-type、SVG script/doctype/不支持节点；localhost 解析到私网时**在发请求前拒绝**并断言零 HTTP 请求。

### 遗留 / 未覆盖

- tableStyle 还差 header-green、three-segment（小计/合计行）、timetable 三种预设。
- http(s) 图片只有策略层验证（stub 200 PNG），没有像素对照；JPEG 输出像素未对照。
- 服务级 `pageIndex`（只取某页）属于 `/render` 契约，PoC 逐页全出，服务层在 P1 实现。
- 富文本/签名在 33 中按能力矩阵分别落到 `html` / `placeholder`，两侧一致，不做绘制验收。
- Gate F 性能/内存已测，见下方 Gate E–F；Gate D 的像素/扫码部分通过状态不变。

### 复现

```bash
# 1) C# 30 页（96/192）
cd openprint-render-dotnet
dotnet run --project poc/GateD -c Release -- --out poc/gate-d/out/csharp-png

# 2) Node 绘制基线（WSL；canvas 必须是源码构建的 Linux 版）
wsl -e bash -lc 'cd "/mnt/d/工作目录/260817/openprint-render-dotnet/poc/gate-d" && \
  NODE_PATH=/home/lenovo/gate-b/node_modules \
  GATE_D_FONTS="/mnt/d/工作目录/260817/openprint-render-dotnet/runtime/fonts" \
  node render-baseline.mjs --out out/node-png'

# 3) 像素对照（阈值即计划 §2.5）
wsl -e bash -lc 'cd "/mnt/d/工作目录/260817/openprint-render-dotnet/poc/gate-d" && \
  NODE_PATH=/home/lenovo/gate-b/node_modules node compare-pixels.mjs'

# 4) 4dpi 扫描（渲染 + ZXing 判定，FAIL 时退出码 1）/ 单目录解码 / 策略
dotnet run --project poc/GateD -c Release -- --scan --out poc/gate-d/out/csharp-png
dotnet run --project poc/GateD -c Release -- --decode poc/gate-d/out/csharp-png/scan
dotnet run --project poc/GateD -c Release -- --policy-only

# 5) Node 侧同参数扫描图（可扫性对照）
wsl -e bash -lc 'cd "/mnt/d/工作目录/260817/openprint-render-dotnet/poc/gate-d" && \
  NODE_PATH=/home/lenovo/gate-b/node_modules \
  GATE_D_FONTS="/mnt/d/工作目录/260817/openprint-render-dotnet/runtime/fonts" \
  node render-baseline.mjs --select 08,11,31 --dpi 96,144,192,288 --out out/node-png-scan'

# 6) 强制 PNG
dotnet run --project poc/GateD -c Release -- \
  --select 02,31 --format jpeg --dpi 96 --out poc/gate-d/out/force-png-check

# 7) hinting 实验（两侧同时关闭；fontconfig 见 out/experiments/fontconfig-nohint.conf）
OPENPRINT_TEXT_HINT=none dotnet run --project poc/GateD -c Release -- \
  --select 03,11 --out poc/gate-d/out/experiments/csharp-nohint
wsl -e bash -lc 'cd "/mnt/d/工作目录/260817/openprint-render-dotnet/poc/gate-d" && \
  FONTCONFIG_FILE="$PWD/out/experiments/fontconfig-nohint.conf" \
  NODE_PATH=/home/lenovo/gate-b/node_modules \
  GATE_D_FONTS="/mnt/d/工作目录/260817/openprint-render-dotnet/runtime/fonts" \
  node render-baseline.mjs --select 03,11 --out out/experiments/node-nohint'
wsl -e bash -lc 'cd "/mnt/d/工作目录/260817/openprint-render-dotnet/poc/gate-d" && \
  NODE_PATH=/home/lenovo/gate-b/node_modules node compare-pixels.mjs \
  --node out/experiments/node-nohint --csharp out/experiments/csharp-nohint \
  --out out/experiments/exp-nohint-matched.json'
```

### 产物

- `gate-d/out/node-png/`（30 页）、`gate-d/out/csharp-png/`（30 页）
- `gate-d/out/gate-d-report.json`（30 页逐页指标 + 汇总）
- `gate-d/out/csharp-png/scan/`、`gate-d/out/node-png-scan/`（各 24 张 4dpi 图）+ `scan/_scan-report.json`
- `gate-d/out/decode-csharp-4dpi.txt`、`decode-node-4dpi.txt`（逐张解码，两侧相同）
- `gate-d/out/csharp-png/_policy-report.json`（28/28）
- `gate-d/out/force-png-check/`（02→jpg，31→png）
- `gate-d/out/experiments/`（hinting 对照：`exp-nohint-matched.json`、`exp-cs-hintnone-vs-node.json`、`csharp-nohint/`、`node-nohint/`、`fontconfig-nohint.conf`）

## Gate E：Windows / Linux 双平台 —— **通过**（2026-11-26）

### 环境与产物

- Windows：Windows 11 10.0.26200（x64），.NET 10.0.13，SkiaSharp 3.119.0.0。
- Linux：WSL2 Ubuntu 26.04，内核 6.18.33.2，同一 .NET/SkiaSharp；**不是容器**（本机 Docker daemon 不可用）。
- 两侧同一份 `layout.bundle.js`、`runtime/fonts/`、Gate A 34 例与 Gate D 8 例；发布物 self-contained：
  - `D:\tmp\openprint-gate-e\publish\windows\{gate-c,gate-d}`
  - `D:\tmp\openprint-gate-e\publish\linux\{gate-c,gate-d}`
- 汇总：`poc/gate-e/out/gate-e-report.json`；像素诊断：`poc/gate-e/out/gate-e-pixel-diff.json`。

### 结果（按计划 §2.6）

| 检查 | 结果 | 判定 |
| --- | --- | --- |
| Gate C 结构 hash | 34/34 canonical 一致（raw 也 34/34），页数 34/34 | PASS |
| Gate D 页面尺寸 | 30/30 宽高/页号/格式一致 | PASS |
| Gate D 可扫性一致 | 12/12 个 case×dpi 的解码集合一致；两侧都是 26/44 | PASS |
| 字体基线 | font profile hash `b9baa199…`，四个字体文件 SHA-256 全等 | PASS |
| 发布物无 node | 两平台 publish 递归扫描 `node/node.exe/npm/node_modules` = 0 命中；WSL 清空 PATH 仍可跑 Gate C 单例 | PASS |

补充：PNG 字节级相同 0/30（抗锯齿/编码器差异，Gate E 允许）；Windows vs Linux 的像素差 26/30 仍在 Gate D 阈值内（96dpi 11/15，192dpi 15/15），最差 delta 7.60%、SSIM 0.9065、包围盒 1px。4 个 96dpi 页（03/96/0-2、11/96/0）超出 Gate D 像素阈值。**Gate E 不把像素阈值作为通过条件，也没有放宽 Gate D 的阈值；Gate D 仍记为部分通过。**

### 可扫性缺口（两侧一致，非平台差异）

- 08/96 少 1 个条码 `2026-11-26`；11/96 少 1 个二维码“苏州示例精密制造有限公司”；31 在全部 dpi 少 4 个 `barcode:QR-0001..0004`。
- 31 的根因是上游 `precomputeCodeSvgsForCells` 缓存键 `${seg.path}:${value}` 没有格式，QR 异步结果覆盖同键的条码（详见 Gate D 遗留），未在本轮修复。

### 偏差与建议

- 计划写的是“Linux 容器”；本机 Docker daemon 不可用，用 WSL2 实测。WSL2 是真实 Linux 内核/用户态，但不是生产镜像；上线前应在目标容器/CI 重跑 Gate E。
- Windows/Linux 的 PNG 字节不同但结构、尺寸、可扫性一致，符合“允许抗锯齿像素差”的验收口径。

### 对照命令

```bash
cd openprint-render-dotnet

# 发布（win-x64 / linux-x64，self-contained；不含 node）
dotnet publish poc/GateC -c Release -r win-x64 --self-contained true -p:PublishSingleFile=false \
  -o d:/tmp/openprint-gate-e/publish/windows/gate-c
dotnet publish poc/GateD -c Release -r win-x64 --self-contained true -p:PublishSingleFile=false \
  -o d:/tmp/openprint-gate-e/publish/windows/gate-d
dotnet publish poc/GateC -c Release -r linux-x64 --self-contained true -p:PublishSingleFile=false \
  -o d:/tmp/openprint-gate-e/publish/linux/gate-c
dotnet publish poc/GateD -c Release -r linux-x64 --self-contained true -p:PublishSingleFile=false \
  -o d:/tmp/openprint-gate-e/publish/linux/gate-d

# 对照（Windows/Linux 的 Gate C 34 例、Gate D 30 页、扫码、字体、node 扫描）
node poc/gate-e/compare-gate-e.mjs

# Win vs Linux 像素诊断（Gate E 不据此判定）
NODE_PATH=native-renderer/node_modules node poc/gate-d/compare-pixels.mjs \
  --win  poc/gate-e/out/windows/gate-d \
  --linux poc/gate-e/out/linux/gate-d \
  --out  poc/gate-e/out/gate-e-pixel-diff.json
```

## Gate F：性能与内存 —— **通过**（2026-11-26）

### 口径

- 同一套 self-contained 发布物、同一份 bundle/字体/用例；引擎限制统一为 `LimitMemory(512MB)`、`MaxStatements(80_000_000)`、`TimeoutInterval(3min)`（`poc/GateC/LayoutEngineHost.cs`）。
- 每种模式先 1 次预热，再取 N=20 的 p95（nearest-rank）。
- `new-prepared` 是生产形状：**每请求新建 Engine**，`PrepareScript` 只在进程启动时做一次，prepared AST 跨 Engine/线程复用。
- `/preview` 端到端在进程内串起“Jint 布局 → LayoutResult 反序列化 → Skia 绘制 → PNG 编码”；**PoC 尚无 HTTP 宿主**，不含 HTTP 解析/鉴权/队列/网络/缓存。
- 原始数据：
  - Windows：`poc/gate-f/out/gate-{c,d,pipeline}-bench.json`、`gate-f-cold-win.json`
  - Linux：`poc/gate-f/out/linux/gate-{c,d,pipeline}-bench.json`、`gate-f-cold-linux.json`
  - 汇总：`poc/gate-f/out/gate-f-report.json`（`node poc/gate-f/summarize.mjs`）
- 外部冷启动：`poc/gate-f/cold-start.json`，从 self-contained 进程启动算到 3 次完整 /preview（预热 + 1 次测量 + 1 次并发 1）结束。

### 结果（计划 §2.7 原始阈值，未放宽）

| 场景 | 目标 | Windows | Linux (WSL2) | 判定 |
| --- | --- | --- | --- | --- |
| 空模板单页 layout | p95 ≤600ms | 82.4ms | 91.0ms | PASS |
| 120 行单表单页 layout | p95 ≤3s | 61.3ms（A4 5 页 60.7ms） | 57.3ms（A4 5 页 59.4ms） | PASS |
| 192dpi 单页 render | p95 ≤2s | 100.3ms（绘制 6.6 + 编码 94.2） | 97.2ms（绘制 7.9 + 编码 90.0） | PASS |
| `/preview` 端到端 | p95 ≤3s | 最差 873.7ms；空 179.8ms、A4 5 页 211.4ms | 最差 855.9ms；空 167.1ms、A4 190.8ms | PASS |
| 并发 2 请求 | 无 OOM，峰值 ≤2GB | 2 worker × 20 次全链路，40/40，0 失败，433MiB | 2 worker × 20 次全链路，40/40，0 失败，561MiB | PASS |
| 冷启动到 ready | ≤5s | 2.381s（外部进程） | 2.254s | PASS |

- 2000mm 单页用例的 0.86s 主要耗在超大 PNG 编码（764ms），不是布局；真实 A4 5 页用例 211ms。
- 并发峰值取全链路（每个 worker 独立 Engine/字体/绘制栈），比生产共享字体更保守；仍低于 2GB 的 1/3。
- A4 5 页用例各阶段 p95（Windows / Linux）：Engine 0.13 / 0.16ms、script 10.7 / 11.6ms、layout 84.7 / 72.9ms、反序列化 0.5 / 2.4ms、绘制 14.8 / 13.0ms、PNG 123.0 / 109.7ms；总 p95 211.4 / 190.8ms。**分量 p95 不可直接相加**（各分量峰值不在同一迭代）。
- 单线程空模板与 120 行的引擎模式（Windows / Linux p95）：

| 模式 | empty | 120 行 A4（5 页） | 120 行单页 |
| --- | --- | --- | --- |
| `reuse`（共享 Engine，仅诊断） | 4.7 / 5.6ms | 44.0 / 43.3ms | 42.9 / 42.0ms |
| `new-prepared`（生产） | 82.4 / 91.0ms | 60.7 / 59.4ms | 61.3 / 57.3ms |
| `new-execute`（最坏） | 213.4 / 199.6ms | 240.3 / 232.5ms | 241.3 / 222.7ms |

- `PrepareScript` 一次性成本：Windows 543.5ms，Linux 656.0ms；之后每请求复用。
- Jint 内存（Windows / Linux）：新建 Engine 后 managed 50.3 / 53.3MB，执行 bundle 后 92.9 / 95.9MB，完成布局后 96.5 / 99.4MB（布局增量约 3.5MB）。120 行单页 GC：`new-prepared` gen0/gen1/gen2 = 50/20/0（Win）、50/16/0（Linux）；`new-execute` = 145/110/10、144/109/9。
- Jint 4.18.1 公开 API 不暴露精确已执行语句数；记录的是配置上限 80,000,000，基准期间未触发 `StatementsCountOverflowException`。

### 结论与剩余风险

- Gate E、Gate F 在 Windows / Linux 均 **PASS**，所有 §2.7 阈值保持原值。
- **Gate D 仍是部分通过**：Node vs C# 像素 23/30，扫码 26/44（31 的缓存键缺陷）；Gate E/F 不升级、不掩盖该状态。
- `/preview` 的 3s 目标是在“布局+绘制+编码”边界实测，尚无 Kestrel/HMAC/队列/缓存宿主；真实宿主开销属于 P1/P3，需在服务落地后复测。以真实 A4 用例 211ms 计，预算余量约 14×。
- Linux 结果来自 WSL2，不是生产容器；上线前需在目标镜像重跑 Gate E/F。

### 复现命令

```bash
cd openprint-render-dotnet

# 1) Windows self-contained
d:/tmp/openprint-gate-f/publish/windows/gate-c/GateC.exe \
  --cases poc/gate-f/cases --bundle poc/gate-c/dist/layout.bundle.js \
  --fonts runtime/fonts --out d:/tmp/gate-f-gatec-out \
  --bench --repeat 20 --bench-out poc/gate-f/out/gate-c-bench.json \
  --label windows-selfcontained

d:/tmp/openprint-gate-f/publish/windows/gate-d/GateD.exe \
  --bench --cases poc/gate-c/out/csharp-cases --bench-case 02 --bench-page 0 \
  --bench-dpi 192 --bench-repeat 20 --bench-concurrency 2 \
  --font-dir runtime/fonts --font-map poc/gate-d/font-map.json \
  --bench-out poc/gate-f/out/gate-d-bench.json --label windows-selfcontained

d:/tmp/openprint-gate-f/publish/windows/gate-d/GateD.exe \
  --pipeline --pipeline-cases poc/gate-f/cases \
  --pipeline-bundle poc/gate-c/dist/layout.bundle.js \
  --bench-repeat 20 --bench-dpi 192 --bench-concurrency 2 \
  --font-dir runtime/fonts --font-map poc/gate-d/font-map.json \
  --pipeline-out poc/gate-f/out/gate-pipeline-bench.json \
  --label windows-selfcontained

# 2) Linux self-contained（发布物与输入复制到 /home/lenovo/openprint-gate-f 后）
wsl -d Ubuntu -- bash -lc 'cd /home/lenovo/openprint-gate-f && \
  ./publish/gate-c/GateC --cases gate-f-cases --bundle layout.bundle.js --fonts fonts \
    --out out/gate-c-normal --bench --repeat 20 \
    --bench-out out/gate-c-bench.json --label linux-selfcontained && \
  ./publish/gate-d/GateD --bench --cases gate-c-cases --bench-case 02 --bench-page 0 \
    --bench-dpi 192 --bench-repeat 20 --bench-concurrency 2 \
    --font-dir fonts --font-map font-map.json \
    --bench-out out/gate-d-bench.json --label linux-selfcontained && \
  ./publish/gate-d/GateD --pipeline --pipeline-cases gate-f-cases \
    --pipeline-bundle layout.bundle.js --bench-repeat 20 --bench-dpi 192 \
    --bench-concurrency 2 --font-dir fonts --font-map font-map.json \
    --pipeline-out out/gate-pipeline-bench.json --label linux-selfcontained'

# 3) 汇总（含外部冷启动 JSON）
node poc/gate-f/summarize.mjs
```

> 规则：任一 Gate 失败即停止并汇报，不切换 ClearScript、不改浏览器回退、不做匿名降级。
