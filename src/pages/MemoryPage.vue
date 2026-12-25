<template>
  <div>
    <div class="mb-6">
      <h1 class="page-title mb-1">記憶庫</h1>
      <p class="page-sub">瀏覽已同步進 vault 的記憶（專案 / 共用 / 全域三層），可把專案記憶升級為共用。</p>
    </div>

    <div v-if="loadError" class="alert tone-danger mb-4"><span class="text-sm">{{ loadError }}</span></div>

    <div v-if="loading && memories.length === 0" class="card p-8 text-center text-sm text-muted">
      載入記憶庫…
    </div>

    <div v-else-if="memories.length === 0" class="card card-dashed p-8 text-center">
      <div class="text-4xl mb-3">🧠</div>
      <div class="font-bold mb-1 text-fg">記憶庫尚無已同步記憶</div>
      <div class="text-sm text-muted">
        於「學習 → 審核 → 同步」核可並同步記憶後，會寫入 vault <code>agent/memory</code> 並出現在這裡。
      </div>
    </div>

    <template v-else>
      <!-- 透鏡 + 搜尋 -->
      <div class="flex gap-2 mb-2">
        <select v-model="lens" class="input" style="width: auto; max-width: 50%;">
          <option value="all">全部（{{ memories.length }}）</option>
          <option value="shared">共用（{{ counts.shared }}）</option>
          <option value="global">全域（{{ counts.global }}）</option>
          <option v-for="p in projectsWithMemory" :key="p.id" :value="p.id">
            {{ p.name }}（{{ counts.project[p.id] }}）
          </option>
        </select>
        <input v-model="query" class="input flex-1" type="search" placeholder="搜尋記憶標題或內容" />
      </div>

      <div class="text-xs text-muted mb-3">
        共 {{ memories.length }} 筆 · 專案 {{ counts.projectTotal }} · 共用 {{ counts.shared }} · 全域 {{ counts.global }}
      </div>

      <div class="card p-0 overflow-hidden">
        <!-- key 用組合鍵（設計審 R4）：跨專案/跨層可能出現相同 id 片段，單用 id 會撞 Vue key -->
        <button v-for="m in filtered" :key="`${m.syncScope}:${m.projectId}:${m.id}`"
                type="button" class="mem-row" @click="open(m)">
          <span class="text-sm font-bold text-fg truncate" style="max-width: 36%; flex: none;">{{ m.title }}</span>
          <span class="text-xs text-muted truncate flex-1">{{ summary(m.content) }}</span>
          <span class="pill shrink-0" :class="scopeTone(m.syncScope)">{{ scopeLabel(m) }}</span>
          <span class="text-muted shrink-0" aria-hidden="true">›</span>
        </button>
        <div v-if="filtered.length === 0" class="p-4 text-sm text-muted text-center">
          找不到符合「{{ query }}」的記憶。
        </div>
      </div>
    </template>

    <!-- 詳情 / 升級跳窗 -->
    <div v-if="detail" class="modal-overlay" @click.self="close">
      <div class="card modal-card p-0">
        <div class="modal-head">
          <span class="text-sm font-bold text-fg flex-1 truncate">{{ detail.title }}</span>
          <span class="pill shrink-0" :class="scopeTone(detail.syncScope)">{{ scopeLabel(detail) }}</span>
          <button class="btn btn-ghost btn-sm shrink-0" aria-label="關閉" @click="close">✕</button>
        </div>
        <div class="modal-body">
          <div class="text-xs text-muted mb-2">
            分類：{{ detail.category || '—' }} · 來源：{{ scopePath(detail) }}
          </div>
          <pre class="text-xs text-muted whitespace-pre-wrap rounded p-2"
               style="background: var(--c-surface-2);">{{ detail.content }}</pre>
        </div>
        <!-- 刪除二段確認（P3）：vault 檔即真相，刪源檔＝該記憶消失，無軟刪除可回收。
             確認前務必攤開：落點路徑、git 復原性、全域層的影響範圍。 -->
        <div v-if="deletePreview" class="modal-body pt-0">
          <div class="alert tone-danger text-xs">
            <div class="font-bold mb-1">確認刪除這筆記憶？</div>
            <div>檔案：<code>{{ deletePreview.relativePath }}</code></div>
            <div class="mt-1">{{ deletePreview.gitNote }}</div>
            <div v-if="!deletePreview.recoverableByGit" class="mt-1 font-bold">
              ⚠ 此操作可能無法由 git 完整復原。
            </div>
            <div v-if="deletePreview.isGlobal" class="mt-1 font-bold">
              🌐 這是<strong>全域記憶</strong>：刪除後所有專案、所有 AI 都不再讀到它。
            </div>
          </div>
        </div>
        <div v-if="deleteError" class="modal-body pt-0">
          <div class="alert tone-danger text-xs">{{ deleteError }}</div>
        </div>

        <div class="modal-foot">
          <template v-if="detail.syncScope === 'project' && !deletePreview && !deleteError">
            <template v-if="!confirmingPromote">
              <button class="btn btn-primary btn-sm" :disabled="busy" @click="confirmingPromote = true">
                升級為共用
              </button>
            </template>
            <template v-else>
              <span class="text-xs text-muted flex-1 self-center">
                移到 <code>shared/agent/memory</code>，所有專案可見。確認？
              </span>
              <button class="btn btn-primary btn-sm" :disabled="busy" @click="doPromote">
                {{ busy ? '升級中…' : '確認升級' }}
              </button>
              <button class="btn btn-ghost btn-sm" :disabled="busy" @click="confirmingPromote = false">取消</button>
            </template>
          </template>

          <!-- 刪除：第一段（要求預覽）→ 第二段（確認執行）-->
          <template v-if="!confirmingPromote">
            <button v-if="!deletePreview && !deleteError"
                    class="btn btn-danger btn-sm" :disabled="busy" @click="askDelete">
              {{ previewing ? '檢查中…' : '🗑 刪除' }}
            </button>
            <template v-else-if="deletePreview">
              <button class="btn btn-danger btn-sm" :disabled="busy" @click="doDelete">
                {{ busy ? '刪除中…' : '確認刪除' }}
              </button>
              <button class="btn btn-ghost btn-sm" :disabled="busy" @click="cancelDelete">取消</button>
            </template>
            <button v-else class="btn btn-ghost btn-sm" :disabled="busy" @click="cancelDelete">返回</button>
          </template>

          <button v-if="!confirmingPromote && !deletePreview" class="btn btn-ghost btn-sm" @click="close">關閉</button>
        </div>
      </div>
    </div>

    <div v-if="msg" class="mt-3 text-xs" style="color: var(--c-accent);">{{ msg }}</div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch, onMounted } from 'vue'
import { api, type MemoryDeletionPreview, type ReviewItem, type SyncScope } from '../api/tauriCommands'
import { useProjectStore } from '../stores/projectStore'

const projectStore = useProjectStore()

// vault-first（Phase 3）：記憶庫＝vault 實際內容，直接掃 vault 三層（唯一權威）。
// Phase 1 後記憶入庫即出列，佇列已無 Synced 帳本可篩——舊「reviewStore 篩 synced」資料源恆空。
const memories = ref<ReviewItem[]>([])
const loading = ref(false)
const loadError = ref<string | null>(null)

async function loadMemories() {
  loading.value = true
  try {
    memories.value = await api.listVaultMemories()
    loadError.value = null
  } catch (e: any) {
    loadError.value = e?.message ?? String(e)
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void loadMemories()
})

const lens = ref<string>('all') // 'all' | 'shared' | 'global' | <projectId>
const query = ref('')
const detail = ref<ReviewItem | null>(null)
const confirmingPromote = ref(false)
const previewing = ref(false)
/** 刪除或升級已送出、尚未回來 */
const writing = ref(false)
const busy = computed(() => previewing.value || writing.value)
const msg = ref('')
/** 非 null＝刪除已進入第二段確認。預覽與它查的那筆記憶綁在一起，確認刪除只認這裡的目標 */
const deletion = ref<{ target: MemoryTarget; preview: MemoryDeletionPreview } | null>(null)
/** 後端預覽：落點、git 復原性、是否全域 */
const deletePreview = computed(() => deletion.value?.preview ?? null)
/** 預覽或刪除失敗訊息（例如同 id 多筆需人工消歧）—— 顯示在跳窗內，不吞掉 */
const deleteError = ref<string | null>(null)

/** 刪除 API 的定位鍵；id 可能跨範圍、跨專案重複，三者合起來才是一筆 */
type MemoryTarget = { scope: SyncScope; projectId: string | null; id: string }

function targetOf(m: ReviewItem): MemoryTarget {
  return { scope: m.syncScope, projectId: m.syncScope === 'project' ? m.projectId : null, id: m.id }
}

/** 跳窗內容的世代；換一筆、關閉、取消或重新查詢都遞增，較早的請求回來時不得再更新跳窗 */
let generation = 0

function projectName(id: string): string {
  return projectStore.projects.find(p => p.id === id)?.name ?? id
}

const projectsWithMemory = computed(() => {
  const ids = new Set(memories.value.filter(m => m.syncScope === 'project').map(m => m.projectId))
  return projectStore.projects.filter(p => ids.has(p.id))
})

// 透鏡失效守衛（F1）：升級/同步後，某專案可能不再有專案記憶 → 其選項從下拉移除，
// 但 lens 仍卡在該 projectId（select 顯示空白、列表「找不到」）。偵測到 lens 指向已消失的
// 專案選項 → 退回「全部」，比照 SkillsPage load() 對消失目標退回全域的作法。
watch(projectsWithMemory, (projects) => {
  const fixed = new Set(['all', 'shared', 'global'])
  if (!fixed.has(lens.value) && !projects.some(p => p.id === lens.value)) {
    lens.value = 'all'
  }
})

const counts = computed(() => {
  const c = { shared: 0, global: 0, projectTotal: 0, project: {} as Record<string, number> }
  for (const m of memories.value) {
    if (m.syncScope === 'shared') c.shared++
    else if (m.syncScope === 'global') c.global++
    else if (m.syncScope === 'project') {
      c.projectTotal++
      c.project[m.projectId] = (c.project[m.projectId] ?? 0) + 1
    }
  }
  return c
})

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  return memories.value.filter(m => {
    if (lens.value === 'shared' && m.syncScope !== 'shared') return false
    if (lens.value === 'global' && m.syncScope !== 'global') return false
    if (lens.value !== 'all' && lens.value !== 'shared' && lens.value !== 'global') {
      // 透鏡為某專案 id
      if (!(m.syncScope === 'project' && m.projectId === lens.value)) return false
    }
    if (!q) return true
    return m.title.toLowerCase().includes(q) || m.content.toLowerCase().includes(q)
  })
})

// 一行摘要：跳過 frontmatter，取 description 或正文首行
function summary(content: string): string {
  const lines = content.split('\n')
  let i = 0
  if (lines[0]?.trim() === '---') {
    i = 1
    for (; i < lines.length; i++) {
      const t = lines[i].trim()
      if (t === '---') { i++; break }
      const m = t.match(/^description:\s*(.+)$/)
      if (m) return m[1].trim().replace(/^["']|["']$/g, '')
    }
  }
  for (; i < lines.length; i++) {
    const t = lines[i].trim()
    if (!t || t.startsWith('#') || t.startsWith('---')) continue
    return t.replace(/^[-*]\s*/, '')
  }
  return content.trim().slice(0, 80)
}

function scopeLabel(m: ReviewItem): string {
  if (m.syncScope === 'shared') return '共用'
  if (m.syncScope === 'global') return '全域'
  return projectName(m.projectId)
}
function scopeTone(scope: SyncScope): string {
  return scope === 'project' ? 'tone-muted' : 'tone-accent'
}
function scopePath(m: ReviewItem): string {
  if (m.syncScope === 'shared') return 'shared/agent/memory'
  if (m.syncScope === 'global') return 'general/agent/memory'
  return `projects/<${projectName(m.projectId)}>/agent/memory`
}

function open(m: ReviewItem) {
  detail.value = m
  confirmingPromote.value = false
  resetDelete()
}
function close() {
  detail.value = null
  confirmingPromote.value = false
  resetDelete()
}

function resetDelete() {
  generation++
  previewing.value = false
  deletion.value = null
  deleteError.value = null
}
function cancelDelete() {
  if (!busy.value) resetDelete()
}

/** 刪除第一段：向後端要預覽。走與刪除相同的安全閘，
 *  故「同 id 多筆」「身分無法確認」等 fail-closed 會在此就顯示，不會等到確認後才失敗。 */
async function askDelete() {
  if (!detail.value || busy.value) return
  resetDelete()
  const current = generation
  const target = targetOf(detail.value)
  previewing.value = true
  msg.value = ''
  try {
    const preview = await api.previewMemoryDeletion(target.scope, target.projectId, target.id)
    if (current === generation) deletion.value = { target, preview }
  } catch (e: any) {
    if (current === generation) deleteError.value = `無法刪除：${e?.message ?? e}`
  } finally {
    if (current === generation) previewing.value = false
  }
}

/** 刪除第二段：對預覽過的那筆實際執行。warnings 非空＝vault 已刪但衍生物未完全刷新，須照實呈現。 */
async function doDelete() {
  if (!detail.value || !deletion.value || busy.value) return
  const { target } = deletion.value
  const shown = targetOf(detail.value)
  if (shown.scope !== target.scope || shown.projectId !== target.projectId || shown.id !== target.id) return
  const { title } = detail.value
  const current = generation
  writing.value = true
  msg.value = ''
  try {
    const r = await api.deleteMemory(target.scope, target.projectId, target.id)
    msg.value = `已刪除「${title}」（${r.deletedFile}）。`
    if (r.warnings.length > 0) msg.value += ` ⚠ ${r.warnings.join(' ')}`
    if (current === generation) close()
    await loadMemories()
  } catch (e: any) {
    if (current === generation) {
      deleteError.value = `刪除失敗：${e?.message ?? e}`
      deletion.value = null
    } else {
      msg.value = `刪除「${title}」失敗：${e?.message ?? e}`
    }
  } finally {
    writing.value = false
  }
}

async function doPromote() {
  if (!detail.value || !confirmingPromote.value || busy.value) return
  const { title, projectId, id } = detail.value
  const current = generation
  writing.value = true
  msg.value = ''
  try {
    const r = await api.promoteMemory(projectId, id)
    msg.value = `已將「${title}」升級為共用記憶。`
    if (r.warnings.length > 0) msg.value += ` ⚠ ${r.warnings.join(' ')}`
    if (current === generation) close()
    await loadMemories()
  } catch (e: any) {
    msg.value = `升級「${title}」失敗：${e?.message ?? e}`
  } finally {
    writing.value = false
  }
}
</script>

<style scoped>
.mem-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  text-align: left;
  padding: 11px 14px;
  border: none;
  border-bottom: 1px solid var(--c-border);
  background: none;
  cursor: pointer;
}
.mem-row:last-child { border-bottom: none; }
.mem-row:hover { background: var(--c-surface-2); }

.modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 50;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
}
.modal-card {
  width: 100%;
  max-width: 560px;
  max-height: 80vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.modal-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--c-border);
}
.modal-body {
  padding: 14px 16px;
  overflow: auto;
}
.modal-body pre { max-height: 50vh; overflow: auto; }
.modal-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--c-border);
}
</style>
