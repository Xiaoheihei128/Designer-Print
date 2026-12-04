// scripts/copy-headless-to-hosts.mjs
//
// 把 dist-lib-headless 的产物同步到宿主：
//   - Front1103/packages/ifms-report-designer/dist  （designer 包同目录，供 headless 子路径引用）
//   - Front1103/projects/front-main/public/lib      （print.html 直接 import）
//   - Front/projects/front-main/public/lib          （print.html 直接 import）
//
// 2026-11-13：内置字体已内联进 headless bundle，宿主的 public/lib/fonts
// 不再需要，脚本会顺手清掉（若存在）。
//
// 调用：由 package.json 的 `build:lib:headless` 串接。

import { copyFileSync, existsSync, rmSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const projectRoot = resolve(__dirname, '..')

const SOURCE_DIR = resolve(projectRoot, 'dist-lib-headless')
const SOURCE_ESM = resolve(SOURCE_DIR, 'report-designer-headless.es.js')
const SOURCE_CSS = resolve(SOURCE_DIR, 'report-designer-headless.css')
const SOURCE_ICONS = resolve(SOURCE_DIR, 'icons.css')

const TARGETS = [
  {
    dir: resolve(projectRoot, '..', 'Front1103', 'packages', 'ifms-report-designer', 'dist'),
    icons: true,
  },
  {
    dir: resolve(projectRoot, '..', 'Front1103', 'projects', 'front-main', 'public', 'lib'),
    icons: false,
  },
  {
    dir: resolve(projectRoot, '..', 'Front', 'projects', 'front-main', 'public', 'lib'),
    icons: false,
  },
]

function main() {
  if (!existsSync(SOURCE_ESM)) {
    console.error(`[copy-headless] 跳过: 源 es.js 不存在 ${SOURCE_ESM}`)
    console.error('请先 `pnpm build:lib:headless`')
    process.exit(0)
  }

  for (const target of TARGETS) {
    if (!existsSync(target.dir)) {
      console.warn(`[copy-headless] 跳过: 目标目录不存在 ${target.dir}`)
      continue
    }
    copyFileSync(SOURCE_ESM, resolve(target.dir, 'report-designer-headless.es.js'))
    if (existsSync(SOURCE_CSS)) {
      copyFileSync(SOURCE_CSS, resolve(target.dir, 'report-designer-headless.css'))
    }
    if (target.icons && existsSync(SOURCE_ICONS)) {
      copyFileSync(SOURCE_ICONS, resolve(target.dir, 'icons.css'))
    }
    // 字体已内联，清掉旧的 public/lib/fonts（3.9 MB 死文件）
    const legacyFonts = resolve(target.dir, 'fonts')
    if (existsSync(legacyFonts)) {
      rmSync(legacyFonts, { recursive: true, force: true })
      console.log(`[copy-headless] ✓ 删除旧字体目录 ${legacyFonts}`)
    }
    console.log(`[copy-headless] ✓ ${target.dir}`)
  }
}

main()
