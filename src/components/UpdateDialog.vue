<template>
  <dialog
    ref="dialogEl"
    class="update-dialog"
    aria-labelledby="update-dialog-title"
    @cancel.prevent="dismiss"
    @close="onNativeClose"
    @keydown="trapTab"
  >
    <header class="flex items-start gap-3 px-5 pt-4 pb-3 border-b border-border">
      <div class="flex-1 min-w-0">
        <h2 id="update-dialog-title" class="text-base font-bold text-fg">發現新版本</h2>
        <dl class="versions text-sm mt-1">
          <dt class="text-muted">最新版本</dt>
          <dd class="font-semibold break-all" style="color: var(--c-accent);">v{{ newVersion }}</dd>
          <dt class="text-muted">目前版本</dt>
          <dd class="text-fg break-all">v{{ currentVersion }}</dd>
        </dl>
      </div>
      <button type="button" class="btn btn-ghost btn-sm" aria-label="關閉" title="關閉（下次啟動再提醒）"
              :disabled="installing" @click="dismiss">✕</button>
    </header>

    <div ref="notesEl" class="notes px-5 py-3 text-sm text-fg" tabindex="0" role="region" aria-label="更新內容">
      <div class="text-xs font-semibold text-muted mb-2">更新內容</div>
      <p v-if="!blocks.length" class="text-muted">此版本未提供更新說明。</p>
      <template v-for="(block, bi) in blocks" :key="bi">
        <h3 v-if="block.type === 'heading'" class="font-semibold mt-3 mb-1"><NoteInline :content="block.content" /></h3>
        <p v-else-if="block.type === 'paragraph'" class="note-text mb-2"><NoteInline :content="block.content" /></p>
        <ul v-else class="mb-2">
          <li v-for="(item, ii) in block.items" :key="ii" class="flex gap-2 mb-1"
              :style="{ paddingLeft: `${item.depth * 1.25}rem` }">
            <span class="text-subtle flex-shrink-0">{{ item.marker }}</span>
            <span class="note-text min-w-0"><NoteInline :content="item.content" /></span>
          </li>
        </ul>
      </template>
    </div>

    <footer class="px-5 pt-3 pb-4 border-t border-border">
      <div v-if="installing" class="mb-3">
        <div class="text-xs text-muted mb-1" role="status">{{ progressText }}</div>
        <progress class="w-full block" max="100" :value="progress ?? undefined" aria-label="下載進度"></progress>
      </div>
      <p v-if="installError" class="message tone-danger" role="alert">{{ installError }}</p>
      <p v-if="skipFailed" class="message tone-warning" role="alert">
        無法儲存「不再提醒」的設定，下次啟動仍會提醒。可改選其他選項。
      </p>
      <div class="flex flex-col gap-2">
        <button type="button" class="btn btn-primary" :disabled="installing" @click="installUpdate">
          {{ installing ? '更新中…' : installPhase === 'failed' ? '重試' : '立即更新' }}
        </button>
        <button type="button" class="btn btn-ghost" :disabled="installing" @click="remindLater">下次啟動再提醒</button>
        <button type="button" class="btn btn-ghost" :disabled="installing" @click="skipVersion">不再提醒此版本</button>
      </div>
    </footer>
  </dialog>
</template>

<script setup lang="ts">
import { computed, h, onBeforeUnmount, onMounted, ref, watch, type FunctionalComponent } from 'vue'
import { useUpdater } from '../composables/useUpdater'
import { parseUpdateNotes, type NoteText } from '../utils/updateNotes'

const {
  currentVersion, newVersion, notes, dialogOpen, skipFailed,
  installPhase, installError, installing, progress,
  installUpdate, dismiss, remindLater, skipVersion,
} = useUpdater()

// 原生 dialog：showModal 會讓背景不可操作，關閉後焦點回到原處
const dialogEl = ref<HTMLDialogElement | null>(null)
const notesEl = ref<HTMLElement | null>(null)

const blocks = computed(() => parseUpdateNotes(notes.value, newVersion.value ?? ''))

const progressText = computed(() => {
  if (installPhase.value === 'restarting') return '安裝完成，正在重新啟動…'
  if (progress.value === null) return '下載並安裝中…（完成後將自動重啟）'
  if (progress.value >= 100) return '下載完成，安裝中…（完成後將自動重啟）'
  return `下載中… ${progress.value}%（完成後將自動重啟）`
})

/** 行內片段只輸出文字節點，內容不會被當成 HTML */
const NoteInline: FunctionalComponent<{ content: NoteText[] }> = ({ content }) =>
  content.map((t) => {
    const text = t.code ? h('code', { class: 'note-code' }, t.text) : t.text
    return t.bold ? h('strong', [text]) : text
  })
NoteInline.props = ['content']

// 焦點放在說明區：可直接以方向鍵捲動，也避免使用者正在輸入時誤觸更新
function sync(open: boolean) {
  const el = dialogEl.value
  if (!el || el.open === open) return
  if (open) {
    el.showModal()
    if (notesEl.value) notesEl.value.scrollTop = 0
    notesEl.value?.focus()
  } else {
    el.close()
  }
}

/**
 * 瀏覽器在連按 Esc 時可能略過 cancel 直接關閉；更新中須重新顯示，其餘視為使用者關閉。
 * 由程式關閉（狀態已關）或重開後才送達的舊事件（對話框仍開著）不處理。
 */
function onNativeClose() {
  if (!dialogOpen.value || dialogEl.value?.open) return
  dismiss()
  sync(dialogOpen.value)
}

function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !dialogOpen.value) return
  e.preventDefault()
  dismiss()
}

/** Tab 在對話框內循環 */
function trapTab(e: KeyboardEvent) {
  if (e.key !== 'Tab' || !dialogEl.value) return
  const items = [...dialogEl.value.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]')]
  const edge = e.shiftKey ? items[0] : items[items.length - 1]
  if (document.activeElement !== edge) return
  e.preventDefault()
  ;(e.shiftKey ? items[items.length - 1] : items[0]).focus()
}

watch(dialogOpen, sync, { flush: 'post' })
// 更新開始後按鈕會停用，先把焦點移到說明區以免遺失
watch(installing, (busy) => { if (busy) notesEl.value?.focus() }, { flush: 'sync' })

onMounted(() => {
  document.addEventListener('keydown', onKeydown, true)
  sync(dialogOpen.value)
})
onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown, true))
</script>

<style scoped>
.update-dialog {
  width: min(36rem, calc(100vw - 2rem));
  max-width: none;
  max-height: calc(100vh - 2rem);
  margin: auto;
  padding: 0;
  color: var(--c-fg);
  background: var(--c-surface);
  border: 1px solid var(--c-border-strong);
  border-radius: var(--radius);
  box-shadow: var(--shadow-md);
  overflow: hidden;
}
.update-dialog[open] {
  display: flex;
  flex-direction: column;
}
.update-dialog::backdrop {
  background: rgba(0, 0, 0, 0.5);
}
.versions {
  display: grid;
  grid-template-columns: auto 1fr;
  column-gap: 0.75rem;
}
/* 只有說明區捲動，標題與按鈕固定可見 */
.notes {
  flex: 1 1 auto;
  min-height: 4rem;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.notes:focus-visible {
  outline: 2px solid var(--c-accent);
  outline-offset: -2px;
}
.note-text {
  white-space: pre-line;
  overflow-wrap: anywhere;
}
:deep(.note-code) {
  padding: 0.1em 0.3em;
  border-radius: 4px;
  font-size: 0.9em;
  background: var(--c-surface-2);
}
.message {
  max-height: 6rem;
  margin-bottom: 0.75rem;
  padding: 0.5rem 0.75rem;
  border-radius: var(--radius-sm);
  font-size: 0.75rem;
  overflow-y: auto;
  overflow-wrap: anywhere;
}
progress {
  height: 0.5rem;
  border-radius: 999px;
  background: var(--c-surface-2);
  appearance: none;
  overflow: hidden;
}
progress::-webkit-progress-bar {
  background: transparent;
}
progress::-webkit-progress-value {
  background: var(--c-accent);
}
/* 總量未知：以閃動表示進行中 */
progress:indeterminate {
  background: var(--c-accent);
  animation: update-pulse 1.2s ease-in-out infinite alternate;
}
@keyframes update-pulse {
  from { opacity: 0.25; }
  to { opacity: 0.8; }
}
</style>
