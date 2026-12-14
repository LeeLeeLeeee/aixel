import type { ReactNode } from 'react'
import { KIND_STAGE_LABELS } from '../../shared/kinds'
import { RIG_STAGE_LABELS } from '../../shared/rig'
import { TILE_KIND_STAGE_LABELS } from '../../shared/tileKinds'

const STAGE_NAMES = {
  '01-design': '디자인', '02-pixel': '픽셀', '03-clean': '정리', '04-touch': '손질',
  ...RIG_STAGE_LABELS, ...KIND_STAGE_LABELS, ...TILE_KIND_STAGE_LABELS
}

const pathWord = String.raw`[\p{L}\p{M}\p{N}_.~%+@-]+`
const spacedWord = String.raw`${pathWord}(?:[ \t]+${pathWord})*`
const root = String.raw`(?:\\\\|(?:[a-z]:|~|\.\.?)?[/\\])`
const extension = String.raw`(?:[a-z\d][a-z\d_-]*|[\p{L}\p{N}][\p{L}\p{M}\p{N}_-]*)`
const filePath = new RegExp(
  String.raw`([\x60"'])([^\x60"'|\r\n]+\.${extension})\1` +
  String.raw`|(?<![\p{L}\p{M}\p{N}_./\\:@%-])((?:${root})?(?:${pathWord}[/\\])*${pathWord}\.${extension}|${root}(?:${spacedWord}[/\\])*${spacedWord}\.${extension})`,
  'giu'
)

/** Keep results readable in the stage while the run log keeps the original answer. */
export function cleanAiNote(text: string, stageNames?: ReadonlyMap<string, string>): string {
  text = text
    .replace(filePath, (match, _quote: string | undefined, quoted: string | undefined, bare: string | undefined) => {
      if (bare && /^\d+\.\d+$/.test(bare)) return match
      const candidate = /(?:^|[/\\])out[/\\]candidate-(\d+)\.png$/i.exec(quoted ?? bare ?? '')
      return candidate ? `시안 ${candidate[1]}` : '파일'
    })
    .replace(/`?(?:[\p{L}\p{M}\p{N}.~/-]*\/)?out\/(?:`|(?![\p{L}\p{M}\p{N}./-]))/gu, '결과 폴더')
    .replace(/\b02\s*[·ㆍ]\s*04(?=[^\d]|$)/g, '픽셀과 손질')
    .replace(/\b04\s*(?:손질\s*)?그림/g, '손질 그림')
  for (const [id, label] of Object.entries({ ...STAGE_NAMES, ...Object.fromEntries(stageNames ?? []) })) {
    if (!/^\d{2}-[a-z\d-]+$/.test(id)) continue
    const stageName = label.replace(/\([^()]*\)$/, '').replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')
    text = text
      .replace(new RegExp(`\\b${id}(?![\\w-])`, 'g'), () => label)
      .replace(new RegExp(`\\b${id.slice(0, 2)}[ \\t]*(?=${stageName})`, 'g'), '')
  }
  return text.trim()
}

const tableRow = (line: string): string[] | null => {
  const row = line.trim()
  return row.startsWith('|') && row.endsWith('|') ? row.slice(1, -1).split('|').map((cell) => cell.trim()) : null
}

export function AiNote({ text }: { text: string }) {
  const lines = text.split(/\r?\n/)
  const content: ReactNode[] = []
  let start = 0
  for (let i = 0; i + 1 < lines.length; i++) {
    const head = tableRow(lines[i])
    const rule = tableRow(lines[i + 1])
    if (!head || rule?.length !== head.length || !rule.every((cell) => /^:?-{3,}:?$/.test(cell))) continue
    const before = lines.slice(start, i).join('\n').trim()
    if (before) content.push(<div className="ai-note-text" key={start}>{before}</div>)
    const rows: string[][] = []
    let end = i + 2
    while (end < lines.length) {
      const row = tableRow(lines[end])
      if (row?.length !== head.length) break
      rows.push(row)
      end++
    }
    content.push(<details className="ai-note-table" key={i + 1}>
      <summary>표 보기</summary>
      <table>
        <thead><tr>{head.map((cell, col) => <th key={col} scope="col">{cell}</th>)}</tr></thead>
        <tbody>{rows.map((row, at) => <tr key={at}>{row.map((cell, col) => <td key={col}>{cell}</td>)}</tr>)}</tbody>
      </table>
    </details>)
    start = end
    i = end - 1
  }
  if (start < lines.length) content.push(<div className="ai-note-text" key={start}>{lines.slice(start).join('\n').trim()}</div>)
  return <>{content}</>
}
