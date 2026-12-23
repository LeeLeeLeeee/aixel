import { tmpdir } from 'node:os'
import { runTileMode, type TileRunOptions } from '../kinds/tileRun'
import { TOUCH } from './character'
import { pngUrl } from './pictures'
import { tileMaterialPictures } from './runs'
import { TILESET_FINISH_STAGE, TILESET_VARIANT_LIMIT, type TileTransform } from '../../shared/tileKinds'
import type { StageTarget } from '../../shared/stages'
import type { EditChange } from '../edits'
import { finishEdit } from '../kinds/finishChanges'
import { framePng } from '../kinds/run'
import type { CellEdit } from '../methods/pixel/cells'
import { deleteFrame, duplicateFrame } from '../methods/pixel/frameChanges'
import { decodePng, encodePng, pixelAt, type Rgba } from '../png'
import { documentHash } from '../stage'
import { stageContext } from './character'
import { readTileRequest } from './kinds'
import { graphLock, readDraft, readPinned, store, viewStage } from './state'

async function editTile(target: StageTarget, draftHash: string, reason: string, edit: (
  ctx: Awaited<ReturnType<typeof stageContext>>, document: NonNullable<Awaited<ReturnType<typeof readDraft>>>['document']
) => Promise<EditChange[]> | EditChange[]) {
  const ctx = await stageContext(target)
  if (ctx.id !== TILESET_FINISH_STAGE) throw new Error('타일셋 마무리에서만 타일을 고칠 수 있습니다.')
  await graphLock(ctx.asset, async () => {
    const draft = await readDraft(ctx)
    if (!draft || documentHash(draft.document) !== draftHash) throw new Error('작업본이 바뀌었습니다. 다시 열어 주세요.')
    const changes = await edit(ctx, draft.document)
    if (changes.length) await store(ctx).saveEdit({ author: 'human', baseHash: draftHash, reason, changes })
  })
  return viewStage(ctx)
}

export function changeTileVariant(target: StageTarget, side: 'upper' | 'lower', draftHash: string, cut?: string) {
  return editTile(target, draftHash, cut === undefined ? '변형 더하기' : '변형 지우기', (_ctx, doc) => {
    if (side !== 'upper' && side !== 'lower') throw new Error('위와 아래 중 재질을 골라 주세요.')
    if (doc.finish?.kind !== 'tileset') throw new Error('먼저 마무리를 실행해 주세요.')
    const finish = structuredClone(doc.finish)
    const variants = finish.variants[side]
    let changes: EditChange[]
    if (cut === undefined) {
      if (variants.length >= TILESET_VARIANT_LIMIT) throw new Error('한쪽에 변형을 다섯 장까지 더할 수 있습니다.')
      const base = side === 'upper' ? finish.tiles.at(-1)! : finish.lower ?? finish.tiles[0]
      const duplicate = duplicateFrame(doc, base)
      variants.push(duplicate.frameId)
      changes = duplicate.changes
    } else {
      const index = variants.indexOf(cut)
      if (index < 0) throw new Error('지울 변형을 골라 주세요.')
      variants.splice(index, 1)
      changes = deleteFrame(doc, cut)
    }
    if (variants.length || finish.weights) {
      const weights = (count: number) => {
        const unit = count % 2 ? 2 : 1
        return [Math.max(1, Math.floor(3 * count * unit / 2)), ...Array<number>(count).fill(unit)]
      }
      finish.weights ??= { upper: weights(finish.variants.upper.length), lower: weights(finish.variants.lower.length) }
      finish.weights[side] = weights(variants.length)
    }
    const change = finishEdit(doc, finish)
    return cut === undefined ? [...changes, change] : [change, ...changes]
  })
}

type Context = Awaited<ReturnType<typeof stageContext>>
type TileDocument = NonNullable<Awaited<ReturnType<typeof readDraft>>>['document']

async function orientedTile(ctx: Context, doc: TileDocument, transform: TileTransform) {
  const { cut, rotate, flipX, flipY } = transform
  // Only the mask tiles: the lower fill and the variants have no mask to check against.
  if (doc.finish?.kind !== 'tileset' || !doc.finish.tiles.includes(cut)) {
    throw new Error('시트의 경계 타일을 골라 주세요. 아래 바탕과 변형은 돌리거나 뒤집지 않습니다.')
  }
  const settings = (await readTileRequest(ctx.asset))?.settings
  if (settings?.kind !== 'tileset' || ![0, 90, 180, 270].includes(rotate) ||
      typeof flipX !== 'boolean' || typeof flipY !== 'boolean') {
    throw new Error('타일을 돌리거나 뒤집는 방법을 골라 주세요.')
  }
  if (rotate && (settings.tileset.view === 'quarter' || doc.width !== doc.height)) {
    throw new Error('쿼터뷰 타일은 뒤집기만 할 수 있습니다.')
  }
  const image = decodePng(await framePng(ctx.asset, doc, cut))
  const moved: Rgba = { ...image, data: Buffer.from(image.data) }
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      let sx = flipX ? image.width - 1 - x : x
      let sy = flipY ? image.height - 1 - y : y
      if (rotate === 90) [sx, sy] = [sy, image.height - 1 - sx]
      if (rotate === 180) [sx, sy] = [image.width - 1 - sx, image.height - 1 - sy]
      if (rotate === 270) [sx, sy] = [image.width - 1 - sy, sx]
      const from = (sy * image.width + sx) * 4
      moved.data.set(image.data.subarray(from, from + 4), (y * image.width + x) * 4)
    }
  }
  return { image, moved, settings, finish: doc.finish }
}

export function transformTile(target: StageTarget, transform: TileTransform, draftHash: string) {
  return editTile(target, draftHash, '타일 돌리기와 뒤집기', async (ctx, doc) => {
    const layer = doc.layers.find((layer) => layer.kind === 'pixel')
    if (!layer || doc.layers.filter(({ kind }) => kind === 'pixel').length !== 1) throw new Error('타일을 몸 레이어 하나에 모아 주세요.')
    const { image, moved } = await orientedTile(ctx, doc, transform)
    const cells: CellEdit[] = []
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        const before = pixelAt(image, x, y)
        const after = pixelAt(moved, x, y)
        if (before !== after) cells.push({ x, y, before, after })
      }
    }
    return cells.length ? [{ type: 'cells', layerId: layer.id, frameId: transform.cut, cells }] : []
  })
}

export async function previewTileTransform(target: StageTarget, transform: TileTransform, draftHash: string, options: TileRunOptions) {
  const ctx = await stageContext(target)
  const draft = await readDraft(ctx)
  if (ctx.id !== TILESET_FINISH_STAGE || !draft || documentHash(draft.document) !== draftHash) {
    throw new Error('작업본이 바뀌었습니다. 다시 열어 주세요.')
  }
  const { moved, settings, finish } = await orientedTile(ctx, draft.document, transform)
  const inputs = draft.origin?.inputs ?? []
  const input = inputs.find(({ stageId }) => stageId === TOUCH)
  if (!input) throw new Error('마무리의 기준 섬을 찾을 수 없습니다.')
  const source = await readPinned(ctx.asset, input)
  const pinned = await tileMaterialPictures({ asset: ctx.asset, inputs })
  const tile = finish.tiles.indexOf(transform.cut)
  const { rotate, flipX, flipY } = transform
  const { result, checks } = await runTileMode(ctx.asset, {
    mode: 'tileset-check', settings, document: draft.document, finish,
    island: await framePng(ctx.asset, source.document),
    materials: { upper: pinned.upper?.bytes, lower: pinned.lower?.bytes },
    transforms: [{ tile, rotate, flipX, flipY }]
  }, tmpdir(), options)
  const key = `${tile}:${rotate}:${Number(flipX)}:${Number(flipY)}`
  return { image: pngUrl(encodePng(moved)), runs: result.maskTransforms?.[key] ?? [], checked: checks.some(({ id, text }) => id === 'masks' && !text.includes('색을 구별할 수 없어')) }
}
