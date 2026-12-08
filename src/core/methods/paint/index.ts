import { paintSettingsProblem, type PaintDocument, type PaintStageId } from '../../../shared/paint'
import type { StageDef } from '../../../shared/stages'
import type { DrawingMethod } from '../../method'
import { encodePng } from '../../png'
import { applyPaintChange } from './changes'
import { checkPaintDocument } from './checks'
import { compositePaint } from './composite'
import { parsePaintDocument, paintVersionDocument } from './document'
import { readPaintSettings } from './settings'
import { paintDesign } from './runDesign'
import { paintRuns } from './runs'

export const PAINT_METHOD = 'paint'
export const PAINT_STAGES = ['01-design', '02-refine', '03-remove-background', '04-fit'] as const satisfies readonly PaintStageId[]
const [DESIGN, REFINE, REMOVE_BACKGROUND, FIT] = PAINT_STAGES
const stages: StageDef[] = [
  { id: DESIGN, label: '01 디자인', runner: 'ai', inputs: [], candidates: true, editable: false, branch: 'base', autoNext: null },
  { id: REFINE, label: '02 다듬기', runner: 'human', redoRunner: 'ai', inputs: [DESIGN], candidates: false, editable: true, branch: 'base', autoNext: null },
  { id: REMOVE_BACKGROUND, label: '03 배경 지우기', runner: 'script', inputs: [REFINE], candidates: false, editable: false, branch: 'base', autoNext: null },
  { id: FIT, label: '04 크기 맞춤', runner: 'script', inputs: [REMOVE_BACKGROUND], candidates: false, editable: false, branch: 'base', autoNext: null }
]

export const paintMethod: DrawingMethod<PaintDocument> = {
  id: PAINT_METHOD,
  label: '2D 그림',
  exportStage: FIT,
  graph: (asset) => ({ kind: asset.meta.kind, method: PAINT_METHOD, exportStage: FIT, stages }),
  kindSettingsProblem: paintSettingsProblem,
  typedEdits: true,
  design: paintDesign,
  runs: paintRuns,
  parseDocument: parsePaintDocument,
  versionDocument: paintVersionDocument,
  applyChange: (doc, change, { blobs }, direction) => applyPaintChange(doc, change, blobs, direction),
  async commitBlockers(doc, { blobs, stage }) {
    const stageId = PAINT_STAGES.find((id) => id === stage?.id)
    const settings = stage && stageId === FIT ? await readPaintSettings(stage.asset) : undefined
    const checks = await checkPaintDocument(doc, blobs, { stageId, settings })
    return checks.filter(({ level }) => level === 'block').map(({ text }) => text)
  },
  async renderPreview(doc, { blobs }) {
    return encodePng(await compositePaint(doc, blobs))
  },
  placeMarks(_doc, marks, { scale }) {
    return marks.map(({ x, y, width, height, label }) => ({ left: x * scale, top: y * scale, width: width * scale, height: height * scale, label }))
  },
  async exportFiles() {
    throw new Error('2D 그림 내보내기는 준비 중입니다.')
  }
}
