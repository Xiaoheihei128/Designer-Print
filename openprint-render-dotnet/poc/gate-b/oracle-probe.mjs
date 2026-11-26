/**
 * 诊断探针：Node（Pango/node-canvas）对特定字符的度量与字体回退。
 * 仅在 WSL/Linux 有意义；Windows 侧 PangoWin32 无法加载自定义字体。
 *
 * FONTCONFIG_FILE 若设置，则 fontconfig 只看到该配置里的字体目录。
 * 用法：GATE_B_FONTS=... GATE_B_CANVAS_ROOT=... node oracle-probe.mjs
 */
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../../..')
const canvasRoot = process.env.GATE_B_CANVAS_ROOT ?? path.join(repoRoot, 'native-renderer')
const fontDir = process.env.GATE_B_FONTS ?? path.join(repoRoot, 'openprint-render-dotnet/runtime/fonts')

const { createCanvas, registerFont } = createRequire(path.join(canvasRoot, 'package.json'))('canvas')

for (const [file, family, weight] of [
  ['NotoSansCJKsc-Regular.otf', 'Noto Sans CJK SC', 'normal'],
  ['NotoSansCJKsc-Bold.otf', 'Noto Sans CJK SC', 'bold'],
  ['NotoSerifCJKsc-Regular.otf', 'Noto Serif CJK SC', 'normal'],
]) {
  registerFont(path.join(fontDir, file), { family, weight })
}

const ctx = createCanvas(1, 1).getContext('2d')
const px = (14 * 96) / 72

const texts = [
  ' ',
  '  ',
  '\t',
  'A',
  'AV',
  'RPT-2026-0001',
  '中',
  '​',
  '零宽空格​前后',
  '\u{1F642}',
  '表情符号\u{1F642}与中文混排',
  '项目A\t数值1\t合格',
  // 宽度异常审计（serif，14pt）：整串与分片
  '批次 B20261126 外观 100% 合格',
  '批次',
  'B20261126',
  '外观',
  '100%',
  '合格',
  '检验报告 No.2026025',
  '检验报告',
  'No.2026025',
  'AVATAR',
  'Wave',
  'Téšt',
  // 数字/百分号逐字符
  '0', '1', '2', '6', '%', 'B', 'N', 'o', '.',
  '100', '100%', 'B2026', 'No.', '2026', '0123456789', 'No.2026025', 'B20261126',
  '́',
  'é',
  // 确定缺字：非字符 / 未分配平面，用于识别 .notdef 的真实 advance
  '￿',
  '\u{10000}',
  '\u{1F600}',
  '☺',
  'é中',
  '­',
  '‍',
  '﻿',
]

console.log(`FONTCONFIG_FILE=${process.env.FONTCONFIG_FILE ?? '(unset)'}`)
console.log(`px=${px}`)
for (const family of ['Noto Sans CJK SC', 'Noto Serif CJK SC']) {
  ctx.font = `${px}px "${family}"`
  console.log(`== ${family}`)
  for (const t of texts) {
    const m = ctx.measureText(t)
    console.log(
      `${JSON.stringify(t).padEnd(34)} width=${m.width.toFixed(4)}  inkL=${(m.actualBoundingBoxLeft ?? 0).toFixed(2)} inkR=${(m.actualBoundingBoxRight ?? 0).toFixed(2)}`,
    )
  }
}
