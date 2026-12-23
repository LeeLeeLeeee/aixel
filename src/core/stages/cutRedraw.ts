/**
 * W166: a motion without a pose (an imported one) has cuts all the same: each cut drawn again is painted on the grid
 * with its own picture now as the pose. There is no 모형, so the head is not measured, and the result says so.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { MotionPose } from '../../shared/motions'
import { opaqueBox } from '../../shared/mannequinHandles'
import type { RunWorker } from '../../shared/runs'
import type { AssetHandle } from '../asset'
import { writeJsonAtomic } from '../fsx'
import type { JsonValue } from '../../shared/json'
import type { PixelDocument } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { resize } from '../methods/paint/runPixels'
import { blankImage, encodePng, paste, type Rgba } from '../png'
import type { StageStore } from '../stage'
import { AREA_SPARE, directRequest, fileNames, measureDirect, placeDirect, wrongLines, type DirectJob } from './directDraw'
import { fill, readWords } from './drawCode'
import { motionReferenceImage, type MotionSettings } from './motions'
import type { Edges } from './poseSheet'
import { runRecordPath, type RunRecord } from './planRecord'
import { readPinned } from './state'
import { stillZoom } from './stillDraw'

interface CutRedraw {
  asset: AssetHandle
  stage: StageStore<PixelDocument>
  settings: MotionSettings
  inputs: MotionSettings['source'][]
  worker: RunWorker
  resourceRoot: string
  pythonPath: string
  /** The cuts sent, in the motion's order; `number` is the cut's place in the motion. */
  selectedRows?: (MotionPose & { number: number })[]
  /** The motion as it is, on the canvas and with the colours the cuts are painted with. */
  aiDraft: { from: 'draft' } | { from: 'document'; document: PixelDocument } | null
}

const NO_MODEL = '모형이 없는 동작이라 머리 크기와 머리끝 높이는 재지 않았습니다. 앞뒤 컷과 견주어 봐 주세요.'

async function redrawJob({ asset, settings, inputs, selectedRows, aiDraft }: CutRedraw) {
  if (aiDraft?.from !== 'document') throw new Error('다시 그릴 동작 작업본을 찾을 수 없습니다.')
  const { document } = aiDraft
  const pictures = await Promise.all(document.frames.map(({ id }) => renderFrame(document, { blobs: asset.blobs }, id, PREVIEW_KINDS)))
  const boxes = pictures.map((picture) => opaqueBox(picture))
  const floor = settings.imported?.anchor.y ?? Math.max(...boxes.map((box) => box?.bottom ?? 0))
  const sent = selectedRows!.map(({ number, pose }) => {
    const box = boxes[number - 1]
    if (!box) throw new Error(`${number}번 컷이 비어 있어 자세를 알 수 없습니다. 그 컷을 빼고 다시 요청해 주세요.`)
    return { at: number - 1, pose, picture: pictures[number - 1], box }
  })
  const base = await onCanvas(asset, settings, inputs[0], document, floor)
  const zoom = stillZoom(document)
  const job: DirectJob = {
    base: base ?? sent[0].picture, palette: document.palette, head: null, poseZoom: zoom,
    cuts: sent.map(({ at, picture, box }, i) => ({
      cutId: document.frames[at].id, number: i + 1, pose: resize(picture, picture.width * zoom, picture.height * zoom, true),
      area: { aim: box, limit: around(box, document, floor), headTop: null }
    }))
  }
  return { job, sent, pictures, floor, placed: !!base }
}

/** The cut's body with room beside it, never below the floor unless the cut already is. */
function around(box: Edges, { width, height }: { width: number; height: number }, floor: number): Edges {
  const [side, up] = [Math.ceil((box.right - box.left + 1) * AREA_SPARE), Math.ceil((box.bottom - box.top + 1) * AREA_SPARE)]
  return {
    left: Math.max(0, box.left - side), right: Math.min(width - 1, box.right + side), top: Math.max(0, box.top - up),
    bottom: Math.min(height - 1, Math.max(box.bottom, Math.min(floor, box.bottom + up)))
  }
}

/** The 기준 그림 standing where the motion stands, or null when its body does not fit this canvas. */
async function onCanvas(asset: AssetHandle, settings: MotionSettings, input: MotionSettings['source'], { width, height }: PixelDocument, floor: number): Promise<Rgba | null> {
  const own = await motionReferenceImage(asset, (await readPinned(asset, input)).document, settings.dir)
  const box = opaqueBox(own)
  if (!box) return null
  const x = (settings.imported?.anchor.x ?? Math.floor(width / 2)) - Math.floor(own.width / 2)
  const y = floor - box.bottom
  if (box.left + x < 0 || box.right + x >= width || box.top + y < 0 || box.bottom + y >= height) return null
  const base = blankImage(width, height)
  paste(base, own, x, y)
  return base
}

export async function prepareCutRedraw(run: CutRedraw, folder: string, reason: string) {
  const { settings: { request }, resourceRoot } = run
  await mkdir(join(folder, 'out'), { recursive: true })
  const { job, sent, pictures, floor, placed } = await redrawJob(run)
  const save = async (name: string, at: number): Promise<string> => {
    const file = join(folder, `${name}-${at + 1}.png`)
    await writeFile(file, encodePng(pictures[at]))
    return file
  }
  const targets = await Promise.all(sent.map(({ at }) => save('target', at)))
  const count = pictures.length
  const near = [...new Set(sent.flatMap(({ at }) => [at - 1, at + 1]).map((at) => request.loop ? (at + count) % count : at))]
    .filter((at) => pictures[at] && opaqueBox(pictures[at]) && !sent.some((cut) => cut.at === at)).sort((a, b) => a - b)
  const neighbours = await Promise.all(near.map((at) => save('neighbor', at)))
  const words = await readWords(resourceRoot, 'motion-direct.md')
  return directRequest(run, folder, job, words, {
    name: request.name, view: placed ? '기준 그림' : '이 동작에서의 모습', face: '', carried: '', halves: '', motion: '',
    poseGiven: words['지금 자세'], poseRule: words['지금 자세 따르기'], floor: String(floor),
    given: [fill(words['지금 컷'], { targets: fileNames(targets) }), neighbours.length ? fill(words['이웃 컷'], { neighbours: fileNames(neighbours) }) : ''],
    cuts: sent.map(({ at, pose }, i) => `${i + 1} 동작의 ${at + 1}번 컷${pose.trim() ? ` · ${pose.trim()}` : ''}`).join('\n')
  }, [reason ? `고칠 점: ${reason}` : ''])
}

/** The cuts as the AI left them on the motion; what was not measured is told with the result. */
export async function completeCutRedraw(run: CutRedraw, folder: string, guard: () => void, runId: string | undefined): Promise<PixelDocument> {
  const { job } = await redrawJob(run)
  const cuts = await measureDirect(folder, job, { path: run.pythonPath, root: run.resourceRoot })
  if (cuts.every(({ png }) => !png)) throw new Error(`그린 컷이 없습니다. ${wrongLines(cuts)}`)
  guard()
  if (run.aiDraft?.from !== 'document') throw new Error('그림을 넣을 동작 작업본을 찾을 수 없습니다.')
  const { document, checks, drawn } = await placeDirect(run.asset, run.aiDraft.document, cuts)
  const warnings = [...cuts.flatMap(({ number, wrong }) => wrong.length ? [`${run.selectedRows![number - 1].number}번 컷 ${wrong.join(', ')}`] : []), NO_MODEL]
  if (runId) await writeJsonAtomic(runRecordPath(run.stage, runId), { checks, drawn, warnings } satisfies RunRecord as unknown as JsonValue)
  return document
}
