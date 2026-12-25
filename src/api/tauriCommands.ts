import { ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'

export interface ProjectInfo {
  id: string
  name: string
  path: string
  isGitRepo: boolean
  currentBranch: string | null
  initialized: boolean
  pendingReviewCount: number
  vaultFolder: string | null
  /** 專案目錄是否仍可作為分發目標（後端 is_dir）。false → 不存在或非目錄（幽靈專案）。 */
  pathExists: boolean
}

export interface InitResult {
  projectId: string
  createdDirs: string[]
  createdFiles: string[]
}

export interface ScanResult {
  projectId: string
  branch: string
  statusShort: string
  diffStat: string
  diffText: string
  recentLog: string
  changedFiles: string[]
}

export interface LearnResult {
  projectId: string
  candidatesGenerated: number
  /** 僅計真正被安全過濾封鎖的候選 */
  blockedCount: number
  /** .amagi/pending/ 撈到的 Agent 技能草稿數（與封鎖無關） */
  pendingSkillCount: number
  /** .amagi/pending/ 撈到的 Agent 記憶草稿數（P1 記憶投遞通道） */
  pendingMemoryCount: number
  /** 被安全過濾擋下、未入列的 pending 投遞檔（N3；原本只印 stderr、UI 無感） */
  pendingSkipped: PendingSkipped[]
  candidateIds: string[]
  /** 本次學習所用掃描的概要（不含 diff 全文） */
  branch: string
  diffStat: string
  recentLog: string
}

/** 被安全過濾擋下的 pending 投遞檔摘要：僅檔名／通道／規則名稱，不含命中值 */
export interface PendingSkipped {
  fileName: string
  /** 通道類型人話名稱（「技能」／「記憶」） */
  kind: string
  /** 命中的安全規則名稱，不含命中值 */
  labels: string[]
}

export type ReviewItemType = 'memory' | 'skill' | 'blocked' | 'wiki'
export type RiskLevel = 'low' | 'medium' | 'high'
export type ReviewStatus = 'pending' | 'accepted' | 'ignored' | 'synced'

export type SyncScope = 'project' | 'shared' | 'global'

/// 封鎖卡結構化命中（adr-007 §4.1）：權威資料；valueDigest 為身分、masked 僅顯示。
export interface BlockedHit {
  filePath: string | null
  ruleLabel: string
  masked: string
  valueDigest: string
}

export interface ReviewItem {
  id: string
  projectId: string
  itemType: ReviewItemType
  category: string
  title: string
  content: string
  risk: RiskLevel
  status: ReviewStatus
  syncTargets: string[]
  syncScope: SyncScope
  sourcePendingFile: string | null
  /** 舊卡（升級前產生）為空陣列 → 「誤判」鈕禁用（adr-007 D5） */
  blockedHits: BlockedHit[]
  createdAt: string
  reviewedAt: string | null
}

/// 灰名單身分鍵（adr-007 D2）：(filePath, ruleLabel, valueDigest)。
export interface GreylistKey {
  filePath: string | null
  ruleLabel: string
  valueDigest: string
}

export interface GreylistEntry extends GreylistKey {
  masked: string
  scope: string
  sourceItemId: string
  sourceCreatedAt: string
  createdAt: string
}

export interface GreylistData {
  version: number
  entries: GreylistEntry[]
}

export interface ReviewApplyResult {
  acceptedIds: string[]
  writtenFiles: string[]
}

export interface ItemConflict {
  itemId: string
  itemTitle: string
  reasons: string[]
}

export interface SyncResult {
  projectId: string
  writtenFiles: string[]
  skippedFiles: string[]
  blockedConflicts: ItemConflict[]
}

export interface SyncDiffPreview {
  filePath: string
  isNewFile: boolean
  /** 首字元為標記：+ 新增、- 刪除、空白為未變；其後為該行原文 */
  lines: string[]
}

// ── 差異匯出 相關型別 ──────────────────────────────
export type ChangedStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked'
export type DiffGroup = 'edited' | 'addedDeleted'

export interface ChangedFile {
  path: string
  status: ChangedStatus
  group: DiffGroup
  staged: boolean
}

export interface DiffBundle {
  editedPatch: string
  addedDeletedPatch: string
  skipped: string[]
  truncated: boolean
}

// ── Workflow 相關型別 ──────────────────────────────
export interface WorkflowInput {
  key: string
  label: string
  required: boolean
  defaultValue: string | null
}

export interface WorkflowStep {
  id: string
  name: string
  description: string
  badge: string | null
  requiresStop: boolean
}

export interface WorkflowDefinition {
  id: string
  name: string
  description: string
  steps: WorkflowStep[]
  inputs: WorkflowInput[]
}

export interface ProjectWorkflows {
  projectId: string
  projectName: string
  projectPath: string
  hasWorkflowDir: boolean
  runnerPath: string | null
  workflows: WorkflowDefinition[]
}

export interface WorkflowRun {
  id: string
  projectId: string
  workflowId: string
  workflowName: string
  inputs: Record<string, string>
  status: 'planning' | 'running' | 'stopped' | 'done' | 'failed'
  log: string[]
  startedAt: string
  finishedAt: string | null
}

// ── File Bridge 相關型別 ──────────────────────────
export type BridgeRunStatus = 'awaitingResult' | 'done' | 'cancelled'
export type BridgeStepStatus = 'pending' | 'active' | 'done'

export interface BridgeStep {
  id: string
  name: string
  instruction: string
  status: BridgeStepStatus
  result: string | null
}

export interface BridgeRun {
  id: string
  projectId: string
  projectPath: string
  workflowId: string
  workflowName: string
  task: string
  steps: BridgeStep[]
  currentStep: number
  status: BridgeRunStatus
  createdAt: string
  updatedAt: string
}

// ── Vault 知識庫 相關型別 ──────────────────────────
export interface VaultConfig {
  vaultPath: string | null
  pointerWritten: boolean
}

export interface VaultStatus {
  /** 是否已設定 vault 路徑（未設 → 首次啟動引導）。 */
  configured: boolean
  vaultPath: string | null
  /** vault 是否已是 git repo（未掛 → 強烈建議掛 git 保命）。 */
  isGitRepo: boolean
}

export interface VaultSetResult {
  vaultPath: string
  looksLikeVault: boolean
  claudeMdPath: string
  backupMade: boolean
  pointerAction: 'appended' | 'replaced'
  /** vault 內是否有全域 doctrine 源檔（general/_meta/global-agent-config.md）；供設路徑後提議自動部署 */
  hasDoctrineSource: boolean
}

export interface DeployResult {
  claudePath: string
  codexPath: string
  backupMade: boolean
  warnings: string[]
}

/** settings.json 的 outputStyle 處理結果（A-2 情境窮舉） */
export type OutputStyleSettingsAction =
  | 'created_with_default'   // 檔案不存在 → 建最小 JSON 帶預設
  | 'added_default'          // 缺欄位 → 補預設「天城」
  | 'already_set'            // 已有值 → 檔案一位元組不動
  | 'parse_failed_skipped'   // JSON 壞檔 → 不寫、警告
  | 'skipped_no_styles'      // 無 style 可分發 → settings 不動

export interface OutputStyleDistributeResult {
  /** 已分發款式顯示名（frontmatter name:，缺則檔名） */
  distributed: string[]
  /** 缺 name: frontmatter 的檔名（切換依賴 name，須提醒補上） */
  missingName: string[]
  settingsAction: OutputStyleSettingsAction
}

export interface PromoteResult {
  /** true＝本次實際搬檔；false＝先前已搬移，本次僅收斂衍生物（續跑）。 */
  moved: boolean
  /** best-effort 衍生物（全域錨點）刷新失敗的提示訊息。 */
  warnings: string[]
}

/** 刪除記憶的二段確認預覽（P3） */
export interface MemoryDeletionPreview {
  fileName: string
  title: string
  /** 在 vault 內的相對路徑 */
  relativePath: string
  /** 全域層（general）——blast radius 最大，UI 須加強警示 */
  isGlobal: boolean
  /** git 復原性人話說明 */
  gitNote: string
  /** 保守判斷：僅在「是 git repo 且該檔無未提交變更」時為 true */
  recoverableByGit: boolean
}

export interface DeleteMemoryResult {
  deletedFile: string
  /** 非空＝vault 已刪但衍生物未完全刷新；UI 不可顯示為單純成功 */
  warnings: string[]
}

export interface WikiIngestInput {
  projectId: string
  layer: string
  pageType: string
  title: string
  content: string
}

export interface WikiWriteResult {
  written: string[]
  skipped: string[]
}

export interface LibrarySkill {
  slug: string
  name: string
  /** 完整 SKILL.md 內容（供詳情跳窗）。 */
  content: string
  /** 是否已分發到全域（~/.codex/skills 或 ~/.claude/skills）。 */
  distributedGlobal: boolean
  /** 已分發到全域，但有副本缺漏、無法讀取或與正本位元組不同。 */
  staleGlobal: boolean
  /** 目前已分發到的專案路徑（<repo>/.codex,.claude/skills/<slug> 任一存在）。 */
  distributedProjects: string[]
  /** 需更新副本的專案路徑，為 distributedProjects 的子集。 */
  staleProjects: string[]
}

export interface UndistributeResult {
  skillCount: number
  targetCount: number
  removedCount: number
  invalidTargets: string[]
}

export interface DistributeResult {
  skillCount: number
  repoCount: number
  writtenCount: number
  /** 磁碟目錄已不存在、被略過分發的目標路徑（如幽靈專案）。 */
  invalidTargets: string[]
}

let revision = 0

/** 技能庫異動序號：可能改變技能清單或分發狀態的操作，開始與結束時各遞增一次 */
export const libraryRevision = () => revision

/** 不論成敗都遞增：失敗的操作也可能已寫入一部分 */
async function changesLibrary<T>(run: () => Promise<T>): Promise<T> {
  revision++
  try {
    return await run()
  } finally {
    revision++
  }
}

/** 進行中的全域設定操作：變更 vault、部署 doctrine、分發 output styles */
export const configTask = ref<'vault' | 'deploy' | 'styles' | null>(null)

/** 執行全域設定操作；設定頁與首次引導共用，換頁也不解除。已有操作進行中則不執行。須在開對話框之前呼叫 */
export async function runConfigTask(task: 'vault' | 'deploy' | 'styles', run: () => Promise<void>): Promise<void> {
  if (configTask.value) return
  configTask.value = task
  try {
    await run()
  } finally {
    configTask.value = null
  }
}

export const api = {
  addProject: (path: string) => changesLibrary(() => invoke<ProjectInfo>('add_project', { path })),
  initProject: (projectId: string) => invoke<InitResult>('init_project', { projectId }),
  listProjects: () => invoke<ProjectInfo[]>('list_projects'),
  removeProject: (projectId: string) => changesLibrary(() => invoke<void>('remove_project', { projectId })),

  scanProject: (projectId: string) => invoke<ScanResult>('scan_project', { projectId }),
  learnFromProject: (projectId: string) => invoke<LearnResult>('learn_from_project', { projectId }),

  listReviewItems: (projectId?: string) => invoke<ReviewItem[]>('list_review_items', { projectId: projectId ?? null }),
  acceptReviewItems: (ids: string[]) => invoke<ReviewApplyResult>('accept_review_items', { ids }),
  ignoreReviewItems: (ids: string[]) => invoke<void>('ignore_review_items', { ids }),
  discardBlockedItems: (ids: string[]) => invoke<number>('discard_blocked_items', { ids }),
  discardBlockedAsFalsePositive: (projectId: string, itemId: string, selected: GreylistKey[]) =>
    invoke<number>('discard_blocked_as_false_positive', { projectId, itemId, selected }),
  listBlockedGreylist: (projectId: string) => invoke<GreylistData>('list_blocked_greylist', { projectId }),
  removeGreylistEntries: (projectId: string, keys: GreylistKey[]) =>
    invoke<number>('remove_greylist_entries', { projectId, keys }),
  updateReviewItem: (item: ReviewItem) => invoke<ReviewItem>('update_review_item', { item }),

  syncAgentFiles: (projectId: string, force = false) => changesLibrary(() => invoke<SyncResult>('sync_agent_files', { projectId, force })),
  previewSyncDiff: (projectId: string) => invoke<SyncDiffPreview[]>('preview_sync_diff', { projectId }),
  /** vault-first（Phase 3）：記憶庫資料源——直接掃 vault 三層記憶（唯一權威），不依賴佇列。 */
  listVaultMemories: () => invoke<ReviewItem[]>('list_vault_memories'),
  /** vault-first（Phase 3）：把一筆專案層記憶升級為跨專案共用（純 vault 檔案操作，以 vault id 定位）。 */
  promoteMemory: (projectId: string, memoryId: string) =>
    invoke<PromoteResult>('promote_memory', { projectId, memoryId }),

  /** 刪除前預覽（走與刪除相同的安全閘）：待刪檔身分 ＋ git 可復原性 */
  previewMemoryDeletion: (scope: SyncScope, projectId: string | null, memoryId: string) =>
    invoke<MemoryDeletionPreview>('preview_memory_deletion', { scope, projectId, memoryId }),

  /** 刪除一筆 vault 記憶（vault 檔即真相，不做軟刪除）。須先經二段確認 */
  deleteMemory: (scope: SyncScope, projectId: string | null, memoryId: string) =>
    invoke<DeleteMemoryResult>('delete_memory', { scope, projectId, memoryId }),

  // ── 差異匯出 ──────────────────────────────────────
  listChangedFiles: (projectId: string) => invoke<ChangedFile[]>('list_changed_files', { projectId }),
  generateDiffText: (projectId: string, paths: string[]) =>
    invoke<DiffBundle>('generate_diff_text', { projectId, paths }),
  revealInExplorer: (projectId: string, relPath?: string) =>
    invoke<void>('reveal_in_explorer', { projectId, relPath: relPath ?? null }),

  // ── Workflow 指令 ──────────────────────────────
  scanProjectWorkflows: (projectId: string) =>
    invoke<ProjectWorkflows>('scan_project_workflows', { projectId }),
  listAllWorkflows: () =>
    invoke<ProjectWorkflows[]>('list_all_workflows'),
  generateWorkflowCommand: (
    runnerPath: string,
    workflowId: string,
    inputs: Record<string, string>,
    mode: string,
  ) => invoke<string>('generate_workflow_command', { runnerPath, workflowId, inputs, mode }),
  planWorkflow: (
    projectId: string,
    runnerPath: string,
    workflowId: string,
    inputs: Record<string, string>,
  ) => invoke<WorkflowRun>('plan_workflow', { projectId, runnerPath, workflowId, inputs }),

  // ── File Bridge 指令 ──────────────────────────────
  startBridgeRun: (projectId: string, workflowId: string, task: string) =>
    invoke<BridgeRun>('start_bridge_run', { projectId, workflowId, task }),
  advanceBridgeRun: (projectId: string) =>
    invoke<BridgeRun>('advance_bridge_run', { projectId }),
  getBridgeRun: (projectId: string) =>
    invoke<BridgeRun | null>('get_bridge_run', { projectId }),
  cancelBridgeRun: (projectId: string) =>
    invoke<void>('cancel_bridge_run', { projectId }),

  // ── Vault 知識庫 ──────────────────────────────────
  getVaultConfig: () => invoke<VaultConfig>('get_vault_config'),
  getVaultStatus: () => invoke<VaultStatus>('get_vault_status'),
  setVaultPath: (path: string) => changesLibrary(() => invoke<VaultSetResult>('set_vault_path', { path })),
  // expectedVaultPath：使用者確認時看到的來源；與後端目前設定不同即拒絕
  deployGlobalDoctrine: (expectedVaultPath: string) => invoke<DeployResult>('deploy_global_doctrine', { expectedVaultPath }),
  distributeOutputStyles: (expectedVaultPath: string) =>
    invoke<OutputStyleDistributeResult>('distribute_output_styles', { expectedVaultPath }),
  vaultGitStatus: () => invoke<string>('vault_git_status'),
  vaultGitPull: () => changesLibrary(() => invoke<string>('vault_git_pull')),
  vaultGitSync: (message?: string) => changesLibrary(() => invoke<string>('vault_git_sync', { message: message ?? null })),
  initProjectVault: (projectId: string) => invoke<InitResult>('init_project_vault', { projectId }),

  // ── 知識匯入（Wiki）──────────────────────────────
  ingestWikiPage: (input: WikiIngestInput) => invoke<ReviewItem>('ingest_wiki_page', { ...input }),
  ingestWikiFromFile: (input: { projectId: string; layer: string; pageType: string; filePath: string }) =>
    invoke<ReviewItem>('ingest_wiki_from_file', { ...input }),
  scanVaultClips: () => invoke<number>('scan_vault_clips'),
  writeWikiPages: (ids: string[]) => invoke<WikiWriteResult>('write_wiki_pages', { ids }),

  // ── 技能庫 ────────────────────────────────────────
  listLibrarySkills: () => invoke<LibrarySkill[]>('list_library_skills'),
  distributeSkillsSelective: (selections: { skillSlug: string; target: string }[]) =>
    changesLibrary(() => invoke<DistributeResult>('distribute_skills_selective', { selections })),
  undistributeSkills: (selections: { skillSlug: string; target: string }[]) =>
    changesLibrary(() => invoke<UndistributeResult>('undistribute_skills', { selections })),
}
