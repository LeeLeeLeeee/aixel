/**
 * W175: 04 프레임 「AI로 그리기」. The AI paints an effect's cuts on the effect's own grid, going on from a drawn cut (the
 * first one, the key cut before, or the last one drawn).
 */
import { opaqueBox } from '../../shared/mannequinHandles'
import type { PixelDocument } from '../methods/pixel/document'
import { resize } from '../methods/paint/runPixels'
import { frameGuidePictures } from '../pathAttach'
import { blankImage, decodePng, encodePng, type Rgba } from '../png'
import type { Edges } from '../stages/poseSheet'
import { readKindRequest } from '../stages/kinds'
import type { PreparedStageRun } from '../stages/runs'
import { insideCanvas, measureStills, prepareStills, stillZoom, writeLook, type StillJob } from '../stages/stillDraw'
import { betweenRedo, effectCutRedo, hasPixels } from './effectBetween'
import { lockedTimes, readTiming } from './effectTiming'
import { framePng } from './run'

interface EffectCuts {
  job: StillJob
  /** The index of the cut the others go on from, and of each cut the run draws. */
  from: number
  drawn: number[]
  /** Every cut as it is now; a blank one is null. */
  now: (Rgba | null)[]
  guided: boolean
  /** The asset's own setting: it goes round, or plays once. */
  loop: boolean
  suggest: boolean
}

async function effectCuts({ asset, task }: PreparedStageRun, document: PixelDocument, source: PixelDocument, cuts: string[] | null): Promise<EffectCuts> {
  const settings = (await readKindRequest(asset))?.settings
  if (settings?.kind !== 'effect') throw new Error('이펙트의 설정을 읽을 수 없습니다.')
  const { loop } = settings.effect
  const redo = task.kind === 'redo' ? task.redo : null
  const fromId = betweenRedo(redo)?.between.leftId ?? effectCutRedo(redo)?.extendFrom
  const { frames } = document
  const from = fromId ? frames.findIndex(({ id }) => id === fromId) : 0
  const drawn = frames.flatMap(({ id }, i) => i > 0 && (!cuts || cuts.includes(id)) ? [i] : [])
  const base = decodePng(fromId ? await framePng(asset, document, fromId, true) : await framePng(asset, source))
  if (!hasPixels(base)) throw new Error('이어 그릴 첫 그림이 비었습니다. 먼저 한 컷을 그려 주세요.')
  const now = await Promise.all(frames.map(async ({ id }, i) => {
    if (i === from) return base
    const image = decodePng(await framePng(asset, document, id, true))
    return hasPixels(image) ? image : null
  }))
  const zoom = stillZoom(base)
  const guides = await frameGuidePictures(asset, frames.map(({ durationMs }) => durationMs), base.width, base.height, zoom)
  const boxes = now.flatMap((image) => (image && opaqueBox(image)) ?? [])
  const box: Edges = {
    left: Math.min(...boxes.map(({ left }) => left)), right: Math.max(...boxes.map(({ right }) => right)),
    top: Math.min(...boxes.map(({ top }) => top)), bottom: Math.max(...boxes.map(({ bottom }) => bottom))
  }
  const limit = insideCanvas(base, Math.max(base.height - 2, box.bottom), box)
  const kept = now.flatMap((image, index) => image && !drawn.includes(index) ? [painted(image)] : [])
  const suggest = !!settings.effect.suggestTiming && !loop && !cuts && frames.length > 1
  const startOf = (index: number): number => frames.slice(0, index).reduce((ms, { durationMs }) => ms + durationMs, 0)
  return {
    from, drawn, now, guided: !!guides, loop,
    suggest,
    job: {
      base, palette: fromId ? document.palette : source.palette, zoom,
      stills: drawn.map((index) => ({
        id: frames[index].id, name: suggest ? `${index + 1}번 컷` : `${index + 1}번 컷(${startOf(index)}ms부터 ${frames[index].durationMs}ms 동안)`,
        limit, floats: true, guide: guides?.[index] ?? resize(base, base.width * zoom, base.height * zoom, true),
        ...(!loop && frames.length > 2 && index === frames.length - 1 && { check: (image, results) => {
          const previous = results.slice(0, -1).flatMap(({ png }) => png ? [painted(decodePng(png))] : [])
          return fadedLess(image, Math.max(...kept, ...previous))
        } })
      }))
    }
  }
}

const painted = ({ data }: Rgba): number => data.filter((value, i) => i % 4 === 3 && value > 0).length

function fadedLess(last: Rgba, had: number): string[] {
  const left = painted(last)
  return left < had ? [] : [`마지막 컷인데 칠한 칸 ${left}개로 가장 큰 앞 컷(${had}개)보다 줄지 않음`]
}

/** The drawn cuts next to the ones the run draws; in a loop the first cut comes after the last. */
function neighbours({ from, drawn, now, loop }: EffectCuts): number[] {
  const kept = (index: number): boolean => now[index] !== null && !drawn.includes(index)
  const beside = drawn.flatMap((index) => {
    const before = now.findLastIndex((_, i) => i < index && kept(i))
    const after = now.findIndex((_, i) => i > index && kept(i))
    return [before, after < 0 && loop ? now.findIndex((_, i) => kept(i)) : after]
  })
  return [...new Set(beside)].filter((index) => index >= 0 && index !== from).sort((a, b) => a - b)
}

export async function prepareEffectDrawing(
  prepared: PreparedStageRun, folder: string, document: PixelDocument, source: PixelDocument, cuts: string[] | null
) {
  const plan = await effectCuts(prepared, document, source, cuts)
  const { job, from, drawn, now, guided, loop, suggest } = plan
  const fixed = [...lockedTimes(prepared.draft?.document)].map(([i, ms]) => `${i + 1}번 ${ms}ms`)
  const near = neighbours(plan)
  for (const index of near) await writeLook(folder, `near-${index + 1}.png`, now[index]!, job.zoom)
  const redrawn = drawn.filter((index) => now[index])
  for (const index of redrawn) await writeLook(folder, `drawn-${index + 1}.png`, now[index]!, job.zoom)
  const files = (name: string, indexes: number[]): string => indexes.map((index) => `${name}-${index + 1}.png`).join(', ')
  const reason = prepared.task.kind === 'redo' ? prepared.task.redo.reason?.trim() : null
  const total = document.frames.reduce((ms, { durationMs }) => ms + durationMs, 0)
  return prepareStills(folder, job, prepared, {
    request: [
      prepared.prompt,
      `전체 ${document.frames.length}컷${suggest ? '' : `, ${total}ms`}입니다. ${loop
        ? '끊기지 않고 되풀이됩니다. 마지막 컷 다음에 1번 컷이 자연스럽게 이어져야 합니다.' : '한 번 재생하고 끝납니다.'}`,
      suggest && fixed.length ? `잠긴 컷은 제안에도 이 시간 그대로 넣습니다. ${fixed.join(', ')}` : '',
      reason ? `다시 요청한 내용을 반영합니다. ${reason}` : ''
    ].filter(Boolean).join('\n\n'),
    base: `이 이펙트의 ${from + 1}번 컷`, rules: ['이펙트 컷', loop ? '되풀이되는 이펙트' : '한 번 나는 이펙트', ...(suggest ? ['컷 시간 제안'] : [])],
    compare: '앞뒤 컷과 이어지지 않는 조각, 갑자기 달라진 크기와 밝기, 앞 컷과 거의 같은 컷, 옮겨 간 중심, 달라진 색',
    given: [
      guided
        ? 'pose-N.png: 이펙트가 지나는 길입니다. 진한 분홍은 그 컷까지 지난 길, 옅은 분홍은 남은 길, 노랑은 지금 머리입니다. 이 길을 따라 나아가게 그리고 선과 점은 그리지 않습니다.'
        : `pose-N.png: base.png를 ${job.zoom}배로 확대한 것입니다. view 그림의 왼쪽에 나와 자리와 크기를 견줄 때 씁니다.`,
      ...(near.length ? [`${files('near', near)}: 이미 그려진 앞뒤 컷을 ${job.zoom}배로 확대한 것입니다. 파일의 번호는 컷 번호입니다. 이 그림들 사이에 이어지게 그리고, 이 컷들은 고치지 않습니다.`] : []),
      ...(redrawn.length ? [`${files('drawn', redrawn)}: 다시 그릴 컷의 지금 그림입니다. 요청한 곳을 고쳐 새로 그립니다.`] : [])
    ]
  })
}

/** The cuts the AI left, in the order of `drawn`. One it left out comes back blank, so the ones it drew are kept. */
export async function readEffectDrawing(
  prepared: PreparedStageRun, folder: string, document: PixelDocument, source: PixelDocument, cuts: string[] | null, note?: (text: string) => void
): Promise<Buffer[]> {
  const { job, suggest } = await effectCuts(prepared, document, source, cuts)
  const measured = await measureStills(folder, job, prepared)
  if (measured.every(({ png }) => !png)) throw new Error(`그린 컷을 받지 못했습니다(${measured[0].wrong.join(', ')}). 다시 그려 주세요.`)
  if (suggest) {
    const timing = await readTiming(folder, document.frames.length, prepared.draft?.document)
    if (timing) document.frames.forEach((frame, i) => { frame.durationMs = timing.durations[i] })
    else note?.('컷 시간 제안이 없거나 범위를 벗어나 요청한 시간을 썼습니다.')
  }
  return measured.map(({ png, wrong }, i) => {
    if (wrong.length) note?.(`${job.stills[i].name} · ${wrong.join(' / ')}. 확정하기 전에 봐 주세요.`)
    return png ?? encodePng(blankImage(job.base.width, job.base.height))
  })
}
