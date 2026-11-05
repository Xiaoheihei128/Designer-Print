<script setup lang="ts">
/**
 * TemplateModal —— 模板管理器（Phase 6）
 *
 * 列表 / 打开 / 复制 / 删除 / 新建 / 匹配规则编辑。
 * 直接走 designer store 的 repository（本地或云端同接口）。
 * 权限（editable/deletable）由 repository 决定：本地恒 true，云端来自后端 permissions。
 */
import { computed, ref, watch } from 'vue'
import {
  NButton,
  NEmpty,
  NInput,
  NInputNumber,
  NModal,
  NPopconfirm,
  NScrollbar,
  NSelect,
  NSpin,
  NTag,
  NText,
  useMessage,
} from 'naive-ui'
import { useDesignerStore } from '@op/design/stores/designer'
import type { TemplateSummary } from '@op/repository/types'
import type { MatchRule } from '@op/types/template'
import { useConfirm } from '@op/design/composables/useConfirm'

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{ 'update:show': [value: boolean] }>()

const store = useDesignerStore()
const message = useMessage()
const { confirm } = useConfirm()

const items = ref<TemplateSummary[]>([])
const loading = ref(false)
const error = ref<string | null>(null)
const busyId = ref<string | null>(null)

/* --------------------------- 匹配规则编辑器 --------------------------- */
/** 与 services/templateMatcher.ts 的 9 个操作符对齐（value 是 wire 字符串，label 是 UI 中文） */
const OPERATORS = [
  { label: '等于', value: 'Equals' },
  { label: '不等于', value: 'NotEquals' },
  { label: '包含', value: 'Contains' },
  { label: '开头是', value: 'StartsWith' },
  { label: '结尾是', value: 'EndsWith' },
  { label: '为空', value: 'Empty' },
  { label: '非空', value: 'NotEmpty' },
  { label: '大于', value: 'GreaterThan' },
  { label: '小于', value: 'LessThan' },
]
/** 业务信封常见字段（Header.* / ReportItems[].* 派生自 mock data 与 UMC 真实数据） */
const FIELD_OPTIONS = [
  'Header.ReportType',
  'Header.ReportNo',
  'Header.MaterialName',
  'Header.Result',
  'Header.Inspector',
  'Header.SupplierName',
  'Header.BatchNo',
  'ReportItems[].Item',
  'ReportItems[].Conclusion',
].map((v) => ({ label: v, value: v }))

const ruleTarget = ref<TemplateSummary | null>(null)
const ruleDraft = ref<MatchRule[]>([])
const ruleLoading = ref(false)
/** 保存中独立 busy 标记,避免和列表行 busyId 冲突(规则保存不阻塞列表其他行) */
const ruleSaving = ref(false)

function defaultRule(): MatchRule {
  return { field: 'Header.ReportNo', operator: 'Equals', value: '', priority: 0 }
}

function addRule(): void {
  ruleDraft.value.push(defaultRule())
}

function removeRule(i: number): void {
  ruleDraft.value.splice(i, 1)
}

async function openRuleDialog(rec: TemplateSummary): Promise<void> {
  ruleTarget.value = rec
  ruleLoading.value = true
  ruleDraft.value = []
  try {
    const full = await store.repository.get(rec.id)
    // 优先顶层 matchRules, 兜底 data.matchRules(新模板会双写)
    const rules = (full?.matchRules ?? full?.data?.matchRules ?? []) as MatchRule[]
    ruleDraft.value = rules.map((r) => ({ ...r }))
  } catch (e) {
    message.error(`加载规则失败：${e instanceof Error ? e.message : String(e)}`)
    ruleTarget.value = null
  } finally {
    ruleLoading.value = false
  }
}

function closeRuleDialog(): void {
  if (ruleSaving.value) return
  ruleTarget.value = null
  ruleDraft.value = []
}

async function saveRules(): Promise<void> {
  const target = ruleTarget.value
  if (!target) return
  ruleSaving.value = true
  try {
    // 再拉一次最新 full,以防 dialog 打开期间别的端改了模板
    const full = await store.repository.get(target.id)
    if (!full) {
      message.error('模板不存在或已删除')
      closeRuleDialog()
      return
    }
    // 走 store.setMatchRules 标 dirty(与控件编辑同等待遇)
    store.setMatchRules(ruleDraft.value.map((r) => ({ ...r })))
    // 立即落盘(repository.update),否则用户关掉 dialog 后会以为已保存但其实只在内存
    await store.repository.update(target.id, {
      data: { ...full.data, matchRules: ruleDraft.value },
      matchRules: ruleDraft.value,
    })
    // 同步 store 里 data.matchRules 镜像(给未来 buildTemplate 用)
    if (store.currentTemplateId === target.id) {
      // 当前画布即该模板 → 标 saved,清 dirty
      store.dirty = false
      store.lastSavedAt = new Date().toLocaleTimeString('zh-CN', { hour12: false })
    }
    message.success('规则已保存')
    closeRuleDialog()
    await refresh()
  } catch (e) {
    message.error(`保存失败：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    ruleSaving.value = false
  }
}

async function refresh(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    items.value = await store.repository.list()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    items.value = []
  } finally {
    loading.value = false
  }
}

watch(
  () => props.show,
  (v) => {
    if (v) void refresh()
  },
)

const sortedItems = computed(() =>
  [...items.value].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')),
)

function close(): void {
  emit('update:show', false)
}

async function openTemplate(rec: TemplateSummary): Promise<void> {
  busyId.value = rec.id
  try {
    const full = await store.repository.get(rec.id)
    if (!full) {
      message.error('模板不存在或已删除')
      void refresh()
      return
    }
    store.loadTemplate(full)
    message.success(`已打开：${full.name}`)
    close()
  } catch (e) {
    message.error(`打开失败：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    busyId.value = null
  }
}

async function copyTemplate(rec: TemplateSummary): Promise<void> {
  busyId.value = rec.id
  try {
    const full = await store.repository.get(rec.id)
    if (!full) {
      message.error('模板不存在或已删除')
      void refresh()
      return
    }
    // 加载为当前画布，再另存为（清空 id → create 新记录）
    store.loadTemplate(full)
    await store.saveTemplateAs(`${full.name} 副本`)
    message.success(`已复制为：${full.name} 副本`)
    void refresh()
  } catch (e) {
    message.error(`复制失败：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    busyId.value = null
  }
}

async function deleteTemplate(rec: TemplateSummary): Promise<void> {
  busyId.value = rec.id
  try {
    await store.repository.remove(rec.id)
    if (store.currentTemplateId === rec.id) store.newBlankTemplate()
    message.success(`已删除：${rec.name}`)
    void refresh()
  } catch (e) {
    message.error(`删除失败：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    busyId.value = null
  }
}

async function createNew(): Promise<void> {
  if (store.dirty && !(await confirm('当前模板有未保存改动，新建将清空画布。确定继续？'))) return
  store.newBlankTemplate()
  message.success('已新建空白模板')
  close()
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="模板管理"
    style="width: 640px; max-width: 92vw"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <template #header-extra>
      <NButton size="small" type="primary" @click="createNew">
        <div class="i-carbon-add mr-1" />
        新建空白模板
      </NButton>
    </template>

    <NSpin :show="loading">
      <div v-if="error" class="mb-3 rounded bg-red-50 px-3 py-2 text-13px text-red-500">
        加载失败：{{ error }}
      </div>

      <NEmpty v-if="!loading && sortedItems.length === 0" description="暂无模板" class="py-8">
        <template #extra>
          <NButton size="small" @click="createNew">新建空白模板</NButton>
        </template>
      </NEmpty>

      <NScrollbar v-else style="max-height: 56vh">
        <div class="flex flex-col gap-2">
          <div
            v-for="rec in sortedItems"
            :key="rec.id"
            class="flex items-center justify-between rounded-lg border border-brand-border px-3 py-2.5 transition-colors hover:border-brand-primary"
          >
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2">
                <span class="truncate text-14px font-medium">{{ rec.name }}</span>
                <NTag v-if="!rec.editable" size="tiny" type="warning" :bordered="false">只读</NTag>
              </div>
              <NText depth="3" class="text-11px">
                {{ rec.id }}
                <span v-if="rec.updatedAt" class="ml-2">更新于 {{ rec.updatedAt }}</span>
              </NText>
            </div>

            <div class="flex items-center gap-1">
              <NButton
                size="small"
                :disabled="busyId !== null"
                @click="openTemplate(rec)"
              >
                <div class="i-carbon-launch mr-1" />
                打开
              </NButton>
              <NButton
                size="small"
                :disabled="busyId !== null || !rec.editable"
                @click="copyTemplate(rec)"
              >
                <div class="i-carbon-copy-file mr-1" />
                复制
              </NButton>
              <NButton
                size="small"
                :disabled="busyId !== null || !rec.editable"
                @click="openRuleDialog(rec)"
              >
                <div class="i-carbon-rule mr-1" />
                规则
              </NButton>
              <NPopconfirm
                :disabled="!rec.deletable"
                @positive-click="deleteTemplate(rec)"
              >
                <template #trigger>
                  <NButton
                    size="small"
                    type="error"
                    ghost
                    :disabled="busyId !== null || !rec.deletable"
                  >
                    <div class="i-carbon-trash-can mr-1" />
                    删除
                  </NButton>
                </template>
                确定删除「{{ rec.name }}」？此操作不可恢复。
              </NPopconfirm>
            </div>
          </div>
        </div>
      </NScrollbar>
    </NSpin>
  </NModal>

  <!-- 匹配规则编辑对话框 -->
  <NModal
    :show="ruleTarget !== null"
    preset="card"
    :title="`匹配规则：${ruleTarget?.name ?? ''}`"
    style="width: 720px; max-width: 92vw"
    :mask-closable="!ruleSaving"
    @update:show="(v: boolean) => !v && closeRuleDialog()"
  >
    <NSpin :show="ruleLoading">
      <NEmpty
        v-if="!ruleLoading && ruleDraft.length === 0"
        description="暂无规则，点击下方添加"
        class="py-6"
      >
        <template #extra>
          <NButton size="small" type="primary" @click="addRule">
            <div class="i-carbon-add mr-1" />添加规则
          </NButton>
        </template>
      </NEmpty>

      <div v-else class="flex flex-col gap-2">
        <div
          v-for="(rule, i) in ruleDraft"
          :key="i"
          class="flex items-center gap-2"
        >
          <NSelect
            v-model:value="rule.field"
            :options="FIELD_OPTIONS"
            placeholder="字段"
            filterable
            tag
            style="width: 200px"
          />
          <NSelect
            v-model:value="rule.operator"
            :options="OPERATORS"
            placeholder="操作符"
            style="width: 130px"
          />
          <NInput
            v-model:value="rule.value"
            placeholder="值（Empty/NotEmpty 时留空）"
            :disabled="rule.operator === 'Empty' || rule.operator === 'NotEmpty'"
            style="width: 220px"
          />
          <NInputNumber
            v-model:value="rule.priority"
            :min="0"
            :max="100"
            placeholder="优先级"
            style="width: 110px"
          />
          <NButton
            size="small"
            type="error"
            ghost
            :disabled="ruleSaving"
            @click="removeRule(i)"
          >
            <div class="i-carbon-trash-can" />
          </NButton>
        </div>
        <div>
          <NButton size="small" :disabled="ruleSaving" @click="addRule">
            <div class="i-carbon-add mr-1" />添加规则
          </NButton>
        </div>
      </div>
    </NSpin>

    <template #footer>
      <div class="flex items-center justify-end gap-2">
        <NButton :disabled="ruleSaving" @click="closeRuleDialog">取消</NButton>
        <NButton
          type="primary"
          :loading="ruleSaving"
          :disabled="ruleLoading"
          @click="saveRules"
        >
          保存
        </NButton>
      </div>
    </template>
  </NModal>
</template>
