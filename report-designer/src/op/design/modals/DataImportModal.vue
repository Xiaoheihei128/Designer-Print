<script setup lang="ts">
/**
 * DataImportModal —— 顶部「导入数据」入口弹窗
 *
 * 流程：选文件（CSV / JSON / Excel）→ 解析 → 预览（首行为标题、表头悬浮 × 直接删列、行可删）
 * → 确认后由 designer.importAsFieldSource 把 records 注册为 clientDb 风格的数据源
 *   并注入到字段目录（activeSourceId 切到本次导入），用户从字段树拖字段到模板/表格。
 *
 * 数据/模板彻底解耦（2026-10-08 用户反馈：旧 importTable 自动建表格+自动绑列违背心智）：
 * 旧版会在画布上自动生成 TableControl 并把每列 field 预绑到 ReportItems[].key，
 * 用户再想换模板/换数据就得多步撤销。clientDb 模式下导入只动字段树，画布不受影响，
 * 同一份数据可以搭配不同模板反复使用。
 */
import { computed, ref } from 'vue'
import { NButton, NCheckbox, NModal, NSpin, NText, useMessage } from 'naive-ui'
import { useDesignerStore } from '@op/design/stores/designer'
import { parseDataFile, type ImportColumn, type ParsedData } from '@op/design/utils/data-import'

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{ (e: 'update:show', value: boolean): void }>()

const store = useDesignerStore()
const message = useMessage()

const fileInput = ref<HTMLInputElement | null>(null)
const parsed = ref<ParsedData | null>(null)
const sourceName = ref('')
/** 当前保留的列（删列即从此数组 splice，不可恢复，需重新选文件才能找回） */
const columns = ref<ImportColumn[]>([])
const deletedRows = ref<Set<number>>(new Set())
const loading = ref(false)
const error = ref('')

/** 预览最多渲染的行数（其余行仍会完整导入，只是不全部渲染到 DOM） */
const PREVIEW_ROWS = 200

/** 预览里展示的行：剔除已删行，最多 PREVIEW_ROWS 条（保留原始下标用于删行映射） */
const previewRows = computed<Array<{ index: number; cells: string[] }>>(() => {
  if (!parsed.value) return []
  const cols = columns.value
  const out: Array<{ index: number; cells: string[] }> = []
  parsed.value.rows.forEach((row, i) => {
    if (deletedRows.value.has(i)) return
    if (out.length >= PREVIEW_ROWS) return
    out.push({ index: i, cells: cols.map((c) => String(row[c.key] ?? '')) })
  })
  return out
})

/** 本文件是否「只有表头字段、没有明细行」（单实体单据，如秤具标识卡） */
const headerOnly = computed(() => parsed.value?.detailKey === null)

/** 无明细行且字段挂在根记录上（columnBinding 前缀为空）—— 纯标量根对象 */
const rootMode = computed(
  () => parsed.value?.detailKey === null && parsed.value?.columnBinding.pathPrefix === '',
)

const stats = computed(() => {
  if (!parsed.value) return ''
  if (headerOnly.value) {
    // 别报「0 行」—— 那会让用户以为文件是空的。直说没有明细行、字段挂在哪个命名空间下。
    if (rootMode.value) {
      return `无明细行 · ${columns.value.length} 个字段（挂在根对象上，直接用字段名绑定）`
    }
    const prefix = parsed.value.columnBinding.pathPrefix
    return `无明细行 · ${columns.value.length} 个表头字段（字段路径前缀 ${prefix}）`
  }
  const totalRows = parsed.value.rows.length - deletedRows.value.size
  return `${columns.value.length} 列 · ${totalRows} 行${
    deletedRows.value.size ? `（已删 ${deletedRows.value.size} 行）` : ''
  }`
})

const modalTitle = computed(() =>
  parsed.value ? `导入数据 · ${sourceName.value}` : '导入数据',
)

function triggerFile(): void {
  fileInput.value?.click()
}

async function onFileChange(e: Event): Promise<void> {
  const target = e.target as HTMLInputElement
  const file = target.files?.[0]
  target.value = '' // 允许重复选同一文件
  if (!file) return
  loading.value = true
  error.value = ''
  try {
    const data = await parseDataFile(file)
    parsed.value = data
    sourceName.value = data.sourceName
    columns.value = data.columns.map((c) => ({ ...c }))
    deletedRows.value = new Set()
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
    parsed.value = null
  } finally {
    loading.value = false
  }
}

/** 表头 × ：直接删除该列（splice，不可恢复；要找回需重新选文件） */
function removeColumn(key: string): void {
  columns.value = columns.value.filter((c) => c.key !== key)
}

function toggleRow(index: number, keep: boolean): void {
  const next = new Set(deletedRows.value)
  if (keep) next.delete(index)
  else next.add(index)
  deletedRows.value = next
}

function setAllRows(keep: boolean): void {
  deletedRows.value = keep
    ? new Set()
    : new Set(parsed.value ? parsed.value.rows.map((_, i) => i) : [])
}

function confirmImport(): void {
  if (!parsed.value) return
  const cols = columns.value
  error.value = ''
  if (cols.length === 0) {
    message.error(rootMode.value ? '至少保留一个字段' : headerOnly.value ? '至少保留一个表头字段' : '至少保留一列')
    return
  }
  const records = parsed.value.rows
    .map((row, i) => ({ row, i }))
    .filter(({ i }) => !deletedRows.value.has(i))
    .map(({ row }) => {
      const o: Record<string, unknown> = {}
      for (const c of cols) o[c.key] = row[c.key] ?? ''
      return o
    })
  // 无明细行是合法形态（单实体单据），不能拿 rows.length 去卡。
  // 只有「本来有明细、却被用户删光了」才算错误。
  if (records.length === 0 && !headerOnly.value) {
    message.error('保留 0 行,无法导入')
    return
  }
  try {
    const { fieldCount } = store.importAsFieldSource({
      columns: cols.map((c) => ({ key: c.key, title: c.title })),
      records,
      envelope: parsed.value.envelope,
      sourceName: sourceName.value,
      // ★ 2026-10-21:必须透传,否则 store 里拿不到真实前缀,列改名会静默失效
      columnBinding: parsed.value.columnBinding,
    })
    // ★ 先拼好文案再 close() —— close 会清空 parsed/sourceName,之后再读就是 undefined
    const okText = headerOnly.value
      ? rootMode.value
        ? `已导入 ${fieldCount} 个字段到字段树(无明细行),直接用字段名绑定即可`
        : `已导入 ${fieldCount} 个表头字段到字段树(无明细行),字段路径形如 ${parsed.value.columnBinding.pathPrefix}xxx`
      : `已导入 ${records.length} 行到字段树(${fieldCount} 个字段),请从左侧数据源树拖字段到模板`
    close()
    message.success(okText)
  } catch (err) {
    // 以前这里没有 try/catch:store 抛错时弹窗既不关也不提示,用户只看到「点了没反应」。
    // 现在错误既进 toast 也留在弹窗内(预览区顶部红字),任何环境都能看到。
    const text = err instanceof Error ? err.message : String(err)
    error.value = `导入失败:${text}`
    message.error(error.value)
  }
}

function close(): void {
  emit('update:show', false)
  parsed.value = null
  sourceName.value = ''
  columns.value = []
  deletedRows.value = new Set()
  error.value = ''
}
</script>

<template>
  <NModal
    :show="props.show"
    preset="card"
    display-directive="if"
    :title="modalTitle"
    :mask-closable="false"
    style="width: 880px; max-width: 94vw"
    @update:show="emit('update:show', $event)"
  >
    <div class="flex flex-col gap-4">
      <!-- 文件选择 -->
      <div v-if="!parsed" class="flex flex-col items-center gap-3 py-8">
        <NButton type="primary" size="large" @click="triggerFile">
          <div class="i-carbon-document-import mr-1 text-16px" />
          选择文件（CSV / JSON / Excel）
        </NButton>
        <NText depth="3" class="text-12px">
          支持 .csv / .json / .xlsx / .xls；CSV/Excel 第一行作为列标题；JSON 支持顶层数组、
          {Header,ReportItems,Footer} 信封与纯字段根对象
        </NText>
        <NSpin v-if="loading" />
        <NText v-if="error" type="error" class="text-12px">{{ error }}</NText>
        <input
          ref="fileInput"
          type="file"
          accept=".csv,.json,.xlsx,.xls"
          style="display: none"
          @change="onFileChange"
        />
      </div>

      <!-- 预览与编辑 -->
      <template v-else>
        <!-- 顶部信息条 -->
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2">
            <div class="i-carbon-document text-16px" />
            <NText class="text-13px font-medium">{{ sourceName }}</NText>
            <NText depth="3" class="text-12px">{{ stats }}</NText>
          </div>
          <NButton size="small" tertiary @click="triggerFile">重新选择</NButton>
        </div>

        <!-- 确认导入失败时留在这里(不只靠 3 秒 toast) -->
        <NText v-if="error" type="error" class="text-12px">{{ error }}</NText>

        <!-- 数据预览：固定显示区，上下左右滚动；表头悬浮 × 直接删列 -->
        <div class="flex flex-col gap-2">
          <div class="flex items-center justify-between">
            <NText depth="2" class="text-12px">
              {{
                headerOnly
                  ? `${rootMode ? '根对象字段' : '表头字段'}（悬浮 × 可删除该字段；标题可改名，改名会作为字段树里的显示名）`
                  : `数据预览（表头悬浮显示 × 可删除该列；勾选行可删除；仅渲染前 ${PREVIEW_ROWS} 行，其余行仍会完整导入）`
              }}
            </NText>
            <div v-if="!headerOnly" class="flex gap-2">
              <NButton size="tiny" tertiary @click="setAllRows(true)">保留全部行</NButton>
              <NButton size="tiny" tertiary @click="setAllRows(false)">删除全部行</NButton>
            </div>
          </div>
          <div class="preview-scroll">
            <table class="import-preview-table">
              <thead>
                <tr>
                  <th v-if="!headerOnly" class="row-check-col"></th>
                  <th v-for="c in columns" :key="c.key" class="col-th">
                    <input
                      class="th-title-input"
                      :value="c.title"
                      :title="c.title"
                      @input="(e: Event) => (c.title = (e.target as HTMLInputElement).value)"
                    />
                    <button
                      type="button"
                      class="th-del"
                      title="删除该列"
                      @click="removeColumn(c.key)"
                    >
                      <div class="i-carbon-close" />
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in previewRows" :key="row.index">
                  <td v-if="!headerOnly" class="row-check-col">
                    <NCheckbox
                      :checked="!deletedRows.has(row.index)"
                      @update:checked="(v: boolean) => toggleRow(row.index, v)"
                    />
                  </td>
                  <td v-for="(cell, ci) in row.cells" :key="ci" :title="cell">{{ cell }}</td>
                </tr>
                <tr v-if="previewRows.length === 0">
                  <td
                    :colspan="columns.length + (headerOnly ? 0 : 1)"
                    class="text-center op-60 text-12px py-3"
                  >
                    {{
                      headerOnly
                        ? `本文件无明细行，以上 ${columns.length} 个字段${
                            rootMode ? '挂在根对象上，' : '全部来自表头，'
                          }可直接拖到文本/图片/条码控件上`
                        : '没有可显示的行（可能已全部删除）'
                    }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </template>
    </div>

    <template #footer>
      <div class="flex justify-end gap-2">
        <NButton size="small" @click="close">取消</NButton>
        <NButton v-if="parsed" size="small" type="primary" @click="confirmImport">确认导入</NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
/* 数据预览：固定合适显示区域，原生双向滚动（表头吸顶） */
.preview-scroll {
  height: 340px;
  overflow: auto;
  border: 1px solid var(--brand-border, #e5e7eb);
  border-radius: 6px;
  scrollbar-width: thin;
}
.preview-scroll::-webkit-scrollbar {
  width: 10px;
  height: 10px;
}
.preview-scroll::-webkit-scrollbar-thumb {
  background: var(--brand-border, #d4d6d9);
  border-radius: 6px;
}
.preview-scroll::-webkit-scrollbar-thumb:hover {
  background: var(--brand-text-3, #b0b3b8);
}

.import-preview-table {
  border-collapse: collapse;
  font-size: 12px;
  min-width: 100%;
}
.import-preview-table th,
.import-preview-table td {
  border: 1px solid var(--brand-border, #eceef1);
  padding: 4px 10px;
  text-align: left;
  white-space: nowrap;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.import-preview-table thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--brand-bg-hover, #f5f6f7);
  font-weight: 600;
  white-space: nowrap;
}
.import-preview-table .row-check-col {
  width: 44px;
  min-width: 44px;
  text-align: center;
}
.import-preview-table tbody tr:hover {
  background: var(--brand-bg-hover, rgba(128, 128, 128, 0.08));
}

/* 表头列：标题可编辑 + 悬浮显示删除按钮 */
.col-th {
  position: relative;
  padding-right: 22px !important;
}
.th-title-input {
  width: 100%;
  min-width: 48px;
  border: none;
  outline: none;
  background: transparent;
  font: inherit;
  font-weight: 600;
  color: var(--brand-text-1, #111827);
  padding: 0;
  cursor: text;
}
.th-title-input:focus {
  outline: 1px solid var(--brand, #2563eb);
  border-radius: 2px;
}
.th-del {
  position: absolute;
  top: 50%;
  right: 4px;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--brand-text-3, #6b7280);
  cursor: pointer;
  font-size: 13px;
  line-height: 1;
  opacity: 0;
  transition: opacity 0.12s, background 0.12s, color 0.12s;
}
.col-th:hover .th-del,
.th-del:focus-visible {
  opacity: 1;
}
.th-del:hover {
  background: var(--brand-danger, #ef4444);
  color: #fff;
}
</style>
