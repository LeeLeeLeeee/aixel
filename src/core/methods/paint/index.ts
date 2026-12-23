import { BACKGROUND_PAINT_STAGE, paintSettingsProblem, type PaintDocument, type PaintStageId } from '../../../shared/paint'
import { checkIsOff, checkKeyOf } from '../../../shared/checkSettings'
import type { StageDef } from '../../../shared/stages'
import { checkTrial, readCheckSettings } from '../../checkSettings'
import type { DrawingMethod } from '../../method'
import { encodePng } from '../../png'
import { applyPaintChange } from './changes'
import { checkPaintDocument } from './checks'
import { compositePaint } from './composite'
import { parsePaintDocument, paintVersionDocument } from './document'
import { exportPaintFiles, paintOutput } from './export'
import { paintFitDefaults, preparePaintScript, runPaintScript } from './script'
import { readPaintSettings } from './settings'
import { paintDesign } from './runDesign'
import { paintRuns } from './runs'

export const PAINT_METHOD = 'paint'
export const PAINT_STAGES = ['01-design', '02-refine', '03-remove-background', '04-fit'] as const satisfies readonly PaintStageId[]
const [DESIGN, REFINE, REMOVE_BACKGROUND, FIT] = PAINT_STAGES
const stages: StageDef[] = [
  { id: DESIGN, label: '디자인', runner: 'ai', inputs: [], candidates: true, editable: false, branch: 'base', autoNext: null },
  { id: REFINE, label: '다듬기', runner: 'human', redoRunner: 'ai', inputs: [DESIGN], copyInput: true, candidates: false, editable: true, branch: 'base', autoNext: null },
  { id: REMOVE_BACKGROUND, label: '배경 지우기', runner: 'script', inputs: [REFINE], candidates: false, editable: false, branch: 'base', autoNext: null },
  { id: FIT, label: '크기 맞춤', runner: 'script', inputs: [REMOVE_BACKGROUND], candidates: false, editable: false, branch: 'base', autoNext: null }
]

const backgroundStage: StageDef = {
  id: BACKGROUND_PAINT_STAGE, label: '배경 그림', runner: 'human', inputs: [],
  candidates: false, editable: true, branch: 'base', autoNext: null
}

export const paintMethod: DrawingMethod<PaintDocument> = {
  id: PAINT_METHOD,
  label: '2D 그림',
  exportStage: FIT,
  graph(asset) {
    const { kind } = asset.meta
    if (kind !== 'background') return { kind, method: PAINT_METHOD, exportStage: FIT, stages }
    return { kind, method: PAINT_METHOD, exportStage: BACKGROUND_PAINT_STAGE, stages: asset.meta.backgroundDesign
      ? [stages[0], { ...backgroundStage, inputs: [DESIGN], copyInput: true }] : [backgroundStage] }
  },
  kindSettingsProblem: paintSettingsProblem,
  typedEdits: true,
  design: paintDesign,
  runs: paintRuns,
  parseDocument: parsePaintDocument,
  versionDocument: paintVersionDocument,
  applyChange: (doc, change, { blobs }, direction) => applyPaintChange(doc, change, blobs, direction),
  stageScript: {
    prepare: preparePaintScript, run: runPaintScript,
    confirmWarnings: (id) => id === FIT,
    async panel(doc, ctx) {
      return ctx.stage.id === REMOVE_BACKGROUND
        ? { kind: 'paint-background', canvas: doc.canvas }
        : { kind: 'paint-fit', ...await paintFitDefaults(doc, ctx) }
    }
  },
  async stageChecks(doc, { blobs, stage, checksOff, onCheckSkipped }) {
    const stageId = PAINT_STAGES.find((id) => id === stage?.id)
    const settings = stage && (stageId === FIT || stageId === REMOVE_BACKGROUND || stage.asset.meta.kind === 'background') ? await readPaintSettings(stage.asset) : undefined
    const skipEdge = !!stage && checkIsOff(stage.id, { id: 'paint-edge', level: 'notice' },
      checksOff ?? await readCheckSettings(stage.asset), checkTrial())
    const edgeKey = stageId && checkKeyOf(stageId, 'paint-edge')
    const onEdgeSkipped = edgeKey && onCheckSkipped
      ? () => onCheckSkipped(edgeKey)
      : undefined
    return checkPaintDocument(doc, blobs, { stageId, settings, skipEdge, onEdgeSkipped })
  },
  async commitBlockers(doc, ctx) {
    return (await paintMethod.stageChecks!(doc, ctx)).filter(({ level }) => level === 'block').map(({ text }) => text)
  },
  async renderPreview(doc, { blobs }) {
    return encodePng(await compositePaint(doc, blobs))
  },
  placeMarks(_doc, marks, { scale }) {
    return marks.map(({ x, y, width, height, label }) => ({ left: x * scale, top: y * scale, width: width * scale, height: height * scale, label }))
  },
  exportFiles: exportPaintFiles,
  output: paintOutput
}
