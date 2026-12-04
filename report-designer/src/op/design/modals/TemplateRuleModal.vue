<script setup lang="ts">
/**
 * TemplateRuleModal —— 当前画布模板的匹配规则编辑器（顶栏「规则」入口）
 *
 * 与 TemplateModal 里按行编辑的规则对话框互补：
 * - 字段选项来自当前画布 buildTemplate()，刚绑定、还没保存的字段也能选到；
 * - 保存只写 store（setMatchRules → dirty），点顶栏「保存」才持久化
 *   （与控件编辑同一套「手动保存」语义）。
 */
import { ref, watch } from 'vue'
import {
  NButton,
  NEmpty,
  NInput,
  NInputNumber,
  NModal,
  NSelect,
  NText,
  useMessage,
} from 'naive-ui'
import { useDesignerStore } from '@op/design/stores/designer'
import type { MatchRule } from '@op/types/template'
import { collectRuleFields, type RuleFieldOption } from '@op/design/utils/collect-rule-fields'

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{ 'update:show': [value: boolean] }>()

/** 与 TemplateModal 规则编辑器保持一致（2026-11-17 只保留 4 个操作符） */
const OPERATORS = [
  { label: '等于', value: 'Equals' },
  { label: '不等于', value: 'NotEquals' },
  { label: '包含', value: 'Contains' },
  { label: '开头是', value: 'StartsWith' },
]

const store = useDesignerStore()
const message = useMessage()

const draft = ref<MatchRule[]>([])
const fieldOptions = ref<RuleFieldOption[]>([])

watch(
  () => props.show,
  (v) => {
    if (!v) return
    draft.value = store.matchRules.map((r) => ({ ...r }))
    try {
      fieldOptions.value = collectRuleFields(store.buildTemplate())
    } catch {
      // 画布序列化失败时退化为「无候选字段」，仍可手动输入字段名
      fieldOptions.value = []
    }
  },
)

function defaultRule(): MatchRule {
  return {
    field: fieldOptions.value[0]?.value ?? '',
    operator: 'Equals',
    value: '',
    priority: 0,
  }
}

function addRule(): void {
  draft.value.push(defaultRule())
}

function removeRule(i: number): void {
  draft.value.splice(i, 1)
}

function close(): void {
  emit('update:show', false)
}

function save(): void {
  store.setMatchRules(draft.value.map((r) => ({ ...r })))
  message.success('规则已更新，保存模板后生效')
  close()
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="`匹配规则：${store.templateName}`"
    style="width: 720px; max-width: 92vw"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <NEmpty
      v-if="draft.length === 0"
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
      <div v-for="(rule, i) in draft" :key="i" class="flex items-center gap-2">
        <NSelect
          v-model:value="rule.field"
          :options="fieldOptions"
          placeholder="字段（可输入）"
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
        <NInput v-model:value="rule.value" placeholder="匹配值" style="width: 220px" />
        <NInputNumber
          v-model:value="rule.priority"
          :min="0"
          :max="100"
          placeholder="优先级"
          style="width: 110px"
        />
        <NButton size="small" type="error" ghost @click="removeRule(i)">
          <div class="i-carbon-trash-can" />
        </NButton>
      </div>
      <div>
        <NButton size="small" @click="addRule">
          <div class="i-carbon-add mr-1" />添加规则
        </NButton>
      </div>
      <NText v-if="fieldOptions.length" depth="3" class="text-xs leading-5">
        字段取自当前模板已绑定的字段；明细字段按裸字段名匹配，任一行命中即算。
        没有想要的字段可直接输入。
      </NText>
      <NText v-else depth="3" class="text-xs leading-5">
        当前模板没有可识别的字段绑定，请直接输入字段名（如 Header.Code）。
      </NText>
    </div>

    <template #footer>
      <div class="flex items-center justify-end gap-2">
        <NButton @click="close">取消</NButton>
        <NButton type="primary" @click="save">保存</NButton>
      </div>
    </template>
  </NModal>
</template>
