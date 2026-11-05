<template>
  <div class="print-loading">
    <div class="loading-content">
      <el-icon class="loading-icon" :size="48"><Loading /></el-icon>
      <p class="loading-message">{{ message }}</p>
      <p class="loading-hint">{{ hint }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Loading } from '@element-plus/icons-vue'
import type { PrintState } from '../types'

const props = withDefaults(defineProps<{
  state: PrintState
  message?: string
}>(), {
  message: '正在加载...',
})

const hint = computed(() => {
  switch (props.state) {
    case 'parsing':
      return '解析 URL 参数中'
    case 'verifying':
      return '校验访问签名'
    case 'loading-templates':
      return '正在获取可用模板'
    case 'matching':
      return '正在匹配最佳模板'
    case 'loading-template':
      return '正在加载模板详情'
    case 'rendering':
      return '正在生成预览'
    default:
      return ''
  }
})
</script>

<style scoped>
.print-loading {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #f5f7fa;
}

.loading-content {
  text-align: center;
}

.loading-icon {
  color: #409eff;
  animation: rotating 2s linear infinite;
}

.loading-message {
  margin: 16px 0 4px;
  font-size: 16px;
  color: #303133;
  font-weight: 500;
}

.loading-hint {
  margin: 0;
  font-size: 13px;
  color: #909399;
}

@keyframes rotating {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
</style>
