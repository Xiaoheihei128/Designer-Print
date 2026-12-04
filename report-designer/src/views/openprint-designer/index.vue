<!--
  OpenPrint 设计器壳组件
  将 OpenPrint(src/op) 三栏设计器挂载为独立页面:
  - 复用 OpenPrint 的 TopToolbar / LeftPanel / RightPanel / CanvasStage
  - 仅当配置 VITE_OPENPRINT_API_BASE 时才切云端模板仓库, 否则全本地 localStorage
  - 本组件懒加载(路由 defineAsyncComponent), naive-ui/fabric 等依赖自动进独立 chunk
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import 'virtual:uno.css'
import '@op/assets/main.css'
import '@op/theme/brand.css'
import {
  NConfigProvider,
  NDialogProvider,
  NGlobalStyle,
  NMessageProvider,
  darkTheme,
  zhCN,
  dateZhCN,
} from 'naive-ui'
import TopToolbar from '@op/design/toolbar/TopToolbar.vue'
import LeftPanel from '@op/design/panels/LeftPanel.vue'
import RightPanel from '@op/design/panels/RightPanel.vue'
import CanvasStage from '@op/design/canvas/CanvasStage.vue'
import SignaturePadModal from '@op/design/panels/SignaturePadModal.vue'
import LabelGridQuickPanel from '@op/design/panels/quick/LabelGridQuickPanel.vue'
import { useUiStore } from '@op/design/stores/ui'
import { darkThemeOverrides, lightThemeOverrides, svipThemeOverrides } from '@op/theme/naive-theme'
import { getBackendConfig } from '@op/config/backend'
import { createHttpRepository } from '@op/repository/http-repo'
import { useDesignerStore } from '@op/design/stores/designer'
import { useBusinessDataStore } from '@op/design/stores/businessData'
import { useFieldCatalogStore } from '@op/design/stores/fieldCatalog'

const route = useRoute()
const uiStore = useUiStore()
const designerStore = useDesignerStore()
const businessDataStore = useBusinessDataStore()

/**
 * 嵌入模式（宿主列表页弹窗渲染时传 embedded）：
 *   - templateId 显式传入（空 = 新建空白），不再读路由 ?id；
 *   - 返回键 emit('close') 关闭弹窗，而不是 router.back()；
 *   - 不设置 document.title、不渲染 NGlobalStyle（避免 naive 给宿主 body 留内联样式）。
 * 路由入口不传参，行为与原来完全一致。
 */
const props = withDefaults(
  defineProps<{ templateId?: string | null; embedded?: boolean }>(),
  { templateId: '', embedded: false },
)
const emit = defineEmits<{ (e: 'close'): void }>()

const initialTemplateId = computed(() => {
  if (props.templateId) return String(props.templateId)
  if (props.embedded) return ''
  return route.query.id ? String(route.query.id) : ''
})

// 后端衔接: 仅当配置了 VITE_OPENPRINT_API_BASE 才切云端模板仓库
const backend = getBackendConfig()
if (backend) {
  designerStore.setRepository(createHttpRepository(backend.options), 'cloud')
}

// 等待画布内核就绪(CanvasStage 初始化完成后 designer 非 null)
function waitDesignerReady(timeoutMs = 8000): Promise<void> {
  return new Promise((resolve) => {
    const started = Date.now()
    const tick = () => {
      // setup store 中暴露的 shallowRef 已被解包, designer 为 CanvasDesigner | null
      if ((designerStore as any).designer) resolve()
      else if (Date.now() - started > timeoutMs) resolve()
      else setTimeout(tick, 50)
    }
    tick()
  })
}

// 支持 ?id=xxx(路由入口) 或 templateId prop(弹窗嵌入): 从模板仓库加载指定模板
let disposed = false
onBeforeUnmount(() => {
  disposed = true
})

onMounted(async () => {
  const id = initialTemplateId.value
  // 兜底：matcher 正常流程已用 Pinia 直传（setFromMatcher），这里仅在 Pinia 数据缺失时
  // 从 sessionStorage 恢复（如 SPA 重置、刷新整页）。
  if (!businessDataStore.data) {
    try {
      const raw = sessionStorage.getItem('op:matcher:lastData')
      if (raw) {
        const payload = JSON.parse(raw) as {
          __sourceId?: string
          __sourceName?: string
          data?: Record<string, unknown>
        }
        // 兼容老格式（v1 直接 JSON.stringify(parsed) 没有 __sourceId 包装）
        const data = payload.data ?? (payload as unknown as Record<string, unknown>)
        const sourceId = payload.__sourceId ?? 'matcher:restored'
        const sourceName = payload.__sourceName ?? 'matcher 数据（刷新恢复）'
        if (data && typeof data === 'object') {
          businessDataStore.setFromMatcher(data)
          // ★ 目录-数据一致性：用同一个 sourceId 注入，避免兜底路径覆盖 matcher 已设的 ID。
          //   老格式（无 __sourceId）落到 'matcher:restored'，新格式落到原 category 对应的 ID。
          const fieldCatalog = useFieldCatalogStore()
          fieldCatalog.injectFromJson(data, { sourceId, sourceName })
        }
        sessionStorage.removeItem('op:matcher:lastData')
      }
    } catch (e) {
      console.warn('读取匹配数据失败：', e)
    }
  }
  if (!id) return
  await waitDesignerReady()
  // 快速关-开(弹窗关闭立刻重开)时旧实例的异步加载结果不能落到新实例上
  if (disposed) return
  try {
    const record = await designerStore.repository.get(String(id))
    if (disposed) return
    if (record) {
      // 先重置空白(清 currentTemplateId),避免加载失败时保存误更新上一个模板
      designerStore.newBlankTemplate()
      designerStore.loadTemplate(record)
      if (!props.embedded) document.title = `OpenPrint 设计器 - ${record.name}`
    }
  } catch (e) {
    console.error('加载模板失败:', e)
  }
})

/** SVIP 属深色系: 非 light 一律用 darkTheme 基座 */
const isDark = computed(() => uiStore.effectiveTheme !== 'light')
const naiveTheme = computed(() => (isDark.value ? darkTheme : null))
const themeOverrides = computed(() => {
  switch (uiStore.effectiveTheme) {
    case 'svip':
      return svipThemeOverrides
    case 'dark':
      return darkThemeOverrides
    default:
      return lightThemeOverrides
  }
})
</script>

<template>
  <div class="openprint-shell" :class="{ 'is-embedded': embedded }">
    <!-- class="h-full": NConfigProvider 渲染的中间层 div 需要高度约束, 否则 100% 高度链断裂 -->
    <NConfigProvider class="h-full" :theme="naiveTheme" :theme-overrides="themeOverrides" :locale="zhCN" :date-locale="dateZhCN">
      <!-- 嵌入宿主弹窗时不接管宿主 body 样式；路由全页模式保持原行为 -->
      <NGlobalStyle v-if="!embedded" />
      <NMessageProvider>
        <NDialogProvider>
          <div class="flex h-full min-h-0 flex-col">
            <TopToolbar :embedded="embedded" @close="emit('close')" />

            <div class="flex min-h-0 flex-1">
              <!-- 左侧组件库面板(组件/数据源/图层 三 tab) -->
              <aside class="w-250px flex-shrink-0 min-h-0 overflow-y-auto border-r border-brand-border bg-brand-surface">
                <LeftPanel />
              </aside>

              <!-- 中央画布（relative 容器：标签网格快速面板作为底部居中浮窗
                   锚定在 main 区域内，固定宽度不横跨左右栏） -->
              <main class="relative min-w-0 flex-1 bg-brand-bg">
                <CanvasStage :skip-blank-init="!!initialTemplateId" />
                <LabelGridQuickPanel v-if="uiStore.labelGridQuickPanelOpen" />
              </main>

              <!-- 右侧属性面板 -->
              <aside
                v-if="uiStore.rightPanelVisible"
                class="w-300px flex-shrink-0 min-h-0 overflow-y-auto border-l border-brand-border bg-brand-surface"
              >
                <RightPanel />
              </aside>
            </div>

            <!-- 弹出式手写签名画板 -->
            <SignaturePadModal />
          </div>
        </NDialogProvider>
      </NMessageProvider>
    </NConfigProvider>
  </div>
</template>

<style scoped>
.openprint-shell {
  /*
   * 2026-11-17: 100vh → 100%，让设计器填满「宿主给的容器」而不是浏览器视口。
   *   嵌入 front-main 时容器上方还有 header(54px) + 页签(51px)，100vh 会向下
   *   溢出 105px；#app 是 overflow:hidden，被裁掉的那一段永远滚不到 ——
   *   左栏字段树最后几条字段就是这么"藏"起来的（缩浏览器缩放能看见一部分，
   *   但滚动条底部本身在视口外，100% 才是正解）。
   *   独立运行时高度链完整：main.css 的 html/body/#app = 100%，
   *   所以 height:100% 与原来的 100vh 等价。
   */
  height: 100%;
  overflow: hidden;
}
</style>

<!-- 覆盖全局 style.css 对 #app 的 1126px 居中约束, 使设计器占满全屏;
     弹窗嵌入模式(.is-embedded)不改宿主 #app, 只占满弹窗容器 -->
<style>
body:has(.openprint-shell:not(.is-embedded)) #app,
body:has(.openprint-shell:not(.is-embedded)) #app > div {
  width: 100% !important;
  max-width: none !important;
  min-height: 0 !important;
  height: 100%;
  margin: 0 !important;
  border-inline: none;
}
</style>
