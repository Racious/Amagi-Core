/**
 * 發行說明的安全子集解析：標題、清單、粗體、行內程式碼。
 * 只產出純資料，由 Vue 以文字節點渲染；HTML、連結與圖片一律維持原始文字，不執行也不載入。
 */

export interface NoteText {
  text: string
  bold: boolean
  code: boolean
}

export interface NoteItem {
  depth: number
  marker: string
  content: NoteText[]
}

export type NoteBlock =
  | { type: 'heading'; level: number; content: NoteText[] }
  | { type: 'list'; items: NoteItem[] }
  | { type: 'paragraph'; content: NoteText[] }

const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/

/** 移除 extract-changelog.mjs 產生的下載前言；格式不符就整段保留 */
function stripDownloadPreamble(lines: string[]): string[] {
  let i = 0
  const skipBlank = () => { while (i < lines.length && !lines[i].trim()) i++ }

  skipBlank()
  if (!/^##\s+下載\s*$/.test(lines[i] ?? '')) return lines
  i++
  skipBlank()
  if (!/^\|\s*類型\s*\|\s*說明\s*\|\s*檔案\s*\|/.test(lines[i] ?? '')) return lines
  while (i < lines.length && lines[i].startsWith('|')) i++
  skipBlank()
  if (/^>\s*AMAGI Core\s/.test(lines[i] ?? '')) i++
  skipBlank()
  if (RULE.test(lines[i] ?? '')) i++
  return lines.slice(i)
}

/** 移除開頭與新版相同的版號標題（對話框已另外顯示版本） */
function stripVersionHeading(lines: string[], version: string): string[] {
  const i = lines.findIndex((l) => l.trim())
  const heading = /^#{1,6}\s+(.*?)\s*$/.exec(lines[i] ?? '')
  return heading && heading[1].replace(/^v/i, '') === version.replace(/^v/i, '') ? lines.slice(i + 1) : lines
}

function parseInline(text: string, bold = false): NoteText[] {
  const out: NoteText[] = []
  const push = (t: string, code = false) => { if (t) out.push({ text: t, bold, code }) }
  let last = 0
  for (const m of text.matchAll(/`([^`]+)`|\*\*(.+?)\*\*/g)) {
    push(text.slice(last, m.index))
    if (m[1] !== undefined) push(m[1], true)
    else if (bold) push(m[0])
    else out.push(...parseInline(m[2], true))
    last = m.index + m[0].length
  }
  push(text.slice(last))
  return out
}

/** 解析發行說明；沒有可顯示的內容時回傳空陣列 */
export function parseUpdateNotes(body: string | null | undefined, version: string): NoteBlock[] {
  const lines = stripVersionHeading(
    stripDownloadPreamble((body ?? '').replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)),
    version,
  )

  const blocks: NoteBlock[] = []
  let items: { depth: number; marker: string; text: string }[] = []
  let paragraph: string[] = []
  const flush = () => {
    if (items.length) {
      blocks.push({
        type: 'list',
        items: items.map(({ depth, marker, text }) => ({ depth, marker, content: parseInline(text) })),
      })
    }
    if (paragraph.length) blocks.push({ type: 'paragraph', content: parseInline(paragraph.join('\n')) })
    items = []
    paragraph = []
  }

  for (const line of lines) {
    if (!line.trim() || RULE.test(line)) {
      flush()
      continue
    }
    const heading = /^(#{1,6})\s+(.*?)\s*$/.exec(line)
    if (heading) {
      flush()
      blocks.push({ type: 'heading', level: heading[1].length, content: parseInline(heading[2]) })
      continue
    }
    const item = /^(\s*)(?:[-*+]|(\d+[.)]))\s+(.*)$/.exec(line)
    if (item) {
      if (paragraph.length) flush()
      const indent = item[1].replace(/\t/g, '  ').length
      items.push({ depth: Math.min(3, Math.floor(indent / 2)), marker: item[2] ?? '•', text: item[3] })
      continue
    }
    // 縮排的後續行屬於上一個清單項目
    if (items.length && /^\s/.test(line)) {
      items[items.length - 1].text += `\n${line.trim()}`
      continue
    }
    if (items.length) flush()
    paragraph.push(line.trim())
  }
  flush()
  return blocks
}
