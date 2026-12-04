<script setup lang="ts">
/**
 * DataSourceTree —— 数据源下拉 + 字段树（《设计方案》§19.4.3a 第五节）
 *
 * ★ 2026-12-02:「数据源类型」三选一（示例数据 / ERP / 数据库）入口已下线。
 *   宿主的数据源入口统一走「文件 → 导入数据」（CSV / JSON / Excel），
 *   左栏只保留：导入数据源下拉 + 字段搜索/刷新 + 字段树。
 *   字段目录仍由 fieldCatalog 管理，导入数据通过 importHistory 注册，
 *   切换 / 重命名 / 删除逻辑不变。
 *
 * ★ 数据源下拉只列"最近导入"（importHistory store）：
 *   - 用户每导入一份数据 → dropdown 出现一条新项（置顶）
 *   - 切到别的 source 不丢历史
 *   - 刷新页面后历史仍在（localStorage LRU 20）
 *   - 重命名/删除走 NSelect 下的 hover toolbar（避免自定义 render-option
 *     拦截 click 导致"点了不切换"）
 */
import { computed, onMounted, ref } from 'vue'
import {
  NButton,
  NInput,
  NPopconfirm,
  NScrollbar,
  NSelect,
  NSpin,
  NTooltip,
  useMessage,
} from 'naive-ui'
import { useBusinessDataStore } from '@op/design/stores/businessData'
import { useDesignerStore } from '@op/design/stores/designer'
import { useFieldCatalogStore } from '@op/design/stores/fieldCatalog'
import { useImportHistoryStore } from '@op/design/stores/importHistory'

const catalog = useFieldCatalogStore()
const designerStore = useDesignerStore()
const history = useImportHistoryStore()
const message = useMessage()
const keyword = ref('')

/**
 * 字段项点击：若已有 pendingBindCell（左键点单元格进入的待绑态），
 * 直接把当前字段绑过去并退出待绑态。否则不做任何事（保持字段仅可拖）。
 */
function onFieldClick(fieldPath: string): void {
  if (designerStore.pendingBindCell) {
    const p = designerStore.pendingBindCell
    designerStore.bindFieldToCell(p.controlId, p.row, p.col, fieldPath)
  }
}

/* ----------------- 数据源 + 最近导入 合并下拉项 ----------------- */

/** 相对时间显示（"刚刚"/"3 分钟前"/"2 小时前"/"X 天前"） */
function formatRelativeTime(ts: number): string {
  const diff = Date.now() - ts
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  const d = Math.floor(diff / 86_400_000)
  if (d < 30) return `${d} 天前`
  return new Date(ts).toLocaleDateString('zh-CN')
}

interface SourceOption {
  label: string
  value: string
}

/**
 * 下拉项：只列「最近导入」。
 *
 * 2026-12-02:数据源类型三选一下线后,内置示例/ERP 的 sources 不再作为选项
 * （否则下拉里混着 sale_order/customer 这类示例源,与"只从文件导入"的心智冲突）。
 * 导入后的数据源由 importHistory 提供,与 fieldCatalog 的 _injectedMeta 对齐。
 *
 * 仍然只用 NSelect 原生分组渲染,不用 render-option —— 避免拦截 click。
 */
const sourceOptions = computed<
  Array<{ type: 'group'; label: string; key: string; children: SourceOption[] }>
>(() => {
  const imported: SourceOption[] = history.items.map((it) => ({
    label: it.sourceName,
    value: it.sourceId,
  }))
  if (!imported.length) return []
  return [
    {
      type: 'group',
      label: `最近导入 (${imported.length}/20)`,
      key: 'g-imported',
      children: imported,
    },
  ]
})

/* ----------------- 重命名 / 删除 交互（独立 hover toolbar） ----------------- */

/** 当前选中的 imported 元数据（toolbar 显示"X · 刚刚"用） */
const activeImportedItem = computed(() => {
  const id = catalog.activeSourceId
  return id ? history.getById(id) : undefined
})

/** 重命名编辑态(空字符串 = 非编辑态) */
const isRenaming = ref(false)
const editingName = ref('')

function startRename(): void {
  const item = activeImportedItem.value
  if (!item) return
  editingName.value = item.sourceName
  isRenaming.value = true
  // 下一帧 focus + select
  setTimeout(() => {
    const el = document.querySelector<HTMLInputElement>('[data-rename-input]')
    el?.focus()
    el?.select()
  }, 30)
}

function commitRename(): void {
  const item = activeImportedItem.value
  if (!item) return
  const next = editingName.value.trim()
  if (next && next !== item.sourceName) {
    history.rename(item.sourceId, next)
    // activeSource 的 meta.name 也要同步(activeSource 是 _injectedMeta 计算的快照)
    catalog.injectFromJson(item.envelope, { sourceId: item.sourceId, sourceName: next })
  }
  isRenaming.value = false
  editingName.value = ''
}

function cancelRename(): void {
  isRenaming.value = false
  editingName.value = ''
}

function onSelectSource(v: string | number | null): void {
  catalog.selectSource(v == null ? '' : String(v))
}

function onDeleteImported(): void {
  const item = activeImportedItem.value
  if (!item) return
  // 若删的是当前激活的 source,先切到另一条导入数据;没有则清空
  // （下拉只列导入项,不能再回落到 catalog.sources 的示例数据）
  if (catalog.activeSourceId === item.sourceId) {
    const next = history.items.find((x) => x.sourceId !== item.sourceId)?.sourceId
    catalog.selectSource(next ?? '')
    // 没有可切的数据源时,业务数据也要清 —— 否则字段树空了,
    // diff 会把已删除数据的全部路径当成「数据中的新字段」展示。
    if (!next) useBusinessDataStore().clear()
  }
  history.remove(item.sourceId)
  catalog.clearInjection(item.sourceId)
  message.success(`已删除「${item.sourceName}」`)
}

const filteredGroups = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  if (!kw) return catalog.fieldTree
  return catalog.fieldTree
    .map((g) => ({
      table: g.table,
      fields: g.fields.filter(
        (f) => f.label.toLowerCase().includes(kw) || f.path.toLowerCase().includes(kw),
      ),
    }))
    .filter((g) => g.fields.length > 0)
})

/**
 * 字段 vs 业务数据 的 diff（来自 fieldCatalog.diffCoverage）。
 * - missingPathSet: 目录里有但数据里没有的字段 path 集合（用于灰色标记）
 * - newFromData: 数据里有但目录里没有的路径（用于「数据中的新字段」分组）
 *
 * 设计决定：标记「缺失」不「隐藏」——老模板可能硬绑了路径，若隐藏则心智模型"突然消失"。
 */
const missingPathSet = computed<Set<string>>(() => {
  const dc = catalog.diffCoverage
  if (!dc.hasBusinessData) return new Set()
  return new Set(dc.missingFromData.map((f) => f.path))
})
const newFromData = computed<string[]>(() => {
  const dc = catalog.diffCoverage
  if (!dc.hasBusinessData) return []
  // 过滤掉搜索词不匹配的
  const kw = keyword.value.trim().toLowerCase()
  if (!kw) return dc.newFromData
  return dc.newFromData.filter((p) => p.toLowerCase().includes(kw))
})

onMounted(async () => {
  await catalog.init()
  // 数据源类型选择已下线:下拉只列导入项。
  // init() 的 loadSources() 在没有注入目录时会把 activeSourceId 落到内置示例
  // (sale_order / customer) —— 它们不在下拉选项里,字段树却会显示示例字段。
  // 这里纠正为最近一次导入;一条导入都没有则清空,让字段树显示「暂无字段」。
  // ⚠ hasInjection 保护:matcher 等外部入口注入的目录（如 `matcher:xxx`）
  //   不在 importHistory 里,但必须保留,不能被当成"示例源"清掉。
  const active = catalog.activeSourceId
  if (!active || (!history.getById(active) && !catalog.hasInjection)) {
    const latest = history.items[0]
    catalog.selectSource(latest ? latest.sourceId : '')
  }
})

const typeColor = (type: string): string => {
  switch (type) {
    case 'number':
      return 'text-blue-500'
    case 'date':
      return 'text-green-500'
    case 'image':
      return 'text-purple-500'
    default:
      return 'text-brand-text-3'
  }
}

const typeLabel = (type: string): string => {
  switch (type) {
    case 'number':
      return 'N'
    case 'date':
      return 'D'
    case 'boolean':
      return 'B'
    case 'image':
      return 'I'
    default:
      return 'S'
  }
}
</script>

<template>
  <div class="flex h-full flex-col" data-op-datasource-tree>
    <!-- 搜索 + 刷新（固定工具条） -->
    <div class="flex items-center gap-1 border-b border-brand-border p-2">
      <NInput v-model:value="keyword" size="small" placeholder="搜索字段" clearable />
      <NTooltip>
        <template #trigger>
          <NButton size="small" quaternary @click="catalog.refreshFields()">
            <div class="i-carbon-renew text-14px" />
          </NButton>
        </template>
        刷新字段
      </NTooltip>
    </div>

    <!-- 可滚动内容区：导入数据源选择 + 字段树 -->
    <NScrollbar class="flex-1 min-h-0">
      <div class="flex flex-col">
        <!-- 数据源选择（只列导入数据,由「文件 → 导入数据」产生） -->
        <div class="border-b border-brand-border px-3 py-2">
          <div class="mb-1 text-12px text-brand-text-3">数据源</div>
          <!--
            ★ size="medium" 避免 dropdown 字号偏小;
              :consistent-menu-width="false" 让菜单按内容自然撑开;
              不传 render-option —— 让 NSelect 自己渲染,点选稳定可靠
          -->
          <NSelect
            :value="catalog.activeSourceId || null"
            :options="sourceOptions"
            :consistent-menu-width="false"
            placeholder="暂无导入数据源，请从「文件 → 导入数据」导入"
            @update:value="onSelectSource"
          />

          <!--
            当前选中的 source 是导入数据时,显示 toolbar
            容纳重命名/删除 —— 不进 dropdown 内部,避免与 option click 冲突
          -->
          <div
            v-if="activeImportedItem && !isRenaming"
            class="imported-toolbar mt-1 flex items-center gap-1"
          >
            <span class="text-11px text-brand-text-3">
              <!-- recordCount 0 = 单实体单据 / 纯标量根对象,报「0 行」会让人以为文件是空的 -->
              {{ activeImportedItem.fieldCount }} 字段 ·
              {{ activeImportedItem.recordCount > 0 ? `${activeImportedItem.recordCount} 行` : '无明细行' }} ·
              {{ formatRelativeTime(activeImportedItem.importedAt) }}
            </span>
            <span class="flex-1" />
            <NTooltip>
              <template #trigger>
                <NButton size="tiny" quaternary @click="startRename">
                  <div class="i-carbon-edit text-12px" />
                </NButton>
              </template>
              重命名
            </NTooltip>
            <NPopconfirm @positive-click="onDeleteImported">
              <template #trigger>
                <NButton size="tiny" quaternary type="error">
                  <div class="i-carbon-trash-can text-12px" />
                </NButton>
              </template>
              删除「{{ activeImportedItem.sourceName }}」?导入数据将一并移除。
            </NPopconfirm>
          </div>

          <!-- 重命名编辑态 -->
          <div
            v-if="activeImportedItem && isRenaming"
            class="imported-toolbar mt-1 flex items-center gap-1"
          >
            <NInput
              v-model:value="editingName"
              size="tiny"
              placeholder="新名字"
              data-rename-input
              @keydown="(e: KeyboardEvent) => {
                if (e.key === 'Enter') commitRename()
                else if (e.key === 'Escape') cancelRename()
              }"
            />
            <NButton size="tiny" type="primary" @click="commitRename">确定</NButton>
            <NButton size="tiny" quaternary @click="cancelRename">取消</NButton>
          </div>
        </div>

        <!-- 字段树 -->
        <NSpin :show="catalog.loading">
          <div class="p-2 pt-0">
            <div v-for="group in filteredGroups" :key="group.table.id" class="mb-3">
              <div class="mb-1 flex items-center gap-1 text-11px font-medium text-brand-text-3">
                <div class="i-carbon-data-table text-12px" />
                {{ group.table.name }}
                <span v-if="group.table.isArray" class="text-brand-primary">[]</span>
              </div>
              <div
                v-for="field in group.fields"
                :key="field.path"
                class="field-item group"
                :class="{ 'is-missing': missingPathSet.has(field.path) }"
                draggable="true"
                @dragstart="(e: DragEvent) => {
                  e.dataTransfer?.setData('application/x-openprint-binding', field.path)
                  // 兜底：拖出浏览器到其他应用时仍能看到路径文本
                  e.dataTransfer?.setData('text/plain', field.path)
                }"
                @click="onFieldClick(field.path)"
              >
                <span class="flex-1 truncate text-12px">
                  {{ field.label }}
                  <span v-if="field.custom" class="ml-1 inline-block rounded bg-blue-50 px-1 text-9px text-blue-500">
                    自定义
                  </span>
                </span>
                <span class="text-9px" :class="typeColor(field.type)">
                  {{ typeLabel(field.type) }}
                </span>
                <span class="ml-1 truncate text-9px text-brand-text-3">{{ field.path }}</span>
                <NTooltip v-if="missingPathSet.has(field.path)" placement="top">
                  <template #trigger>
                    <span class="missing-mark" aria-label="数据中缺失">
                      <div class="i-carbon-warning-alt text-12px" />
                    </span>
                  </template>
                  数据中暂无该字段：{{ field.path }}
                </NTooltip>
              </div>
            </div>

            <!-- 数据中的新字段：业务 JSON 有但目录没记录的路径（用户可一眼看到新数据） -->
            <div
              v-if="newFromData.length > 0"
              class="new-from-data mt-2 border-t border-brand-border pt-2"
            >
              <div class="mb-1 flex items-center gap-1 text-11px font-medium text-brand-warning">
                <div class="i-carbon-data-add text-12px" />
                数据中的新字段
                <span class="text-brand-text-3">({{ newFromData.length }})</span>
              </div>
              <div
                v-for="path in newFromData"
                :key="path"
                class="field-item is-new group"
                draggable="true"
                @dragstart="(e: DragEvent) => {
                  e.dataTransfer?.setData('application/x-openprint-binding', path)
                  e.dataTransfer?.setData('text/plain', path)
                }"
              >
                <span class="flex-1 truncate text-12px">{{ path }}</span>
                <span class="text-9px text-brand-warning">新</span>
              </div>
            </div>

            <div v-if="filteredGroups.length === 0 && newFromData.length === 0" class="py-4 text-center text-12px text-brand-text-3">
              暂无字段
            </div>
          </div>
        </NSpin>
      </div>
    </NScrollbar>
  </div>
</template>

<style scoped>
.field-item {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 6px;
  cursor: grab;
  transition: background 0.15s;
}
.field-item:hover {
  background: color-mix(in srgb, var(--brand-primary) 6%, transparent);
}
/**
 * ★ 数据缺失标记（设计器左栏字段 vs 业务数据 diff）：
 * - is-missing：灰色 + 删除线，提示"目录有但运行时数据没值"
 * - 不隐藏（用户硬绑路径可能在老模板里心智模型中有效），只标灰提示
 * - missing-mark：右侧警告 icon（悬停 tooltip 显示具体路径）
 */
.field-item.is-missing {
  opacity: 0.55;
}
.field-item.is-missing > span:not(.missing-mark) {
  text-decoration: line-through;
  text-decoration-color: var(--brand-text-3);
  text-decoration-thickness: 1px;
}
.missing-mark {
  flex-shrink: 0;
  color: var(--brand-warning, #d97706);
}
/**
 * 数据中的新字段分组：业务 JSON 有但目录没记录的路径
 * - is-new：警告色（orange）左边细条
 * - 与目录字段同样可拖（dragstart 写入 path，用户可直接拖到画布新建绑定）
 */
.field-item.is-new {
  border-left: 2px solid var(--brand-warning, #d97706);
  padding-left: 6px;
}
/**
 * ★ 数据源下拉字号修复
 * - naive-ui 的 n-select 在 size=small 时,弹层继承的小字号让用户看不清楚
 * - 这里强制弹层用 medium 字号(13px),行高 22px
 * - 通过 :deep() 选中弹层 DOM(n-select 渲染到 body,scoped 样式需深穿透)
 */
:deep(.n-base-select-menu) {
  font-size: 13px;
}
:deep(.n-base-select-option) {
  height: auto;
  min-height: 28px;
  padding: 4px 10px;
  line-height: 20px;
}
/**
 * imported-toolbar:导入 source 的 hover 操作条(在 NSelect 下方)
 * - 永远显示(不是 hover 才显示)—— toolbar 一直可见,操作可达性最好
 * - 默认是低对比,鼠标进入时变亮
 */
.imported-toolbar {
  padding: 2px 2px;
  border-radius: 4px;
  opacity: 0.85;
  transition: opacity 0.15s;
}
.imported-toolbar:hover {
  opacity: 1;
}
</style>
