import { readFile } from 'node:fs/promises'
import { asArray, asInt, asRecord } from '../../shared/json'
import type { CellEdit, CellsChange } from '../../core/methods/pixel/cells'
import { need, openStage, type Command } from './aiCommon'

/**
 * `aixel set-cells`: a person's cell edit without the app. Same rules as the AI tool (before colours, base
 * hash, all or nothing, palette) but recorded as `human`. `--cells` is JSON text or `@file.json`.
 */
export const setCellsCommand: Command = async (args) => {
  const { stage } = await openStage(args)
  const layerId = need([args.options.layer], 0, '--layer')
  const baseHash = need([args.options.base], 0, '--base(문서 해시)')
  const rawCells = need([args.options.cells], 0, '--cells')
  const text = rawCells.startsWith('@') ? await readFile(rawCells.slice(1), 'utf8') : rawCells
  const cells: CellEdit[] = asArray(JSON.parse(text) as unknown, '--cells').map((c, i) => {
    const cell = asRecord(c, `cells[${i}]`)
    return { x: asInt(cell.x, `cells[${i}].x`, 0), y: asInt(cell.y, `cells[${i}].y`, 0), before: color(cell.before), after: color(cell.after) }
  })
  const draft = await stage.readDraft()
  const frameId = args.options.frame ?? draft.document.frames[0].id
  const change: CellsChange = { type: 'cells', layerId, frameId, cells }
  const bundle = await stage.applyEdit({ author: 'human', reason: args.options.reason, baseHash, changes: [change] })
  if (!bundle) {
    console.log(`바뀐 칸이 없습니다. 문서 해시 그대로: ${baseHash}`)
    return
  }
  console.log(`고쳤습니다: ${cells.length}칸 · 편집 ${bundle.id} · 「${bundle.reason}」\n새 문서 해시: ${bundle.afterHash}`)
}

function color(value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string') throw new Error('색은 "#rrggbb"나 null입니다')
  return value.trim().toLowerCase()
}
