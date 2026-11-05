<template>
  <div class="print-error">
    <div class="error-content">
      <el-icon class="error-icon" :size="64" color="#f56c6c">
        <CircleClose />
      </el-icon>

      <h2 class="error-title">{{ title }}</h2>
      <p class="error-message">{{ error.message }}</p>

      <el-alert
        v-if="error.detail"
        type="warning"
        :closable="false"
        class="error-detail"
      >
        <pre>{{ error.detail }}</pre>
      </el-alert>

      <div class="error-actions">
        <el-button @click="onClose">关闭窗口</el-button>
        <el-button type="primary" @click="onRetry" v-if="canRetry">重试</el-button>
      </div>

      <p class="error-tip">如问题持续,请联系系统管理员(错误码:{{ error.code }})</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { CircleClose } from '@element-plus/icons-vue'
import type { PrintError as PrintErrorType } from '../types'

const props = defineProps<{
  error: PrintErrorType
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'retry'): void
}>()

const title = computed(() => {
  switch (props.error.code) {
    case 'MISSING_PARAMS':
      return '参数不完整'
    case 'INVALID_TOKEN':
      return '签名校验失败'
    case 'TOKEN_EXPIRED':
      return '链接已过期'
    case 'INVALID_JSON':
      return '数据格式错误'
    case 'TEMPLATE_NOT_FOUND':
      return '模板不存在'
    case 'NO_MATCH':
      return '未找到匹配模板'
    case 'RENDER_FAILED':
      return '渲染失败'
    case 'PRINT_FAILED':
      return '打印失败'
    default:
      return '出错了'
  }
})

const canRetry = computed(() => {
  // 这些错误重试无意义,其他可重试
  return !['MISSING_PARAMS', 'INVALID_TOKEN', 'TOKEN_EXPIRED'].includes(props.error.code)
})

function onClose() {
  emit('close')
}

function onRetry() {
  emit('retry')
}
</script>

<style scoped>
.print-error {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #f5f7fa;
  padding: 20px;
}

.error-content {
  max-width: 560px;
  width: 100%;
  background: white;
  border-radius: 8px;
  padding: 40px;
  text-align: center;
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.08);
}

.error-icon {
  margin-bottom: 16px;
}

.error-title {
  margin: 0 0 12px;
  font-size: 22px;
  color: #303133;
  font-weight: 600;
}

.error-message {
  margin: 0 0 20px;
  font-size: 14px;
  color: #606266;
  line-height: 1.6;
}

.error-detail {
  margin-bottom: 24px;
  text-align: left;
}

.error-detail pre {
  margin: 0;
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-all;
}

.error-actions {
  display: flex;
  gap: 12px;
  justify-content: center;
  margin-bottom: 20px;
}

.error-tip {
  margin: 0;
  font-size: 12px;
  color: #909399;
}
</style>
