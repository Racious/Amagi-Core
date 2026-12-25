import { computed, ref } from 'vue'
import { check } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'

type Update = NonNullable<Awaited<ReturnType<typeof check>>>
type UpdateStatus = 'idle' | 'checking' | 'available' | 'uptodate' | 'error'
/** downloading：下載並安裝中；restarting：已安裝、重啟中；failed：可重試 */
type InstallPhase = 'idle' | 'downloading' | 'restarting' | 'failed'

const SKIPPED_KEY = 'amagi-skipped-update-version'

// 模組層級單例：對話框與設定頁共用同一份狀態
const status = ref<UpdateStatus>('idle')
const currentVersion = ref<string | null>(null)
const newVersion = ref<string | null>(null)
const notes = ref('')
const errorMsg = ref<string | null>(null)
const dialogOpen = ref(false)
const skipFailed = ref(false)

const installPhase = ref<InstallPhase>('idle')
const installError = ref<string | null>(null)
const progress = ref<number | null>(null) // 0–100；null 表示總量未知
const installing = computed(() => installPhase.value === 'downloading' || installPhase.value === 'restarting')

let pending: Update | null = null
let installed = false // 已安裝但重啟失敗時，重試只需再重啟
let checkSeq = 0 // 只有最新一次檢查的回應有效
let installSeq = 0 // 只有最新一次安裝的進度事件有效
let manualChecked = false // 本次啟動已手動檢查過，之後的靜默檢查一律讓位
let inFlight: { silent: boolean; promise: Promise<void> } | null = null

function errorText(e: any): string {
  return e?.message ?? String(e)
}

/** 釋放後端資源；失敗不影響操作 */
function release(update: Update | null) {
  update?.close().catch(() => { /* 資源可能已被後端釋放 */ })
}

function setPending(update: Update | null) {
  if (pending && pending !== update) release(pending)
  pending = update
  installed = false
  installPhase.value = 'idle'
  installError.value = null
  progress.value = null
}

function readSkipped(): string | null {
  try { return localStorage.getItem(SKIPPED_KEY) } catch { return null }
}

async function runCheck(silent: boolean, seq: number) {
  try {
    const update = await check()
    if (seq !== checkSeq) {
      release(update)
      return
    }
    if (!update) {
      setPending(null)
      dialogOpen.value = false
      newVersion.value = null
      status.value = 'uptodate'
      return
    }
    currentVersion.value = update.currentVersion
    newVersion.value = update.version
    notes.value = update.body ?? ''
    skipFailed.value = false
    status.value = 'available'
    // 略過紀錄只擋啟動時的自動提醒，手動檢查一律顯示
    const show = !silent || readSkipped() !== update.version
    setPending(show ? update : null)
    if (!show) release(update)
    dialogOpen.value = show
  } catch (e: any) {
    if (seq !== checkSeq) return
    // 靜默檢查（啟動時）失敗不干擾使用者；手動檢查才顯示錯誤
    status.value = silent ? 'idle' : 'error'
    errorMsg.value = silent ? null : errorText(e)
  }
}

export function useUpdater() {
  /**
   * 手動檢查優先：會取代進行中的靜默檢查，且本次啟動之後才發起的靜默檢查不再執行，
   * 以免覆寫使用者已看到的結果或已做的選擇。重複的手動檢查共用進行中的那一次。
   */
  function checkForUpdate(silent = false): Promise<void> {
    if (installing.value) return Promise.resolve()
    if (inFlight && (silent || !inFlight.silent)) return inFlight.promise
    if (silent && manualChecked) return Promise.resolve()
    if (!silent) manualChecked = true
    const seq = ++checkSeq
    if (!silent) {
      status.value = 'checking'
      errorMsg.value = null
    }
    const promise = runCheck(silent, seq).finally(() => {
      if (seq === checkSeq) inFlight = null
    })
    inFlight = { silent, promise }
    return promise
  }

  async function installUpdate() {
    if (!pending || installing.value) return
    // 作廢仍在途中的檢查，避免其回應替換安裝中的資源
    checkSeq++
    inFlight = null
    status.value = 'available'
    installError.value = null
    try {
      if (!installed) {
        installPhase.value = 'downloading'
        progress.value = null
        const seq = ++installSeq
        let total = 0
        let downloaded = 0
        await pending.downloadAndInstall((event) => {
          if (seq !== installSeq) return
          switch (event.event) {
            case 'Started':
              total = event.data.contentLength ?? 0
              if (total > 0) progress.value = 0
              break
            case 'Progress':
              downloaded += event.data.chunkLength
              if (total > 0) progress.value = Math.min(100, Math.round((downloaded / total) * 100))
              break
            case 'Finished':
              progress.value = 100
              break
          }
        })
        installed = true
      }
      installPhase.value = 'restarting'
      await relaunch()
    } catch (e: any) {
      installPhase.value = 'failed'
      installError.value = installed
        ? `更新已安裝，但重新啟動失敗：${errorText(e)}`
        : `更新失敗：${errorText(e)}`
    }
  }

  function closeDialog() {
    dialogOpen.value = false
    setPending(null)
  }

  /** 對話框已關閉或安裝中時，遲到的操作與事件一律不處理 */
  function canChoose() {
    return dialogOpen.value && !installing.value
  }

  /** 下次啟動再提醒（✕、Esc 同此）：若先前略過的正是此版本，一併取消略過 */
  function remindLater() {
    if (!canChoose()) return
    try {
      if (localStorage.getItem(SKIPPED_KEY) === newVersion.value) localStorage.removeItem(SKIPPED_KEY)
    } catch { /* 無法存取儲存區時本來就不會有略過效果 */ }
    closeDialog()
  }

  /** 不再提醒此版本；存不進去時留在對話框並說明，其他操作仍可用 */
  function skipVersion() {
    if (!canChoose() || !newVersion.value) return
    try {
      localStorage.setItem(SKIPPED_KEY, newVersion.value)
    } catch {
      skipFailed.value = true
      return
    }
    closeDialog()
  }

  return {
    status, currentVersion, newVersion, notes, errorMsg, dialogOpen, skipFailed,
    installPhase, installError, installing, progress,
    checkForUpdate, installUpdate, dismiss: remindLater, remindLater, skipVersion,
  }
}
