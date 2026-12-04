/**
 * scope-preflight-css.mjs
 *
 * 把 lib 产物里的 UnoCSS preflight（presetWind4）元素级规则限定到 `.openprint-shell` 子树。
 *
 * 背景（2026-12-02）：
 *   preflight 中的裸元素选择器会全局命中宿主元素，例如
 *     img,svg,video,canvas,audio,iframe,embed,object{display:block;vertical-align:middle}
 *   会让 Front1103 宿主 antd 按钮里的图标 svg 变成 block，图标整体下移；
 *     ol,ul,menu{list-style:none} / button,input{...} 等同理会污染宿主。
 *
 * 做法：
 *   - 只改写 preflight 这一段（构建产物中位置固定：从 `*,:after,:before,::backdrop{box-sizing...}`
 *     到 `[hidden]:where(...)` 结束），给每个元素选择器加 `:where(.openprint-shell)` 前缀；
 *   - `:where()` 特异性为 0，与原始 `*` / 元素选择器一致 —— 设计器子树内级联结果完全不变；
 *   - `html,:host{...}` 改为 `.openprint-shell{...}`（字体/行高等通过继承还原）；
 *   - 自定义属性（--un-* / --brand-*）与 `:root` 变量保持全局（对宿主无视觉影响）；
 *   - 同时把 main.css 的 `canvas,svg,svg *{transition:none!important}` 限定到设计器子树。
 *
 * 校验：改写后若仍存在已知泄漏选择器（裸 svg 等）直接抛错，避免静默回退。
 * 幂等：检测到标记注释则跳过。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const cssPath = path.join(root, 'dist-lib-designer/report-designer-designer.css')

const MARK = '/* openprint:preflight-scoped */'

/** 作用域化的 preflight（除 html,:host 外，规则与 presetWind4 原始输出一一对应） */
const SCOPED_PREFLIGHT = `${MARK}
:where(.openprint-shell),:where(.openprint-shell) *,:where(.openprint-shell) ::before,:where(.openprint-shell) ::after,:where(.openprint-shell)::before,:where(.openprint-shell)::after{box-sizing:border-box;border:0 solid;margin:0;padding:0}:where(.openprint-shell) ::file-selector-button{box-sizing:border-box;border:0 solid;margin:0;padding:0}.openprint-shell{-webkit-text-size-adjust:100%;tab-size:4;line-height:1.5;font-family:var(--default-font-family,-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "Noto Sans", Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji");font-feature-settings:var(--default-font-featureSettings,normal);font-variation-settings:var(--default-font-variationSettings,normal);-webkit-tap-highlight-color:transparent}:where(.openprint-shell) hr{height:0;color:inherit;border-top-width:1px}:where(.openprint-shell) abbr:where([title]){-webkit-text-decoration:underline dotted;text-decoration:underline dotted}:where(.openprint-shell) h1,:where(.openprint-shell) h2,:where(.openprint-shell) h3,:where(.openprint-shell) h4,:where(.openprint-shell) h5,:where(.openprint-shell) h6{font-size:inherit;font-weight:inherit}:where(.openprint-shell) a{color:inherit;-webkit-text-decoration:inherit;text-decoration:inherit}:where(.openprint-shell) b,:where(.openprint-shell) strong{font-weight:bolder}:where(.openprint-shell) code,:where(.openprint-shell) kbd,:where(.openprint-shell) samp,:where(.openprint-shell) pre{font-family:var(--default-monoFont-family,ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace);font-feature-settings:var(--default-monoFont-featureSettings,normal);font-variation-settings:var(--default-monoFont-variationSettings,normal);font-size:1em}:where(.openprint-shell) small{font-size:80%}:where(.openprint-shell) sub,:where(.openprint-shell) sup{vertical-align:baseline;font-size:75%;line-height:0;position:relative}:where(.openprint-shell) sub{bottom:-.25em}:where(.openprint-shell) sup{top:-.5em}:where(.openprint-shell) table{text-indent:0;border-color:inherit;border-collapse:collapse}:where(.openprint-shell) :-moz-focusring:where(:not(iframe)){outline:auto}:where(.openprint-shell) progress{vertical-align:baseline}:where(.openprint-shell) summary{display:list-item}:where(.openprint-shell) ol,:where(.openprint-shell) ul,:where(.openprint-shell) menu{list-style:none}:where(.openprint-shell) img,:where(.openprint-shell) svg,:where(.openprint-shell) video,:where(.openprint-shell) canvas,:where(.openprint-shell) audio,:where(.openprint-shell) iframe,:where(.openprint-shell) embed,:where(.openprint-shell) object{vertical-align:middle;display:block}:where(.openprint-shell) img,:where(.openprint-shell) video{max-width:100%;height:auto}:where(.openprint-shell) button,:where(.openprint-shell) input,:where(.openprint-shell) select,:where(.openprint-shell) optgroup,:where(.openprint-shell) textarea{font:inherit;font-feature-settings:inherit;font-variation-settings:inherit;letter-spacing:inherit;color:inherit;opacity:1;background-color:#0000;border-radius:0}:where(.openprint-shell) ::file-selector-button{font:inherit;font-feature-settings:inherit;font-variation-settings:inherit;letter-spacing:inherit;color:inherit;opacity:1;background-color:#0000;border-radius:0}:where(.openprint-shell) :where(select:is([multiple],[size])) optgroup{font-weight:bolder}:where(.openprint-shell) :where(select:is([multiple],[size])) optgroup option{padding-inline-start:20px}:where(.openprint-shell) ::file-selector-button{margin-inline-end:4px}:where(.openprint-shell) ::placeholder{opacity:1}@supports (not ((-webkit-appearance:-apple-pay-button))) or (contain-intrinsic-size:1px){:where(.openprint-shell) ::placeholder{color:color-mix(in oklab, currentcolor 50%, transparent)}}:where(.openprint-shell) textarea{resize:vertical}:where(.openprint-shell) ::-webkit-search-decoration{-webkit-appearance:none}:where(.openprint-shell) ::-webkit-date-and-time-value{min-height:1lh;text-align:inherit}:where(.openprint-shell) ::-webkit-datetime-edit{display:inline-flex}:where(.openprint-shell) ::-webkit-datetime-edit-fields-wrapper{padding:0}:where(.openprint-shell) ::-webkit-datetime-edit{padding-block:0}:where(.openprint-shell) ::-webkit-datetime-edit-year-field{padding-block:0}:where(.openprint-shell) ::-webkit-datetime-edit-month-field{padding-block:0}:where(.openprint-shell) ::-webkit-datetime-edit-day-field{padding-block:0}:where(.openprint-shell) ::-webkit-datetime-edit-hour-field{padding-block:0}:where(.openprint-shell) ::-webkit-datetime-edit-minute-field{padding-block:0}:where(.openprint-shell) ::-webkit-datetime-edit-second-field{padding-block:0}:where(.openprint-shell) ::-webkit-datetime-edit-millisecond-field{padding-block:0}:where(.openprint-shell) ::-webkit-datetime-edit-meridiem-field{padding-block:0}:where(.openprint-shell) ::-webkit-calendar-picker-indicator{line-height:1}:where(.openprint-shell) :-moz-ui-invalid{box-shadow:none}:where(.openprint-shell) button,:where(.openprint-shell) input:where([type=button],[type=reset],[type=submit]){appearance:button}:where(.openprint-shell) ::file-selector-button{appearance:button}:where(.openprint-shell) ::-webkit-inner-spin-button{height:auto}:where(.openprint-shell) ::-webkit-outer-spin-button{height:auto}:where(.openprint-shell) [hidden]:where(:not([hidden~=until-found])){display:none!important}`

const PREFLIGHT_START = '*,:after,:before,::backdrop{box-sizing:border-box'
const PREFLIGHT_END = '[hidden]:where(:not([hidden~=until-found])){display:none!important}'

const TRANSITION_RULE = 'canvas,svg,svg *,.fabric-canvas,canvas *{transition:none!important}'
const TRANSITION_SCOPED =
  ':where(.openprint-shell) canvas,:where(.openprint-shell) svg,:where(.openprint-shell) svg *,.fabric-canvas,:where(.openprint-shell) canvas *{transition:none!important}'

/** 改写后不应再出现的泄漏选择器（出现说明 preflight 文本与预期不符，需更新本脚本） */
const BANNED = [
  'img,svg,video,canvas,audio,iframe,embed,object{',
  'html,:host{',
  'button,input,select,optgroup,textarea{font:inherit',
  'ol,ul,menu{list-style:none}',
  'img,video{max-width:100%',
]

let css = fs.readFileSync(cssPath, 'utf8')

if (css.includes(MARK)) {
  console.log('[scope-preflight] 已作用域化，跳过')
  process.exit(0)
}

const start = css.indexOf(PREFLIGHT_START)
const endMark = css.indexOf(PREFLIGHT_END)
if (start < 0 || endMark < 0 || endMark < start) {
  throw new Error(
    '[scope-preflight] 未找到 preflight 区块，UnoCSS preset 输出可能已变化，请更新 scripts/scope-preflight-css.mjs',
  )
}
const end = endMark + PREFLIGHT_END.length
console.log(`[scope-preflight] 原始 preflight ${end - start} 字节（${start}..${end}）`)

css = css.slice(0, start) + SCOPED_PREFLIGHT + css.slice(end)

if (!css.includes(TRANSITION_RULE)) {
  throw new Error('[scope-preflight] 未找到 transition:none 规则，请更新脚本')
}
css = css.replace(TRANSITION_RULE, TRANSITION_SCOPED)

for (const banned of BANNED) {
  if (css.includes(banned)) {
    throw new Error(`[scope-preflight] 残留未作用域规则: ${banned}`)
  }
}

fs.writeFileSync(cssPath, css)
console.log(`[scope-preflight] OK -> ${cssPath}（${css.length} 字节）`)
