<script setup lang="ts">
/**
 * TopToolbar —— 顶部工具栏（56px，亮/暗主题用 var(--brand-nav-*) 自适应跟随主题）
 * 左：模板名输入框（与左侧栏同宽 250px，顶格对齐）+ 打开模板 / 导入数据 / 模板文件；
 * 右：撤销重做 / 复制粘贴 / 类型 / 匹配规则 / 预览 / 保存 / 复制模板 / 设置。
 * 原「文件」下拉已移除：新建空白模板入口在模板管理弹窗内，保存用右侧主按钮。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  NButton,
  NDropdown,
  NIcon,
  NInput,
  NModal,
  NPopover,
  NText,
  NTooltip,
  useMessage,
  type DropdownOption,
} from 'naive-ui'
import { useDesignerStore } from '@op/design/stores/designer'
import { useUiStore } from '@op/design/stores/ui'
import { isFeatureVisible } from '@op/config/ui-features'
import TemplateModal from '@op/design/modals/TemplateModal.vue'
import TemplateRuleModal from '@op/design/modals/TemplateRuleModal.vue'
import SettingsModal from '@op/design/modals/SettingsModal.vue'
import TemplateMarket from '@op/design/modals/TemplateMarket.vue'
import DataImportModal from '@op/design/modals/DataImportModal.vue'
import JsonViewerModal from '@op/design/modals/JsonViewerModal.vue'
import PrintDialog from '@op/design/modals/PrintDialog.vue'
import FlowLabelModal from '@op/design/modals/FlowLabelModal.vue'
import PreviewPanel from '@op/design/preview/PreviewPanel.vue'
import ExportDialog from '@op/design/toolbar/ExportDialog.vue'
import AiAssistantPanel from '@op/design/ai/AiAssistantPanel.vue'
import { useConfirm } from '@op/design/composables/useConfirm'
import { usePrinterProbe } from '@op/design/composables/usePrinterProbe'
import { exportTemplateFile, importTemplateFile } from '@op/design/utils/template-file'
import { validateTemplate } from '@op/core/spec/validator'

const store = useDesignerStore()
const uiStore = useUiStore()
const message = useMessage()
const { confirm } = useConfirm()

/**
 * embedded: 宿主弹窗内渲染（壳组件透传）。返回键改为 emit('close') 关闭弹窗，
 * 不再 router.back()（弹窗场景没有历史可退，退会离开宿主列表页）。
 */
const props = withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false })
const emit = defineEmits<{ (e: 'close'): void }>()

const showTplModal = ref(false)
const showDuplicate = ref(false)
const showSettings = ref(false)
const showMarket = ref(false)
const showDataImport = ref(false)
const showJson = ref(false)
const showPrint = ref(false)
const showFlowLabel = ref(false)
const showAi = ref(false)
const duplicateName = ref('')
/** 顶栏「类型」气珠编辑（作用于当前画布模板，保存模板时写回） */
const showCategoryEdit = ref(false)
const categoryDraft = ref('')
/** 顶栏「规则」对话框（作用于当前画布模板） */
const showRules = ref(false)
/** 中间模板名输入框，可随时改名 */
const templateNameRef = ref<{ focus: () => void; select?: () => void } | null>(null)

/** 快捷键指南弹窗 */
const showShortcuts = ref(false)
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform)
/** 可手动切换的查看平台；默认跟随当前系统 */
const platform = ref<'mac' | 'win'>(IS_MAC ? 'mac' : 'win')
const MOD = computed(() => (platform.value === 'mac' ? '⌘' : 'Ctrl'))
const platformLabel = computed(() => (platform.value === 'mac' ? 'macOS' : 'Windows / Linux'))

/** 快捷键数据随所选平台重算（MOD 取自当前平台） */
const shortcutGroups = computed(() => [
  {
    title: '通用操作',
    items: [
      { keys: [MOD.value, 'Z'], desc: '撤销' },
      { keys: [MOD.value, 'Shift', 'Z'], desc: '重做', hint: `或 ${MOD.value} + Y` },
      { keys: ['Delete'], desc: '删除选中控件', hint: '或 Backspace' },
      { keys: [MOD.value, 'C'], desc: '复制选中控件（可切换模板后粘贴）' },
      { keys: [MOD.value, 'V'], desc: '粘贴控件（跨模板保持原坐标，同模板偏移 10mm）' },
      { keys: [MOD.value, 'D'], desc: '再制选中控件（复制并偏移 10mm，可撤销）' },
      { keys: ['Esc'], desc: '取消选中' },
    ],
  },
  {
    title: '画布视图',
    items: [
      { keys: ['平移按钮'], desc: '顶栏切换平移模式，任意拖动平移画布' },
      { keys: ['Space', '拖拽'], desc: '快捷方式：按住空格拖拽平移画布' },
      { keys: [MOD.value, '滚轮'], desc: '缩放画布' },
      { keys: ['滚轮'], desc: '垂直平移；Shift + 滚轮水平平移' },
    ],
  },
  {
    title: '表格单元格编辑（双击表格进入）',
    items: [
      { keys: ['Enter'], desc: '提交并下移一行' },
      { keys: ['Tab'], desc: '跳到下一单元格', hint: 'Shift + Tab 上一格' },
      { keys: ['Esc'], desc: '提交并退出编辑' },
    ],
  },
])

function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
}

/** 按 ? 也能打开快捷键指南（输入框内不触发） */
function onHelpKey(e: KeyboardEvent): void {
  if (e.key === '?' && !isTypingTarget(e.target)) {
    e.preventDefault()
    showShortcuts.value = true
  }
}

onMounted(() => window.addEventListener('keydown', onHelpKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onHelpKey))

/* --------------------------- 打印机连接自测 --------------------------- */

const {
  state: printerState,
  printers: printerList,
  health: printerHealth,
  errorText: printerError,
  baseUrl: printerBase,
  probe: runPrinterProbe,
  probeIfStale: runPrinterProbeIfStale,
} = usePrinterProbe()

/** 状态灯颜色：绿=已连接 / 红=不可达 / 黄=检测中 / 灰=未检测 */
const printerDotClass = computed(() => `is-${printerState.value}`)

/** 悬停提示：版本 + 打印机数量 / 失败原因 */
const printerTooltip = computed(() => {
  switch (printerState.value) {
    case 'connected':
      return `打印 · 客户端已连接（${printerHealth.value?.app ?? 'OpenPrint'} v${
        printerHealth.value?.version ?? '?'
      } · ${printerList.value.length} 台打印机）`
    case 'checking':
      return '打印 · 正在检测打印客户端…'
    case 'disconnected':
      return `打印 · 客户端不可达：${printerError.value}（${printerBase.value}）`
    default:
      return `打印 · 点击自测客户端连接（${printerBase.value}）`
  }
})

/** 启动后静默自测一次，让状态灯有初值（失败不打扰用户） */
onMounted(() => {
  void runPrinterProbeIfStale()
})

/** 点击打印按钮：先自测连接状态，再打开打印弹窗 */
async function onPrintClick(): Promise<void> {
  showPrint.value = true
  const ok = await runPrinterProbe()
  if (ok) {
    message.success(
      `打印客户端已连接：${printerHealth.value?.app ?? 'OpenPrint'} v${
        printerHealth.value?.version ?? '?'
      } · ${printerList.value.length} 台打印机`,
    )
  } else {
    message.warning(`打印客户端不可达：${printerError.value}`)
  }
}

function onTemplateName(v: string): void {
  store.templateName = v
  store.dirty = true
}

/** 复制选中控件到控件剪贴板（切模板后仍可粘贴） */
function onCopySelection(): void {
  const result = store.copySelection()
  if (!result.ok) {
    message.warning(
      result.skipped > 0
        ? '当前选中项不支持复制（页眉/页脚本体、标签网格卡片内的子控件需连整卡复制）'
        : '请先选中要复制的控件',
    )
    return
  }
  message.success(
    result.skipped > 0
      ? `已复制 ${result.count} 个控件，跳过 ${result.skipped} 个不支持项`
      : `已复制 ${result.count} 个控件，可切换模板后粘贴`,
  )
}

/** 粘贴控件剪贴板内容（同模板偏移 10mm，跨模板保持原坐标） */
function onPasteSelection(): void {
  const result = store.pasteControls()
  if (!result.ok) {
    message.warning('控件剪贴板为空，请先复制控件')
    return
  }
  const fallbackNote =
    result.fallbackToBody > 0
      ? `，${result.fallbackToBody} 个页眉/页脚控件因目标模板无色带改落正文`
      : ''
  message.success(
    result.sourceName
      ? `已粘贴 ${result.count} 个控件（来自「${result.sourceName}」）${fallbackNote}`
      : `已粘贴 ${result.count} 个控件${fallbackNote}`,
  )
}

/** 返回上一页(无历史时回模板列表)；弹窗嵌入模式改为关闭弹窗 */
const router = useRouter()
function goBack(): void {
  if (props.embedded) {
    emit('close')
    return
  }
  if (window.history.length > 1) router.back()
  else router.push('/templates')
}

const isDark = computed(() => uiStore.effectiveTheme !== 'light')

/**
 * 「文件」下拉已移除：
 * - 新建空白模板 → 模板管理弹窗（打开模板）内；
 * - 保存 → 右侧主按钮；
 * - 打开模板 → 顶栏直接可见的「打开模板」按钮。
 * 导入数据/导入模板/导出模板为顶栏独立入口，「另存为」改为顶栏「复制」按钮。
 */

/** 模板文件菜单：.json 导入/导出（低频操作收进独立下拉） */
const templateFileOptions: DropdownOption[] = [
  { label: '导入模板...', key: 'importTpl' },
  { label: '导出模板...', key: 'exportTpl' },
]

function onTemplateFileSelect(key: string): void {
  if (key === 'importTpl') void onImportTemplate()
  else if (key === 'exportTpl') onExportTemplate()
}

async function onSave(): Promise<void> {
  // 唯一持久化入口（主任定：编辑纯本地，手动保存才写存储；无后端走 localStorage）
  const result = await store.saveTemplate()
  if (result.ok) {
    message.success(store.backendMode === 'cloud' ? '模板已保存到云端' : '模板已保存到本地存储')
  } else {
    message.error(`保存失败：${result.error}`)
  }
}

/** 当前模板能否直接复制：已入库且没有未保存改动 */
const canDuplicateDirectly = computed(
  () => !!store.currentTemplateId && !store.dirty,
)

/**
 * 复制前先保底保存源模板。
 * 复制以「当前画布」为蓝本创建新记录，并把编辑焦点切到副本；
 * 若源模板还有未保存改动，这些改动只存在于副本里，源模板会停留在旧内容
 * （看起来像被“覆盖”）。因此有脏改动或尚未入库时，先提示保存源模板。
 */
async function ensureSavedBeforeDuplicate(): Promise<boolean> {
  if (canDuplicateDirectly.value) return true
  const ok = await confirm(
    store.currentTemplateId
      ? '当前模板有未保存的改动。复制前需要先保存当前模板，否则未保存的内容只会存在于副本中。\n现在保存当前模板并继续复制？'
      : '当前模板尚未保存。复制前需要先保存当前模板（源模板），否则源模板不会入库。\n现在保存并继续复制？',
  )
  if (!ok) return false
  const saved = await store.saveTemplate()
  if (!saved.ok) {
    message.error(`保存失败，无法复制：${saved.error}`)
    return false
  }
  message.success('当前模板已保存')
  return true
}

/** B：导出当前画布模板为 .json 文件 */
function onExportTemplate(): void {
  const data = store.buildTemplate()
  const res = validateTemplate(data)
  if (!res.valid) {
    message.error(`模板校验未通过，无法导出：${res.issues.map((i) => i.message).join('；')}`)
    return
  }
  exportTemplateFile(data, store.templateName)
  message.success(`已导出：${store.templateName}.json`)
}

/** B：从 .json 文件导入模板并载入画布 */
async function onImportTemplate(): Promise<void> {
  const result = await importTemplateFile()
  if (result.status === 'canceled') return
  if (result.status === 'error') {
    message.error(`模板文件解析失败：${result.error}`)
    return
  }
  const data = result.data
  const res = validateTemplate(data)
  if (!res.valid) {
    message.error(`文件不是有效的模板：${res.issues.map((i) => i.message).join('；')}`)
    return
  }
  if (store.dirty && !(await confirm('导入将覆盖当前未保存的改动。确定继续？'))) return
  // 模板名优先取文件内 name、其次取文件名（导出文件名就是模板名），最后才回退当前名称
  const name =
    (data as { name?: string }).name ||
    result.fileName.replace(/\.json$/i, '').trim() ||
    store.templateName ||
    '导入的模板'
  // ★ 导入 = 尚未入库的新模板：currentTemplateId 置空、标脏，保存时走 create 入库
  //   （原实现用 import-<timestamp> 假 id，保存会 update 一个不存在的模板而失败）
  store.loadImportedTemplate(name, data)
  message.success(
    `已导入：${name}，保存后写入${store.backendMode === 'cloud' ? '数据库' : '本地存储'}`,
  )
}

/** 一键切换（☀ ↔ 🌙）：忽略 system，直接 light/dark 翻转 */
function onToggleTheme(): void {
  uiStore.toggleTheme()
}

/** 复制模板（原「另存为」）：先确保源模板已保存，再弹窗确认新名称 create 一份独立副本 */
async function openDuplicate(): Promise<void> {
  if (!(await ensureSavedBeforeDuplicate())) return
  duplicateName.value = `${store.templateName} 副本`
  showDuplicate.value = true
}

async function confirmDuplicate(): Promise<void> {
  const name = duplicateName.value.trim()
  if (!name) {
    message.warning('请输入模板名称')
    return
  }
  showDuplicate.value = false
  // saveTemplateAs → create：store.category / matchRules 会一并写入新记录
  const result = await store.saveTemplateAs(name)
  if (result.ok) message.success(`已复制：${name}（含模板类型与匹配规则）`)
  else message.error(`复制失败：${result.error}`)
}

/** 顶栏「类型」：编辑当前画布模板的 Category（保存模板后写回） */
function openCategoryEdit(show: boolean): void {
  if (show) categoryDraft.value = store.category
}

function confirmCategory(): void {
  const value = categoryDraft.value.trim()
  if (!value) {
    message.warning('请输入模板类型')
    return
  }
  store.setCategory(value)
  showCategoryEdit.value = false
  message.success(`类型已设置为：${value}，保存模板后生效`)
}

function onPreview(): void {
  uiStore.previewOpen = true
}

function onExport(): void {
  uiStore.exportOpen = true
}
</script>

<script lang="ts">
import { h, type Component } from 'vue'
/** 图标本地函数，避免多一层 import 噪音 */
const IconSun: Component = () =>
  h('div', { class: 'i-carbon-sun text-16px' })
const IconMoon: Component = () =>
  h('div', { class: 'i-carbon-moon text-16px' })
const IconChevronDown: Component = () =>
  h('div', { class: 'i-carbon-chevron-down text-12px' })
</script>

<template>
  <header
    class="toolbar-root flex h-56px items-center justify-between pl-0 pr-4"
    :class="isDark ? 'dark' : 'light'"
  >
    <!-- 左：模板名（顶格且与左栏同宽）+ 打开模板 + 导入数据 + 模板文件（返回键由 ui-features 控制显隐） -->
    <div class="toolbar-left flex items-center gap-3">
      <NTooltip v-if="isFeatureVisible('back-button')">
        <template #trigger>
          <NButton quaternary size="small" class="toolbar-icon-btn" @click="goBack">
            <div class="i-carbon-arrow-left text-16px" />
          </NButton>
        </template>
        {{ embedded ? '关闭设计器' : '返回上一页' }}
      </NTooltip>

      <!-- 模板名称：顶格对齐左侧导航栏（组件/数据源/图层，250px），有边框可感知可编辑 -->
      <div class="tpl-name-wrap">
        <NInput
          ref="templateNameRef"
          size="small"
          :value="store.templateName"
          placeholder="请输入模板名称"
          class="tpl-name-input"
          @update:value="onTemplateName"
        />
      </div>

      <!-- 打开模板（原「文件」下拉唯一保留的文档入口） -->
      <NButton size="small" ghost class="toolbar-ghost-btn" @click="showTplModal = true">
        <div class="i-carbon-launch mr-1 text-14px" />
        打开模板
      </NButton>

      <!-- 导入数据：使用最频繁，直接点击 -->
      <NButton size="small" ghost class="toolbar-ghost-btn" @click="showDataImport = true">
        <div class="i-carbon-data-add mr-1 text-14px" />
        导入数据
      </NButton>

      <!-- 模板文件：.json 导入/导出（低频操作收进独立下拉） -->
      <NDropdown :options="templateFileOptions" @select="onTemplateFileSelect">
        <span class="file-menu-trigger">
          <span>模板文件</span>
          <span class="ml-1 inline-flex items-center">
            <n-icon size="14"><IconChevronDown /></n-icon>
          </span>
        </span>
      </NDropdown>

      <!-- 模板市场（未完善：由 ui-features 配置隐藏） -->
      <NButton
        v-if="isFeatureVisible('template-market')"
        size="small"
        ghost
        class="toolbar-ghost-btn"
        style="margin-left: 8px"
        @click="showMarket = true"
      >
        <div class="i-carbon-store mr-1 text-14px" />
        模板市场
      </NButton>

      <!-- 流水标签批量打印（未完善：由 ui-features 配置隐藏） -->
      <NButton
        v-if="isFeatureVisible('flow-label')"
        size="small"
        ghost
        class="toolbar-ghost-btn"
        style="margin-left: 8px"
        @click="showFlowLabel = true"
      >
        <div class="i-carbon-tag mr-1 text-14px" />
        流水标签
      </NButton>

      <NTooltip v-if="isFeatureVisible('backend-badge')">
        <template #trigger>
          <span
            class="backend-tag"
            :class="store.backendMode === 'cloud' ? 'is-cloud' : 'is-local'"
          >
            <div :class="store.backendMode === 'cloud' ? 'i-carbon-cloud' : 'i-carbon-document'" />
            {{ store.backendMode === 'cloud' ? '云端' : '本地存储' }}
          </span>
        </template>
        {{
          store.backendMode === 'cloud'
            ? '已接入后端接口（VITE_OPENPRINT_API_BASE）'
            : '未配置后端，使用本地存储 / 内置 Mock 数据源（主任铁律）'
        }}
      </NTooltip>
    </div>

    <!-- 右：操作区 -->
    <div class="flex items-center gap-2">
      <!-- 撤销 -->
      <NTooltip>
        <template #trigger>
          <NButton
            quaternary
            size="small"
            class="toolbar-icon-btn"
            :disabled="!store.canUndo"
            @click="store.undo()"
          >
            <div class="i-carbon-undo text-16px" />
          </NButton>
        </template>
        撤销（Ctrl+Z）
      </NTooltip>
      <!-- 重做 -->
      <NTooltip>
        <template #trigger>
          <NButton
            quaternary
            size="small"
            class="toolbar-icon-btn"
            :disabled="!store.canRedo"
            @click="store.redo()"
          >
            <div class="i-carbon-redo text-16px" />
          </NButton>
        </template>
        重做（Ctrl+Shift+Z）
      </NTooltip>

      <!-- 复制 / 粘贴（控件剪贴板，跨模板可用） -->
      <NTooltip>
        <template #trigger>
          <NButton
            quaternary
            size="small"
            class="toolbar-icon-btn"
            :disabled="store.selectedIds.length === 0"
            @click="onCopySelection"
          >
            <div class="i-carbon-copy text-16px" />
          </NButton>
        </template>
        复制选中控件（Ctrl+C）
      </NTooltip>
      <NTooltip>
        <template #trigger>
          <NButton
            quaternary
            size="small"
            class="toolbar-icon-btn"
            :disabled="!store.canPaste"
            @click="onPasteSelection"
          >
            <div class="i-carbon-paste text-16px" />
          </NButton>
        </template>
        粘贴控件（Ctrl+V）{{ store.clipboardSourceName ? ` · 来自「${store.clipboardSourceName}」` : '' }}
      </NTooltip>

      <div class="toolbar-sep" />

      <!-- 主题一键切换（☀ / 🌙） -->
      <NTooltip>
        <template #trigger>
          <NButton quaternary size="small" class="toolbar-icon-btn" @click="onToggleTheme">
            <div v-if="isDark" class="i-carbon-sun text-16px" />
            <div v-else class="i-carbon-moon text-16px" />
          </NButton>
        </template>
        切换主题：{{ isDark ? '当前深色，点击切浅色' : '当前浅色，点击切深色' }}
      </NTooltip>

      <div class="toolbar-sep" />

      <!-- 页边距参考线开关 -->
      <NTooltip>
        <template #trigger>
          <NButton
            quaternary
            size="small"
            class="toolbar-icon-btn"
            :type="uiStore.showMarginGuides ? 'primary' : 'default'"
            @click="uiStore.toggleMarginGuides()"
          >
            <div class="i-carbon-grid text-16px" />
          </NButton>
        </template>
        页边距参考线：{{ uiStore.showMarginGuides ? '显示中' : '已隐藏' }}
      </NTooltip>

      <!-- 平移画布开关（持久模式：开启后任意拖动都平移，无需按空格；再点按钮 / Esc / 选中控件退出） -->
      <NTooltip>
        <template #trigger>
          <NButton
            quaternary
            size="small"
            class="toolbar-icon-btn"
            :type="uiStore.panMode ? 'primary' : 'default'"
            @click="uiStore.togglePanMode()"
          >
            <div class="i-carbon-cursor-2 text-16px" />
          </NButton>
        </template>
        平移画布：{{ uiStore.panMode ? '已开启（拖动即可平移）' : '点击进入平移模式' }}
      </NTooltip>

      <div class="toolbar-sep" />

      <!-- 模板属性（作用于当前画布模板）：类型 Category + 匹配规则 -->
      <NPopover
        v-model:show="showCategoryEdit"
        trigger="click"
        placement="bottom-end"
        :show-arrow="false"
        @update:show="openCategoryEdit"
      >
        <template #trigger>
          <NButton size="small" ghost class="toolbar-ghost-btn">
            <div class="i-carbon-tag mr-1 text-14px" />
            类型：{{ store.category || '未设置' }}
          </NButton>
        </template>
        <div class="w-260px flex flex-col gap-2">
          <NText depth="3" class="text-12px">
            模板类型 = 后端 PrintTemplate.Category，业务打印时先按它过滤候选模板。保存模板后生效。
          </NText>
          <NInput
            v-model:value="categoryDraft"
            placeholder="如 ContainerLabel"
            :maxlength="64"
            @keyup.enter="confirmCategory"
          />
          <div class="flex justify-end gap-2">
            <NButton size="small" @click="showCategoryEdit = false">取消</NButton>
            <NButton size="small" type="primary" @click="confirmCategory">确定</NButton>
          </div>
        </div>
      </NPopover>

      <NTooltip>
        <template #trigger>
          <NButton size="small" ghost class="toolbar-ghost-btn" @click="showRules = true">
            <div class="i-carbon-rule mr-1 text-14px" />
            规则<template v-if="store.matchRules.length"> ({{ store.matchRules.length }})</template>
          </NButton>
        </template>
        编辑当前模板的匹配规则（保存模板后生效）
      </NTooltip>

      <div class="toolbar-sep" />

      <NButton size="small" ghost class="toolbar-ghost-btn" @click="onPreview">预览</NButton>
      <NButton size="small" type="primary" @click="onSave">保存</NButton>
      <NButton size="small" ghost class="toolbar-ghost-btn" @click="openDuplicate">
        <div class="i-carbon-copy-file mr-1 text-14px" />
        复制
      </NButton>
      <NButton
        v-if="isFeatureVisible('export')"
        size="small"
        ghost
        class="toolbar-ghost-btn"
        @click="onExport"
      >导出</NButton>

      <!-- 打印按钮（右上角状态灯：绿=已连接 / 红=不可达 / 黄=检测中 / 灰=未检测）
           未完善：打印机连接自测入口由 ui-features 配置隐藏 -->
      <NTooltip v-if="isFeatureVisible('printer-probe')">
        <template #trigger>
          <NButton
            quaternary
            size="small"
            class="toolbar-icon-btn printer-btn"
            @click="onPrintClick"
          >
            <div class="i-carbon-printer text-16px" />
            <span class="printer-dot" :class="printerDotClass" />
          </NButton>
        </template>
        {{ printerTooltip }}
      </NTooltip>

      <!-- JSON 查看 -->
      <NTooltip>
        <template #trigger>
          <NButton quaternary size="small" class="toolbar-icon-btn" @click="showJson = true">
            <div class="i-carbon-code text-16px" />
          </NButton>
        </template>
        查看画布 JSON
      </NTooltip>

      <!-- 快捷键指南 -->
      <NTooltip>
        <template #trigger>
          <NButton quaternary size="small" class="toolbar-icon-btn" @click="showShortcuts = true">
            <div class="i-carbon-keyboard text-16px" />
          </NButton>
        </template>
        快捷键指南（?）
      </NTooltip>

      <!-- AI 设计助手（未完善：由 ui-features 配置隐藏） -->
      <NTooltip v-if="isFeatureVisible('ai-assistant')">
        <template #trigger>
          <NButton quaternary size="small" class="toolbar-icon-btn" @click="showAi = true">
            <div class="i-carbon-ai-status text-16px" />
          </NButton>
        </template>
        AI 设计助手
      </NTooltip>

      <div class="toolbar-sep" />

      <NButton
        v-if="isFeatureVisible('settings')"
        quaternary
        size="small"
        class="toolbar-icon-btn"
        @click="showSettings = true"
      >
        <div class="i-carbon-settings text-16px" />
      </NButton>
    </div>

    <!-- 模板管理弹窗 -->
    <TemplateModal v-model:show="showTplModal" />

    <!-- 当前模板匹配规则编辑（顶栏「规则」入口） -->
    <TemplateRuleModal v-model:show="showRules" />

    <!-- 全局设置弹窗（本地打印 / 远程云打印） -->
    <SettingsModal v-model:show="showSettings" />

    <!-- 模板市场弹窗 -->
    <TemplateMarket v-model:show="showMarket" />

    <!-- 导入数据弹窗 -->
    <DataImportModal v-model:show="showDataImport" />

    <!-- 多页预览面板 -->
    <PreviewPanel v-model:show="uiStore.previewOpen" />

    <!-- 四格式导出对话框 -->
    <ExportDialog v-model:show="uiStore.exportOpen" />

    <!-- JSON 数据查看器 -->
    <JsonViewerModal v-model:show="showJson" />

    <!-- 打印对话框 -->
    <PrintDialog v-model:show="showPrint" />

    <!-- 流水标签批量打印工作台 -->
    <FlowLabelModal v-model:show="showFlowLabel" />

    <!-- AI 设计助手面板 -->
    <AiAssistantPanel v-model:show="showAi" @open-settings="showSettings = true" />

    <!-- 快捷键指南弹窗 -->
    <NModal
      v-model:show="showShortcuts"
      preset="card"
      title="快捷键指南"
      style="width: 560px; max-width: 92vw"
    >
      <template #header-extra>
        <div class="shortcuts-platform-toggle">
          <button
            type="button"
            class="platform-tab"
            :class="{ active: platform === 'mac' }"
            @click="platform = 'mac'"
          >
            macOS
          </button>
          <button
            type="button"
            class="platform-tab"
            :class="{ active: platform === 'win' }"
            @click="platform = 'win'"
          >
            Windows
          </button>
        </div>
      </template>
      <div class="shortcuts-body">
        <section v-for="group in shortcutGroups" :key="group.title" class="shortcuts-group">
          <h4 class="shortcuts-group-title">{{ group.title }}</h4>
          <ul class="shortcuts-list">
            <li v-for="(item, i) in group.items" :key="i" class="shortcuts-row">
              <span class="shortcuts-keys">
                <template v-for="(k, ki) in item.keys" :key="ki">
                  <kbd class="kbd">{{ k }}</kbd>
                  <span v-if="ki < item.keys.length - 1" class="kbd-plus">+</span>
                </template>
              </span>
              <span class="shortcuts-desc">
                {{ item.desc }}
                <span v-if="item.hint" class="shortcuts-hint">（{{ item.hint }}）</span>
              </span>
            </li>
          </ul>
        </section>
        <p class="shortcuts-foot">提示：在画布任意处按 <kbd class="kbd">?</kbd> 可随时唤起本指南。</p>
      </div>
    </NModal>

    <!-- 复制模板弹窗（原「另存为」：复制类型 + 匹配规则 + 画布内容） -->
    <NModal
      v-model:show="showDuplicate"
      preset="card"
      title="复制模板"
      style="width: 420px; max-width: 92vw"
    >
      <div class="flex flex-col gap-2">
        <NText depth="3" class="text-12px">
          以当前模板为蓝本创建一份独立副本，并继承模板类型、匹配规则与全部画布内容。
        </NText>
        <NInput
          v-model:value="duplicateName"
          placeholder="请输入模板名称"
          @keyup.enter="confirmDuplicate"
        />
      </div>
      <template #footer>
        <div class="flex justify-end gap-2">
          <NButton size="small" @click="showDuplicate = false">取消</NButton>
          <NButton size="small" type="primary" @click="confirmDuplicate">复制</NButton>
        </div>
      </template>
    </NModal>
  </header>
</template>

<style scoped>
/* ================= 工具栏 —— 亮/暗都走 CSS 变量，跟随主题 ================= */
.toolbar-root {
  background: var(--brand-nav-bg);
  color: var(--brand-nav-text);
  border-bottom: 1px solid var(--brand-border);
}

/* 左侧分组：header 去掉左内边距（pl-0），模板名输入框直接从窗口左缘开始 */
.toolbar-left {
  margin-left: 0;
}

/* 模板名输入框：与设计器左栏（组件/数据源/图层）同宽 250px，顶格对齐。
   Naive 主题变量是内联 style 注入的，这里用 !important 才能覆盖（否则会退回默认白底输入框） */
.tpl-name-wrap {
  width: 250px;
  flex-shrink: 0;
}
.tpl-name-input {
  --n-color: transparent !important;
  --n-color-focus: transparent !important;
  --n-text-color: var(--brand-nav-text-active) !important;
  --n-caret-color: var(--brand-nav-text-active) !important;
  --n-placeholder-color: var(--brand-nav-text-muted) !important;
  --n-border: 1px solid var(--brand-nav-text-muted) !important;
  --n-border-hover: 1px solid var(--brand-nav-icon-hover) !important;
  --n-border-focus: 1px solid var(--brand-primary, #3b82f6) !important;
  --n-font-size: 13px !important;
  --n-border-radius: 6px !important;
  width: 100%;
}
.tpl-name-input :deep(.n-input__input-el) {
  font-weight: 500;
  /* 开发壳 #app 有 text-align:center，输入框内需显式左对齐（标准输入框观感） */
  text-align: left;
}

/* 文件菜单触发器 */
.file-menu-trigger {
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  padding: 4px 8px;
  border-radius: 6px;
  font-size: 13px;
  color: var(--brand-nav-icon);
  transition:
    color 0.15s,
    background 0.15s;
}
.file-menu-trigger:hover {
  color: var(--brand-nav-icon-hover);
  background: var(--brand-nav-bg-hover);
}

/* 后端模式徽标 */
.backend-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 6px;
  font-size: 11px;
}
.backend-tag.is-cloud {
  background: rgba(16, 185, 129, 0.15);
  color: #34d399;
}
.backend-tag.is-local {
  background: var(--brand-nav-bg-hover);
  color: var(--brand-nav-text-muted);
}

/* 图标按钮（quaternary → 用 nav 配色保证在深色导航上可读） */
.toolbar-icon-btn {
  color: var(--brand-nav-icon) !important;
}
.toolbar-icon-btn:hover:not(:disabled) {
  color: var(--brand-nav-icon-hover) !important;
  background: var(--brand-nav-bg-hover) !important;
}
.toolbar-icon-btn:disabled {
  opacity: 0.4;
}

  /* 幽灵按钮（在深导航上：浅色下 white 边框/文字，暗色下边框同 muted） */
.toolbar-ghost-btn {
  --n-text-color: var(--brand-nav-icon);
  --n-text-color-hover: var(--brand-nav-icon-hover);
  --n-border: 1px solid var(--brand-nav-text-muted);
  --n-border-hover: 1px solid var(--brand-nav-icon-hover);
  --n-color-hover: var(--brand-nav-bg-hover);
}

/* 分隔线 */
.toolbar-sep {
  width: 1px;
  height: 20px;
  margin: 0 4px;
  background: var(--brand-border);
}

/* ================= 快捷键指南弹窗 ================= */
/* 平台分段切换（macOS / Windows 互看） */
.shortcuts-platform-toggle {
  display: inline-flex;
  padding: 2px;
  border-radius: 7px;
  background: var(--brand-bg-hover, rgba(128, 128, 128, 0.12));
  border: 1px solid var(--brand-border, #e5e5e5);
}
.platform-tab {
  appearance: none;
  border: none;
  cursor: pointer;
  font-size: 12px;
  line-height: 1;
  padding: 4px 10px;
  border-radius: 5px;
  color: var(--brand-text-muted, #888);
  background: transparent;
  transition:
    color 0.15s,
    background 0.15s;
}
.platform-tab:hover {
  color: var(--brand-text, #333);
}
.platform-tab.active {
  color: #fff;
  background: var(--brand-primary, #3b82f6);
  font-weight: 600;
}

.shortcuts-body {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.shortcuts-group-title {
  margin: 0 0 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--brand-text, inherit);
}

.shortcuts-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.shortcuts-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 28px;
}

.shortcuts-keys {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  width: 168px;
}

.kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 22px;
  padding: 0 7px;
  font-size: 12px;
  font-family: inherit;
  line-height: 1;
  color: var(--brand-text, #333);
  background: var(--brand-bg-hover, #f5f5f5);
  border: 1px solid var(--brand-border, #e0e0e0);
  border-bottom-width: 2px;
  border-radius: 5px;
  box-shadow: 0 1px 0 rgba(0, 0, 0, 0.04);
}

.kbd-plus {
  font-size: 11px;
  color: var(--brand-text-muted, #aaa);
}

.shortcuts-desc {
  font-size: 13px;
  color: var(--brand-text, inherit);
}

.shortcuts-hint {
  font-size: 12px;
  color: var(--brand-text-muted, #999);
}

.shortcuts-foot {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--brand-text-muted, #999);
  border-top: 1px dashed var(--brand-border, #eee);
  padding-top: 12px;
}

/* ================= 打印按钮连接状态灯 ================= */
.printer-btn {
  position: relative;
}

.printer-dot {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  border: 1px solid var(--brand-nav-bg, #fff);
  background: #9ca3af;
  transition: background 0.2s;
}

.printer-dot.is-connected {
  background: #22c55e;
  box-shadow: 0 0 4px rgba(34, 197, 94, 0.7);
}

.printer-dot.is-disconnected {
  background: #ef4444;
  box-shadow: 0 0 4px rgba(239, 68, 68, 0.7);
}

.printer-dot.is-checking {
  background: #f59e0b;
  animation: printer-dot-pulse 1s ease-in-out infinite;
}

.printer-dot.is-idle {
  background: #9ca3af;
}

@keyframes printer-dot-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.3;
  }
}
</style>
