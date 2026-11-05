// scripts/post-merge-icons.mjs
//
// 把 `public/icons.css` (carbon icon 静态 CSS,scripts/build-icons.mjs 生成) 追加到
// `dist-lib-designer/report-designer-designer.css` 末尾,然后删除
// `dist-lib-designer/icons.css` 独立文件。
//
// 触发原因:
//   - unocss 66.8.1 在本环境 presetIcons loader 失效,主应用靠 `index.html`
//     `<link href="/icons.css">` 解决图标。
//   - 库模式没有 index.html,独立 icons.css 不会被任何宿主 import,导致
//     `<div class="i-carbon-image">` 只剩 layout 类、看不到 SVG。
//   - 这里把 icons.css 内联进主 css,宿主 import 一次主 css 就能拿到所有 carbon 图标。
//
// 为什么是 post-build(不写在 vite 插件里):
//   unocss 66.8.1 + vite 8.2 在 `generateBundle` 末尾会触发
//   STATUS_ACCESS_VIOLATION(0xC0000005),不要在 vite 插件里继续操作 bundle。
//
// 调用:由 `package.json` 的 `build:lib:designer` 串接执行

import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const projectRoot = resolve(__dirname, '..')

const iconsSrcPath = resolve(projectRoot, 'public', 'icons.css')
const outDir = resolve(projectRoot, 'dist-lib-designer')
const mainCssPath = resolve(outDir, 'report-designer-designer.css')
const orphanIconsCss = resolve(outDir, 'icons.css')

const MERGE_TAG =
  '\n/* === merged from public/icons.css (scripts/build-icons.mjs) by post-merge-icons.mjs === */\n'

function main() {
  if (!existsSync(iconsSrcPath)) {
    console.error(
      `[post-merge-icons] 跳过合并: public/icons.css 不存在 (${iconsSrcPath})`
    )
    console.error('请先跑 `node scripts/build-icons.mjs` 生成 carbon icon CSS')
    process.exit(0) // 不让 build 失败
  }

  if (!existsSync(mainCssPath)) {
    console.error(
      `[post-merge-icons] 跳过合并: ${mainCssPath} 不存在,主 css 没生成出来`
    )
    process.exit(1)
  }

  const iconsSource = readFileSync(iconsSrcPath, 'utf8')
  const mainSource = readFileSync(mainCssPath, 'utf8')

  // 幂等:若主 css 已经有上次合并的标记,从该标记起截断(去掉旧 icons 段),
  // 再 append 新 MERGE_TAG + 新 icons,保证最终只有一份最新 icons。
  // 这让本脚本在 vite build 失败后(STATUS_ACCESS_VIOLATION)可以单独重跑,
  // 不会无限追加历史版本。
  const tagIdx = mainSource.indexOf(MERGE_TAG)
  const baseCss = tagIdx >= 0 ? mainSource.slice(0, tagIdx) : mainSource

  const merged = baseCss + MERGE_TAG + iconsSource
  writeFileSync(mainCssPath, merged, 'utf8')

  const before = mainSource.length
  const after = merged.length
  console.log(
    `[post-merge-icons] ✓ ${mainCssPath} ${before} → ${after} 字节 ${tagIdx >= 0 ? `(替换了 ${before - baseCss.length} 字节旧 icons)` : `(+${after - before})`}`
  )

  // 清理独立的 icons.css(宿主不再需要单独 import)
  if (existsSync(orphanIconsCss)) {
    unlinkSync(orphanIconsCss)
    console.log(`[post-merge-icons] ✓ 删除孤立产物: ${orphanIconsCss}`)
  } else {
    console.log('[post-merge-icons] (无孤立 icons.css 需要清理)')
  }
}

main()