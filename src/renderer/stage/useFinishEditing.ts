import { useEffect, useMemo, useRef, useState } from 'react'
import type { CellPoint, StageResult, StageTarget, StageView } from '../../shared/stages'
import { boxText, numbers, type Field, type FinishEditing } from './kinds/KindCard'
import type { PaintHandler } from './Picture'

/**
 * M6a finishing values in the kind panel (05 마무리, 06 자세): typed or picked on the picture until saved, then saved or
 * undone as one edit on the draft the person sees. Typed values start again when the stage's saved values change.
 */
export function useFinishEditing({ stage, target, size, busy, setBusy, onSaved, onSettled }: {
  stage: StageView
  target: StageTarget
  /** The shown picture's size in cells. */
  size: { width: number; height: number } | null
  busy: boolean
  setBusy: (busy: boolean) => void
  /** A save or an undo answered. */
  onSaved: (result: StageResult) => void
  /** The saved values are ready to be checked. */
  onSettled: (stage: StageView) => void
}): {
  /** The kind panel's editing, or null where the panel edits nothing (an effect's cuts). */
  edit: FinishEditing | null
  /** The field being picked on the picture, its cells now, and a press or drag on the picture. */
  picking: Field | null
  pickedCells: CellPoint[]
  pickOnPicture: PaintHandler
} {
  // Only this editing session remembers the light. A new picture size can put its old position out of bounds.
  const [lastLight, setLastLight] = useState<FinishEditing['lastLight']>(null)
  useEffect(() => setLastLight(null), [target.root, target.assetId, target.stageId, size?.width, size?.height])
  const [finishValues, setFinishValues] = useState<Record<string, string>>({})
  const [picking, setPicking] = useState<Field | null>(null)
  const boxStart = useRef<CellPoint | null>(null)
  const finishKey = `${stage.def.id}|${JSON.stringify(stage.kindPanel?.finish ?? null)}`
  useEffect(() => {
    setFinishValues({})
    setPicking(null)
  }, [finishKey])

  const finishWhy = !stage.draft ? '작업본 없음' : busy ? '처리 중' : null
  const write = async (job: (hash: string) => Promise<StageResult>): Promise<StageView | null> => {
    const hash = stage.draft?.documentHash
    if (!hash) return null
    setBusy(true)
    try {
      const r = await job(hash)
      onSaved(r)
      return r.ok ? r.stage : null
    } finally {
      setBusy(false)
    }
  }
  // Saved or undone values are checked again at once (the stage screen's `onSettled`), as an accepted run is (흠 8).
  const save = (job: (hash: string) => Promise<StageResult>): void =>
    void write(job).then((saved) => { if (saved) onSettled(saved) }, () => undefined)
  const edit: FinishEditing | null = stage.kindPanel?.panel === 'effect-frames' ? null : {
    why: finishWhy,
    lastLight,
    rememberLight: setLastLight,
    onSave: (finish) => {
      const current = stage.kindPanel?.finish
      if (current?.kind === 'prop' && current.light && finish.kind === 'prop' && !finish.light) setLastLight(current.light)
      save((hash) => window.aixelStages.setFinish(target, finish, hash))
    },
    values: finishValues,
    setValues: setFinishValues,
    picking: picking?.key ?? null,
    onPick: (field) => {
      boxStart.current = null
      setPicking(field)
    },
    undoWhy: finishWhy ?? (stage.kindPanel?.lastFinishEdit ? null : '되돌릴 저장 없음'),
    onUndo: () => save((hash) => window.aixelStages.undoFinish(target, hash)),
    writes: {
      locked: !stage.draft, busy, undoable: !!stage.kindPanel?.lastFinishEdit,
      save: async (finish) => !!await write((hash) => window.aixelStages.setFinish(target, finish, hash)),
      undo: async () => !!await write((hash) => window.aixelStages.undoFinish(target, hash)),
      settled: () => onSettled(stage)
    }
  }

  // 그림에서 찍기: a cell, a cell corner, or a box dragged from the cell first pressed.
  // On a sheet of cuts the values are the first cut's: picks land there, never on a later cut (흠 12).
  const pickSize = stage.frameSheet ? { width: stage.frameSheet.width, height: stage.frameSheet.height } : size
  const pickOnPicture = (cell: CellPoint, first: boolean, corner: CellPoint): void => {
    if (!picking || !pickSize) return
    if (picking.pick !== 'edge' && (cell.x >= pickSize.width || cell.y >= pickSize.height)) return
    if (picking.pick === 'edge' && (corner.x > pickSize.width || corner.y > pickSize.height)) return
    if (picking.pick === 'box') {
      if (first || !boxStart.current) boxStart.current = cell
      const a = boxStart.current
      const box = { x: Math.min(a.x, cell.x), y: Math.min(a.y, cell.y), width: Math.abs(a.x - cell.x) + 1, height: Math.abs(a.y - cell.y) + 1 }
      setFinishValues({ ...finishValues, [picking.key]: boxText(box) })
      return
    }
    const at = picking.pick === 'edge' ? corner : cell
    setFinishValues({ ...finishValues, [picking.key]: `${at.x}, ${at.y}` })
  }
  const pickedCells = useMemo((): CellPoint[] => {
    if (!picking || !pickSize) return []
    const text = finishValues[picking.key] ?? picking.value
    const box = picking.pick === 'box' ? numbers(text, 4) : null
    if (box) {
      const cells: CellPoint[] = []
      for (let y = box[1]; y < Math.min(pickSize.height, box[1] + box[3]); y++) {
        for (let x = box[0]; x < Math.min(pickSize.width, box[0] + box[2]); x++) cells.push({ x, y })
      }
      return cells
    }
    const xy = numbers(text, 2)
    return xy ? [{ x: Math.min(pickSize.width - 1, xy[0]), y: Math.min(pickSize.height - 1, xy[1]) }] : []
  }, [picking, finishValues, pickSize?.width, pickSize?.height])

  return { edit, picking, pickedCells, pickOnPicture }
}
