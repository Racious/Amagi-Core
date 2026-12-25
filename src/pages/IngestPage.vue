<template>
  <div>
    <div class="mb-6">
      <h1 class="page-title mb-1">知識匯入</h1>
      <p class="page-sub">把討論結論、文件或筆記匯入 vault 知識庫（經審核後寫入）</p>
    </div>

    <div v-if="error" class="alert tone-danger mb-4"><span class="text-sm">{{ error }}</span></div>
    <div v-if="successMsg" class="alert tone-success mb-4"><span class="text-sm">{{ successMsg }}</span></div>

    <!-- 匯入表單 -->
    <div class="card p-5 mb-6">
      <div class="grid grid-cols-2 gap-3 mb-3">
        <label class="block">
          <span class="text-xs text-muted">專案</span>
          <select v-model="form.projectId" :disabled="importing" :class="inputClass" :style="inputStyle" @change="onProjectChange">
            <option value="">（不指定 / general·shared）</option>
            <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
        </label>
        <label class="block">
          <span class="text-xs text-muted">歸層</span>
          <select v-model="form.layer" :disabled="importing" :class="inputClass" :style="inputStyle">
            <option v-for="l in layerOptions" :key="l.value" :value="l.value">{{ l.label }}</option>
          </select>
        </label>
        <label class="block">
          <span class="text-xs text-muted">型別</span>
          <select v-model="form.pageType" :disabled="importing" :class="inputClass" :style="inputStyle">
            <option v-for="t in pageTypes" :key="t" :value="t">{{ t }}</option>
          </select>
        </label>
        <label class="block">
          <span class="text-xs text-muted">標題</span>
          <input v-model="form.title" :class="inputClass" :style="inputStyle" placeholder="頁面標題" />
        </label>
      </div>
      <label class="block mb-3">
        <span class="text-xs text-muted">內容（Markdown）</span>
        <textarea v-model="form.content" rows="8" :class="inputClass + ' font-mono'" :style="inputStyle"
                  placeholder="貼上內容…"></textarea>
      </label>
      <div class="flex gap-2">
        <button class="btn btn-primary btn-sm" :disabled="busy || !form.title.trim()" @click="createDraft">
          {{ busy && !importing ? '建立中…' : '建立草稿' }}
        </button>
        <button class="btn btn-ghost btn-sm" :disabled="busy" @click="importFromFile">
          從檔案匯入…
        </button>
      </div>
    </div>

    <!-- 待審核 wiki 草稿 -->
    <div class="flex items-center justify-between mb-3">
      <div class="text-xs font-bold uppercase tracking-wider text-muted">
        待審核知識草稿（{{ pendingWiki.length }}）
      </div>
      <button class="btn btn-ghost btn-sm" :disabled="busy" @click="scanClips">
        掃描 sources/clips
      </button>
    </div>
    <div v-if="pendingWiki.length === 0" class="card card-dashed p-6 text-center text-sm text-muted mb-6">
      尚無待審核的知識草稿。
    </div>
    <div v-else class="space-y-3 mb-6">
      <div v-for="item in pendingWiki" :key="item.id" class="card p-4">
        <div class="flex items-center gap-2 mb-2">
          <span class="pill tone-accent">{{ item.category }}</span>
          <span class="text-xs text-muted">{{ item.syncTargets[0] }}</span>
          <span class="font-bold text-fg flex-1 truncate">{{ item.title }}</span>
        </div>
        <pre class="text-xs text-muted whitespace-pre-wrap mb-3 max-h-32 overflow-auto">{{ item.content }}</pre>
        <div class="flex gap-2">
          <button class="btn btn-primary btn-sm" :disabled="busy" @click="acceptWrite(item.id)">
            接受並寫入 vault
          </button>
          <button class="btn btn-danger btn-sm" :disabled="busy" @click="ignoreItem(item.id)">忽略</button>
        </div>
      </div>
    </div>

    <!-- 已寫入歷史不再由佇列呈現（Phase 3 vault-first：寫入成功即出列，頁面在 vault 即真相；
         寫入當下的成功訊息已列出實際路徑，需追溯請看 vault）。 -->
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { open } from '@tauri-apps/plugin-dialog'
import { api, type ProjectInfo, type ReviewItem } from '../api/tauriCommands'

const inputClass = 'w-full mt-1 px-2.5 py-1.5 rounded-md border border-border text-sm text-fg'
const inputStyle = 'background: var(--c-surface-2);'

const projects = ref<ProjectInfo[]>([])
const items = ref<ReviewItem[]>([])
const busy = ref(false)
/** 從檔案匯入進行中（含等待選檔）：目標欄位鎖定 */
const importing = ref(false)
let left = false
const error = ref<string | null>(null)
const successMsg = ref<string | null>(null)

// 對齊 amagi-conventions §5 知識桶型別（adr/spec/business/concept/troubleshooting → knowledge/）。
// reports 類（review 三檔/test-report）由審查或測試流程自動寫入、handoff 由天城寫各專案活頁 handoff.md，
// 皆不從「知識匯入」入口手工產出（老爺裁定，2026-06-28）。
const pageTypes = ['adr', 'spec', 'business', 'concept', 'troubleshooting']

const form = ref({
  projectId: '',
  layer: 'general',
  pageType: 'concept',
  title: '',
  content: '',
})

const selectedProject = computed(() => projects.value.find(p => p.id === form.value.projectId))

const layerOptions = computed(() => {
  const opts = [
    { value: 'general', label: 'general（個人通用）' },
    { value: 'shared', label: 'shared（跨專案共用）' },
  ]
  const vf = selectedProject.value?.vaultFolder
  if (vf) opts.unshift({ value: vf, label: `${selectedProject.value?.name}（專案知識）` })
  return opts
})

const wikiItems = computed(() => items.value.filter(i => i.itemType === 'wiki'))
const pendingWiki = computed(() => wikiItems.value.filter(i => i.status === 'pending'))

function onProjectChange() {
  form.value.layer = selectedProject.value?.vaultFolder ?? 'general'
}

function clearMsg() { error.value = null; successMsg.value = null }

async function refresh() {
  try {
    items.value = await api.listReviewItems()
  } catch (e: any) { error.value = e?.message ?? String(e) }
}

type IngestForm = typeof form.value

function isSameForm(sent: IngestForm) {
  return (Object.keys(sent) as (keyof IngestForm)[]).every((key) => form.value[key] === sent[key])
}

/** 專案與歸層都還在選項內；清單更新後可能已不在 */
function hasValidTarget() {
  return (!form.value.projectId || !!selectedProject.value)
    && layerOptions.value.some((l) => l.value === form.value.layer)
}

/** 可以開始新操作：沒有進行中的操作，且目標有效 */
function canSubmit() {
  if (busy.value) return false
  clearMsg()
  if (hasValidTarget()) return true
  error.value = '目前的專案或歸層已不存在，請重新選擇專案與歸層。'
  return false
}

async function createDraft() {
  if (!canSubmit()) return
  busy.value = true
  const sent = { ...form.value }
  try {
    await api.ingestWikiPage(sent)
    successMsg.value = `已建立草稿「${sent.title}」，待審核。`
    // 等待期間改過任一欄，就是下一份草稿的輸入，整份保留
    if (isSameForm(sent)) {
      form.value.title = ''
      form.value.content = ''
    }
    await refresh()
  } catch (e: any) { error.value = e?.message ?? String(e) }
  finally { busy.value = false }
}

async function importFromFile() {
  if (!canSubmit()) return
  busy.value = true
  importing.value = true
  const { projectId, layer, pageType } = form.value
  try {
    const picked = await open({
      directory: false,
      multiple: false,
      title: '選擇要匯入的檔案',
      filters: [{ name: 'Markdown / 文字', extensions: ['md', 'markdown', 'txt'] }],
    })
    if (typeof picked !== 'string') return
    // 選檔期間專案可能已移除或改了知識資料夾，以目前的清單核對
    if (projectId) projects.value = await api.listProjects()
    if (left) return
    if (!hasValidTarget() || !isSameForm({ ...form.value, projectId, layer, pageType })) {
      error.value = '選檔期間匯入目標已變更或失效，檔案未匯入。請確認目標後重新選擇檔案。'
      return
    }
    const item = await api.ingestWikiFromFile({ projectId, layer, pageType, filePath: picked })
    successMsg.value = `已從檔案建立草稿「${item.title}」，原始來源已存入 sources/。`
    await refresh()
  } catch (e: any) { error.value = e?.message ?? String(e) }
  finally { busy.value = false; importing.value = false }
}

async function scanClips() {
  if (busy.value) return
  clearMsg()
  busy.value = true
  try {
    const n = await api.scanVaultClips()
    successMsg.value = n > 0 ? `從 sources/clips 產生 ${n} 筆新候選。` : '沒有新的剪藏可匯入。'
    await refresh()
  } catch (e: any) { error.value = e?.message ?? String(e) }
  finally { busy.value = false }
}

async function acceptWrite(id: string) {
  if (busy.value) return
  clearMsg()
  busy.value = true
  try {
    const r = await api.writeWikiPages([id])
    if (r.written.length > 0) successMsg.value = `已寫入 vault：${r.written.join('、')}`
    else if (r.skipped.length > 0) error.value = `目標已存在，已略過：${r.skipped.join('、')}`
    await refresh()
  } catch (e: any) { error.value = e?.message ?? String(e) }
  finally { busy.value = false }
}

async function ignoreItem(id: string) {
  if (busy.value) return
  clearMsg()
  busy.value = true
  try {
    await api.ignoreReviewItems([id])
    await refresh()
  } catch (e: any) { error.value = e?.message ?? String(e) }
  finally { busy.value = false }
}

// 離開後才選好檔案：表單已不在，不匯入
onUnmounted(() => { left = true })

onMounted(async () => {
  try { projects.value = await api.listProjects() } catch { /* 非 Tauri 環境 */ }
  await refresh()
})
</script>
