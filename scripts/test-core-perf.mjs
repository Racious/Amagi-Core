/**
 * test-core-perf.mjs
 * 學習、同步預覽、技能庫、記憶庫、引導式執行、灰名單、知識匯入與全域設定的離線回歸測試：建置正式前端，以模擬的 Tauri IPC 在無頭
 * Edge／Chrome 執行，不連網、不讀寫真實專案或知識庫。
 *
 * Usage: node scripts/test-core-perf.mjs          回歸測試
 *        node scripts/test-core-perf.mjs memory  只跑指定群組，可列多個（見 GROUPS）
 *        node scripts/test-core-perf.mjs --perf   只量測改版前的前端 LCS（效能對照）
 *          AMAGI_TEST_BROWSER  指定瀏覽器執行檔
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.argv.includes('--perf')) {
  legacyDiffPerf()
  process.exit()
}

const GROUPS = {
  learn: learnTests, preview: previewTests, sync: syncTargetTests, skill: skillTests,
  memory: memoryTests, bridge: bridgeTests, greylist: greylistTests, ingest: ingestTests, config: configTests,
}
const chosen = process.argv.slice(2)
const unknown = chosen.filter((name) => !Object.hasOwn(GROUPS, name))
if (unknown.length) throw new Error(`沒有這個測試群組：${unknown.join('、')}`)

const { build, preview } = await import('vite')
const { default: vue } = await import('@vitejs/plugin-vue')
const { default: tailwindcss } = await import('@tailwindcss/vite')

const root = resolve(fileURLToPath(import.meta.url), '../..')
const work = mkdtempSync(join(tmpdir(), 'amagi-test-core-perf-'))
// 中途出錯也會清掉暫存目錄
process.on('exit', () => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))
let passed = 0
let failed = 0

async function test(name, fn) {
  try {
    await fn()
    passed++
    console.log(`ok   ${name}`)
  } catch (e) {
    failed++
    console.log(`FAIL ${name}\n     ${String(e?.stack ?? e).replace(/\n/g, '\n     ')}`)
  }
}

const config = {
  root, configFile: false, logLevel: 'error', cacheDir: join(work, 'vite'),
  plugins: [vue(), tailwindcss()],
  build: { outDir: join(work, 'dist') },
}
await build(config)
const web = await preview({ ...config, preview: { host: '127.0.0.1', port: 0 } })
const origin = `http://127.0.0.1:${web.httpServer.address().port}`

const browserPath = [
  process.env.AMAGI_TEST_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((p) => p && existsSync(p))
if (!browserPath) throw new Error('找不到 Edge／Chrome，請以 AMAGI_TEST_BROWSER 指定')
const profile = join(work, 'browser')
const browser = spawn(browserPath, [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
  '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions',
  '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', 'about:blank',
], { stdio: 'ignore' })
const exited = new Promise((r) => browser.once('exit', r))
let cdp
try {
  cdp = await connect(join(profile, 'DevToolsActivePort'))
  await cdp.send('Page.enable')
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${installTauriMock})()` })
  for (const [name, tests] of Object.entries(GROUPS)) if (!chosen.length || chosen.includes(name)) await tests()
} finally {
  if (cdp) await cdp.send('Browser.close').catch(() => {})
  else browser.kill()
  await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))])
  cdp?.close()
  await web.close()
}

console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed ? 1 : 0

// ── 步驟 2：學習變更 ─────────────────────────────────────
async function learnTests() {
  const result = (projectId, over = {}) => ({
    projectId, candidatesGenerated: 1, blockedCount: 0, pendingSkillCount: 0, pendingMemoryCount: 0,
    pendingSkipped: [], candidateIds: ['c'], branch: `分支-${projectId}`,
    diffStat: ` 中文.txt | 1 +`, recentLog: `abc 提交-${projectId}`, ...over,
  })

  await test('學習只發一次請求即顯示概要；佇列照常刷新', async () => {
    await open('/learn')
    await reply('learn_from_project', result('a'))
    const before = await calls('list_review_items')
    await select('甲專案')
    await click('開始學習')
    await see('分支：分支-a')
    await see('中文.txt | 1 +')
    await see('提交-a')
    assert.deepEqual([await calls('learn_from_project'), await calls('scan_project')], [1, 0])
    assert.equal(await calls('list_review_items'), before + 1)
  })

  await test('無變更與空紀錄顯示占位文字', async () => {
    await open('/learn')
    await reply('learn_from_project', result('a', { candidatesGenerated: 0, diffStat: '', recentLog: '' }))
    await select('甲專案')
    await click('開始學習')
    await see('（無變更）')
    await see('（無記錄）')
  })

  await test('切換專案不顯示另一專案的概要與錯誤，切回仍在', async () => {
    await open('/learn')
    await reply('learn_from_project', result('a'))
    await select('甲專案')
    await click('開始學習')
    await see('分支-a')
    await select('乙專案')
    await gone('分支-a')
    await gone('產生 1 個候選項')
    await fail('learn_from_project', '讀取失敗')
    await click('開始學習')
    await see('讀取失敗')
    await select('甲專案')
    await gone('讀取失敗')
  })

  await test('學習途中切換專案，遲到結果不顯示在新專案下', async () => {
    await open('/learn')
    await hold('learn_from_project')
    await select('甲專案')
    await click('開始學習')
    await select('乙專案')
    await release('learn_from_project', 0, result('a'))
    await see('開始學習')
    assert.doesNotMatch(await text(), /分支-a|個候選項/)
    await select('甲專案')
    await see('分支-a')
  })

  await test('再次學習失敗時顯示錯誤，不留上次概要', async () => {
    await open('/learn')
    await reply('learn_from_project', result('a'))
    await select('甲專案')
    await click('開始學習')
    await see('分支-a')
    await fail('learn_from_project', '找不到專案')
    await click('開始學習')
    await see('找不到專案')
    assert.doesNotMatch(await text(), /分支-a|個候選項/)
  })
}

// ── 步驟 3：同步預覽 ─────────────────────────────────────
async function previewTests() {
  const syncEnabled = () => run(`![...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '執行同步').disabled`)

  await test('後端標記行原樣顯示並上色；同步鈕啟用', async () => {
    await open('/sync')
    await reply('preview_sync_diff', [
      { filePath: 'C:/a/改.md', isNewFile: false, lines: [' 甲', '-- 項', '+  縮排<b>', '+'] },
      { filePath: 'C:/a/空.md', isNewFile: true, lines: [] },
    ])
    await select('甲專案')
    await click('預覽差異')
    await see('改.md')
    const shown = await run(`[...document.querySelectorAll('pre span')].map((e) => [e.textContent, e.style.color])`)
    assert.deepEqual(shown, [
      [' 甲', 'var(--c-muted)'], ['-- 項', 'var(--c-danger)'], ['+  縮排<b>', 'var(--c-success)'], ['+', 'var(--c-success)'],
    ])
    assert.match(await text(), /改\.md\s+更新[\s\S]*空\.md\s+新檔案/)
    assert.equal(await syncEnabled(), true)
  })

  await test('沒有會變的檔案時清單為空，同步鈕停用；錯誤照常顯示', async () => {
    await open('/sync')
    await reply('preview_sync_diff', [])
    await select('甲專案')
    await click('預覽差異')
    await until(async () => (await calls('preview_sync_diff')) === 1, '預覽請求')
    await see('選擇專案並點擊')
    assert.equal(await syncEnabled(), false)
    await fail('preview_sync_diff', '尚未設定 vault 路徑')
    await click('預覽差異')
    await see('尚未設定 vault 路徑')
  })
}

// ── 同步目標：以送出的 projectId、force 與次數驗收 ───────
async function syncTargetTests() {
  const PREVIEW = 'preview_sync_diff'
  const SYNC = 'sync_agent_files'
  const FORCE = '我知道，仍要同步'
  const files = (name) => [{ filePath: `C:/${name}.md`, isNewFile: true, lines: ['+內容'] }]
  const written = { projectId: 'a', writtenFiles: ['C:/a/AGENTS.md'], skippedFiles: [], blockedConflicts: [] }
  const blocked = { ...written, writtenFiles: [], blockedConflicts: [{ itemId: 'i', itemTitle: '衝突項', reasons: ['原因'] }] }
  /** 舊差異與強制選項都消失，且兩種同步都送不出去（sent 為先前已送出的） */
  const assertInert = async (sent = []) => {
    await settle()
    const locked = await run(`${button('執行同步')}.disabled && !${button(FORCE)}`)
    await forceClick('執行同步')
    await forceClick(FORCE)
    assert.deepEqual(await args(SYNC), sent)
    assert.equal(locked, true)
    assert.doesNotMatch(await text(), /甲檔|衝突項/)
  }
  const previewA = async () => {
    await open('/sync')
    await run('void (window.__kept = null)')
    await reply(SYNC, written)
    await reply(PREVIEW, files('甲檔'))
    await select('甲專案')
    await click('預覽差異')
    await see('甲檔')
  }
  const blockA = async () => {
    await previewA()
    await reply(SYNC, blocked)
    await click('執行同步')
    await see('衝突項')
    await keep(FORCE)
    await reply(SYNC, written)
  }
  const sentOnce = [{ projectId: 'a', force: false }]

  for (const [name, target] of [['切到乙', '乙專案'], ['清空選取', '— 請選擇 —']]) {
    await test(`甲預覽完成後${name}：無舊差異、不可同步`, async () => {
      await previewA()
      await select(target)
      await assertInert()
    })
    await test(`甲被擋下後${name}：不可送出舊的強制同步`, async () => {
      await blockA()
      await select(target)
      await assertInert(sentOnce)
    })
  }

  await test('預覽中選單鎖定，鍵盤無法改選；完成後恢復', async () => {
    await open('/sync')
    await select('甲專案')
    await hold(PREVIEW)
    await click('預覽差異')
    await heldCount(PREVIEW, 1)
    assert.equal(await run(`document.querySelector('select').disabled`), true)
    assert.equal(await pressDown('select'), 'a')
    await release(PREVIEW, 0, files('甲檔'))
    await see('甲檔')
    assert.equal(await pressDown('select'), 'b', '對照：未鎖定時同一按鍵可改選')
    await assertInert()
  })

  // 選單鎖定後真實操作到不了，以程式改選驗證狀態防護
  await test('甲預覽未回即切到乙：遲到的成功與失敗都不套用', async () => {
    for (const settleA of [() => release(PREVIEW, 0, files('甲檔')), () => releaseError(PREVIEW, 0, '甲的錯誤')]) {
      await open('/sync')
      await reply(SYNC, written)
      await hold(PREVIEW)
      await select('甲專案')
      await click('預覽差異')
      await select('乙專案')
      await settleA()
      await assertInert()
      assert.doesNotMatch(await text(), /甲的錯誤/)
    }
  })

  await test('甲乙甲且重新預覽：舊回應不套用，也不解除進行中狀態', async () => {
    await open('/sync')
    await reply(SYNC, written)
    await hold(PREVIEW)
    await select('甲專案')
    await click('預覽差異')
    await select('乙專案')
    await select('甲專案')
    await click('預覽差異')
    await heldCount(PREVIEW, 2)
    await release(PREVIEW, 0, files('甲檔舊'))
    await settle()
    assert.doesNotMatch(await text(), /甲檔/)
    assert.equal(await run(`${button('預覽差異')}.disabled`), true)
    await forceClick('執行同步')
    assert.deepEqual(await args(SYNC), [])
    await release(PREVIEW, 1, files('甲檔新'))
    await see('甲檔新')
    await click('執行同步')
    await see('同步完成')
    assert.deepEqual(await args(SYNC), sentOnce)
    assert.deepEqual(await args(PREVIEW), [{ projectId: 'a' }, { projectId: 'a' }])
  })

  await test('同案重查失敗或變空清單：零次同步；再預覽成功即恢復', async () => {
    await previewA()
    await fail(PREVIEW, '重查失敗')
    await click('預覽差異')
    await see('重查失敗')
    await assertInert()
    await reply(PREVIEW, files('甲檔'))
    await click('預覽差異')
    await see('甲檔')
    await gone('重查失敗')
    await reply(PREVIEW, [])
    await click('預覽差異')
    await gone('甲檔')
    await assertInert()
    await reply(PREVIEW, files('甲檔'))
    await click('預覽差異')
    await click('執行同步')
    await see('同步完成')
    assert.deepEqual(await args(SYNC), sentOnce)
  })

  await test('甲被擋下後重查：途中、成功與失敗都不可沿用舊的強制同步', async () => {
    for (const finish of [() => release(PREVIEW, 0, files('新差異')), () => releaseError(PREVIEW, 0, '重查失敗')]) {
      await blockA()
      await hold(PREVIEW)
      await click('預覽差異')
      await heldCount(PREVIEW, 1)
      await assertInert(sentOnce)
      await finish()
      await gone('衝突項')
      await forceClick(FORCE)
      assert.deepEqual(await args(SYNC), sentOnce)
    }
  })

  await test('合法衝突：明確確認後甲 false、甲 true 各一次，完成後清空', async () => {
    await blockA()
    assert.match(await text(), /甲檔/)
    await run(`{ const b = ${button(FORCE)}; b.click(); b.click() }`)
    await see('同步完成')
    const sent = [{ projectId: 'a', force: false }, { projectId: 'a', force: true }]
    assert.deepEqual(await args(SYNC), sent)
    await assertInert(sent)
  })

  await test('快速重按只送一次；同步途中不可再操作，成功後清空', async () => {
    await previewA()
    await hold(SYNC)
    await run(`{ const b = ${button('執行同步')}; b.click(); b.click() }`)
    await heldCount(SYNC, 1)
    assert.equal(await run(`document.querySelector('select').disabled && ${button('執行同步')}.disabled && ${button('預覽差異')}.disabled`), true)
    await forceClick('執行同步')
    await forceClick('預覽差異')
    assert.deepEqual([await args(SYNC), await calls(PREVIEW)], [sentOnce, 1])
    await release(SYNC, 0, written)
    await see('同步完成')
    await assertInert(sentOnce)
  })

  await test('同步失敗後須重新預覽才能再送，強制同步失敗亦同', async () => {
    await previewA()
    await fail(SYNC, '寫入失敗')
    await click('執行同步')
    await see('寫入失敗')
    await assertInert(sentOnce)

    await blockA()
    await fail(SYNC, '強制失敗')
    await click(FORCE)
    await see('強制失敗')
    const sent = [{ projectId: 'a', force: false }, { projectId: 'a', force: true }]
    await assertInert(sent)
    await reply(SYNC, written)
    await click('預覽差異')
    await click('執行同步')
    await see('同步完成')
    assert.deepEqual(await args(SYNC), [...sent, { projectId: 'a', force: false }])
  })

  await test('同步送出後改選：不稱取消、不影響乙，結果註明屬於甲', async () => {
    for (const [finish, message] of [
      [() => release(SYNC, 0, written), '「甲專案」的同步已完成'],
      [() => release(SYNC, 0, blocked), '「甲專案」的同步因衝突擋下'],
      [() => releaseError(SYNC, 0, '寫入失敗'), '「甲專案」的同步失敗：寫入失敗'],
    ]) {
      await previewA()
      await hold(SYNC)
      await click('執行同步')
      await select('乙專案')
      await assertInert(sentOnce)
      assert.equal(await run(`${button('預覽差異')}.disabled`), true)
      await finish()
      await see(message)
      await assertInert(sentOnce)
      await reply(PREVIEW, files('乙檔'))
      await reply(SYNC, written)
      await click('預覽差異')
      await see('乙檔')
      await gone(message)
      await click('執行同步')
      await see('同步完成')
      assert.deepEqual(await args(SYNC), [...sentOnce, { projectId: 'b', force: false }])
    }
  })
}

// ── 步驟 4：技能庫 ───────────────────────────────────────
async function skillTests() {
  const LIST = 'list_library_skills'
  const skill = (name, over = {}) => ({
    slug: 's', name, content: '說明', distributedGlobal: false, staleGlobal: false,
    distributedProjects: [], staleProjects: [], ...over,
  })
  const holdFromStart = `window.__hold('${LIST}')`
  /** 進技能頁，並讓啟動預載與頁面載入都以 list 完成 */
  const openWith = async (list) => {
    await open('/skills', `window.__handlers['${LIST}'] = () => (${JSON.stringify(list)})`)
    await see(list[0].name)
  }

  await test('啟動預載與技能頁同時載入只發一次請求', async () => {
    await open('/skills', holdFromStart)
    await new Promise((r) => setTimeout(r, 200))
    assert.equal(await calls(LIST), 1)
    await release(LIST, 0, [skill('技能甲')])
    await see('技能甲')
    assert.equal(await calls(LIST), 1)
  })

  await test('重新進頁一律重讀，看得到外部改檔', async () => {
    await openWith([skill('舊名')])
    await nav('學習')
    await reply(LIST, [skill('外部改名')])
    const before = await calls(LIST)
    await nav('技能')
    await see('外部改名')
    assert.equal(await calls(LIST), before + 1)
  })

  await test('首次載入失敗可重試；刷新失敗保留舊清單並可再重試', async () => {
    await open('/skills', `window.__handlers['${LIST}'] = () => { throw { message: '讀取失敗' } }`)
    await see('載入失敗：讀取失敗')
    await nav('學習')
    await reply(LIST, [skill('恢復')])
    await nav('技能')
    await see('恢復')
    await nav('學習')
    await fail(LIST, '暫時失敗')
    await nav('技能')
    await see('刷新失敗：暫時失敗')
    await see('恢復')
    await nav('學習')
    await reply(LIST, [skill('再恢復')])
    await nav('技能')
    await see('再恢復')
  })

  /** 舊查詢未回時套用一次全域分發 */
  const applyWhileRefreshing = async () => {
    await openWith([skill('原狀')])
    await nav('學習')
    await hold(LIST)
    await nav('技能')
    await until(() => run(`window.__held['${LIST}'].length === 1`), '舊查詢發出')
    await click('技能分發')
    await run(`document.querySelector('.dist-row .switch').click()`)
    await click('套用變更（1）')
    await click('確認套用')
    await until(() => run(`window.__held['${LIST}'].length === 2`), '寫入後的新查詢')
  }

  await test('分發後不沿用較早的查詢，遲到的舊結果不覆蓋', async () => {
    await reply('distribute_skills_selective', { skillCount: 1, repoCount: 1, writtenCount: 2, invalidTargets: [] })
    await applyWhileRefreshing()
    await release(LIST, 1, [skill('分發後', { distributedGlobal: true })])
    await see('分發後')
    await release(LIST, 0, [skill('過期結果')])
    await new Promise((r) => setTimeout(r, 100))
    assert.doesNotMatch(await text(), /過期結果/)
    await see('分發後')
    assert.equal(await run(`window.__held['${LIST}'].length`), 2)
  })

  await test('舊查詢先回時等待新查詢；舊查詢失敗不顯示錯誤', async () => {
    await applyWhileRefreshing()
    await releaseError(LIST, 0, '過期失敗')
    await new Promise((r) => setTimeout(r, 100))
    assert.doesNotMatch(await text(), /過期失敗/)
    await release(LIST, 1, [skill('新狀態', { distributedGlobal: true })])
    await see('新狀態')
    assert.doesNotMatch(await text(), /過期失敗/)
  })

  await test('取消分發、更新、部分失敗與移除專案後都會重讀', async () => {
    const ghost = { id: 'g', name: '幽靈', path: 'C:/g', isGitRepo: false, pathExists: false }
    const start = async (list) => {
      await openWith(list)
      await click('技能分發')
      return calls(LIST)
    }
    let before = await start([skill('已分發', { distributedGlobal: true })])
    await reply(LIST, [skill('已取消')])
    await run(`document.querySelector('.dist-row .switch').click()`)
    await click('套用變更（1）')
    await click('確認套用')
    await see('已取消')
    assert.deepEqual([await calls('undistribute_skills'), await calls(LIST)], [1, before + 1])

    before = await start([skill('過期', { distributedGlobal: true, staleGlobal: true })])
    await reply('distribute_skills_selective', { skillCount: 1, repoCount: 1, writtenCount: 2, invalidTargets: [] })
    await reply(LIST, [skill('已更新', { distributedGlobal: true })])
    await click('更新過期技能（1）')
    await click('確認更新')
    await see('已更新 1 個技能，寫入 2 個檔案')
    await until(() => run(`document.querySelector('.dist-row').textContent.includes('已更新')`), '更新後的技能列')
    await gone('更新過期技能（')
    assert.deepEqual(await args('distribute_skills_selective'), [{ selections: [{ skillSlug: 's', target: 'global' }] }])
    assert.equal(await calls(LIST), before + 1)

    before = await start([skill('原狀')])
    await fail('distribute_skills_selective', '寫入中斷')
    await reply(LIST, [skill('寫入一半', { distributedGlobal: true, staleGlobal: true })])
    await run(`document.querySelector('.dist-row .switch').click()`)
    await click('套用變更（1）')
    await click('確認套用')
    await see('寫入中斷')
    await see('寫入一半')
    assert.equal(await calls(LIST), before + 1)

    await open('/skills', `window.__handlers.list_projects = () => [${JSON.stringify(ghost)}]
      window.__handlers['${LIST}'] = () => (${JSON.stringify([skill('原狀')])})`)
    await click('技能分發')
    before = await calls(LIST)
    await reply(LIST, [skill('移除後')])
    await reply('list_projects', [])
    await click('移除記錄')
    await see('移除後')
    assert.deepEqual([await calls('remove_project'), await calls(LIST)], [1, before + 1])
  })

  await test('首次引導設定 vault 後重讀，不沿用未設定時的空清單', async () => {
    await open('/learn', `window.__handlers.get_vault_status = () => ({ configured: false, isGitRepo: true })
      window.__handlers['plugin:dialog|open'] = () => 'C:/vault'
      window.__handlers.set_vault_path = () => ({ vaultPath: 'C:/vault', hasDoctrineSource: false })
      ${holdFromStart}`)
    await run(`[...document.querySelectorAll('.onboarding-card button')].find((b) => /選擇/.test(b.textContent)).click()`)
    await until(() => run(`window.__held['${LIST}'].length === 2`), '設定後的新查詢')
    await release(LIST, 0, [])
    await release(LIST, 1, [skill('甲'), skill('乙')])
    await see('2 個技能')
  })
}

// ── 記憶庫：以送出的範圍、專案、記憶 id 與次數驗收 ───────
async function memoryTests() {
  const PREVIEW = 'preview_memory_deletion'
  const DELETE = 'delete_memory'
  const PROMOTE = 'promote_memory'
  const LIST = 'list_vault_memories'
  const ASK = '🗑 刪除'
  const CONFIRM = '確認刪除'
  const mem = (title, syncScope, projectId, id) => ({
    id, projectId, title, syncScope, itemType: 'memory', category: 'c', content: `內容-${title}`, risk: 'low',
    status: 'synced', syncTargets: [], sourcePendingFile: null, blockedHits: [], createdAt: '', reviewedAt: null,
  })
  const preview = (title, over = {}) => ({
    fileName: `${title}.md`, title, relativePath: `路徑/${title}.md`, isGlobal: false, gitNote: '', recoverableByGit: true, ...over,
  })
  const key = (m) => ({ scope: m.syncScope, projectId: m.syncScope === 'project' ? m.projectId : null, memoryId: m.id })
  const openWith = async (...list) => {
    await open('/memory', `window.__handlers['${LIST}'] = () => (${JSON.stringify(list)})`)
    await see(list[0].title)
    await run('void (window.__kept = null)')
  }
  const show = async (m) => {
    await run(`[...document.querySelectorAll('.mem-row')].find((b) => b.textContent.includes(${JSON.stringify(m.title)})).click()`)
    await until(() => run(`document.querySelector('.modal-head')?.textContent.includes(${JSON.stringify(m.title)})`), `${m.title}視窗`)
  }
  /** 更新對話框也有 ✕，只按記憶視窗的 */
  const closeModal = async () => {
    await run(`document.querySelector('.modal-head button').click()`)
    await until(() => run(`!document.querySelector('.modal-card')`), '視窗關閉')
  }
  const modal = () => run(`document.querySelector('.modal-card')?.innerText ?? ''`)
  /** 對 m 重新預覽並確認刪除，之後 DELETE 的全部呼叫應為 expected */
  const deleteOnce = async (m, expected) => {
    await reply(PREVIEW, preview(m.title))
    await reply(DELETE, { deletedFile: `${m.title}.md`, warnings: [] })
    await click(ASK)
    await see(`路徑/${m.title}.md`)
    await click(CONFIRM)
    await see(`已刪除「${m.title}」`)
    assert.deepEqual(await args(DELETE), expected)
  }
  const first = mem('甲憶', 'project', 'a', 'same')

  for (const [name, second] of [
    ['不同 id', mem('乙憶', 'project', 'b', 'other')],
    ['同 id、不同專案', mem('乙憶', 'project', 'b', 'same')],
    ['同 id、共用範圍', mem('乙憶', 'shared', 'a', 'same')],
    ['同 id、全域範圍', mem('乙憶', 'global', 'a', 'same')],
  ]) {
    await test(`甲刪除預覽未回即改開乙（${name}）：遲到的成功與失敗都不讓乙可刪`, async () => {
      for (const finish of [() => release(PREVIEW, 0, preview('甲憶')), () => releaseError(PREVIEW, 0, '甲的錯誤')]) {
        await openWith(first, second)
        await hold(PREVIEW)
        await show(first)
        await click(ASK)
        await closeModal()
        await show(second)
        await finish()
        await forceClick(CONFIRM)
        assert.deepEqual(await args(DELETE), [])
        assert.doesNotMatch(await modal(), /甲憶|甲的錯誤/)
        await deleteOnce(second, [key(second)])
        assert.deepEqual(await args(PREVIEW), [key(first), key(second)])
      }
    })
  }

  await test('預覽中關閉再開同一筆：舊預覽不可用，也不解除新查詢的進行中狀態', async () => {
    await openWith(first)
    await hold(PREVIEW)
    await show(first)
    await click(ASK)
    await closeModal()
    await show(first)
    await settle()
    await release(PREVIEW, 0, preview('甲憶舊'))
    await forceClick(CONFIRM)
    assert.deepEqual(await args(DELETE), [])

    await openWith(first)
    await hold(PREVIEW)
    await show(first)
    await click(ASK)
    await closeModal()
    await show(first)
    await click(ASK)
    await heldCount(PREVIEW, 2)
    await release(PREVIEW, 0, preview('甲憶舊'))
    await forceClick(CONFIRM)
    assert.deepEqual(await args(DELETE), [])
    assert.doesNotMatch(await modal(), /甲憶舊/)
    assert.equal(await disabled('檢查中…'), true)
    await release(PREVIEW, 1, preview('甲憶新'))
    await see('甲憶新.md')
    await reply(DELETE, { deletedFile: 'x', warnings: [] })
    await click(CONFIRM)
    await see('已刪除「甲憶」')
    assert.deepEqual(await args(DELETE), [key(first)])
  })

  await test('取消、關閉、改開另一筆或刪除失敗後，先前的確認不可再用', async () => {
    const second = mem('乙憶', 'project', 'b', 'same')
    const leave = {
      取消: () => click('取消'),
      關閉: () => closeModal(),
      改開: async () => { await closeModal(); await show(second) },
    }
    for (const act of Object.values(leave)) {
      await openWith(first, second)
      await reply(PREVIEW, preview('甲憶'))
      await show(first)
      await click(ASK)
      await see('路徑/甲憶.md')
      await keep(CONFIRM)
      await act()
      await clickKept()
      assert.deepEqual(await args(DELETE), [])
    }
    await openWith(first)
    await reply(PREVIEW, preview('甲憶'))
    await fail(DELETE, '檔案鎖定')
    await show(first)
    await click(ASK)
    await see('路徑/甲憶.md')
    await keep(CONFIRM)
    await click(CONFIRM)
    await see('刪除失敗：檔案鎖定')
    await clickKept()
    assert.deepEqual(await args(DELETE), [key(first)])
    await click('返回')
    await deleteOnce(first, [key(first), key(first)])
  })

  await test('合法刪除：連按只送一次，保留警告並重讀清單', async () => {
    for (const m of [first, mem('共憶', 'shared', 'a', 's'), mem('全憶', 'global', 'a', 'g')]) {
      await openWith(m)
      await reply(PREVIEW, preview(m.title, { isGlobal: m.syncScope === 'global', recoverableByGit: false }))
      await hold(DELETE)
      await show(m)
      await clickTwice(ASK)
      await see('無法由 git 完整復原')
      assert.deepEqual(await args(PREVIEW), [key(m)])
      assert.equal((await modal()).includes('這是全域記憶'), m.syncScope === 'global')
      const before = await calls(LIST)
      await clickTwice(CONFIRM)
      await heldCount(DELETE, 1)
      assert.equal(await disabled('刪除中…'), true)
      await forceClick('刪除中…')
      assert.deepEqual(await args(DELETE), [key(m)])
      await reply(LIST, [])
      await release(DELETE, 0, { deletedFile: 'x.md', warnings: ['索引未更新'] })
      await see(`已刪除「${m.title}」（x.md）。 ⚠ 索引未更新`)
      await see('記憶庫尚無已同步記憶')
      assert.equal(await calls(LIST), before + 1)
      assert.equal(await modal(), '')
    }
  })

  await test('刪除送出後改開乙：不關閉乙、不影響乙，結果註明屬於甲', async () => {
    const second = mem('乙憶', 'project', 'b', 'same')
    for (const [finish, message, reads] of [
      [() => release(DELETE, 0, { deletedFile: '甲憶.md', warnings: ['索引未更新'] }), '已刪除「甲憶」（甲憶.md）。 ⚠ 索引未更新', 1],
      [() => releaseError(DELETE, 0, '檔案鎖定'), '刪除「甲憶」失敗：檔案鎖定', 0],
    ]) {
      await openWith(first, second)
      await reply(PREVIEW, preview('甲憶'))
      await hold(DELETE)
      await show(first)
      await click(ASK)
      await click(CONFIRM)
      await closeModal()
      await show(second)
      const before = await calls(LIST)
      await forceClick(ASK)
      assert.deepEqual(await args(PREVIEW), [key(first)])
      await finish()
      await see(message)
      await settle()
      assert.match(await modal(), /乙憶/)
      assert.doesNotMatch(await modal(), /檔案鎖定/)
      assert.equal(await calls(LIST), before + reads)
      await deleteOnce(second, [key(first), key(second)])
    }
  })

  await test('升級送出後改開乙或關閉：不關閉乙，成功不誤報為失敗', async () => {
    const second = mem('乙憶', 'project', 'b', 'same')
    for (const reopen of [true, false]) {
      await openWith(first, second)
      await hold(PROMOTE)
      await show(first)
      await click('升級為共用')
      await click('確認升級')
      await heldCount(PROMOTE, 1)
      await closeModal()
      if (reopen) await show(second)
      await release(PROMOTE, 0, { warnings: [] })
      await see('已將「甲憶」升級為共用記憶')
      await settle()
      assert.equal((await modal()).includes('乙憶'), reopen)
      assert.deepEqual(await args(PROMOTE), [{ projectId: 'a', memoryId: 'same' }])
    }
  })

  await test('升級連按只送一次', async () => {
    await openWith(first)
    await hold(PROMOTE)
    await show(first)
    await click('升級為共用')
    await clickTwice('確認升級')
    await settle()
    assert.deepEqual(await args(PROMOTE), [{ projectId: 'a', memoryId: 'same' }])
  })
}

// ── 引導式執行：以送出的 projectId 與次數驗收 ────────────
async function bridgeTests() {
  const GET = 'get_bridge_run'
  const START = 'start_bridge_run'
  const ADVANCE = 'advance_bridge_run'
  const CANCEL = 'cancel_bridge_run'
  const LABEL = { [START]: '▶ 開始流程', [ADVANCE]: '✅ AI 已完成，讀取結果並推進', [CANCEL]: '中止' }
  const flow = (projectId, over = {}) => ({
    id: `r-${projectId}`, projectId, projectPath: `C:/${projectId}`, workflowId: 'feature-dev', workflowName: '功能開發',
    task: `任務-${projectId}`, currentStep: 0, status: 'awaitingResult', createdAt: '', updatedAt: '',
    steps: [{ id: 's1', name: '分析', instruction: '指示', status: 'active', result: null }], ...over,
  })
  const projects = [['a', '甲專案'], ['b', '乙專案']].map(([id, name]) =>
    ({ id, name, path: `C:/${id}`, isGitRepo: true, pathExists: true, initialized: true }))
  const projectSetup = `window.__handlers.list_projects = () => (${JSON.stringify(projects)});`
  /** 進頁後預設選甲，甲的查詢保持未完成 */
  const openHeld = async () => {
    await open('/run', `${projectSetup} window.__hold('${GET}')`)
    await heldCount(GET, 1)
    await run('void (window.__kept = null)')
  }
  const openWith = async (value) => {
    await open('/run', `${projectSetup} window.__handlers['${GET}'] = () => (${JSON.stringify(value)})`)
    await see(value ? value.task : LABEL[START])
    await run('void (window.__kept = null)')
  }
  const fill = (task) => run(`{ const t = document.querySelector('textarea'); if (t) { t.value = ${JSON.stringify(task)}; t.dispatchEvent(new Event('input')) } }`)
  const sent = async () => ({ start: await args(START), advance: await args(ADVANCE), cancel: await args(CANCEL) })
  const none = { start: [], advance: [], cancel: [] }
  /** 三種操作都強按一次，不應多送 */
  const assertInert = async (expected = none) => {
    await fill('誤送')
    for (const label of Object.values(LABEL)) await forceClick(label)
    assert.deepEqual(await sent(), expected)
  }

  await test('初始化查甲未回即切到乙：乙先空、甲遲到，不可對乙推進或中止', async () => {
    for (const late of [() => release(GET, 0, flow('a')), () => releaseError(GET, 0, '甲的錯誤')]) {
      await openHeld()
      await select('乙專案')
      await heldCount(GET, 2)
      await release(GET, 1, null)
      await late()
      await settle()
      for (const cmd of [ADVANCE, CANCEL]) await forceClick(LABEL[cmd])
      assert.deepEqual(await sent(), none)
      assert.doesNotMatch(await text(), /任務-a|甲的錯誤/)
      await reply(START, flow('b'))
      await fill('乙任務')
      await clickTwice(LABEL[START])
      await see('任務-b')
      assert.deepEqual(await sent(), { ...none, start: [{ projectId: 'b', workflowId: 'feature-dev', task: '乙任務' }] })
    }
  })

  await test('甲乙甲反序回應：只採用最後一次查詢，操作送往甲一次', async () => {
    await openHeld()
    await select('乙專案')
    await select('甲專案')
    await heldCount(GET, 3)
    await release(GET, 2, flow('a', { task: '任務-新' }))
    await see('任務-新')
    await release(GET, 0, flow('a', { task: '任務-舊' }))
    await release(GET, 1, flow('b'))
    await settle()
    assert.doesNotMatch(await text(), /任務-舊|任務-b/)
    await reply(ADVANCE, flow('a', { task: '任務-推進後' }))
    await click(LABEL[ADVANCE])
    await see('任務-推進後')
    assert.deepEqual(await sent(), { ...none, advance: [{ projectId: 'a' }] })
  })

  await test('查詢未回或失敗時不可新建；重新讀取成功後恢復', async () => {
    await openHeld()
    await reply(START, flow('a'))
    await assertInert()
    await releaseError(GET, 0, '讀取失敗')
    await see('讀取失敗')
    await assertInert()
    await reply(GET, null)
    await click('重新讀取')
    await gone('讀取失敗')
    await fill('甲任務')
    await click(LABEL[START])
    await see('任務-a')
    assert.deepEqual(await sent(), { ...none, start: [{ projectId: 'a', workflowId: 'feature-dev', task: '甲任務' }] })
  })

  await test('清空選取後，先前的推進與中止不可再用', async () => {
    for (const cmd of [ADVANCE, CANCEL]) {
      await openWith(flow('a'))
      await keep(LABEL[cmd])
      await select('請選擇專案…')
      await gone('任務-a')
      await clickKept()
      assert.deepEqual(await sent(), none)
    }
  })

  await test('切換後乙的查詢未回：先前的推進與中止不可送往乙', async () => {
    for (const cmd of [ADVANCE, CANCEL]) {
      await openWith(flow('a'))
      await hold(GET)
      await keep(LABEL[cmd])
      await select('乙專案')
      await heldCount(GET, 1)
      await clickKept()
      await assertInert()
    }
  })

  await test('等待專案清單時已選乙：初始化不改回預設專案', async () => {
    // App 與本頁各查一次專案清單；其中一次先回即有選項可選
    await open('/run', `window.__hold('list_projects')
      window.__handlers['${GET}'] = ({ projectId }) => (projectId === 'b' ? ${JSON.stringify(flow('b'))} : ${JSON.stringify(flow('a'))})`,
    `window.__held.list_projects.length === 2`)
    await release('list_projects', 0, projects)
    await select('乙專案')
    await see('任務-b')
    await release('list_projects', 1, projects)
    await settle()
    assert.equal(await run(`document.querySelector('select').selectedOptions[0].textContent`), '乙專案')
    assert.match(await text(), /任務-b/)
    assert.deepEqual(await args(GET), [{ projectId: 'b' }])
  })

  for (const [cmd, name, initial, done] of [
    [START, '開始', null, flow('a')], [ADVANCE, '推進', flow('a'), flow('a')], [CANCEL, '中止', flow('a'), null],
  ]) {
    const expected = { projectId: 'a', ...(cmd === START && { workflowId: 'feature-dev', task: '甲任務' }) }
    const field = { [START]: 'start', [ADVANCE]: 'advance', [CANCEL]: 'cancel' }[cmd]
    const begin = async () => {
      await openWith(initial)
      if (cmd === START) await fill('甲任務')
      await hold(cmd)
    }

    await test(`${name}連按只送一次`, async () => {
      await begin()
      await clickTwice(LABEL[cmd])
      await settle()
      assert.deepEqual(await sent(), { ...none, [field]: [expected] })
    })

    await test(`${name}送出後切到乙：結果註明屬於甲，不影響乙`, async () => {
      for (const [finish, message] of [
        [() => release(cmd, 0, done), `「甲專案」的流程${name}已完成`],
        [() => releaseError(cmd, 0, '寫入失敗'), `「甲專案」的流程${name}失敗：寫入失敗`],
      ]) {
        await begin()
        await click(LABEL[cmd])
        await heldCount(cmd, 1)
        const once = { ...none, [field]: [expected] }
        assert.deepEqual(await sent(), once)
        const locked = (await pressDown('select')) === 'a'
        await reply(GET, flow('b'))
        await select('乙專案')
        await see('任務-b')
        await assertInert(once)
        assert.equal(locked, true)
        await finish()
        await see(message)
        assert.match(await text(), /任務-b/)
        assert.doesNotMatch(await text(), /任務-a/)
        await reply(ADVANCE, flow('b', { task: '任務-b2' }))
        await click(LABEL[ADVANCE])
        await see('任務-b2')
        await gone(message)
        assert.deepEqual((await args(ADVANCE)).at(-1), { projectId: 'b' })
      }
    })

    await test(`${name}送出後切走再切回甲：完成後重讀，不沿用途中的舊狀態`, async () => {
      await begin()
      await click(LABEL[cmd])
      await heldCount(cmd, 1)
      await hold(GET)
      await select('乙專案')
      await select('甲專案')
      await heldCount(GET, 2)
      await release(GET, 1, flow('a', { task: '任務-途中' }))
      await settle()
      await assertInert({ ...none, [field]: [expected] })
      await release(cmd, 0, done)
      await heldCount(GET, 3)
      await assertInert({ ...none, [field]: [expected] })
      await release(GET, 2, flow('a', { task: '任務-最新' }))
      await see('任務-最新')
      assert.doesNotMatch(await text(), /任務-途中/)
    })
  }

  await test('推進與中止失敗保留流程可重試；完成後可重設並開始新流程', async () => {
    await openWith(flow('a'))
    for (const cmd of [ADVANCE, CANCEL]) {
      await fail(cmd, '暫時失敗')
      await click(LABEL[cmd])
      await see('暫時失敗')
      assert.match(await text(), /任務-a/)
    }
    await reply(ADVANCE, flow('a', { status: 'done' }))
    await click(LABEL[ADVANCE])
    await see('流程完成')
    await gone('暫時失敗')
    await click('開始新流程')
    await fail(START, '無法建立')
    await fill('再來')
    await click(LABEL[START])
    await see('無法建立')
    await reply(START, flow('a', { task: '任務-再來' }))
    await click(LABEL[START])
    await see('任務-再來')
    await reply(CANCEL, null)
    await click(LABEL[CANCEL])
    await gone('任務-再來')
    const again = { projectId: 'a', workflowId: 'feature-dev', task: '再來' }
    const a = { projectId: 'a' }
    assert.deepEqual(await sent(), { start: [again, again], advance: [a, a], cancel: [a, a] })
  })

  // ── 選取值須在可選清單內（只列已初始化專案）──
  const uninitialized = (id) => projects.map((p) => (p.id === id ? { ...p, initialized: false } : p))
  const removed = (id) => projects.filter((p) => p.id !== id)
  const selection = () => run(`(({ selectedIndex, value }) => ({ selectedIndex, value }))(document.querySelector('select'))`)
  /** 在儀表板點選專案卡片（name 為空則不點），再由側欄進本頁；甲乙的流程由 flows 決定 */
  const fromDashboard = async (list, name, flows) => {
    await open('/dashboard', `window.__handlers.list_projects = () => (${JSON.stringify(list)})
      window.__handlers['${GET}'] = ({ projectId }) => (${JSON.stringify(flows)})[projectId]`)
    await see('甲專案')
    if (name) await run(`[...document.querySelectorAll('.card-hover')].find((c) => c.textContent.includes(${JSON.stringify(name)})).click()`)
    await nav('引導式執行')
    await settle()
    await run('void (window.__kept = null)')
  }
  /** 手動改選乙後，推進只送往乙一次 */
  const useB = async (before = none) => {
    await reply(ADVANCE, flow('b', { task: '任務-b2' }))
    await select('乙專案')
    await see('任務-b')
    await click(LABEL[ADVANCE])
    await see('任務-b2')
    assert.deepEqual(await sent(), { ...before, advance: [...before.advance, { projectId: 'b' }] })
  }

  await test('從儀表板帶入未初始化的甲：不查詢也不可開始；手動選乙後只送往乙', async () => {
    await fromDashboard(uninitialized('a'), '甲專案', { a: null, b: null })
    await hold(START)
    const { selectedIndex } = await selection()
    await fill('測試')
    await forceClick(LABEL[START])
    // 停在提示選項（0），不自動改選乙
    assert.deepEqual({ selectedIndex, queried: await args(GET), ...(await sent()) }, { selectedIndex: 0, queried: [], ...none })
    await see('「甲專案」目前無法執行流程')
    await select('乙專案')
    await gone('目前無法執行流程')
    await fill('乙任務')
    await click(LABEL[START])
    await heldCount(START, 1)
    assert.deepEqual(await sent(), { ...none, start: [{ projectId: 'b', workflowId: 'feature-dev', task: '乙任務' }] })
    assert.deepEqual(await args(GET), [{ projectId: 'b' }])
  })

  await test('帶入未初始化的甲且甲已有流程：不顯示，推進與中止零次', async () => {
    await fromDashboard(uninitialized('a'), '甲專案', { a: flow('a'), b: flow('b') })
    await assertInert()
    assert.doesNotMatch(await text(), /任務-a/)
    await useB()
  })

  await test('無可選專案：不論有無帶入，三種操作都零次', async () => {
    for (const name of ['甲專案', null]) {
      await fromDashboard([{ ...projects[0], initialized: false }], name, { a: flow('a') })
      await assertInert()
      assert.deepEqual(await args(GET), [])
    }
  })

  await test('正常帶入乙即選乙；沒有帶入則預設第一個已初始化專案', async () => {
    for (const [list, name, id] of [[projects, '乙專案', 'b'], [projects, null, 'a'], [uninitialized('a'), null, 'b']]) {
      await fromDashboard(list, name, { a: flow('a'), b: flow('b') })
      await see(`任務-${id}`)
      assert.equal((await selection()).value, id)
      assert.deepEqual(await args(GET), [{ projectId: id }])
      await reply(ADVANCE, flow(id))
      await click(LABEL[ADVANCE])
      await settle()
      assert.deepEqual(await sent(), { ...none, advance: [{ projectId: id }] })
    }
  })

  /** 選甲後，第二次專案清單查詢仍未回；以 release('list_projects', 1, …) 更新清單 */
  const openUpdatable = async () => {
    await open('/run', `window.__hold('list_projects'); window.__hold('${GET}')`, `window.__held.list_projects.length === 2`)
    await release('list_projects', 0, projects)
    await select('甲專案')
    await heldCount(GET, 1)
    await run('void (window.__kept = null)')
  }
  for (const [how, next] of [['消失', removed('a')], ['失去初始化資格', uninitialized('a')]]) {
    await test(`查詢途中選項${how}：遲到的成功與失敗都不恢復操作`, async () => {
      for (const late of [() => release(GET, 0, flow('a')), () => release(GET, 0, null), () => releaseError(GET, 0, '甲的錯誤')]) {
        await openUpdatable()
        await release('list_projects', 1, next)
        await settle()
        await late()
        await assertInert()
        assert.doesNotMatch(await text(), /任務-a|甲的錯誤/)
        assert.equal((await selection()).selectedIndex, 0)
        await reply(GET, flow('b'))
        await useB()
      }
    })

    await test(`載入後選項${how}：清除舊流程，保留的按鈕也送不出去`, async () => {
      for (const [cmd, value] of [[START, null], [ADVANCE, flow('a')], [CANCEL, flow('a')]]) {
        await openUpdatable()
        await release(GET, 0, value)
        await see(LABEL[cmd])
        await fill('甲任務')
        await settle()
        await keep(LABEL[cmd])
        await release('list_projects', 1, next)
        await settle()
        await clickKept()
        await assertInert()
        assert.doesNotMatch(await text(), /任務-a/)
        await see('目前無法執行流程')
        await reply(GET, flow('b'))
        await useB()
      }
    })

    await test(`操作送出後選項${how}：結果仍註明屬於甲，不稱取消，之後不可再送`, async () => {
      for (const [cmd, name, value, field] of [[START, '開始', null, 'start'], [ADVANCE, '推進', flow('a'), 'advance'], [CANCEL, '中止', flow('a'), 'cancel']]) {
        for (const [finish, outcome] of [[() => release(cmd, 0, flow('a')), '已完成'], [() => releaseError(cmd, 0, '寫入失敗'), '失敗：寫入失敗']]) {
          await openUpdatable()
          await release(GET, 0, value)
          await see(LABEL[cmd])
          await fill('甲任務')
          await hold(cmd)
          await click(LABEL[cmd])
          await heldCount(cmd, 1)
          const once = await sent()
          assert.equal(once[field].length, 1)
          assert.equal(once[field][0].projectId, 'a')
          await release('list_projects', 1, next)
          await settle()
          await assertInert(once)
          assert.doesNotMatch(await text(), /取消/)
          await finish()
          await see(`「甲專案」的流程${name}${outcome}`)
          await assertInert(once)
          assert.doesNotMatch(await text(), /任務-a|切換前/)
          await reply(GET, flow('b'))
          await useB(once)
        }
      }
    })
  }
}

// ── 灰名單：以送出的 projectId、完整鍵與次數驗收 ─────────
async function greylistTests() {
  const LIST = 'list_blocked_greylist'
  const REMOVE = 'remove_greylist_entries'
  const entry = (name, over = {}) => ({
    filePath: `${name}.md`, ruleLabel: `規則-${name}`, valueDigest: `摘要-${name}`, masked: `${name}***`,
    scope: 'value', sourceItemId: 'i', sourceCreatedAt: '', createdAt: '2026-12-25T00:00:00Z', ...over,
  })
  const data = (...entries) => ({ version: 1, entries })
  const sentFor = (projectId, e) => ({ projectId, keys: [{ filePath: e.filePath, ruleLabel: e.ruleLabel, valueDigest: e.valueDigest }] })
  const toggle = (state) => run(`document.querySelector('details').open = ${state}`)
  /** 展開灰名單，預設選甲，甲的查詢保持未完成 */
  const openHeld = async () => {
    await open('/review', `window.__hold('${LIST}')`)
    await run('void (window.__kept = null)')
    await until(() => run(`!!document.querySelector('details')`), '灰名單區')
    await toggle(true)
    await heldCount(LIST, 1)
  }
  const showA = async (...entries) => {
    await openHeld()
    await release(LIST, 0, data(...entries))
    await see(entries[0].ruleLabel)
  }
  const A = entry('甲')
  const B = entry('乙')

  await test('灰名單甲未回即切到乙：乙先空、甲遲到，乙不顯示甲且零解除', async () => {
    for (const late of [() => release(LIST, 0, data(A)), () => releaseError(LIST, 0, '甲的錯誤')]) {
      await openHeld()
      await select('乙專案')
      await heldCount(LIST, 2)
      await release(LIST, 1, data())
      await late()
      await forceClick('解除')
      assert.deepEqual(await args(REMOVE), [])
      assert.doesNotMatch(await text(), /規則-甲|甲的錯誤/)
      await see('尚無靜音項')
    }
  })

  await test('甲先回、乙後回：等待期間不顯示甲；乙回來後解除送往乙一次', async () => {
    await openHeld()
    await select('乙專案')
    await heldCount(LIST, 2)
    await release(LIST, 0, data(A))
    await forceClick('解除')
    assert.deepEqual(await args(REMOVE), [])
    assert.doesNotMatch(await text(), /規則-甲|尚無靜音項/)
    await release(LIST, 1, data(B))
    await see('規則-乙')
    await reply(REMOVE, 1)
    await click('解除')
    await heldCount(LIST, 3)
    assert.deepEqual(await args(REMOVE), [sentFor('b', B)])
    assert.equal((await args(LIST)).at(-1).projectId, 'b')
  })

  await test('兩專案有相同鍵：甲的舊按鈕在切換前後都不能解除乙的項目', async () => {
    await showA(A)
    await keep('解除')
    await select('乙專案')
    await heldCount(LIST, 2)
    await clickKept()
    await release(LIST, 1, data(A))
    await see('規則-甲')
    await clickKept()
    assert.deepEqual(await args(REMOVE), [])
    await reply(REMOVE, 1)
    await click('解除')
    await heldCount(LIST, 3)
    assert.deepEqual(await args(REMOVE), [sentFor('b', A)])
  })

  await test('讀取失敗保留警示且零解除；收合重開後重讀恢復', async () => {
    await showA(A)
    await keep('解除')
    await select('乙專案')
    await heldCount(LIST, 2)
    await releaseError(LIST, 1, '檔案損毀')
    await see('灰名單讀取失敗，靜音效果已暫停（該值會重新出卡）：檔案損毀')
    await clickKept()
    assert.deepEqual(await args(REMOVE), [])
    await toggle(false)
    await settle()
    await toggle(true)
    await heldCount(LIST, 3)
    await toggle(false)
    await settle()
    await toggle(true)
    await heldCount(LIST, 4)
    await release(LIST, 3, data(B))
    await see('規則-乙')
    await release(LIST, 2, data(A))
    await settle()
    assert.doesNotMatch(await text(), /規則-甲|檔案損毀/)
    await reply(REMOVE, 1)
    await click('解除')
    await heldCount(LIST, 5)
    assert.deepEqual(await args(REMOVE), [sentFor('b', B)])
  })

  await test('專案清單未回時重複展開：較早的錯誤不蓋掉新結果', async () => {
    await open('/review', `window.__handlers['${LIST}'] = () => (${JSON.stringify(data(A))})`)
    await until(() => run(`!!document.querySelector('details')`), '灰名單區')
    await hold('list_projects')
    await toggle(true)
    await heldCount('list_projects', 1)
    await toggle(false)
    await settle()
    await toggle(true)
    await heldCount('list_projects', 2)
    await release('list_projects', 1, [{ id: 'a', name: '甲專案' }])
    await see('規則-甲')
    await releaseError('list_projects', 0, '過期錯誤')
    await settle()
    assert.match(await text(), /規則-甲/)
    assert.doesNotMatch(await text(), /過期錯誤/)
  })

  await test('合法解除：連按只送一次完整鍵，成功後重讀；失敗不誤報為讀取失敗並可重試', async () => {
    const noFile = entry('甲', { filePath: null })
    await showA(noFile, B)
    await hold(REMOVE)
    await clickTwice('解除')
    await settle()
    assert.deepEqual(await args(REMOVE), [sentFor('a', noFile)])
    assert.equal(await pressDown('details select'), 'a')
    await forceClick('解除')
    assert.deepEqual(await args(REMOVE), [sentFor('a', noFile)])
    await releaseError(REMOVE, 0, '寫入失敗')
    await heldCount(LIST, 2)
    await release(LIST, 1, data(noFile, B))
    await see('寫入失敗')
    assert.doesNotMatch(await text(), /靜音效果已暫停/)
    await reply(REMOVE, 1)
    await click('解除')
    await heldCount(LIST, 3)
    await release(LIST, 2, data(B))
    await see('規則-乙')
    await gone('規則-甲')
    await gone('寫入失敗')
    assert.deepEqual(await args(REMOVE), [sentFor('a', noFile), sentFor('a', noFile)])
    assert.equal(await pressDown('details select'), 'b', '對照：未鎖定時同一按鍵可改選')
  })

  await test('專案清單讀取失敗後，收合重開即恢復', async () => {
    await open('/review', `window.__handlers['${LIST}'] = () => (${JSON.stringify(data(A))})`)
    await until(() => run(`!!document.querySelector('details')`), '灰名單區')
    await fail('list_projects', '清單失敗')
    await toggle(true)
    await see('清單失敗')
    await toggle(false)
    await settle()
    await reply('list_projects', [{ id: 'a', name: '甲專案' }])
    await toggle(true)
    await see('規則-甲')
    await gone('清單失敗')
  })

  await test('封鎖卡靜音後：灰名單選在同專案才重讀', async () => {
    const hit = { filePath: '卡.md', ruleLabel: '規則', valueDigest: '摘要', masked: '***' }
    const card = {
      id: 'k', projectId: 'a', itemType: 'blocked', category: '', title: '封鎖卡', content: '命中', risk: 'high', status: 'pending',
      syncTargets: [], syncScope: 'project', sourcePendingFile: null, blockedHits: [hit], createdAt: '', reviewedAt: null,
    }
    for (const [project, reads] of [['甲專案', ['a', 'a']], ['乙專案', ['a', 'b']]]) {
      await open('/review', `window.__handlers.list_review_items = () => [${JSON.stringify(card)}]
        window.__handlers['plugin:dialog|message'] = () => 'Yes'
        window.__handlers['${LIST}'] = () => (${JSON.stringify(data(A))})`)
      await see('封鎖卡')
      await toggle(true)
      await see('規則-甲')
      if (project === '乙專案') await select(project)
      await settle()
      await reply('list_review_items', [])
      await click('🔕 誤判，不再提醒')
      await click('🔕 靜音勾選值')
      await gone('封鎖卡')
      await settle()
      const { masked, ...key } = hit
      assert.deepEqual(await args('discard_blocked_as_false_positive'), [{ projectId: 'a', itemId: 'k', selected: [key] }])
      assert.deepEqual((await args(LIST)).map((c) => c.projectId), reads)
    }
  })

  await test('解除送出後切到乙：結果註明屬於甲，不影響乙', async () => {
    for (const [finish, message] of [
      [() => release(REMOVE, 0, 1), '「甲專案」的靜音項已解除'],
      [() => releaseError(REMOVE, 0, '寫入失敗'), '「甲專案」的靜音項解除失敗：寫入失敗'],
    ]) {
      await showA(A)
      await hold(REMOVE)
      await click('解除')
      await select('乙專案')
      await heldCount(LIST, 2)
      await release(LIST, 1, data(B))
      await see('規則-乙')
      await forceClick('解除')
      assert.deepEqual(await args(REMOVE), [sentFor('a', A)])
      await finish()
      await see(message)
      assert.match(await text(), /規則-乙/)
      assert.equal(await calls(LIST), 2)
      await reply(REMOVE, 1)
      await click('解除')
      await heldCount(LIST, 3)
      await gone(message)
      assert.deepEqual(await args(REMOVE), [sentFor('a', A), sentFor('b', B)])
    }
  })

  await test('解除送出後切走再切回甲：完成後重讀，不沿用途中的舊清單', async () => {
    await showA(A, B)
    await hold(REMOVE)
    await click('解除')
    await select('乙專案')
    await select('甲專案')
    await heldCount(LIST, 3)
    await release(LIST, 2, data(A, B))
    await forceClick('解除')
    await release(REMOVE, 0, 1)
    await heldCount(LIST, 4)
    await forceClick('解除')
    assert.deepEqual(await args(REMOVE), [sentFor('a', A)])
    await release(LIST, 3, data(B))
    await see('規則-乙')
    assert.doesNotMatch(await text(), /規則-甲/)
  })
}

// ── 知識匯入：以送出的完整參數、次數與表單內容驗收 ───────
async function ingestTests() {
  const DRAFT = 'ingest_wiki_page'
  const LIST = 'list_review_items'
  const projects = [['a', '甲專案'], ['b', '乙專案']].map(([id, name]) => ({ id, name, path: `C:/${id}`, isGitRepo: true, pathExists: true, initialized: true, vaultFolder: `folder-${id}` }))
  const INPUT = { projectId: 'a', layer: 'folder-a', pageType: 'concept', title: '標題一', content: '內容一' }
  /** 表單五欄目前的值；下拉依頁面順序為專案、歸層、型別 */
  const form = () => run(`(() => {
    const [projectId, layer, pageType] = [...document.querySelectorAll('select')].map((s) => s.value)
    return { projectId, layer, pageType, title: document.querySelector('input').value, content: document.querySelector('textarea').value }
  })()`)
  const type = (selector, value) => run(`{ const e = document.querySelector('${selector}'); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input')) }`)
  const pick = (index, value) => run(`{ const s = document.querySelectorAll('select')[${index}]; s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change')) }`)
  const openForm = async () => {
    await open('/ingest', `window.__handlers.list_projects = () => (${JSON.stringify(projects)})`, `document.querySelectorAll('option').length > 8`)
    await pick(0, 'a')
    await type('input', INPUT.title)
    await type('textarea', INPUT.content)
    assert.deepEqual(await form(), INPUT)
  }
  const send = async () => {
    await hold(DRAFT)
    await click('建立草稿')
    await heldCount(DRAFT, 1)
  }

  await test('建立草稿成功且未再輸入：清空標題與內容、保留目標，並刷新清單', async () => {
    await openForm()
    const listed = await calls(LIST)
    await reply(LIST, [{ id: 'w', itemType: 'wiki', status: 'pending', category: 'concept', syncTargets: ['folder-a'], title: '清單中的草稿', content: '' }])
    await send()
    await release(DRAFT, 0, {})
    await see('已建立草稿「標題一」')
    await see('清單中的草稿')
    assert.deepEqual(await form(), { ...INPUT, title: '', content: '' })
    assert.deepEqual([await args(DRAFT), await calls(LIST) - listed], [[INPUT], 1])
  })

  for (const [what, change, expected] of [
    ['標題', () => type('input', '標題二'), { title: '標題二' }],
    ['內容', () => type('textarea', '內容二'), { content: '內容二' }],
    ['專案', () => pick(0, 'b'), { projectId: 'b', layer: 'folder-b' }],
    ['歸層', () => pick(1, 'shared'), { layer: 'shared' }],
    ['型別', () => pick(2, 'adr'), { pageType: 'adr' }],
  ]) {
    await test(`建立草稿送出後改了${what}：成功與失敗都不清空表單，提示用送出的標題`, async () => {
      for (const [finish, message] of [[() => release(DRAFT, 0, {}), '已建立草稿「標題一」'], [() => releaseError(DRAFT, 0, '寫入失敗'), '寫入失敗']]) {
        await openForm()
        await send()
        await change()
        await finish()
        await see(message)
        await settle()
        assert.deepEqual(await form(), { ...INPUT, ...expected })
        assert.deepEqual(await args(DRAFT), [INPUT])
        // 保留的輸入可再送出一次，內容為新的
        await click('建立草稿')
        await heldCount(DRAFT, 2)
        assert.deepEqual(await args(DRAFT), [INPUT, { ...INPUT, ...expected }])
      }
    })
  }

  await test('建立草稿失敗保留輸入，可原樣重試', async () => {
    await openForm()
    await fail(DRAFT, '寫入失敗')
    await click('建立草稿')
    await see('寫入失敗')
    assert.deepEqual(await form(), INPUT)
    await reply(DRAFT, {})
    await click('建立草稿')
    await see('已建立草稿「標題一」')
    assert.deepEqual(await args(DRAFT), [INPUT, INPUT])
  })

  await test('建立草稿連按只送一次', async () => {
    await openForm()
    await hold(DRAFT)
    await clickTwice('建立草稿')
    await settle()
    await forceClick('建立中…')
    assert.deepEqual(await args(DRAFT), [INPUT])
  })

  // ── 從檔案匯入：選檔視窗以延後回應模擬 ──
  const IMPORT = 'ingest_wiki_from_file'
  const OPEN = 'plugin:dialog|open'
  const PICK = '從檔案匯入…'
  const FILE = 'C:/files/筆記.md'
  const TARGET = { projectId: 'a', layer: 'folder-a', pageType: 'concept' }
  const locked = () => run(`[...document.querySelectorAll('select')].map((s) => s.disabled)`)
  const openPicker = async () => {
    await openForm()
    await reply(IMPORT, { title: '筆記' })
    await hold(OPEN)
    await click(PICK)
    await heldCount(OPEN, 1)
  }
  /** 選檔流程已結束，三個目標欄與按鈕恢復可用 */
  const assertUnlocked = async () => {
    await until(async () => !(await disabled(PICK)), '匯入按鈕恢復')
    assert.deepEqual(await locked(), [false, false, false])
  }
  /** 選檔重新成功一次，且只匯入到目前表單的目標 */
  const importsOnce = async (target) => {
    await reply(OPEN, FILE)
    await click(PICK)
    await see('已從檔案建立草稿「筆記」')
    assert.deepEqual(await args(IMPORT), [{ ...target, filePath: FILE }])
  }

  await test('從檔案匯入：等待選檔時鎖定目標與按鈕；確認後只匯入一次，參數為開啟時的目標', async () => {
    await openPicker()
    assert.deepEqual(await locked(), [true, true, true])
    assert.deepEqual([await disabled('建立草稿'), await disabled(PICK), await disabled('掃描 sources/clips')], [true, true, true])
    await release(OPEN, 0, FILE)
    await see('已從檔案建立草稿「筆記」')
    await assertUnlocked()
    assert.deepEqual(await args(IMPORT), [{ ...TARGET, filePath: FILE }])
    assert.deepEqual(await form(), INPUT, '標題與內容不受匯入影響')
  })

  await test('從檔案匯入：不指定專案時可匯入 general 與 shared', async () => {
    for (const layer of ['general', 'shared']) {
      await openForm()
      await reply(IMPORT, { title: '筆記' })
      await pick(0, '')
      await pick(1, layer)
      await importsOnce({ projectId: '', layer, pageType: 'concept' })
    }
  })

  await test('從檔案匯入：取消或選檔視窗出錯時零匯入，之後可再匯入', async () => {
    for (const [finish, message] of [[() => release(OPEN, 0, null)], [() => releaseError(OPEN, 0, '選檔失敗'), '選檔失敗']]) {
      await openPicker()
      await finish()
      if (message) await see(message)
      await assertUnlocked()
      assert.deepEqual(await args(IMPORT), [])
      await importsOnce(TARGET)
    }
  })

  for (const [what, change, target] of [
    ['專案', () => pick(0, 'b'), { projectId: 'b', layer: 'folder-b', pageType: 'concept' }],
    ['歸層', () => pick(1, 'shared'), { ...TARGET, layer: 'shared' }],
    ['型別', () => pick(2, 'adr'), { ...TARGET, pageType: 'adr' }],
  ]) {
    await test(`從檔案匯入：等待選檔時${what}被強制改掉，停止並提示重選`, async () => {
      await openPicker()
      await change()
      await release(OPEN, 0, FILE)
      await settle()
      assert.deepEqual(await args(IMPORT), [])
      await see('請確認目標後重新選擇檔案')
      await assertUnlocked()
      await importsOnce(target)
    })
  }

  for (const [what, list] of [
    ['專案被移除', projects.slice(1)],
    ['專案的知識資料夾改變', [{ ...projects[0], vaultFolder: 'folder-new' }, projects[1]]],
  ]) {
    await test(`從檔案匯入：等待選檔時${what}，停止；重選前匯入與建立草稿都送不出`, async () => {
      await openPicker()
      await reply('list_projects', list)
      await release(OPEN, 0, FILE)
      await settle()
      assert.deepEqual(await args(IMPORT), [])
      await see('請確認目標後重新選擇檔案')
      await assertUnlocked()
      await click(PICK)
      await click('建立草稿')
      await see('請重新選擇專案與歸層')
      assert.deepEqual([await args(IMPORT), await args(DRAFT), await calls(OPEN)], [[], [], 1])
      await pick(0, 'b')
      await importsOnce({ projectId: 'b', layer: 'folder-b', pageType: 'concept' })
    })
  }

  await test('從檔案匯入：連按與強制重入只開一次選檔，且與建立草稿互斥', async () => {
    await openForm()
    await hold(OPEN)
    await clickTwice(PICK)
    await settle()
    await forceClick(PICK)
    await forceClick('建立草稿')
    assert.deepEqual([await calls(OPEN), await args(DRAFT)], [1, []])
    // 反向：建立草稿途中不可開選檔
    await openForm()
    await hold(OPEN)
    await send()
    await forceClick(PICK)
    assert.deepEqual([await calls(OPEN), await args(DRAFT)], [0, [INPUT]])
  })

  await test('從檔案匯入：後端失敗顯示原因並恢復，可再匯入', async () => {
    await openPicker()
    await fail(IMPORT, '讀取檔案失敗')
    await release(OPEN, 0, FILE)
    await see('讀取檔案失敗')
    await assertUnlocked()
    await reply(IMPORT, { title: '筆記' })
    await reply(OPEN, FILE)
    await click(PICK)
    await see('已從檔案建立草稿「筆記」')
    assert.deepEqual(await args(IMPORT), Array(2).fill({ ...TARGET, filePath: FILE }))
  })

  await test('從檔案匯入：等待選檔時離開頁面，確認後零匯入', async () => {
    await openPicker()
    await nav('專案管理')
    await release(OPEN, 0, FILE)
    await settle()
    assert.deepEqual(await args(IMPORT), [])
  })
}

// ── 全域設定：變更 vault、部署 doctrine、分發 output styles，以對話框、實際來源與次數驗收 ──
async function configTests() {
  const OPEN = 'plugin:dialog|open', ASK = 'plugin:dialog|message'
  const SET = 'set_vault_path', DEPLOY = 'deploy_global_doctrine', STYLES = 'distribute_output_styles'
  const LABEL = { vault: '選擇 vault 資料夾並套用', deploy: '同步全域 doctrine', styles: '分發 output styles' }
  const ONBOARD = { choose: '選擇 vault 資料夾', deploy: '部署全域 doctrine' }
  const A = 'C:/甲庫', B = 'C:/乙庫'
  const from = (path) => ({ expectedVaultPath: path })
  /** 目前設定的 vault 存於 __vault；套用時改變，與後端相同 */
  const setup = (configured) => `window.__vault = ${JSON.stringify(A)}
    window.__handlers.get_vault_config = () => ({ vaultPath: window.__vault })
    window.__handlers.get_vault_status = () => ({ configured: ${configured}, isGitRepo: true })
    window.__handlers.${SET} = ({ path }) => { window.__vault = path; return { vaultPath: path, looksLikeVault: true, pointerAction: 'replaced', backupMade: true, hasDoctrineSource: true } }
    window.__handlers.${DEPLOY} = () => ({ claudePath: '部署目的地', codexPath: 'x', backupMade: true, warnings: [] })
    window.__handlers.${STYLES} = () => ({ distributed: ['天城'], missingName: [], settingsAction: 'already_set' })`
  const openSettings = async (configured = true) => {
    await open('/settings', setup(configured))
    await see(`目前路徑：${A}`)
  }
  const sent = async () => ({ set: await args(SET), deploy: await args(DEPLOY), styles: await args(STYLES) })
  const none = { set: [], deploy: [], styles: [] }
  const asked = async () => (await args(ASK)).map((a) => a.message)
  const TASKS = [['deploy', DEPLOY, '已部署全域 doctrine'], ['styles', STYLES, '已分發 1 款']]

  const assertIdle = async () => {
    await until(async () => !(await disabled(LABEL.vault)), '按鈕恢復')
    assert.deepEqual([await disabled(LABEL.deploy), await disabled(LABEL.styles)], [false, false])
  }
  /** 三個入口都停用；略過停用直接觸發也不會多開對話框或多送 */
  const assertLocked = async () => {
    const counts = async () => [await calls(OPEN), await calls(ASK), await sent()]
    const before = await counts()
    // 進行中的按鈕會換文字，故依位置取設定頁的三個入口（其餘主要按鈕只有檢查更新）
    const entries = `[...document.querySelectorAll('.card:not(.onboarding-card) button.btn-primary')].filter((b) => !/檢查/.test(b.textContent))`
    assert.deepEqual(await run(`${entries}.map((b) => b.disabled)`), [true, true, true])
    await run(`${entries}.forEach((b) => { b.disabled = false; b.click(); b.disabled = true })`)
    await settle()
    assert.deepEqual(await counts(), before)
  }

  for (const [task, cmd, done] of TASKS) {
    await test(`${LABEL[task]}：確認文字標明來源；連按只問一次、鎖定三個入口，確認後送出該來源一次`, async () => {
      await openSettings()
      await hold(ASK)
      await clickTwice(LABEL[task])
      await settle()
      const messages = await asked()
      assert.equal(messages.length, 1)
      assert.ok(messages[0].includes(`來源：${A}`), messages[0])
      await assertLocked()
      await hold(cmd)
      await release(ASK, 0, 'Yes')
      await heldCount(cmd, 1)
      await assertLocked()
      await release(cmd, 0, task === 'deploy' ? { claudePath: 'x', codexPath: 'y', backupMade: false, warnings: [] } : { distributed: ['天城'], missingName: [], settingsAction: 'already_set' })
      await see(done)
      await assertIdle()
      assert.deepEqual(await sent(), { ...none, [task]: [from(A)] })
    })

    await test(`${LABEL[task]}：拒絕或對話框出錯時零寫入，之後可重試`, async () => {
      for (const [finish, message] of [[() => release(ASK, 0, 'No')], [() => releaseError(ASK, 0, '對話框失敗'), '對話框失敗']]) {
        await openSettings()
        await hold(ASK)
        await click(LABEL[task])
        await heldCount(ASK, 1)
        await finish()
        if (message) await see(message)
        await assertIdle()
        assert.deepEqual(await sent(), none)
        await reply(ASK, 'Yes')
        await click(LABEL[task])
        await see(done)
        assert.deepEqual(await sent(), { ...none, [task]: [from(A)] })
      }
    })

    await test(`${LABEL[task]}：確認甲時設定已變成乙，仍以甲送出供後端拒絕；重試時改問並送出乙`, async () => {
      await openSettings()
      await hold(ASK)
      await click(LABEL[task])
      await heldCount(ASK, 1)
      await run(`void (window.__vault = ${JSON.stringify(B)})`)
      await fail(cmd, '知識庫來源已變更')
      await release(ASK, 0, 'Yes')
      await see('知識庫來源已變更')
      await see(`目前路徑：${B}`)
      await assertIdle()
      await click(LABEL[task])
      await heldCount(ASK, 2)
      assert.ok((await asked())[1].includes(`來源：${B}`))
      await release(ASK, 1, 'Yes')
      await until(async () => await calls(cmd) === 2, '第二次送出')
      assert.deepEqual(await sent(), { ...none, [task]: [from(A), from(B)] })
    })

    await test(`${LABEL[task]}：確認途中離開再回來仍鎖定，確認後只送一次`, async () => {
      await openSettings()
      await hold(ASK)
      await click(LABEL[task])
      await heldCount(ASK, 1)
      await nav('學習')
      await nav('設定')
      await see(`目前路徑：${A}`)
      await assertLocked()
      await release(ASK, 0, 'Yes')
      await assertIdle()
      assert.deepEqual(await sent(), { ...none, [task]: [from(A)] })
    })
  }

  await test('變更 vault：選擇、套用、確認與部署全程鎖定；一併部署的確認標明新來源並以新來源送出', async () => {
    await openSettings()
    for (const cmd of [OPEN, SET, ASK, DEPLOY]) await hold(cmd)
    await clickTwice(LABEL.vault)
    await settle()
    assert.equal(await calls(OPEN), 1)
    await assertLocked()
    await release(OPEN, 0, B)
    await heldCount(SET, 1)
    await assertLocked()
    await run(`void (window.__vault = ${JSON.stringify(B)})`)
    await release(SET, 0, { vaultPath: B, looksLikeVault: true, pointerAction: 'replaced', backupMade: true, hasDoctrineSource: true })
    await heldCount(ASK, 1)
    assert.ok((await asked())[0].includes(`來源：${B}`), (await asked())[0])
    await assertLocked()
    await release(ASK, 0, 'Yes')
    await heldCount(DEPLOY, 1)
    await assertLocked()
    await release(DEPLOY, 0, { claudePath: '部署目的地', codexPath: 'x', backupMade: true, warnings: [] })
    await see('部署目的地')
    await see('受管區塊')
    await assertIdle()
    assert.deepEqual(await sent(), { set: [{ path: B }], deploy: [from(B)], styles: [] })
  })

  await test('變更 vault：取消或選擇視窗出錯時零寫入，之後可重試', async () => {
    for (const [finish, message] of [[() => release(OPEN, 0, null)], [() => releaseError(OPEN, 0, '選擇失敗'), '設定失敗：選擇失敗']]) {
      await openSettings()
      await hold(OPEN)
      await click(LABEL.vault)
      await heldCount(OPEN, 1)
      await finish()
      if (message) await see(message)
      await assertIdle()
      assert.deepEqual([await sent(), await calls(ASK)], [none, 0])
      await reply(OPEN, B)
      await reply(ASK, 'No')
      await click(LABEL.vault)
      await see(`目前路徑：${B}`)
      await assertIdle()
      assert.deepEqual(await sent(), { ...none, set: [{ path: B }] })
    }
  })

  await test('變更 vault 成功後，部署確認出錯或部署失敗：說明 vault 已設定，不誤稱設定失敗', async () => {
    for (const arrange of [() => fail(ASK, '後續失敗'), async () => { await reply(ASK, 'Yes'); await fail(DEPLOY, '後續失敗') }]) {
      await openSettings()
      await reply(OPEN, B)
      await arrange()
      await click(LABEL.vault)
      await see('vault 已設定，但一併部署全域 doctrine 失敗')
      assert.doesNotMatch(await text(), /設定失敗/)
      await see(`目前路徑：${B}`)
      await assertIdle()
    }
  })

  await test('變更 vault 途中離開再回來仍鎖定，完成後顯示新路徑並以新來源部署', async () => {
    await openSettings()
    await hold(OPEN)
    await reply(ASK, 'No')
    await click(LABEL.vault)
    await heldCount(OPEN, 1)
    await nav('學習')
    await nav('設定')
    await see(`目前路徑：${A}`)
    await assertLocked()
    await release(OPEN, 0, B)
    await see(`目前路徑：${B}`)
    await assertIdle()
    await reply(ASK, 'Yes')
    await click(LABEL.deploy)
    await see('已部署全域 doctrine')
    assert.deepEqual(await sent(), { set: [{ path: B }], deploy: [from(B)], styles: [] })
  })

  await test('首次引導：選擇與部署都與設定頁互斥，連按只送一次，以畫面標明的來源部署', async () => {
    await openSettings(false)
    await hold(OPEN)
    await clickTwice(ONBOARD.choose)
    await settle()
    assert.equal(await calls(OPEN), 1)
    await assertLocked()
    await release(OPEN, 0, B)
    await see(`來源：${B}`)
    await assertIdle()
    await hold(DEPLOY)
    await clickTwice(ONBOARD.deploy)
    await heldCount(DEPLOY, 1)
    await assertLocked()
    await releaseError(DEPLOY, 0, '寫入失敗')
    await see('部署失敗（未寫入）：寫入失敗')
    await click(ONBOARD.deploy)
    await heldCount(DEPLOY, 2)
    await release(DEPLOY, 1, { claudePath: 'x', codexPath: 'y', backupMade: true, warnings: [] })
    await see('✓ 已部署全域 doctrine')
    assert.deepEqual(await sent(), { set: [{ path: B }], deploy: [from(B), from(B)], styles: [] })
  })

  await test('首次引導：設定頁操作途中不可選擇；來源已變更時部署被拒，畫面改標新來源後才可重試', async () => {
    await openSettings(false)
    await hold(ASK)
    await click(LABEL.deploy)
    await heldCount(ASK, 1)
    await forceClick(ONBOARD.choose)
    assert.equal(await calls(OPEN), 0)
    await release(ASK, 0, 'No')
    await assertIdle()
    await reply(OPEN, B)
    await click(ONBOARD.choose)
    await see(`來源：${B}`)
    await run(`void (window.__vault = ${JSON.stringify(A)})`)
    await fail(DEPLOY, '知識庫來源已變更')
    await click(ONBOARD.deploy)
    await see('知識庫來源已變更')
    await see(`來源：${A}`)
    await reply(DEPLOY, { claudePath: 'x', codexPath: 'y', backupMade: true, warnings: [] })
    await click(ONBOARD.deploy)
    await see('✓ 已部署全域 doctrine')
    assert.deepEqual((await sent()).deploy, [from(B), from(A)])
  })
}

// ── 頁面操作 ─────────────────────────────────────────────
async function run(expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result.value
}

/** 重新載入頁面，等啟動流程的技能庫預載發出（或指定的 ready 條件）；setup 於頁面腳本前執行 */
async function open(path, setup = '', ready = `window.__calls('list_library_skills') > 0`) {
  const { identifier } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: setup })
  try {
    await cdp.send('Page.navigate', { url: 'about:blank' })
    await cdp.send('Page.navigate', { url: origin + path })
    await until(() => run(`location.pathname === ${JSON.stringify(path)} && ${ready}`).catch(() => false), '啟動', 15000)
  } finally {
    await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier })
  }
}

/** 由側欄換頁，等目標頁的標題出現才算離開原頁 */
async function nav(label) {
  await run(`[...document.querySelectorAll('nav a')].find((a) => a.textContent.includes(${JSON.stringify(label)})).click()`)
  await until(() => run(`document.querySelector('h1.page-title')?.textContent.startsWith(${JSON.stringify(label)})`), `${label}頁`)
}

function text() { return run('document.body.innerText') }
function see(s) { return until(async () => (await text()).includes(s), `出現「${s}」`) }
function gone(s) { return until(async () => !(await text()).includes(s), `「${s}」消失`) }
function calls(cmd) { return run(`window.__calls(${JSON.stringify(cmd)})`) }
/** 依序列出此指令每次呼叫的參數 */
function args(cmd) { return run(`window.__args(${JSON.stringify(cmd)})`) }
function heldCount(cmd, n) { return until(() => run(`window.__held[${JSON.stringify(cmd)}].length === ${n}`), `${cmd} 第 ${n} 次請求`) }
function reply(cmd, value) { return run(`void (window.__handlers[${JSON.stringify(cmd)}] = () => (${JSON.stringify(value)}))`) }
function fail(cmd, message) { return run(`void (window.__handlers[${JSON.stringify(cmd)}] = () => { throw { message: ${JSON.stringify(message)} } })`) }
/** 之後的呼叫保持未完成，由 release／releaseError 依序號決定結果 */
function hold(cmd) { return run(`window.__hold(${JSON.stringify(cmd)})`) }
function releaseError(cmd, index, message) { return run(`window.__held[${JSON.stringify(cmd)}][${index}].reject({ message: ${JSON.stringify(message)} })`) }
function release(cmd, index, value) { return run(`window.__held[${JSON.stringify(cmd)}][${index}].resolve(${JSON.stringify(value)})`) }

async function click(label) {
  const button = `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)} && !b.disabled)`
  await until(() => run(`!!${button}`), `可按的「${label}」`)
  await run(`${button}.click()`)
}

/** 選擇頁面上含此選項的下拉選單 */
async function select(label) {
  const option = `[...document.querySelectorAll('option')].find((o) => o.textContent.trim() === ${JSON.stringify(label)})`
  await until(() => run(`!!${option}`), `選項「${label}」`)
  await run(`{ const o = ${option}; const s = o.closest('select'); s.value = o.value; s.dispatchEvent(new Event('change')) }`)
}

function button(label) { return `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})` }
/** 等遲到的回應與畫面更新落定，用於確認「沒有發生」 */
function settle() { return new Promise((r) => setTimeout(r, 60)) }
/** 留住目前的按鈕，畫面換掉後仍可觸發 */
function keep(label) { return run(`void (window.__kept = ${button(label)})`) }
/** 略過停用狀態直接觸發，驗證處理函式自身的防護；按鈕已消失則用先前留住的 */
async function forceClick(label) {
  await run(`{ const b = ${button(label)} ?? window.__kept; if (b) { const was = b.disabled; b.disabled = false; b.click(); b.disabled = was } }`)
  await settle()
}
/** 觸發先前留住的按鈕，即使畫面上已有同名的新按鈕 */
async function clickKept() {
  await run(`{ const b = window.__kept; b.disabled = false; b.click() }`)
  await settle()
}
/** 對選單按實體的下方向鍵，傳回之後的值 */
async function pressDown(selector) {
  await run(`document.querySelector('${selector}').focus()`)
  for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 })
  await settle()
  return run(`document.querySelector('${selector}').value`)
}
function clickTwice(label) { return run(`{ const b = ${button(label)}; b.click(); b.click() }`) }
function disabled(label) { return run(`${button(label)}.disabled`) }

async function until(fn, what, ms = 3000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(`逾時：${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}

/** 注入頁面的 IPC 模擬 */
function installTauriMock() {
  const calls = []
  const project = (id, name) => ({ id, name, path: `C:/${id}`, isGitRepo: true, pathExists: true })
  window.__handlers = {
    'plugin:app|version': () => '0.12.0',
    'plugin:updater|check': () => null,
    get_vault_status: () => ({ configured: true, isGitRepo: true }),
    get_vault_config: () => ({ vaultPath: 'C:/test-vault' }),
    list_projects: () => [project('a', '甲專案'), project('b', '乙專案')],
  }
  window.__held = {}
  window.__hold = (cmd) => {
    window.__held[cmd] = []
    window.__handlers[cmd] = () => new Promise((resolve, reject) => { window.__held[cmd].push({ resolve, reject }) })
  }
  window.__args = (cmd) => calls.filter((c) => c.cmd === cmd).map((c) => c.args)
  window.__calls = (cmd) => window.__args(cmd).length
  window.__TAURI_INTERNALS__ = {
    transformCallback: () => 0,
    unregisterCallback: () => {},
    invoke: async (cmd, args) => { calls.push({ cmd, args }); return window.__handlers[cmd] ? window.__handlers[cmd](args) : [] },
  }
}

/** 最小的 CDP 用戶端 */
async function connect(portFile) {
  const [port] = await until(() => {
    const lines = existsSync(portFile) ? readFileSync(portFile, 'utf8').split('\n') : []
    return lines.length > 1 && lines
  }, '瀏覽器啟動', 20000)
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl)
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no })
  const waiting = new Map()
  let id = 0
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data)
    const w = waiting.get(m.id)
    if (!w) return
    waiting.delete(m.id)
    if (m.error) w.reject(new Error(m.error.message))
    else w.resolve(m.result)
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    waiting.set(++id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  return { send, close: () => ws.close() }
}

// ── 效能對照 ─────────────────────────────────────────────
/** 改版前 DiffPreview.vue 的 LCS（m×n 全矩陣）；暖跑一次後取 7 次的中位數 */
function legacyDiffPerf() {
  const legacyDiff = (cur, next) => {
    const m = cur.length, n = next.length
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0))
    for (let i = m - 1; i >= 0; i--)
      for (let j = n - 1; j >= 0; j--)
        dp[i][j] = cur[i] === next[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    const out = []
    let i = 0, j = 0
    while (i < m && j < n) {
      if (cur[i] === next[j]) { out.push(' ' + cur[i]); i++; j++ }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push('-' + cur[i]); i++ }
      else { out.push('+' + next[j]); j++ }
    }
    while (i < m) out.push('-' + cur[i++])
    while (j < n) out.push('+' + next[j++])
    return out
  }
  const lines = (n, tag) => Array.from({ length: n }, (_, i) => `${tag} ${i}`)
  for (const n of [1000, 3000]) {
    const a = lines(n, '行')
    for (const [name, b] of [['replace one', a.with(n / 2, '改')], ['all different', lines(n, '新')]]) {
      const time = () => { const t = performance.now(); legacyDiff(a, b); return performance.now() - t }
      const first = time()
      const runs = Array.from({ length: 7 }, time).sort((x, y) => x - y)
      console.log(`PERF legacy LCS ${n} lines, ${name}: first=${first.toFixed(2)}ms median=${runs[3].toFixed(2)}ms`)
    }
  }
}
