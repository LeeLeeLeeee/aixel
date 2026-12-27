import { configurationRoot } from '../../asset'
import { randomUUID } from 'node:crypto'
import { readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pickPictureSet } from '../../../shared/assetInputs'
import { paintCuts, type PaintDocument, type PaintSettings, type PaintSize } from '../../../shared/paint'
import type { DesignCandidate } from '../../../shared/stages'

import type { AssetHandle } from '../../asset'
import { exists, readJson, writeJsonAtomic } from '../../fsx'
import type { DrawingMethod, MethodRunCompletionContext, MethodRunContext } from '../../method'
import { blankImage, type Rgba } from '../../png'
import { effectPlacementPrompt } from '../../kinds/firstDraw'
import { isAssetInputRef } from '../../kinds/tileRegistry'
import type { KindRequestFile } from '../../kinds/registry'
import { StageStore } from '../../stage'
import { readAssetStyleSnapshot } from '../../styles'
import { readAssetOutput } from '../../stages/assetInputs'
import { graphLock, readCandidates } from '../../stages/state'
import type { PaintRunScope } from './runScope'
import { candidatePng, pngUrl } from './runTools'
import { blit, resize } from './runPixels'
import { cameraWords, readPaintRequest, readPaintSettings } from './settings'
import { decodePaintPng, paintDocumentFromImage, paintDocumentFromPng, UnreadablePngError } from './tiles'

type DesignScope = Extract<PaintRunScope, { kind: 'paint-design' }>

/** How to lay an effect's cuts out on one picture, in the grid the later stages read. */
function cutWords(settings: PaintSettings): string | null {
  const cuts = paintCuts(settings)
  if (!cuts || settings.kind !== 'effect') return null
  const { count, columns, rows } = cuts
  const { frameWidth, frameHeight, loop } = settings.effect
  const empty = columns * rows - count
  return `이 이펙트는 ${count}컷이 차례로 재생됩니다. 시안 한 장마다 모든 컷을 가로 ${columns}칸, 세로 ${rows}칸의 고른 격자에 왼쪽 위부터 오른쪽으로, 다음 줄로 이어 그립니다. ` +
    `한 칸의 비율은 ${frameWidth}:${frameHeight}이고, 칸마다 같은 기준 자리와 같은 배율을 지킵니다. 그림은 칸의 가장자리에 닿지 않게 하고, 칸을 나누는 선이나 번호는 그리지 않습니다.` +
    (empty ? ` 마지막 ${empty}칸은 비웁니다.` : '') + (loop ? ' 마지막 컷은 첫 컷으로 자연스럽게 이어집니다.' : '')
}

async function backgroundWords(asset: AssetHandle): Promise<string | null> {
  if (asset.meta.kind !== 'background') return null
  const { settings, profile } = await readPaintRequest(asset)
  if (settings.kind !== 'background') return null
  const { width, height } = settings.background.size
  return [
    settings.background.pixel
      ? `도트 배경을 그릴 때 보고 그릴 시안입니다. 가로세로 비율 ${width}:${height}에 가깝게 여백 없이 화면을 채운 큰 그림으로 그리고, 그림을 줄여서 저장하지 마세요. 먼 곳, 중간, 가까운 곳을 겹으로 나누고, 빛이 오는 쪽을 정해 가까운 것일수록 빛 받는 면과 그늘, 재질이 뚜렷하게 보이게 그려 주세요. 아주 가는 선과 자잘한 점은 도트로 옮길 수 없으니 쓰지 않습니다.`
      : `배경 그림판은 가로 ${width}px × 세로 ${height}px입니다. 이 크기와 비율로 여백 없이 화면을 채워 주세요.`,
    profile ? `게임 시점은 ${cameraWords(profile)}입니다. 배경도 그 시점을 따릅니다.` : '요청 글에 게임 시점이 있으면 그 시점을 따릅니다.',
    '주인공이 서고 움직일 자리를 비워 두세요. 그 구역에는 캐릭터나 시야를 가리는 소품을 그리지 말고, 배경의 큰 형태와 명암을 단순하게 유지하세요.',
    '가로로 같은 그림을 반복해도 경계가 드러나지 않도록 왼쪽과 오른쪽 끝의 형태, 높이, 색이 서로 이어지게 그려 주세요.'
  ].join('\n')
}

export async function designInputs(ctx: MethodRunContext, scope: DesignScope) {
  const asset = ctx.stage!.asset
  const beside = (name: string) => join(ctx.directory, name)
  const requestPath = join(asset.dir, 'kind-request.json')
  const request = await exists(requestPath) ? await readJson(requestPath) as KindRequestFile : null
  const images: string[] = []
  const notes: string[] = []
  async function reference(png: Uint8Array, name: string) {
    const file = beside(`reference-${images.length + 1}.png`)
    await writeFile(file, png)
    notes.push(`reference-${images.length + 1}.png — ${name}`)
    images.push(file)
  }
  for (const ref of request?.references ?? []) await reference(await asset.blobs.get(ref.blob), ref.name)
  for (const pin of ctx.inputs) {
    if (!isAssetInputRef(pin) || !pin.pick) continue
    const { source, output } = await readAssetOutput(asset.lib.root, pin)
    if (output.shape !== 'picture-set') throw new Error('디자인 입력으로 고른 그림 세트를 읽을 수 없습니다.')
    const { direction, frame } = pickPictureSet(output.set, pin.pick).design
    const picture = output.set.directions.find(({ id }) => id === direction)!.frames[frame]
    await reference(await source.blobs.get(picture.blob), source.meta.name)
  }
  if (scope.fromCandidate) {
    const candidate = (await readCandidates(asset)).find(({ id }) => id === scope.fromCandidate)
    if (!candidate) throw new Error('다시 그릴 시안을 찾을 수 없습니다.')
    const path = beside('source-candidate.png')
    await writeFile(path, await asset.blobs.get({ hash: candidate.blob, ext: 'png' }))
    images.push(path)
    notes.push('source-candidate.png — 다시 그릴 시안')
  }
  const style = await readAssetStyleSnapshot(asset)
  const placement = request?.settings.kind === 'effect' ? effectPlacementPrompt(request.settings.effect.placement, asset.meta.viewpoint) : ''
  const cuts = request ? cutWords(request.settings as PaintSettings) : null
  const prompt = [`2D 게임 에셋 「${asset.meta.name}」의 디자인 시안 ${scope.count}장을 그려 주세요.`,
    request?.request, cuts, placement, await backgroundWords(asset), scope.reason, ...notes,
    '요청한 시안 장수 안에서만 고릅니다. 한 번에 여러 장을 그리면 그 장수만큼 셉니다. 마음에 들지 않거나 걸러 낸 그림도 한 장으로 세고 다시 그리지 않습니다. 후보가 모자라면 남은 것만 저장하고, 마지막 보고 첫 줄에 그 이유를 한국어로 적습니다.',
    '그림의 주요 형태가 잘 보이도록 그립니다.',
    style ? `화풍 「${style.name}」을 따릅니다. ${style.description}` : '반투명과 부드러운 경계를 사용할 수 있습니다.',
    '시안은 RGBA PNG로 저장합니다. 한 변은 4096px까지입니다.'].filter(Boolean).join('\n')
  return { images, prompt }
}

export async function publishDesign(ctx: MethodRunCompletionContext, scope: DesignScope) {
  const asset = ctx.stage!.asset
  const files: Pick<DesignCandidate, 'width' | 'height' | 'blob'>[] = []
  const names = await readdir(join(ctx.directory, 'out'))
  for (let i = 0; i < scope.count; i++) {
    if (!names.includes(`candidate-${i + 1}.png`)) continue
    let png: Buffer
    let image: Rgba
    try {
      png = await candidatePng(ctx.directory, i + 1)
      image = decodePaintPng(png)
      if (!image.data.some((value, j) => j % 4 === 3 && value > 0)) {
        throw new UnreadablePngError(`시안 ${i + 1}에 보이는 픽셀이 없습니다.`)
      }
    } catch (error) {
      if (!ctx.onUnreadableDesign || !(error instanceof UnreadablePngError)) throw error
      ctx.onUnreadableDesign(`candidate-${i + 1}.png`)
      continue
    }
    const { width, height } = image
    files.push({ width, height, blob: (await asset.blobs.put(png, 'png')).hash })
  }
  if (!files.length) return []
  return graphLock(asset, async () => {
    const candidates = await readCandidates(asset)
    const existing = candidates.filter(({ runId }) => runId === ctx.run.runId)
    if (existing.length) return existing.map(({ id }) => id)
    const number = Math.max(0, ...candidates.map((candidate) => candidate.number))
    const added = files.map((file, i) => ({
      ...file, id: randomUUID(), number: number + i + 1, runId: ctx.run.runId,
      tool: ctx.run.worker.type === 'cli' ? ctx.run.worker.choice.tool : ctx.run.worker.type,
      ...(scope.pixel && { pixel: 'drawn' as const }), fromCandidate: scope.fromCandidate, note: scope.reason, inputs: [...ctx.inputs], createdAt: new Date().toISOString()
    }))
    await writeJsonAtomic(join(configurationRoot(asset), 'stages', '01-design', 'candidates.json'), [...candidates, ...added], { beforeRename: ctx.beforePublish })
    return added.map(({ id }) => id)
  })
}

async function backgroundSize(asset: AssetHandle): Promise<PaintSize & { pixel?: true } | null> {
  const settings = asset.meta.kind === 'background' ? await readPaintSettings(asset) : null
  return settings?.kind === 'background' ? { ...settings.background.size, pixel: settings.background.pixel } : null
}

const sameSize = (a: PaintSize, b: PaintSize): boolean => a.width === b.width && a.height === b.height

/** W175: a pixel background's run paints on the grid, from a picked 시안 or to mend a drawn picture. A reason on a 시안 asks for another 시안. */
export async function drawsDots(asset: AssetHandle, scope: Pick<DesignScope, 'fromCandidate' | 'reason'>): Promise<boolean> {
  const size = await backgroundSize(asset)
  const from = size?.pixel ? (await readCandidates(asset)).find(({ id }) => id === scope.fromCandidate) : undefined
  return !!size && !!from && (!scope.reason || from.pixel === 'drawn')
}

function widthFitHeight(source: PaintSize, size: PaintSize): number {
  return Math.max(1, Math.round(source.height * size.width / source.width))
}

export function fitBackground(image: Rgba, size: PaintSize): Rgba {
  const height = widthFitHeight(image, size)
  if (height >= size.height) {
    return resize(image, size.width, height, false, { top: Math.floor((height - size.height) / 2), height: size.height })
  }
  const fitted = blankImage(size.width, size.height)
  blit(resize(image, size.width, height), fitted, { x: 0, y: Math.floor((size.height - height) / 2) })
  return fitted
}

function backgroundFitNotice(candidate: PaintSize, size: PaintSize | null): string | undefined {
  if (!size || candidate.width * size.height === candidate.height * size.width) return undefined
  const height = widthFitHeight(candidate, size)
  const fit = height > size.height ? '위아래를 자릅니다' : height < size.height ? '위아래에 투명 여백을 둡니다' : '너비에 맞춥니다'
  return `${candidate.width}×${candidate.height} · 그림판과 비율이 달라 ${fit}`
}

/** Keep a dropped picture as the first reference, ready for the existing 「도트로 그리기」 action. */
export async function addBackgroundReference(asset: AssetHandle, png: Uint8Array, size: PaintSize): Promise<void> {
  const { width, height } = size
  const id = randomUUID()
  const blob = await asset.blobs.put(png, 'png')
  await writeJsonAtomic(join(configurationRoot(asset), 'stages', '01-design', 'candidates.json'), [{
    id, number: 1, runId: null, tool: 'human', fromCandidate: null, note: '가져온 배경 참고 그림',
    width, height, blob: blob.hash, pixel: 'design', inputs: [], createdAt: new Date().toISOString()
  }])
  await paintDesign.pick(asset, id)
}

export const paintDesign: NonNullable<DrawingMethod<PaintDocument>['design']> = {
  async candidates(asset) {
    const size = await backgroundSize(asset)
    return Promise.all((await readCandidates(asset)).map(async ({ inputs: _inputs, ...candidate }) => ({
      ...candidate, ...(size?.pixel ? { pixel: candidate.pixel ?? 'design' as const } : { fitNotice: backgroundFitNotice(candidate, size) }), preview: pngUrl(await asset.blobs.get({ hash: candidate.blob, ext: 'png' }))
    })))
  },
  pick(asset: AssetHandle, candidateId: string) {
    return graphLock(asset, async () => {
      const candidate = (await readCandidates(asset)).find(({ id }) => id === candidateId)
      if (!candidate) throw new Error('선택한 시안을 찾을 수 없습니다.')
      const stage = new StageStore<PaintDocument>(asset, '01-design')
      const draft = await stage.hasDraft() ? await stage.readDraft() : null
      if (draft?.origin?.candidateId === candidateId) return
      const png = await asset.blobs.get({ hash: candidate.blob, ext: 'png' })
      const label = `시안 ${candidate.number}`
      const size = await backgroundSize(asset)
      const doc = size && !size.pixel && !sameSize(candidate, size)
        ? await paintDocumentFromImage(fitBackground(decodePaintPng(png), size), asset.blobs, label)
        : await paintDocumentFromPng(png, asset.blobs, label)
      if (size?.pixel && candidate.pixel !== 'drawn' && !sameSize(candidate, size)) doc.originalSize = true
      await stage.replaceDraft(doc, 'human', {
        inputs: candidate.inputs ?? [], startedFrom: null, candidateId, ...(candidate.runId ? { runId: candidate.runId } : {})
      }, draft)
    })
  }
}
