<template>
  <div class="card overflow-hidden">
    <div class="px-4 py-3 border-b border-border bg-surface-2 flex items-center justify-between">
      <div class="text-xs font-bold font-mono truncate text-fg">{{ preview.filePath }}</div>
      <span v-if="preview.isNewFile" class="pill tone-success ml-2 flex-shrink-0">新檔案</span>
      <span v-else class="pill tone-warning ml-2 flex-shrink-0">更新</span>
    </div>
    <div class="overflow-x-auto bg-surface-2 text-fg">
      <pre class="text-xs p-4 leading-5 font-mono" style="white-space: pre; min-height: 60px;"><span
        v-for="(line, idx) in preview.lines"
        :key="idx"
        :style="lineStyle(line)"
        class="block"
      >{{ line }}</span></pre>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { SyncDiffPreview } from '../api/tauriCommands'

// 差異由後端算好（換行差異已排除），此處只負責上色
defineProps<{ preview: SyncDiffPreview }>()

function lineStyle(line: string) {
  if (line[0] === '+') return 'color: var(--c-success); background: var(--c-success-soft);'
  if (line[0] === '-') return 'color: var(--c-danger); background: var(--c-danger-soft);'
  return 'color: var(--c-muted);'
}
</script>
