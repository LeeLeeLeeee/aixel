import type { ReactNode } from 'react'

/** Keep results readable in the stage while the run log keeps the original answer. */
export function cleanAiNote(text: string): string {
  return text
    .replace(/\b02\s*[·ㆍ]\s*04(?=[^\d]|$)/g, '픽셀과 손질')
    .replace(/\b04\s*(?:손질\s*)?그림/g, '손질 그림')
    .replace(/\b(02|04)\s*(픽셀|손질)/g, '$2')
    .replace(/`?(?:[\w.~/-]*\/)?out\/candidate-(\d+)\.png`?/g, '시안 $1')
    .replace(/`?(?:[\w.~/-]*\/)?out\/`?(?![\w./-])/g, '결과 폴더')
    .replace(/(?<![\w:/])`?(?:~?\/|\.\.?\/|[\w.-]+\/)(?:[\w.-]+\/)*[\w.-]+\.(?:png|json|txt|md|webp|jpe?g)`?/gi, '파일')
    .trim()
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
