<template>
  <div class="print-fallback-banner">
    <el-icon class="banner-icon" :size="16"><Warning /></el-icon>
    <span class="banner-text">
      未找到完全匹配的模板,使用默认模板「{{ templateName }}」。如需精准匹配,请联系设计器管理员配置规则。
    </span>
  </div>
</template>

<script setup lang="ts">
import { Warning } from '@element-plus/icons-vue'

defineProps<{
  templateName: string
}>()
</script>

<style scoped>
.print-fallback-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
  background: #fdf6ec;
  border-bottom: 1px solid #faecd8;
  color: #b88230;
  font-size: 13px;
  line-height: 1.5;
}

.banner-icon {
  flex-shrink: 0;
}

.banner-text {
  flex: 1;
}
</style>
