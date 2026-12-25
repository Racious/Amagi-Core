/**
 * test-updater.mjs
 * 更新對話框的離線回歸測試：以模擬的 Tauri 介面執行，不連網、不下載、不安裝、不重啟。
 *
 * Usage: node scripts/test-updater.mjs        狀態、解析與輸出測試
 *        node scripts/test-updater.mjs --ui   另以無頭 Edge／Chrome 測真實畫面
 *          AMAGI_TEST_BROWSER  指定瀏覽器執行檔
 *          AMAGI_TEST_SHOTS    指定既有目錄以存放截圖（未指定則不存）
 */

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { build, createServer } from 'vite'

const root = resolve(fileURLToPath(import.meta.url), '../..')
const work = mkdtempSync(join(tmpdir(), 'amagi-test-updater-'))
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

/** 等候已排入的非同步工作完成 */
const flush = () => new Promise((r) => setTimeout(r, 0))

function deferred() {
  let resolve, reject
  const promise = new Promise((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}

// ── 模擬的 Tauri 外掛（非畫面測試用）────────────────────────
const mocks = {
  '@tauri-apps/plugin-updater': 'export const check = () => globalThis.__tauri.check()',
  '@tauri-apps/plugin-process': 'export const relaunch = () => globalThis.__tauri.relaunch()',
  'test-entry': `
    export { useUpdater } from '/src/composables/useUpdater.ts'
    export { parseUpdateNotes } from '/src/utils/updateNotes.ts'
    import UpdateDialog from '/src/components/UpdateDialog.vue'
    import { createSSRApp } from 'vue'
    import { renderToString } from 'vue/server-renderer'
    export const render = () => renderToString(createSSRApp(UpdateDialog))`,
}
const mockPlugin = {
  name: 'mock-tauri',
  enforce: 'pre',
  resolveId: (id) => (id in mocks ? `\0mock:${id}` : undefined),
  load: (id) => (id.startsWith('\0mock:') ? mocks[id.slice(6)] : undefined),
}

await build({
  root, configFile: false, logLevel: 'error', publicDir: false, cacheDir: join(work, 'vite-ssr'),
  plugins: [mockPlugin, vue()],
  ssr: { noExternal: true },
  build: {
    ssr: true,
    outDir: join(work, 'bundle'),
    rollupOptions: { input: 'test-entry', output: { entryFileNames: 'entry.mjs' } },
  },
})
const bundle = pathToFileURL(join(work, 'bundle/entry.mjs')).href
let launches = 0

/** 模擬一次程式啟動：模組狀態重來，storage 沿用；預設環境為 0.10.0 → 0.11.0 */
async function launch(storage = new Map()) {
  const env = { storage, checks: 0, downloads: 0, relaunches: 0, updates: [] }
  env.make = (version = '0.11.0', over = {}) => {
    const u = {
      currentVersion: '0.10.0', version, body: `## v${version}\n- 說明`, closed: 0,
      close: async () => { u.closed++ },
      downloadAndInstall: async (cb) => { env.downloads++; await env.onDownload?.(cb) },
      ...over,
    }
    env.updates.push(u)
    return u
  }
  env.onCheck = async () => env.make()
  globalThis.__tauri = {
    check: () => { env.checks++; return env.onCheck() },
    relaunch: async () => { env.relaunches++; await env.onRelaunch?.() },
  }
  globalThis.localStorage = {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => { storage.set(k, String(v)) },
    removeItem: (k) => { storage.delete(k) },
  }
  // 查詢字串不同即為全新的模組實例
  const { useUpdater, render } = await import(`${bundle}?launch=${++launches}`)
  env.u = useUpdater()
  env.render = render
  return env
}

/** 啟動並執行靜默檢查，回傳是否彈窗 */
async function autoCheck(storage, version) {
  const env = await launch(storage)
  if (version) env.onCheck = async () => env.make(version)
  await env.u.checkForUpdate(true)
  return env
}

// ── 步驟 1：狀態與版本記憶 ───────────────────────────────
await test('首次啟動彈一次、顯示兩個版本、不下載', async () => {
  const e = await autoCheck()
  assert.equal(e.u.dialogOpen.value, true)
  assert.deepEqual([e.u.currentVersion.value, e.u.newVersion.value], ['0.10.0', '0.11.0'])
  assert.match(e.u.notes.value, /說明/)
  assert.deepEqual([e.checks, e.downloads, e.relaunches], [1, 0, 0])
})

for (const action of ['remindLater', 'dismiss']) {
  await test(`${action} 後重啟再彈，並釋放資源`, async () => {
    const e = await autoCheck()
    e.u[action]()
    assert.equal(e.u.dialogOpen.value, false)
    assert.equal(e.updates[0].closed, 1)
    assert.equal((await autoCheck(e.storage)).u.dialogOpen.value, true)
  })
}

await test('略過後重啟不彈；手動仍彈且不刪紀錄；0.12.0 自動彈', async () => {
  const e = await autoCheck()
  e.u.skipVersion()
  assert.equal(e.u.dialogOpen.value, false)

  const again = await autoCheck(e.storage)
  assert.equal(again.u.dialogOpen.value, false)
  assert.equal(again.updates[0].closed, 1)
  await again.u.checkForUpdate(false)
  assert.equal(again.u.dialogOpen.value, true)

  // 只查看、未選擇就結束程式，略過仍有效
  assert.equal((await autoCheck(e.storage)).u.dialogOpen.value, false)
  assert.equal((await autoCheck(e.storage, '0.12.0')).u.dialogOpen.value, true)
})

for (const action of ['remindLater', 'dismiss']) {
  await test(`已略過的版本手動查看後 ${action} 會恢復提醒，再選略過仍有效`, async () => {
    const e = await autoCheck()
    e.u.skipVersion()
    const manual = await launch(e.storage)
    await manual.u.checkForUpdate(false)
    manual.u[action]()
    const next = await autoCheck(e.storage)
    assert.equal(next.u.dialogOpen.value, true)
    next.u.skipVersion()
    assert.equal((await autoCheck(e.storage)).u.dialogOpen.value, false)
  })

  await test(`${action} 不誤刪其他版本的略過紀錄；對話框關閉後的遲到呼叫不改紀錄`, async () => {
    const e = await autoCheck(new Map([['amagi-skipped-update-version', '0.12.0']]))
    e.u[action]()
    assert.equal((await autoCheck(e.storage, '0.12.0')).u.dialogOpen.value, false)

    const late = await autoCheck()
    late.u.skipVersion()
    late.u[action]()
    assert.equal((await autoCheck(late.storage)).u.dialogOpen.value, false)
    late.u.skipVersion()
    late.storage.clear()
    late.u.skipVersion()
    assert.equal(late.storage.size, 0)
  })
}

await test('手動檢查結束後才發起的啟動檢查一律讓位', async () => {
  // 已開啟先前略過的版本：不得被關閉，仍可安裝
  const open = await launch(new Map([['amagi-skipped-update-version', '0.11.0']]))
  await open.u.checkForUpdate(false)
  await open.u.checkForUpdate(true)
  assert.equal(open.u.dialogOpen.value, true)
  await open.u.installUpdate()
  assert.deepEqual([open.downloads, open.relaunches], [1, 1])

  // 已選稍後：本次不再彈，重啟後才彈
  const later = await launch()
  await later.u.checkForUpdate(false)
  later.u.remindLater()
  await later.u.checkForUpdate(true)
  assert.deepEqual([later.u.dialogOpen.value, later.checks], [false, 1])
  assert.equal((await autoCheck(later.storage)).u.dialogOpen.value, true)

  // 手動失敗：錯誤仍可見，且可再手動檢查
  const error = await launch()
  error.onCheck = async () => { throw new Error('offline') }
  await error.u.checkForUpdate(false)
  await error.u.checkForUpdate(true)
  assert.deepEqual([error.u.status.value, error.u.errorMsg.value], ['error', 'offline'])
  error.onCheck = async () => error.make()
  await error.u.checkForUpdate(false)
  assert.equal(error.u.dialogOpen.value, true)
})

await test('儲存區讀寫失敗仍可操作', async () => {
  const e = await launch()
  const deny = () => { throw new Error('denied') }
  globalThis.localStorage = { getItem: deny, setItem: deny, removeItem: deny }
  await e.u.checkForUpdate(true)
  assert.equal(e.u.dialogOpen.value, true)
  e.u.skipVersion()
  assert.deepEqual([e.u.dialogOpen.value, e.u.skipFailed.value], [true, true])
  e.u.remindLater()
  assert.equal(e.u.dialogOpen.value, false)
  await e.u.checkForUpdate(false)
  assert.deepEqual([e.u.dialogOpen.value, e.u.skipFailed.value], [true, false])
})

await test('無新版不彈', async () => {
  for (const silent of [true, false]) {
    const e = await launch()
    e.onCheck = async () => null
    await e.u.checkForUpdate(silent)
    assert.deepEqual([e.u.dialogOpen.value, e.u.status.value], [false, 'uptodate'])
  }
})

await test('啟動錯誤靜默、手動錯誤可見', async () => {
  const e = await launch()
  e.onCheck = async () => { throw new Error('offline') }
  await e.u.checkForUpdate(true)
  assert.deepEqual([e.u.dialogOpen.value, e.u.status.value, e.u.errorMsg.value], [false, 'idle', null])
  await e.u.checkForUpdate(false)
  assert.deepEqual([e.u.dialogOpen.value, e.u.status.value, e.u.errorMsg.value], [false, 'error', 'offline'])
})

for (const order of ['靜默先回', '手動先回']) {
  await test(`靜默檢查途中手動檢查（${order}）：手動生效、過期回應釋放`, async () => {
    const e = await launch(new Map([['amagi-skipped-update-version', '0.11.0']]))
    const [auto, manual] = [deferred(), deferred()]
    const queue = [auto, manual]
    e.onCheck = () => queue.shift().promise
    const p1 = e.u.checkForUpdate(true)
    const p2 = e.u.checkForUpdate(false)
    assert.equal(e.u.status.value, 'checking')
    const [ua, um] = [e.make(), e.make()]
    if (order === '靜默先回') { auto.resolve(ua); await flush(); assert.equal(e.u.status.value, 'checking'); manual.resolve(um) }
    else { manual.resolve(um); await flush(); auto.resolve(ua) }
    await Promise.all([p1, p2])
    assert.deepEqual([e.u.dialogOpen.value, e.u.status.value], [true, 'available'])
    assert.deepEqual([ua.closed, um.closed], [1, 0])
  })
}

await test('過期的靜默錯誤不蓋掉手動結果', async () => {
  const e = await launch()
  const [auto, manual] = [deferred(), deferred()]
  const queue = [auto, manual]
  e.onCheck = () => queue.shift().promise
  const all = [e.u.checkForUpdate(true), e.u.checkForUpdate(false)]
  manual.resolve(e.make())
  await flush()
  auto.reject(new Error('late'))
  await Promise.all(all)
  assert.deepEqual([e.u.dialogOpen.value, e.u.status.value], [true, 'available'])
})

await test('手動檢查進行中，重複手動與後到的靜默共用同一次', async () => {
  const e = await launch()
  const d = deferred()
  e.onCheck = () => d.promise
  const all = [e.u.checkForUpdate(false), e.u.checkForUpdate(false), e.u.checkForUpdate(true)]
  assert.equal(e.checks, 1)
  d.resolve(e.make())
  await Promise.all(all)
  assert.equal(e.u.dialogOpen.value, true)
  e.onCheck = async () => e.make()
  await e.u.checkForUpdate(false)
  assert.equal(e.checks, 2)
  assert.deepEqual(e.updates.map((u) => u.closed), [1, 0])
})

await test('安裝開始後，途中檢查的回應作廢且不替換安裝中的資源', async () => {
  const e = await autoCheck()
  const [late, download] = [deferred(), deferred()]
  e.onCheck = () => late.promise
  e.onDownload = () => download.promise
  const checking = e.u.checkForUpdate(false)
  const installing = e.u.installUpdate()
  late.resolve(e.make('0.12.0'))
  await checking
  assert.deepEqual([e.u.newVersion.value, e.u.installPhase.value], ['0.11.0', 'downloading'])
  assert.deepEqual(e.updates.map((u) => u.closed), [0, 1])
  download.resolve()
  await installing
  assert.equal(e.relaunches, 1)
})

await test('雙擊只安裝一次、40/100 顯示 40%、下載中不可關閉或重新檢查、成功重啟一次', async () => {
  const e = await autoCheck()
  const d = deferred()
  e.onDownload = async (cb) => {
    cb({ event: 'Started', data: { contentLength: 100 } })
    cb({ event: 'Progress', data: { chunkLength: 40 } })
    await d.promise
    cb({ event: 'Finished' })
  }
  const all = [e.u.installUpdate(), e.u.installUpdate()]
  assert.deepEqual([e.downloads, e.u.progress.value, e.u.installPhase.value], [1, 40, 'downloading'])
  e.u.dismiss(); e.u.remindLater(); e.u.skipVersion()
  await e.u.checkForUpdate(false)
  assert.deepEqual([e.u.dialogOpen.value, e.checks, e.storage.size, e.updates[0].closed], [true, 1, 0, 0])
  d.resolve()
  await Promise.all(all)
  await e.u.installUpdate()
  assert.deepEqual([e.downloads, e.relaunches, e.u.progress.value], [1, 1, 100])
})

await test('無總量時進度為未知，不出現 NaN', async () => {
  for (const data of [{}, { contentLength: 0 }, { contentLength: null }]) {
    const e = await autoCheck()
    const seen = []
    e.onDownload = async (cb) => {
      cb({ event: 'Started', data })
      cb({ event: 'Progress', data: { chunkLength: 40 } })
      seen.push(e.u.progress.value)
    }
    await e.u.installUpdate()
    assert.deepEqual(seen, [null])
  }
})

await test('下載失敗保留說明，重試成功只重啟一次', async () => {
  const e = await autoCheck()
  const notes = e.u.notes.value
  e.onDownload = async (cb) => {
    cb({ event: 'Started', data: { contentLength: 100 } })
    cb({ event: 'Progress', data: { chunkLength: 70 } })
    if (e.downloads === 1) throw new Error('斷線')
    assert.equal(e.u.progress.value, 70)
  }
  await e.u.installUpdate()
  assert.deepEqual([e.u.dialogOpen.value, e.u.installPhase.value, e.relaunches], [true, 'failed', 0])
  assert.match(e.u.installError.value, /更新失敗：斷線/)
  assert.equal(e.u.notes.value, notes)
  await e.u.installUpdate()
  assert.deepEqual([e.downloads, e.relaunches, e.u.installError.value], [2, 1, null])
})

await test('前一次下載的遲到事件不影響重試進度', async () => {
  const e = await autoCheck()
  const d = deferred()
  let old
  e.onDownload = async (cb) => {
    cb({ event: 'Started', data: { contentLength: 100 } })
    if (e.downloads === 1) { old = cb; throw new Error('斷線') }
    cb({ event: 'Progress', data: { chunkLength: 10 } })
    await d.promise
  }
  await e.u.installUpdate()
  const retry = e.u.installUpdate()
  old({ event: 'Progress', data: { chunkLength: 90 } })
  old({ event: 'Finished' })
  assert.equal(e.u.progress.value, 10)
  d.resolve()
  await retry
})

await test('重啟失敗後重試不重複安裝', async () => {
  const e = await autoCheck()
  e.onRelaunch = async () => { if (e.relaunches === 1) throw new Error('busy') }
  await e.u.installUpdate()
  assert.match(e.u.installError.value, /已安裝.*busy/)
  await e.u.installUpdate()
  assert.deepEqual([e.downloads, e.relaunches], [1, 2])
})

// ── 步驟 2：發行說明解析 ─────────────────────────────────
const { parseUpdateNotes } = await import(bundle)

/** 還原為純文字，供內容比對 */
const plain = (blocks) => blocks
  .flatMap((b) => (b.type === 'list' ? b.items.map((i) => i.content) : [b.content]))
  .map((c) => c.map((t) => t.text).join(''))
  .join('\n')

/** 以正式發版腳本在暫存目錄產生發行說明 */
function releaseBody(version, dir = 'release') {
  const cwd = join(work, dir)
  mkdirSync(cwd, { recursive: true })
  copyFileSync(join(root, 'CHANGELOG.md'), join(cwd, 'CHANGELOG.md'))
  execFileSync(process.execPath, [join(root, 'scripts/extract-changelog.mjs'), version], { cwd })
  return readFileSync(join(cwd, 'release-body.md'), 'utf8')
}
const fixture = releaseBody('v0.11.0')

await test('正式發行說明：去除下載前言與重複版號，保留三個章節', () => {
  assert.match(fixture, /## 下載/)
  // fixture 依工作目錄的換行設定可能已是混合換行，先統一再產生各種形式
  const lf = fixture.replace(/\r\n/g, '\n')
  const crlf = lf.replace(/\n/g, '\r\n')
  const mixed = lf.split('\n').map((l, i) => l + (i % 2 ? '\n' : '\r\n')).join('')
  const expected = parseUpdateNotes(lf, '0.11.0')
  for (const body of [fixture, lf, crlf, mixed]) {
    const blocks = parseUpdateNotes(body, '0.11.0')
    assert.deepEqual(blocks, expected)
    const headings = blocks.filter((b) => b.type === 'heading').map((b) => plain([b]))
    assert.deepEqual(headings, ['功能', '已知限制', '升級後操作'])
    assert.match(plain(blocks), /^已分發的技能過期時可直接更新/)
    assert.match(plain(blocks), /技能分發更新/)
    assert.doesNotMatch(plain(blocks), /下載|安裝版|攜帶版|AI 記憶與技能同步管家|\r/)
  }
  const bold = expected.find((b) => b.type === 'list').items[0].content[0]
  assert.deepEqual(bold, { text: '技能分發更新', bold: true, code: false })
})

await test('只有下載前言、空白或缺漏時視為無說明', () => {
  assert.match(releaseBody('v99.0.0', 'missing'), /## 下載/)
  for (const body of [releaseBody('v99.0.0', 'missing'), '', '  \r\n\n', undefined, null, '## v0.11.0']) {
    assert.deepEqual(parseUpdateNotes(body, '0.11.0'), [])
  }
})

await test('非已知格式的下載段落與其他版號標題不刪', () => {
  assert.match(plain(parseUpdateNotes('## 下載\n\n請至官網', '0.11.0')), /下載\n請至官網/)
  assert.match(plain(parseUpdateNotes('說明\n\n## 下載\n\n| 類型 | 說明 | 檔案 |', '0.11.0')), /類型/)
  assert.equal(plain(parseUpdateNotes('## v0.11.0-beta\n內容', '0.11.0')), 'v0.11.0-beta\n內容')
})

await test('純文字保留換行；清單層級、編號、續行與行內格式', () => {
  assert.deepEqual(parseUpdateNotes('第一行\n第二行', '1.0.0'), [
    { type: 'paragraph', content: [{ text: '第一行\n第二行', bold: false, code: false }] },
  ])
  const [list] = parseUpdateNotes('- a `x**y**` **b `c`**\n  - 子項\n    續行\n1. 一', '1.0.0')
  assert.deepEqual(list.items.map((i) => [i.depth, i.marker]), [[0, '•'], [1, '•'], [0, '1.']])
  assert.deepEqual(list.items[0].content.filter((t) => t.text.trim()), [
    { text: 'a ', bold: false, code: false },
    { text: 'x**y**', bold: false, code: true },
    { text: 'b ', bold: true, code: false },
    { text: 'c', bold: true, code: true },
  ])
  assert.equal(plain([{ ...list, items: [list.items[1]] }]), '子項\n續行')
  assert.equal(plain(parseUpdateNotes('未結束 ** 與 ` 符號', '1.0.0')), '未結束 ** 與 ` 符號')
})

await test('極端長度與大量未結束符號在 2 秒內解析完', () => {
  const start = performance.now()
  parseUpdateNotes('**a '.repeat(50000) + '\n' + '`'.repeat(50001) + '\n' + ' '.repeat(100000) + 'x', '1.0.0')
  parseUpdateNotes('# ' + 'a '.repeat(20000) + 'b', '1.0.0')
  parseUpdateNotes('- 項目\n'.repeat(20000), '1.0.0')
  assert.ok(performance.now() - start < 2000, `${performance.now() - start} ms`)
})

// ── 步驟 3：對話框輸出 ───────────────────────────────────
const EVIL = [
  '## v0.11.0', '<img src=x onerror="window.__pwned=1">', '<script>window.__pwned=1</script>',
  '- **<b onclick=alert(1)>粗</b>** `<i>碼</i>`', '![圖](https://evil.example/a.png) [連結](javascript:alert(1))',
].join('\n')

async function renderDialog(body) {
  const e = await launch()
  e.onCheck = async () => e.make('0.11.0', { body })
  await e.u.checkForUpdate(true)
  assert.equal(e.u.dialogOpen.value, true)
  return e.render()
}

await test('對話框顯示兩個版本、更新內容與三個按鈕', async () => {
  const html = await renderDialog(fixture)
  for (const text of ['v0.11.0', 'v0.10.0', '技能分發更新', '已知限制', '升級後操作', '立即更新', '下次啟動再提醒', '不再提醒此版本']) {
    assert.ok(html.includes(text), text)
  }
  assert.doesNotMatch(html, /攜帶版|未提供更新說明/)
})

await test('無說明時顯示替代文案', async () => {
  for (const body of [undefined, '', releaseBody('v99.0.0', 'missing')]) {
    assert.match(await renderDialog(body), /此版本未提供更新說明/)
  }
})

await test('說明中的 HTML、圖片與連結只輸出為文字', async () => {
  const html = await renderDialog(EVIL)
  assert.doesNotMatch(html, /<(img|script|b|i|a)[\s>]/)
  assert.match(html, /&lt;img src=x/)
  assert.match(html, /&lt;script&gt;/)
})

// ── 真實畫面（--ui）：實際 App 與 Tauri 外掛程式碼，只模擬最底層 IPC ──
if (process.argv.includes('--ui')) await uiTests()

console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed ? 1 : 0

/** 注入頁面的 IPC 模擬；cfg.checks 依序供應檢查結果，用完沿用最後一個 */
function installTauriMock(cfg) {
  const callbacks = new Map()
  let nextId = 1
  const calls = []
  let checks = 0
  const handlers = {
    'plugin:app|version': () => '0.10.0',
    get_vault_status: async () => {
      if (cfg.startupDelay) await new Promise((done) => setTimeout(done, cfg.startupDelay))
      return { configured: !cfg.onboarding, isGitRepo: true }
    },
    get_vault_config: () => ({ vaultPath: 'C:/test-vault' }),
    'plugin:updater|check': async () => {
      const r = cfg.checks[Math.min(checks++, cfg.checks.length - 1)]
      if (r.delay) await new Promise((done) => setTimeout(done, r.delay))
      if (r.error) throw r.error
      return r.version ? { rid: checks, currentVersion: '0.10.0', version: r.version, body: r.body } : null
    },
    'plugin:updater|download_and_install': ({ onEvent }) => new Promise((resolve, reject) => {
      let index = 0
      const send = (event, data) => callbacks.get(onEvent.id)({ index: index++, message: { event, data } })
      window.__download = { send, resolve, reject }
    }),
  }
  window.__calls = (cmd) => calls.filter((c) => c === cmd).length
  window.__TAURI_INTERNALS__ = {
    transformCallback: (cb) => { callbacks.set(nextId, cb); return nextId++ },
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: async (cmd, args) => { calls.push(cmd); return handlers[cmd] ? handlers[cmd](args) : [] },
  }
}

async function uiTests() {
  const browserPath = [
    process.env.AMAGI_TEST_BROWSER,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ].find((p) => p && existsSync(p))
  if (!browserPath) throw new Error('找不到 Edge／Chrome，請以 AMAGI_TEST_BROWSER 指定')

  const web = await createServer({
    root, configFile: false, logLevel: 'error', cacheDir: join(work, 'vite-web'),
    plugins: [vue(), tailwindcss()],
    optimizeDeps: {
      include: ['vue', 'vue-router', 'pinia', '@tauri-apps/api/core', '@tauri-apps/api/app',
        '@tauri-apps/plugin-updater', '@tauri-apps/plugin-process', '@tauri-apps/plugin-dialog'],
    },
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  })
  await web.listen()
  const origin = `http://127.0.0.1:${web.httpServer.address().port}`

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
    await uiScenarios(cdp, origin)
  } finally {
    if (cdp) await cdp.send('Browser.close').catch(() => {})
    else browser.kill()
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))])
    cdp?.close()
    await web.close()
  }
}

async function until(fn, what, ms = 10000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(`逾時：${what}`)
    await new Promise((r) => setTimeout(r, 25))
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
  const requests = []
  let id = 0
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data)
    if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url)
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
  return { send, requests, close: () => ws.close() }
}

async function uiScenarios(cdp, origin) {
  const { send, requests } = cdp
  await send('Page.enable')
  await send('Network.enable')

  const run = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }
  const key = async (name, modifiers = 0) => {
    const code = { Escape: 27, Tab: 9, Enter: 13, End: 35 }[name]
    const base = { key: name, code: name, windowsVirtualKeyCode: code, modifiers }
    await send('Input.dispatchKeyEvent', { ...base, type: 'keyDown', ...(name === 'Enter' ? { text: '\r' } : {}) })
    await send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' })
  }
  const size = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  const shot = async (name) => {
    if (!process.env.AMAGI_TEST_SHOTS) return
    const { data } = await send('Page.captureScreenshot')
    writeFileSync(join(process.env.AMAGI_TEST_SHOTS, `${name}.png`), Buffer.from(data, 'base64'))
  }
  const button = (text) => `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`
  const click = (text) => run(`${button(text)}.click()`)
  const isOpen = () => run(`!!document.querySelector('dialog')?.open`)
  const calls = (cmd) => run(`window.__calls(${JSON.stringify(cmd)})`)
  const dialogText = () => run(`document.querySelector('dialog').innerText`)

  let script
  /** 重新載入頁面即模擬重啟；keep 時保留略過紀錄 */
  const start = async (checks, { keep = false, path = '/', open = true, onboarding = false, startupDelay = 0 } = {}) => {
    if (script) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: script })
    const source = `if (location.origin === ${JSON.stringify(origin)}) {
      ${keep ? '' : 'localStorage.clear();'}
      (${installTauriMock})(${JSON.stringify({ checks, onboarding, startupDelay })}) }`
    script = (await send('Page.addScriptToEvaluateOnNewDocument', { source })).identifier
    await send('Page.navigate', { url: 'about:blank' })
    await send('Page.navigate', { url: origin + path })
    const ready = startupDelay ? 'get_vault_status' : 'plugin:updater|check'
    await until(() => run(`window.__calls?.(${JSON.stringify(ready)}) > 0`).catch(() => false), '啟動', 30000)
    if (open) await until(isOpen, '對話框開啟')
    else await new Promise((r) => setTimeout(r, 200))
  }
  const v11 = { version: '0.11.0', body: fixture }

  await size(900, 600)

  await test('UI 啟動彈一次；✕、Esc、下次提醒後重啟再彈；略過後不彈、設定手動再彈', async () => {
    await start([v11])
    assert.equal(await run(`document.querySelectorAll('dialog[open]').length`), 1)
    assert.match(await dialogText(), /v0\.11\.0[\s\S]*v0\.10\.0[\s\S]*技能分發更新/)
    await shot('1-available')
    for (const close of [() => click('✕'), () => key('Escape'), () => click('下次啟動再提醒')]) {
      await close()
      await until(async () => !(await isOpen()), '對話框關閉')
      await start([v11], { keep: true })
    }
    await click('不再提醒此版本')
    await until(async () => !(await isOpen()), '對話框關閉')

    await start([v11], { keep: true, open: false, path: '/#/settings' })
    assert.equal(await isOpen(), false)
    await openSettings()
    await run(`${button('檢查更新')}.focus()`)
    await key('Enter')
    await until(isOpen, '手動檢查開啟')
    await key('Escape')
    await until(async () => !(await isOpen()), '對話框關閉')
    assert.equal(await run(`document.activeElement === ${button('檢查更新')}`), true)
    assert.equal(await calls('plugin:updater|download_and_install'), 0)
    await start([{ ...v11, version: '0.12.0' }], { keep: true })
  })

  /** 由側欄進入設定頁 */
  async function openSettings() {
    await run(`[...document.querySelectorAll('nav a')].find((a) => a.textContent.includes('設定')).click()`)
    await until(() => run(`!!(${button('檢查更新')})`), '設定頁')
  }

  await test('UI 設定頁：錯誤與已最新可見；啟動檢查途中手動不被吞', async () => {
    await start([{ error: 'offline' }, { error: 'offline' }, {}], { open: false })
    await openSettings()
    assert.doesNotMatch(await run('document.body.innerText'), /檢查失敗/)
    await click('檢查更新')
    await until(() => run(`document.body.innerText.includes('檢查失敗：offline')`), '錯誤訊息')
    await shot('2-settings-error')
    await click('檢查更新')
    await until(() => run(`document.body.innerText.includes('已是最新版本')`), '已最新訊息')

    await start([{ ...v11, delay: 1500 }, v11], { open: false })
    await openSettings()
    await click('檢查更新')
    await until(isOpen, '手動檢查開啟', 1000)
    await click('✕')
    await new Promise((r) => setTimeout(r, 1700))
    assert.equal(await isOpen(), false, '過期的啟動檢查不得再開窗')
  })

  await test('UI 已略過後手動查看：✕、Esc、瀏覽器關閉、下次提醒都會恢復提醒，且不誤刪其他版本', async () => {
    const skipped = () => run(`localStorage.getItem('amagi-skipped-update-version')`)
    const closes = [
      () => click('✕'), () => key('Escape'),
      () => run(`document.querySelector('dialog').close()`), () => click('下次啟動再提醒'),
    ]
    for (const close of closes) {
      await start([v11])
      await click('不再提醒此版本')
      await until(async () => !(await isOpen()), '對話框關閉')
      await start([v11], { keep: true, open: false })
      assert.equal(await isOpen(), false)
      await openSettings()
      await click('檢查更新')
      await until(isOpen, '手動檢查開啟')
      assert.equal(await skipped(), '0.11.0', '僅查看不得清除紀錄')
      await close()
      await until(async () => !(await isOpen()), '對話框關閉')
      await until(async () => (await skipped()) === null, '取消略過')
      await start([v11], { keep: true })

      await run(`localStorage.setItem('amagi-skipped-update-version', '0.12.0')`)
      await close()
      await until(async () => !(await isOpen()), '對話框關閉')
      await new Promise((r) => setTimeout(r, 50))
      assert.equal(await skipped(), '0.12.0')
    }
  })

  await test('UI 略過或程式關閉後的 close 事件不改紀錄；重開後的舊 close 事件不關窗', async () => {
    await start([v11])
    await click('不再提醒此版本')
    await until(async () => !(await isOpen()), '對話框關閉')
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(await run(`localStorage.getItem('amagi-skipped-update-version')`), '0.11.0')
    await openSettings()
    await click('檢查更新')
    await until(isOpen, '手動檢查開啟')
    await run(`document.querySelector('dialog').dispatchEvent(new Event('close'))`)
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(await isOpen(), true)
    assert.equal(await run(`localStorage.getItem('amagi-skipped-update-version')`), '0.11.0')
  })

  await test('UI 啟動流程較慢時，先完成的手動檢查不被啟動檢查覆寫', async () => {
    await start([v11], { open: false, startupDelay: 1500 })
    await openSettings()
    await click('檢查更新')
    await until(isOpen, '手動檢查開啟', 1000)
    await click('下次啟動再提醒')
    await until(() => run(`window.__calls('list_library_skills') > 0`), '啟動流程完成')
    await new Promise((r) => setTimeout(r, 200))
    assert.deepEqual([await isOpen(), await calls('plugin:updater|check')], [false, 1])
  })

  await test('UI 焦點：開啟時在說明區、Tab 與 Shift+Tab 在對話框內循環', async () => {
    await start([v11])
    const active = () => run(`document.activeElement.closest('dialog') && (document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent.trim())`)
    assert.equal(await active(), '更新內容')
    const seen = []
    for (let i = 0; i < 5; i++) { await key('Tab'); seen.push(await active()) }
    assert.deepEqual(seen, ['立即更新', '下次啟動再提醒', '不再提醒此版本', '關閉', '更新內容'])
    await key('Tab', 8)
    await key('Tab', 8)
    assert.equal(await active(), '不再提醒此版本')
  })

  await test('UI 小視窗與長文：標題、按鈕固定可見，末行可達', async () => {
    const long = { version: '0.11.0', body: Array.from({ length: 300 }, (_, i) => `- 第 ${i + 1} 項 ${'長'.repeat(i % 60)}`).join('\n') + `\n- ${'x'.repeat(2000)}\n- 最後一行` }
    for (const [w, h] of [[900, 600], [360, 420]]) {
      await size(w, h)
      await start([long])
      await key('End')
      const seen = await until(() => run(`(() => {
        const inside = (el, box) => { const r = el.getBoundingClientRect(); return r.top >= box.top - 1 && r.bottom <= box.bottom + 1 && r.left >= box.left - 1 && r.right <= box.right + 1 }
        const view = { top: 0, left: 0, bottom: innerHeight, right: innerWidth }
        const d = document.querySelector('dialog'), notes = d.querySelector('.notes'), last = [...notes.querySelectorAll('li')].at(-1)
        return inside(last, notes.getBoundingClientRect()) && last.textContent.includes('最後一行')
          && inside(d, view) && [...d.querySelectorAll('button, h2')].every((el) => inside(el, view) && inside(el, d.getBoundingClientRect()))
          && notes.scrollWidth <= notes.clientWidth
      })()`), `${w}x${h} 版面`, 3000)
      assert.equal(seen, true)
      await shot(`3-long-${w}x${h}`)
    }
    await size(900, 600)
  })

  await test('UI 雙擊安裝一次、顯示 40%、更新中 Esc 關不掉、失敗保留說明、重試後重啟一次', async () => {
    await start([v11])
    await run(`{ const b = ${button('立即更新')}; b.click(); b.click() }`)
    await until(() => run('!!window.__download'), '下載開始')
    await run(`__download.send('Started', { contentLength: 100 }); __download.send('Progress', { chunkLength: 40 })`)
    await until(async () => (await dialogText()).includes('下載中… 40%'), '40%')
    assert.equal(await run(`document.querySelector('dialog progress').value`), 40)
    await shot('4-downloading')
    for (let i = 0; i < 4; i++) await key('Escape')
    assert.equal(await isOpen(), true)
    // 模擬瀏覽器略過 cancel 直接關閉
    await run(`document.querySelector('dialog').close()`)
    await until(isOpen, '更新中被強制關閉後重新顯示')
    assert.equal(await run(`[...document.querySelectorAll('dialog button')].every((b) => b.disabled)`), true)
    await run(`__download.reject('斷線')`)
    await until(async () => (await dialogText()).includes('更新失敗：斷線'), '錯誤訊息')
    assert.match(await dialogText(), /技能分發更新/)
    await shot('5-failed')

    await run('window.__download = null')
    await click('重試')
    await until(() => run('!!window.__download'), '重試下載')
    await run(`__download.send('Started', {}); __download.send('Progress', { chunkLength: 40 })`)
    await until(async () => (await dialogText()).includes('下載並安裝中…'), '無總量文案')
    assert.doesNotMatch(await dialogText(), /NaN/)
    assert.equal(await run(`document.querySelector('dialog progress').position`), -1)
    await run('__download.resolve()')
    await until(async () => (await calls('plugin:process|restart')) > 0, '重啟')
    assert.deepEqual([await calls('plugin:updater|download_and_install'), await calls('plugin:process|restart')], [2, 1])
  })

  await test('UI 與首次啟動引導並存時在最上層可操作；略過紀錄存不進去時說明原因', async () => {
    await start([v11], { onboarding: true })
    assert.equal(await run(`!!document.querySelector('.onboarding-overlay')`), true)
    assert.equal(await run(`(() => {
      const r = ${button('不再提醒此版本')}.getBoundingClientRect()
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2).textContent.trim()
    })()`), '不再提醒此版本')
    await run(`Storage.prototype.setItem = () => { throw new Error('denied') }`)
    await click('不再提醒此版本')
    await until(async () => (await dialogText()).includes('下次啟動仍會提醒'), '儲存失敗說明')
    await click('下次啟動再提醒')
    await until(async () => !(await isOpen()), '對話框關閉')
  })

  await test('UI 惡意內容不執行、不連外；無說明顯示替代文案', async () => {
    await start([{ version: '0.11.0', body: EVIL }])
    await new Promise((r) => setTimeout(r, 200))
    assert.equal(await run('window.__pwned'), undefined)
    assert.equal(await run(`document.querySelectorAll('dialog img, dialog script, dialog a').length`), 0)
    assert.match(await dialogText(), /<img src=x/)
    await start([{ version: '0.11.0' }])
    assert.match(await dialogText(), /此版本未提供更新說明/)
    const outside = requests.filter((u) => /^(https?|wss?):/.test(u) && !u.startsWith(origin))
    assert.deepEqual(outside, [])
  })
}
