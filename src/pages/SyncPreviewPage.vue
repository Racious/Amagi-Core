<template>
  <div>
    <div class="mb-6">
      <h1 class="page-title mb-1">同步預覽</h1>
      <p class="page-sub">預覽即將同步到 Agent 檔案的內容差異，確認後再執行</p>
    </div>

    <div class="card p-4 mb-4">
      <label class="text-sm font-medium mb-2 block text-fg">選擇專案</label>
      <div class="flex gap-3">
        <select v-model="selectedId" :disabled="loading" class="select flex-1">
          <option value="">— 請選擇 —</option>
          <option v-for="p in projectStore.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <button @click="loadPreview" :disabled="!selectedId || loading" class="btn btn-ghost">預覽差異</button>
        <button @click="doSync()" :disabled="!canSync" class="btn btn-primary">執行同步</button>
      </div>
    </div>

    <div v-if="error" class="alert tone-danger mb-4">
      <span class="text-sm" style="color: var(--c-danger);">{{ error }}</span>
    </div>

    <div v-if="notice" class="alert tone-warning mb-4">
      <span class="text-sm">{{ notice }}</span>
    </div>

    <!-- 衝突擋下 -->
    <div v-if="preview?.conflicts.length" class="alert tone-warning mb-4">
      <div class="font-semibold text-sm mb-2">⛔ 偵測到衝突，同步已擋下（尚未寫入任何檔案）</div>
      <div v-for="c in preview.conflicts" :key="c.itemId" class="card p-2.5 mb-2">
        <div class="text-sm font-medium text-fg">{{ c.itemTitle }}</div>
        <div v-for="(r, i) in c.reasons" :key="i" class="text-xs mt-0.5" style="color: var(--c-warning);">⚠️ {{ r }}</div>
      </div>
      <div class="flex gap-2 mt-2">
        <RouterLink to="/review" class="btn btn-primary btn-sm">前往審核去修</RouterLink>
        <button @click="doSync(true)" :disabled="!canForce" class="btn btn-danger btn-sm">我知道，仍要同步</button>
      </div>
    </div>

    <!-- 同步完成 -->
    <div v-if="writtenFiles.length" class="alert tone-success mb-4">
      <div class="font-semibold text-sm mb-1">✅ 同步完成</div>
      <div v-for="f in writtenFiles" :key="f" class="text-xs mt-0.5 text-muted">{{ f }}</div>
    </div>

    <div v-if="!preview?.files.length && !loading" class="card card-dashed p-8 text-center">
      <div class="text-3xl mb-2 opacity-70">📄</div>
      <div class="text-sm text-fg">選擇專案並點擊「預覽差異」以查看將寫入的檔案內容。</div>
      <div class="text-xs mt-1 text-muted">需先在「審核佇列」接受候選項。</div>
    </div>

    <DiffPreview v-for="file in preview?.files" :key="file.filePath" :preview="file" class="mb-4" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { useProjectStore } from '../stores/projectStore'
import { api, type ItemConflict, type SyncDiffPreview } from '../api/tauriCommands'
import DiffPreview from '../components/DiffPreview.vue'

// 註：同步「Amagi-Core 自身」時，寫入其根 AGENTS.md/CLAUDE.md 會被 dev server（vite）監看到而
// 觸發整頁重載，導致成功訊息瞬間消失——此為 dogfood dev 專屬假象，正式版/同步他專案不會發生。
const projectStore = useProjectStore()
const selectedId = ref('')
const previewing = ref(false)
const syncing = ref(false)
const loading = computed(() => previewing.value || syncing.value)
const error = ref<string | null>(null)
/** 改選專案後才回來的同步結果 */
const notice = ref<string | null>(null)
const writtenFiles = ref<string[]>([])

/** 一次成功的預覽，以及依它同步時被擋下的衝突。同步的目標與強制同步的資格都只看這裡 */
const preview = ref<{ projectId: string; files: SyncDiffPreview[]; conflicts: ItemConflict[] } | null>(null)
const canSync = computed(() =>
  !loading.value && !!preview.value?.files.length && preview.value.projectId === selectedId.value)
const canForce = computed(() => canSync.value && !!preview.value?.conflicts.length)

/** 畫面內容的世代；清空後遞增，較早送出的請求回來時不得再更新畫面 */
let generation = 0

function clear() {
  generation++
  previewing.value = false
  preview.value = null
  writtenFiles.value = []
  error.value = null
  notice.value = null
}
watch(selectedId, clear, { flush: 'sync' })

async function loadPreview() {
  const projectId = selectedId.value
  if (!projectId || loading.value) return
  clear()
  const current = generation
  previewing.value = true
  try {
    // 後端只回傳真的會變的檔案，故清單為空即代表無可同步項，「執行同步」隨之停用
    const files = await api.previewSyncDiff(projectId)
    if (current === generation) preview.value = { projectId, files, conflicts: [] }
  } catch (e: any) {
    if (current === generation) error.value = e?.message ?? String(e)
  } finally {
    if (current === generation) previewing.value = false
  }
}

async function doSync(force = false) {
  const target = preview.value
  if (!target || !(force ? canForce.value : canSync.value)) return
  const { projectId } = target
  const current = generation
  /** 已送出的同步無法收回：改選專案後仍告知結果，但不動新專案的畫面 */
  const late = (outcome: string) => {
    const name = projectStore.projects.find((p) => p.id === projectId)?.name ?? projectId
    notice.value = `切換前送出：「${name}」的同步${outcome}`
  }
  syncing.value = true
  error.value = null
  target.conflicts = []
  try {
    const { blockedConflicts, writtenFiles: written } = await api.syncAgentFiles(projectId, force)
    if (current !== generation) {
      late(blockedConflicts.length ? '因衝突擋下，未寫入任何檔案' : '已完成')
    } else if (blockedConflicts.length) {
      target.conflicts = blockedConflicts
    } else {
      clear()
      writtenFiles.value = written
    }
  } catch (e: any) {
    const message = e?.message ?? String(e)
    if (current !== generation) {
      late(`失敗：${message}`)
    } else {
      // 可能已寫入一部分，預覽不再可信，須重新預覽才能再送
      clear()
      error.value = message
    }
  } finally {
    syncing.value = false
  }
}
</script>
