/**
 * W160: 06 상태 「AI로 그리기」, one state's cut at a time. The AI paints the state on the prop's own grid beside its present
 * look (W166); the app moves the answer so it stands where the present look stands.
 */
import { opaqueBox } from '../../shared/mannequinHandles'
import { PROP_STATES, PROP_STATE_LABELS, type PropState } from '../../shared/kinds'
import { openAiDraft } from '../aiDraft'
import type { PixelDocument } from '../methods/pixel/document'
import { resize } from '../methods/paint/runPixels'
import { blankImage, decodePng, encodePng, paste, type Rgba } from '../png'
import { paintedBox } from '../stages/propStates'
import type { PreparedStageRun } from '../stages/runs'
import { readPinned } from '../stages/state'
import { insideCanvas, prepareStills, readStills, stillZoom, writeLook, type StillJob } from '../stages/stillDraw'
import { framePng } from './run'

const STATE_WORDS: Readonly<Record<PropState, string>> = {
  open: '열린 모습. 뚜껑이나 문처럼 여는 부분만 열고, 몸통은 그대로 둡니다. 안쪽이 보이면 어둡게 그립니다.',
  broken: '부서진 모습. 같은 물건이 깨지거나 부러져 있습니다. 조각은 원래 서 있던 자리의 바닥에 둡니다.',
  flipped: '뒤집힌 모습. 같은 물건이 넘어지거나 뒤집혀 같은 자리의 바닥에 놓여 있습니다.'
}

/** The state and cut a run draws. */
function drawnState(prepared: PreparedStageRun): { state: PropState; frameId: string } {
  const { task, baseDocument } = prepared
  const finish = baseDocument?.finish
  const frameId = task.kind === 'redo' && task.redo.kind === 'cuts' ? task.redo.frameIds[0] : undefined
  const state = finish?.kind === 'states' ? PROP_STATES.find((name) => finish.states[name] === frameId) : undefined
  if (!state || !frameId) throw new Error('작업본에 있는 상태를 골라 주세요.')
  return { state, frameId }
}

async function stateJob({ asset, inputs }: PreparedStageRun, state: PropState): Promise<StillJob> {
  const { document: prop } = await readPinned(asset, inputs[0])
  const base = decodePng(await framePng(asset, prop))
  const floor = floorRow(base)
  if (floor === null) throw new Error('소품의 지금 모습이 비었습니다.')
  const zoom = stillZoom(base)
  return { base, palette: prop.palette, zoom, stills: [{
    id: state, name: PROP_STATE_LABELS[state], limit: insideCanvas(base, floor, opaqueBox(base) ?? undefined), guide: resize(base, base.width * zoom, base.height * zoom, true)
  }] }
}

export async function prepareStateDrawing(prepared: PreparedStageRun, folder: string) {
  const { asset, worker, task, baseDocument } = prepared
  if (worker.type !== 'cli' || !baseDocument) return null
  const { state, frameId } = drawnState(prepared)
  const job = await stateJob(prepared, state)
  const now = decodePng(await framePng(asset, baseDocument, frameId))
  const redrawn = !Buffer.from(now.data).equals(Buffer.from(job.base.data))
  if (redrawn) await writeLook(folder, 'drawn.png', now, job.zoom)
  const reason = task.kind === 'redo' ? task.redo.reason?.trim() : null
  return prepareStills(folder, job, prepared, {
    request: [prepared.prompt, `그릴 상태 · ${PROP_STATE_LABELS[state]}\n${STATE_WORDS[state]}`, reason ? `다시 요청한 내용을 반영합니다. ${reason}` : ''].filter(Boolean).join('\n\n'),
    base: '이 소품의 지금 모습', rules: ['상태'], compare: '옮겨 간 자리, 달라진 크기와 색, 알아보기 어려운 곳',
    given: [
      `pose-1.png: 지금 모습을 ${job.zoom}배로 확대한 것입니다. view 그림의 왼쪽에 나와 자리를 견줄 때 씁니다.`,
      ...(redrawn ? ['drawn.png: 지금까지 그린 이 상태의 그림입니다. 요청한 곳만 고칩니다.'] : [])
    ]
  })
}

/** The lowest row with two painted cells or more: one stray cell under the drawing is not where it stands. */
function floorRow({ width, height, data }: Rgba): number | null {
  for (let y = height - 1; y >= 0; y--) {
    let painted = 0
    for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3]) painted++
    if (painted > 1) return y
  }
  return null
}

/**
 * How far `drawn` moves to stand where `present` stands: down to the same lowest row, then sideways to where the lower
 * third covers the most of the present look (the smallest move wins, so scattered pieces are not pulled to one side).
 */
export function floorShift(present: Rgba, drawn: Rgba): { x: number; y: number } {
  const [floor, stands] = [floorRow(present), floorRow(drawn)]
  const box = paintedBox(present)
  if (floor === null || stands === null || !box) throw new Error('받은 그림이 비었습니다. 다시 그려 주세요.')
  const y = floor - stands
  const top = floor - Math.floor((box.bottom - box.top) / 3)
  const { width } = present
  const painted = ({ data }: Rgba, at: number, row: number) => at >= 0 && at < width && row >= 0 && row < present.height && data[(row * width + at) * 4 + 3] > 0
  let best = { x: 0, covered: -1 }
  for (let step = 0; step <= width / 2; step++) {
    for (const x of step ? [step, -step] : [0]) {
      let covered = 0
      for (let row = top; row <= floor; row++) for (let at = 0; at < width; at++) if (painted(present, at, row) && painted(drawn, at - x, row - y)) covered++
      if (covered > best.covered) best = { x, covered }
    }
  }
  return { x: best.x, y }
}

export async function completeStateDrawing(
  prepared: PreparedStageRun, folder: string, runId: string, guard: () => void, note?: (text: string) => void
): Promise<PixelDocument> {
  const { asset } = prepared
  const { state, frameId } = drawnState(prepared)
  const { document } = await openAiDraft(asset, prepared.ctx.id, runId).readDraft()
  const layer = document.layers.find((entry) => entry.kind === 'pixel' && entry.visible)
  if (layer?.kind !== 'pixel') throw new Error('그림을 넣을 보이는 레이어가 없습니다.')
  const job = await stateJob(prepared, state)
  const [png] = await readStills(folder, job, prepared, note)
  const drawn = decodePng(png)
  const shift = floorShift(job.base, drawn)
  const image = blankImage(drawn.width, drawn.height)
  paste(image, drawn, shift.x, shift.y, undefined, true)
  const count = ({ data }: Rgba) => data.reduce((sum, value, i) => sum + (i % 4 === 3 && value ? 1 : 0), 0)
  const lost = count(drawn) - count(image)
  if (!paintedBox(image)) throw new Error(`${PROP_STATE_LABELS[state]} 그림이 그림판 밖에 있습니다. 다시 그려 주세요.`)
  if (shift.x || shift.y) note?.(`지금 모습이 선 자리에 맞춰 가로 ${shift.x}칸, 세로 ${shift.y}칸 옮겼습니다.`)
  if (lost > 0) note?.(`그림판 밖으로 나간 ${lost}칸을 잘랐습니다. 잘린 곳이 보이면 손질의 「그림판 크기 바꾸기」로 자리를 늘려 주세요.`)
  guard()
  for (const entry of document.layers) if (entry.visible && (entry.kind === 'pixel' || entry.kind === 'fx')) delete entry.cels[frameId]
  layer.cels[frameId] = { image: await asset.blobs.put(encodePng(image), 'png'), x: 0, y: 0, z: 0 }
  return document
}
