import { defineStore } from 'pinia'
import { ref } from 'vue'
import { api, libraryRevision, type LibrarySkill } from '../api/tauriCommands'

/**
 * 技能庫快取。跨頁面導覽保留，讓 SkillsPage 重新掛載時能即時以快取渲染、
 * 背景靜默刷新，避免每次切頁都重抓而閃一下載入占位（殘影）。
 */
export const useSkillStore = defineStore('skill', () => {
  const library = ref<LibrarySkill[]>([])
  const loaded = ref(false)
  const error = ref<string | null>(null)

  let pending: { revision: number; done: Promise<void> } | null = null
  let appliedRevision = -1

  /** 取得最新技能庫。同時的呼叫共用一次請求；期間若有異動，改等異動後的新請求 */
  function fetchLibrary(): Promise<void> {
    const revision = libraryRevision()
    if (pending?.revision !== revision) pending = { revision, done: request(revision) }
    return pending.done
  }

  async function request(revision: number): Promise<void> {
    error.value = null
    const result = await api.listLibrarySkills().then(
      (list) => ({ list }),
      (e: unknown) => ({ e }),
    )
    // 請求期間技能庫有異動：結果（含失敗）已過期，不採用；異動後的結果若已套用便不再讀
    const latest = libraryRevision()
    if (latest !== revision) return appliedRevision === latest ? undefined : fetchLibrary()
    pending = null
    if ('e' in result) {
      error.value = (result.e as any)?.message ?? String(result.e)
      throw result.e
    }
    library.value = result.list
    appliedRevision = revision
    loaded.value = true
  }

  return { library, loaded, error, fetchLibrary }
})
