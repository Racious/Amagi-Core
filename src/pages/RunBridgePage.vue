<template>
  <div class="space-y-6">
    <!-- 頁首 -->
    <div class="flex items-center justify-between">
      <div>
        <h1 class="page-title mb-1">引導式執行</h1>
        <p class="page-sub">AMAGI 分步驅動 AI，一步一回報，不跳步</p>
      </div>
    </div>

    <!-- 專案選擇 -->
    <div class="card p-4">
      <label class="text-xs font-bold uppercase tracking-wider text-muted">專案</label>
      <select v-model="selectedId" :disabled="busy"
              class="select mt-2">
        <option :value="null" disabled>請選擇專案…</option>
        <option v-for="p in initializedProjects" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
    </div>

    <div v-if="error" class="alert tone-danger">
      {{ error }}
    </div>

    <div v-if="notice" class="alert tone-warning">
      {{ notice }}
    </div>

    <!-- 尚未確認有無進行中的流程：不提供開始表單，以免覆蓋既有流程 -->
    <div v-if="activeId && !loaded" class="card p-5 text-center text-sm text-muted">
      <template v-if="loading">讀取流程狀態…</template>
      <button v-else @click="loadRun" class="btn btn-ghost btn-sm">重新讀取</button>
    </div>

    <!-- ① 確認沒有進行中的流程 → 開始表單 -->
    <div v-if="loaded && !activeRun"
         class="card p-5 space-y-4">
      <div>
        <label class="text-xs font-bold uppercase tracking-wider text-muted">流程類型</label>
        <div class="flex gap-2 mt-2">
          <button v-for="wf in workflowTypes" :key="wf.id"
                  @click="chosenWorkflow = wf.id"
                  class="btn btn-ghost btn-sm"
                  :class="chosenWorkflow === wf.id ? 'border-accent' : ''"
                  :style="chosenWorkflow === wf.id ? 'background: var(--c-accent-soft)' : ''">
            {{ wf.label }}
          </button>
        </div>
      </div>
      <div>
        <label class="text-xs font-bold uppercase tracking-wider text-muted">任務描述</label>
        <textarea v-model="taskInput" rows="3"
                  placeholder="例如：新增悔棋功能，讓玩家可以撤回上一步棋"
                  class="input mt-2"></textarea>
      </div>
      <button @click="startRun" :disabled="!canStart || busy"
              class="btn btn-primary disabled:opacity-50">
        {{ busy ? '建立中…' : '▶ 開始流程' }}
      </button>
    </div>

    <!-- ② 進行中 / 已完成 -->
    <div v-if="activeRun" class="space-y-4">
      <!-- 流程標頭 -->
      <div class="card p-4">
        <div class="flex items-center justify-between">
          <div>
            <span class="font-semibold text-fg">{{ activeRun.workflowName }}</span>
            <span class="pill ml-2" :class="statusTone(activeRun.status)">{{ statusLabel(activeRun.status) }}</span>
          </div>
          <button @click="cancelRun" :disabled="busy"
                  class="btn btn-danger btn-sm">中止</button>
        </div>
        <div class="text-sm mt-1 text-muted">{{ activeRun.task }}</div>
      </div>

      <!-- 步驟時間軸 -->
      <div class="card p-4 space-y-2">
        <div v-for="(step, i) in activeRun.steps" :key="step.id"
             class="flex items-start gap-3 p-2 rounded-xl"
             :style="i === activeRun.currentStep && activeRun.status === 'awaitingResult'
               ? 'background: var(--c-accent-soft)' : ''">
          <span class="text-base mt-0.5">{{ stepIcon(step.status) }}</span>
          <div class="flex-1">
            <div class="text-sm font-medium text-fg">
              步驟 {{ i + 1 }}：{{ step.name }}
            </div>
            <div v-if="step.result" class="text-xs mt-1 p-2 rounded-lg whitespace-pre-wrap bg-surface-2 text-muted"
                 style="max-height:120px; overflow:auto;">{{ step.result }}</div>
          </div>
        </div>
      </div>

      <!-- 當前步驟操作 -->
      <div v-if="activeRun.status === 'awaitingResult'"
           class="card p-5 space-y-3 border-accent">
        <div class="text-sm font-bold" style="color: var(--c-accent);">
          目前步驟：{{ currentStep?.name }}
        </div>
        <div class="text-sm text-fg">{{ currentStep?.instruction }}</div>

        <div class="alert tone-warning">
          <div class="font-bold mb-1">👉 請對 Claude / Codex 說：</div>
          <code class="block p-2 rounded-lg text-xs font-mono bg-surface-2 text-fg">{{ instructionLine }}</code>
          <button @click="copyInstruction" class="btn btn-ghost btn-sm mt-2">
            {{ copied ? '✓ 已複製' : '複製指令' }}
          </button>
        </div>

        <button @click="advance" :disabled="busy"
                class="btn btn-primary w-full disabled:opacity-50">
          {{ busy ? '讀取中…' : '✅ AI 已完成，讀取結果並推進' }}
        </button>
        <div class="text-xs text-center text-subtle">
          AMAGI 會讀取 <code>.amagi/state/result.md</code>，記錄後推進到下一步
        </div>
      </div>

      <!-- 完成 -->
      <div v-else-if="activeRun.status === 'done'"
           class="card p-5 text-center alert tone-success">
        <div class="text-3xl mb-2">🎉</div>
        <div class="font-bold" style="color: var(--c-success);">流程完成</div>
        <div class="text-sm mt-1 text-muted">所有步驟都已執行完畢</div>
        <div class="flex gap-2 justify-center mt-4">
          <RouterLink to="/review" class="btn btn-primary btn-sm">前往審核 →</RouterLink>
          <button @click="resetRun" class="btn btn-ghost btn-sm">開始新流程</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { api, type BridgeRun, type BridgeRunStatus, type BridgeStepStatus } from '../api/tauriCommands'
import { useProjectStore } from '../stores/projectStore'

const projectStore = useProjectStore()

const selectedId = ref<string | null>(null)
/** 查詢成功的流程狀態與所屬專案；null＝尚未確認，run 為 null 才是確定沒有流程 */
const loaded = ref<{ projectId: string; run: BridgeRun | null } | null>(null)
const activeRun = computed(() => loaded.value?.run ?? null)
const loading = ref(false)
const chosenWorkflow = ref('feature-dev')
const taskInput = ref('')
/** 開始、推進或中止已送出、尚未回來 */
const busy = ref(false)
const error = ref<string | null>(null)
/** 選取失效的說明，或改選後才回來的操作結果 */
const notice = ref<string | null>(null)
const copied = ref(false)

const workflowTypes = [
  { id: 'feature-dev', label: '功能開發' },
  { id: 'bug-fix', label: 'Bug 修復' },
]

const initializedProjects = computed(() => projectStore.projects.filter(p => p.initialized))
/** 可操作的專案：選取值須仍在下拉清單內，否則視為未選。查詢與操作一律以此為準 */
const activeId = computed(() => initializedProjects.value.find(p => p.id === selectedId.value)?.id ?? null)
const canStart = computed(() => !!activeId.value && taskInput.value.trim().length > 0)
const currentStep = computed(() =>
  activeRun.value ? activeRun.value.steps[activeRun.value.currentStep] : null)
const instructionLine = computed(() =>
  '讀取 .amagi/state/next-step.md 執行，完成後把結果寫進 .amagi/state/result.md')

function stepIcon(s: BridgeStepStatus) {
  return s === 'done' ? '✅' : s === 'active' ? '🔵' : '⚪'
}
function statusLabel(s: BridgeRunStatus) {
  return s === 'awaitingResult' ? '進行中' : s === 'done' ? '已完成' : '已中止'
}
function statusTone(s: BridgeRunStatus) {
  if (s === 'done') return 'tone-success'
  if (s === 'cancelled') return 'tone-danger'
  return 'tone-warning'
}

/** 畫面所屬查詢的世代；較早的查詢與操作回來時不得再更新畫面 */
let generation = 0

watch(activeId, (id) => {
  if (id) notice.value = null
  void loadRun()
}, { flush: 'sync' })

/** 選取曾因失效被清空；之後只由使用者重選，不套用預設專案 */
let mustReselect = false

// 由總覽帶入、或清單更新後不再可選的專案：清空並請使用者重選
watch([selectedId, activeId], ([selected, active]) => {
  if (!selected || active) return
  const name = projectStore.projects.find((p) => p.id === selected)?.name
  mustReselect = true
  selectedId.value = null
  notice.value = `${name ? `「${name}」` : '先前選取的專案'}目前無法執行流程（未初始化或已移除），請重新選擇專案。`
}, { flush: 'sync' })

async function loadRun() {
  const projectId = activeId.value
  const current = ++generation
  loaded.value = null
  error.value = null
  loading.value = !!projectId
  if (!projectId) return
  try {
    const run = await api.getBridgeRun(projectId)
    // 只有進行中的才顯示為 active；已完成的也顯示（讓使用者看到結果）
    if (current === generation) loaded.value = { projectId, run: run && run.status !== 'cancelled' ? run : null }
  } catch (e) {
    if (current === generation) error.value = (e as any)?.message ?? String(e)
  } finally {
    if (current === generation) loading.value = false
  }
}

/** 對畫面上這份流程所屬的專案送出操作；回傳值為操作後的流程 */
async function act(label: string, send: (projectId: string) => Promise<BridgeRun | null>) {
  if (!loaded.value || loaded.value.projectId !== activeId.value || busy.value) return
  const { projectId } = loaded.value
  const name = projectStore.projects.find((p) => p.id === projectId)?.name ?? projectId
  const current = generation
  /** 已送出的操作無法收回：改選或選取失效後仍告知結果，但不動目前的畫面 */
  const late = (outcome: string) => {
    notice.value = `先前送出：「${name}」的流程${label}${outcome}`
    // 已切回同一專案：途中讀到的可能是操作前的狀態
    if (activeId.value === projectId) void loadRun()
  }
  busy.value = true
  error.value = null
  notice.value = null
  try {
    const run = await send(projectId)
    if (current === generation) loaded.value = { projectId, run }
    else late('已完成')
  } catch (e) {
    const message = (e as any)?.message ?? String(e)
    if (current === generation) error.value = message
    else late(`失敗：${message}`)
  } finally {
    busy.value = false
  }
}

async function startRun() {
  if (activeRun.value || !canStart.value) return
  await act('開始', (projectId) => api.startBridgeRun(projectId, chosenWorkflow.value, taskInput.value.trim()))
}

async function advance() {
  if (activeRun.value?.status !== 'awaitingResult') return
  await act('推進', (projectId) => api.advanceBridgeRun(projectId))
}

async function cancelRun() {
  if (!activeRun.value) return
  await act('中止', async (projectId) => {
    await api.cancelBridgeRun(projectId)
    return null
  })
}

function resetRun() {
  if (!loaded.value || activeRun.value?.status !== 'done' || busy.value) return
  loaded.value = { ...loaded.value, run: null }
  taskInput.value = ''
}

async function copyInstruction() {
  try {
    await navigator.clipboard.writeText(instructionLine.value)
    copied.value = true
    setTimeout(() => (copied.value = false), 1500)
  } catch { /* ignore */ }
}

onMounted(async () => {
  if (projectStore.projects.length === 0) await projectStore.fetchProjects()
  if (mustReselect) return
  // 等待期間使用者可能已自行選好專案
  selectedId.value ??= projectStore.selectedProjectId ?? initializedProjects.value[0]?.id ?? null
})
</script>
