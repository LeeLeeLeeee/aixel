import { TILESET_FINISH_STAGE, TILESET_VARIANT_LIMIT, type TileTransform } from '../../shared/tileKinds'
import type { StageTarget } from '../../shared/stages'
import type { EditChange } from '../edits'
import { finishEdit } from '../kinds/finishChanges'
import { framePng } from '../kinds/run'
import type { CellEdit } from '../methods/pixel/cells'
import { deleteFrame, duplicateFrame } from '../methods/pixel/frameChanges'
import { decodePng, pixelAt } from '../png'
import { documentHash } from '../stage'
import { stageContext } from './character'
import { readTileRequest } from './kinds'
import { graphLock, readDraft, store, viewStage } from './state'

async function editTile(target: StageTarget, draftHash: string, reason: string, edit: (
  ctx: Awaited<ReturnType<typeof stageContext>>, document: NonNullable<Awaited<ReturnType<typeof readDraft>>>['document']
) => Promise<EditChange[]> | EditChange[]) {
  const ctx = await stageContext(target)
  if (ctx.id !== TILESET_FINISH_STAGE) throw new Error('타일셋 05에서만 타일을 고칠 수 있습니다.')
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
    if (doc.finish?.kind !== 'tileset') throw new Error('먼저 05 마무리를 실행해 주세요.')
    const finish = structuredClone(doc.finish)
    const variants = finish.variants[side]
    let changes: EditChange[]
    if (cut === undefined) {
      if (variants.length >= TILESET_VARIANT_LIMIT) throw new Error('한쪽에 변형을 네 장까지 더할 수 있습니다.')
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

export function transformTile(target: StageTarget, transform: TileTransform, draftHash: string) {
  return editTile(target, draftHash, '타일 돌리기와 뒤집기', async (ctx, doc) => {
    const { cut, rotate, flipX, flipY } = transform
    if (doc.finish?.kind !== 'tileset' || ![...doc.finish.tiles, doc.finish.lower].includes(cut)) {
      throw new Error('시트의 타일을 골라 주세요.')
    }
    const settings = (await readTileRequest(ctx.asset))?.settings
    if (![0, 90, 180, 270].includes(rotate) || typeof flipX !== 'boolean' || typeof flipY !== 'boolean') {
      throw new Error('타일을 돌리거나 뒤집는 방법을 골라 주세요.')
    }
    if (rotate && (settings?.kind !== 'tileset' || settings.tileset.view === 'quarter' || doc.width !== doc.height)) {
      throw new Error('쿼터뷰 타일은 뒤집기만 할 수 있습니다.')
    }
    const layer = doc.layers.find((layer) => layer.kind === 'pixel')
    if (!layer || doc.layers.filter(({ kind }) => kind === 'pixel').length !== 1) throw new Error('타일을 몸 레이어 하나에 모아 주세요.')
    const image = decodePng(await framePng(ctx.asset, doc, cut))
    const cells: CellEdit[] = []
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        let sx = flipX ? image.width - 1 - x : x
        let sy = flipY ? image.height - 1 - y : y
        if (rotate === 90) [sx, sy] = [sy, image.height - 1 - sx]
        if (rotate === 180) [sx, sy] = [image.width - 1 - sx, image.height - 1 - sy]
        if (rotate === 270) [sx, sy] = [image.width - 1 - sy, sx]
        const before = pixelAt(image, x, y)
        const after = pixelAt(image, sx, sy)
        if (before !== after) cells.push({ x, y, before, after })
      }
    }
    return cells.length ? [{ type: 'cells', layerId: layer.id, frameId: cut, cells }] : []
  })
}
