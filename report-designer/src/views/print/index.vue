<template>
  <div class="print-page">
    <!-- 全屏 loading -->
    <PrintLoading
      v-if="showLoading"
      :state="state"
      :message="stateMessage"
    />

    <!-- 错误页 -->
    <PrintError
      v-else-if="state === 'error'"
      :error="error!"
      @close="onClose"
      @retry="onRetry"
    />

    <!-- 预览就绪 -->
    <template v-else>
      <!-- 兜底模板提示条 -->
      <PrintFallbackBanner
        v-if="result?.isFallback"
        :templateName="result.templateName"
      />

      <!-- 顶部工具栏 -->
      <div class="print-toolbar">
        <div class="toolbar-left">
          <span class="template-name">{{ result?.templateName }}</span>
          <el-tag size="small" type="info">
            共 {{ result?.pages }} 页
          </el-tag>
          <el-tag
            v-if="result?.warnings?.length"
            size="small"
            type="warning"
            style="margin-left: 8px"
          >
            {{ result.warnings.length }} 个告警
          </el-tag>
        </div>
        <div class="toolbar-right">
          <el-button
            type="primary"
            :loading="printState === 'printing'"
            @click="onPrint"
          >
            <el-icon style="margin-right: 4px"><Printer /></el-icon>
            浏览器打印
          </el-button>
          <el-button @click="onClose">关闭</el-button>
        </div>
      </div>

      <!-- 预览 iframe(srcdoc 隔离渲染产物) -->
      <iframe
        ref="iframeRef"
        :srcdoc="iframeSrcdoc"
        class="print-iframe"
        @load="onIframeLoad"
      />
    </template>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { Printer } from '@element-plus/icons-vue'
import PrintLoading from './components/PrintLoading.vue'
import PrintError from './components/PrintError.vue'
import PrintFallbackBanner from './components/PrintFallbackBanner.vue'
import { usePrintParams } from './composables/usePrintParams'
import { usePrintRender } from './composables/usePrintRender'
import { usePrintController } from './composables/usePrintController'
import type {
  PrintState,
  PrintError as PrintErrorType,
  RenderResult,
} from './types'

/**
 * 库模式 prop:外部传入 URL 或 query string
 *
 * 使用场景:
 *   1. 宿主页面直接 <PrintPreview preview-url="..." /> 嵌入,
 *      而不是新窗口打开 /print?xxx
 *   2. 这时 window.location.search 是宿主页面 URL, 不是打印 URL,
 *      必须通过 prop 把打印参数传进来
 *
 * 不传时: 从 window.location.search 读取(新窗口场景)
 */
const props = defineProps<{
  /** 完整的打印 URL 或 query string,如 '?mode=preview&jobId=xxx&...' */
  previewUrl?: string
}>()

// ─── 状态 ─────────────────────────────────────────
// MES 嵌入场景固定走 HTTP 仓库(usePrintRender 内部自动创建 createHttpRepository({}))
// 不要传 useDesignerStore().repository —— 那默认是 localStorage,找不到后端模板
const { parse } = usePrintParams({ queryString: props.previewUrl })
const { run: doRender } = usePrintRender()

const state = ref<PrintState>('idle')
const stateMessage = ref('正在初始化...')
const result = ref<RenderResult | null>(null)
const error = ref<PrintErrorType | null>(null)
const iframeRef = ref<HTMLIFrameElement | null>(null)
const iframeSrcdoc = ref('')
const iframeReady = ref(false)

const { state: printState, print: doPrint } = usePrintController(iframeRef)

const showLoading = computed(() =>
  state.value !== 'ready'
  && state.value !== 'fallback'
  && state.value !== 'done'
  && state.value !== 'error',
)

// ─── 流程 ─────────────────────────────────────────
onMounted(async () => {
  await runPipeline()
})

async function runPipeline() {
  try {
    // ── 阶段 1: 解析 URL ──
    state.value = 'parsing'
    stateMessage.value = '正在解析参数...'
    const params = parse()

    // ── 阶段 2: 校验 token + 过期 ──
    state.value = 'verifying'
    stateMessage.value = '正在校验访问签名...'

    // ── 阶段 3-4: 解码 + 匹配 + 加载模板 ──
    state.value = params.templateId && params.templateId !== 'auto'
      ? 'loading-template'
      : 'loading-templates'
    stateMessage.value = '正在准备模板...'

    // ── 阶段 5-6: 注入数据 + 渲染 ──
    state.value = 'rendering'
    stateMessage.value = '正在生成预览...'

    const r = await doRender(params)
    result.value = r
    state.value = r.isFallback ? 'fallback' : 'ready'
    stateMessage.value = `已渲染 ${r.pages} 页`

    // ── 注入 iframe srcdoc ──
    iframeSrcdoc.value = wrapHtml(r.html)

    // 等 iframe 加载完
    await waitIframeReady()

    // ── 自动打印 ──
    if (params.autoPrint === 'true') {
      await onPrint()
    }
  } catch (e: any) {
    handleError(e)
  }
}

function handleError(e: any) {
  state.value = 'error'
  const code = e.code || 'RENDER_FAILED'
  error.value = {
    code,
    message: e.message || '未知错误',
    detail: e.stack,
  }
  notifyOpener({
    type: 'ERROR',
    payload: { code, message: error.value.message },
  })
}

// ─── iframe srcdoc 包装 ────────────────────────────
function wrapHtml(html: string): string {
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  :root { --op-scale: 1; }
  html, body {
    margin: 0;
    padding: 0;
    background: #f5f5f5;
  }
  body {
    transform: scale(var(--op-scale));
    transform-origin: top center;
  }
  .op-page {
    background: white;
    margin: 16px auto;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
    /* 让打印时不带阴影 */
    @media print {
      margin: 0;
      box-shadow: none;
    }
  }
</style>
</head>
<body>
${html}
</body>
</html>`
}

function waitIframeReady(): Promise<void> {
  return new Promise((resolve) => {
    const tryResolve = () => {
      if (iframeRef.value?.contentDocument?.readyState === 'complete') {
        iframeReady.value = true
        resolve()
      } else {
        setTimeout(tryResolve, 50)
      }
    }
    tryResolve()
    // 兜底超时
    setTimeout(() => resolve(), 3000)
  })
}

function onIframeLoad() {
  iframeReady.value = true
}

// ─── 用户交互 ─────────────────────────────────────
async function onPrint() {
  try {
    await doPrint()
    state.value = 'done'
    notifyOpener({
      type: 'PRINT_DONE',
      payload: {
        pages: result.value?.pages ?? 0,
        templateId: result.value?.templateId,
        templateName: result.value?.templateName,
      },
    })
  } catch (e: any) {
    handleError({
      code: 'PRINT_FAILED',
      message: e.message,
      stack: e.stack,
    })
  }
}

function onClose() {
  notifyOpener({ type: 'CLOSED', payload: { reason: 'user_close' } })
  // 给 opener 一点时间收消息
  setTimeout(() => window.close(), 100)
}

function onRetry() {
  state.value = 'idle'
  error.value = null
  result.value = null
  iframeSrcdoc.value = ''
  runPipeline()
}

// ─── 与 MES opener 通信 ────────────────────────────
function notifyOpener(msg: { type: string; payload: unknown }) {
  if (!window.opener) return
  try {
    window.opener.postMessage(
      { v: '1.0', ...msg },
      '*', // 生产替换为 MES origin 白名单
    )
  } catch {
    /* opener 可能已关闭 */
  }
}
</script>

<style scoped>
.print-page {
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  background: #f5f5f5;
}

.print-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 16px;
  background: white;
  border-bottom: 1px solid #e4e7ed;
  flex-shrink: 0;
}

.toolbar-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.template-name {
  font-size: 14px;
  font-weight: 500;
  color: #303133;
  margin-right: 4px;
}

.print-iframe {
  flex: 1;
  border: 0;
  background: white;
  width: 100%;
}
</style>
