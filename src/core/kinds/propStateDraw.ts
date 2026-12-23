/**
 * W160: 06 상태 「AI로 그리기」, one state's cut at a time. The AI sees the prop's present look enlarged on a square with
 * room around it, and draws the state on the same square; the app shrinks the answer to the prop's cells, moves it so it
 * stands where the present look stands, and cuts it to the canvas.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PROP_STATES, PROP_STATE_LABELS, type PropState } from '../../shared/kinds'
import { drawingLimit } from '../ai/drawingLimit'
import { largeScale } from '../ai/view'
import { openAiDraft } from '../aiDraft'
import type { PixelDocument } from '../methods/pixel/document'
import { blankImage, decodePng, encodePng, paste, type Rgba } from '../png'
import { agyDrawSteps } from '../stages/agyDraw'
import { paintedBox } from '../stages/propStates'
import type { PreparedStageRun } from '../stages/runs'
import { readPinned } from '../stages/state'
import { motionScript, writeDrawSheet } from './draw'
import { framePng } from './run'
import { magnify } from './tileReferences'

const STATE_WORDS: Readonly<Record<PropState, string>> = {
  open: '열린 모습. 뚜껑이나 문처럼 여는 부분만 열고, 몸통은 그대로 둡니다. 안쪽이 보이면 어둡게 그립니다.',
  broken: '부서진 모습. 같은 물건이 깨지거나 부러져 있습니다. 조각은 원래 서 있던 자리의 바닥에 둡니다.',
  flipped: '뒤집힌 모습. 같은 물건이 넘어지거나 뒤집혀 같은 자리의 바닥에 놓여 있습니다.'
}

/** The square the AI draws on: the canvas in the middle with an eighth of its longer side free around it. */
function squareOf({ width, height }: { width: number; height: number }): { side: number; x: number; y: number } {
  const side = Math.max(width, height) + 2 * Math.ceil(Math.max(width, height) / 8)
  return { side, x: Math.floor((side - width) / 2), y: Math.floor((side - height) / 2) }
}

function onSquare(image: Rgba): Rgba {
  const { side, x, y } = squareOf(image)
  const out = blankImage(side, side)
  paste(out, image, x, y)
  return out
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

export async function prepareStateDrawing(prepared: PreparedStageRun, folder: string) {
  const { asset, worker, task, baseDocument } = prepared
  if (worker.type !== 'cli' || !baseDocument) return null
  const { state, frameId } = drawnState(prepared)
  const { document: prop } = await readPinned(asset, prepared.inputs[0])
  const present = await framePng(asset, prop)
  const square = onSquare(decodePng(present))
  const scale = largeScale(square.width, square.height)
  const rows = [{ pose: PROP_STATE_LABELS[state], durationMs: 100 }]
  // `source`: motion.py keeps the whole square's place and size, and takes the prop's palette.
  await writeDrawSheet(folder, encodePng(square), prop.palette, { rows, maxCuts: 1, firstCut: 'source' })
  const names = ['reference-01-large.png']
  await writeFile(join(folder, names[0]), encodePng(magnify(square, scale)))
  const now = await framePng(asset, baseDocument, frameId)
  const redrawn = !Buffer.from(decodePng(now).data).equals(Buffer.from(decodePng(present).data))
  if (redrawn) {
    names.push('reference-02-now.png')
    await writeFile(join(folder, names[1]), encodePng(magnify(onSquare(decodePng(now)), scale)))
  }
  await writeFile(join(folder, 'generation-references.txt'), `${names.join('\n')}\n`)
  const { x, y } = squareOf(prop)
  // One cell stays free at the top and the sides, unless the prop itself fills them.
  const box = paintedBox(decodePng(present))
  const [left, top, right] = box ? [Math.min(1, box.left), Math.min(1, box.top), Math.min(1, prop.width - box.right)] : [0, 0, 0]
  const reason = task.kind === 'redo' ? task.redo.reason?.trim() : null
  const side = square.width * scale
  const prompt = [
    prepared.prompt,
    `그릴 상태 · ${PROP_STATE_LABELS[state]}\n${STATE_WORDS[state]}`,
    `reference-01-large.png는 이 소품의 지금 모습을 ${scale}배로 키운 ${side}×${side}px 그림입니다. 같은 물건, 같은 시점, 같은 크기로 그립니다. 바닥에 닿는 자리와 몸통의 가로 위치와 크기, 색, 외곽선을 지키고 상태가 바꾸는 부분만 다르게 그립니다. 확대하거나 가운데로 옮기지 마세요.`,
    redrawn ? 'reference-02-now.png는 지금까지 그린 이 상태의 그림입니다. 요청한 곳만 고칩니다.' : '',
    `정사각형 투명 PNG 한 장에 물건 하나만 그립니다. 그림은 왼쪽에서 ${(x + left) * scale}–${(x + prop.width - right) * scale}px, 위에서 ${(y + top) * scale}–${(y + prop.height) * scale}px 안에 들어가야 합니다. 조각이나 열린 뚜껑도 이 안에 둡니다. 바닥, 그림자, 배경, 테두리, 글자는 넣지 않습니다. 그린 원본을 자르거나 줄이지 말고 그대로 저장하세요. 앱이 소품의 칸으로 줄입니다.`,
    reason ? `다시 요청한 내용을 반영합니다. ${reason}` : '',
    `PNG를 out/candidate-1.png에 저장합니다.\n${drawingLimit(1)}`
  ].filter(Boolean).join('\n\n')
  await writeFile(join(folder, 'prompt.txt'), prompt)
  const command = [join(prepared.resourceRoot, 'resources/stages/gen.sh'), folder, '1']
  const images = names.map((name) => join(folder, name))
  if (worker.choice.tool === 'agy') return { write: true, draws: 1, prompt: `${prompt}\n\n${agyDrawSteps(1, images)}` }
  return worker.choice.tool === 'claude'
    ? { write: true, draws: 1, command, prompt: `${prompt}\n"${command[0]}" "${folder}" 1 명령을 한 번 실행하세요.` }
    : { write: true, draws: 1, images, prompt: `${prompt}\n첨부 참조를 내장 image_gen에 전달해 직접 그립니다.` }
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
  await motionScript(prepared, folder, 'import', true)
  const drawn = decodePng(await readFile(join(folder, 'frame-1.png')))
  const { document: prop } = await readPinned(asset, prepared.inputs[0])
  const shift = floorShift(onSquare(decodePng(await framePng(asset, prop))), drawn)
  const { x, y } = squareOf(prop)
  const image = blankImage(prop.width, prop.height)
  paste(image, drawn, shift.x - x, shift.y - y, undefined, true)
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
