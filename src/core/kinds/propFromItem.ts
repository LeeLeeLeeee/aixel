import { join } from 'node:path'
import { ITEM_FINISH_STAGE, PROP_FINISH_STAGE, defaultPropCollision } from '../../shared/kinds'
import { assetViewpoint } from '../../shared/mannequin'
import { propFromItemPlan, type ItemForProp } from '../../shared/propFromItem'
import { createAsset, openAsset, type AssetHandle } from '../asset'
import { writeJsonAtomic } from '../fsx'
import { openLibrary, readProfile } from '../library'
import type { PixelDocument } from '../methods/pixel/document'
import { drawingProfile } from '../profile'
import { blankImage, encodePng, paste, pixelAt } from '../png'
import { StageStore } from '../stage'
import { drawnOutlineRule } from '../stages/kindPixelization'
import { readKindRequest } from '../stages/kinds'
import { withPalette } from '../stages/paletteChoice'
import { finishedKindPicture, pixelDocument, pngUrl } from '../stages/pictures'
import { graphLock, versionRef } from '../stages/state'
import { KIND_STAGES, type KindRequestFile } from './registry'

type Target = { root: string; assetId: string }

async function readItem(asset: AssetHandle) {
  const request = await readKindRequest(asset)
  const version = await new StageStore<PixelDocument>(asset, ITEM_FINISH_STAGE).latestVersion()
  if (request?.settings.kind !== 'item' || version?.document.finish?.kind !== 'item') throw new Error('픽셀 아이템의 마무리를 확정한 뒤 소품으로 만들 수 있습니다.')
  const profile = asset.meta.profile ? await readProfile(asset.lib, asset.meta.profile.gameId) : null
  const picture = await finishedKindPicture(asset, version.document)
  const { width, height } = picture
  const view: ItemForProp = {
    version: version.version, name: asset.meta.name, png: pngUrl(encodePng(picture)), size: width,
    anchor: version.document.finish.anchor ?? { x: Math.floor(width / 2), y: height },
    view: assetViewpoint(profile, asset.meta), tileSize: profile?.tileSize?.width ?? 16
  }
  return { request, version, profile, picture, view }
}

export async function itemForProp({ root, assetId }: Target): Promise<ItemForProp> {
  return (await readItem(await openAsset(await openLibrary(root), assetId))).view
}

/**
 * A new prop with the item's confirmed picture, 04 손질 and 05 마무리 confirmed. It keeps no tie to the item but the record
 * of where it came from (`variantOf`, `copiedFrom`). The item's 「마무리」 is in the copied cells, so the prop has none.
 */
export async function propFromItem({ root, assetId }: Target, choice: { version: number; name: string; tileSize: number }): Promise<{ assetId: string; stageId: string }> {
  const name = choice.name.trim()
  if (!name || name.length > 100) throw new Error('새 소품 이름을 1~100자로 적어 주세요.')
  const lib = await openLibrary(root)
  const item = await openAsset(lib, assetId)
  return graphLock(item, async () => {
    const { request, version, profile, picture, view } = await readItem(await openAsset(lib, assetId))
    if (version.version !== choice.version) throw new Error(`그사이 마무리 ${version.version}판이 확정됐습니다. 화면을 보고 다시 만들어 주세요.`)
    const plan = propFromItemPlan(view, choice.tileSize)
    if (typeof plan === 'string') throw new Error(plan)
    const { canvas, shift, anchor } = plan
    const image = blankImage(canvas.width, canvas.height)
    paste(image, picture, shift.x, shift.y, undefined, true)
    const settings: KindRequestFile['settings'] = { kind: 'prop', prop: plan.settings }
    const { fit: _fit, ...base } = KIND_STAGES.prop.defaults(settings, profile)
    const outline = await drawnOutlineRule(item)
    const file: KindRequestFile = {
      schemaVersion: 1, request: request.request, settings, defaults: withPalette(base, request.palette ?? null),
      // An item floats in its cell, so the copy is not asked to touch the bottom row as a drawn prop is.
      fit: 'object', profile: drawingProfile(profile), references: [], ...(request.palette && { palette: request.palette }),
      copiedFrom: { source: versionRef(item, version), name: item.meta.name, anchor: view.anchor, shift }
    }
    const made = await createAsset(lib, {
      kind: 'prop', method: 'pixel', name, profile: profile && { gameId: profile.gameId, version: profile.version },
      variantOf: { assetId, version: version.version }
    }, async (staged) => {
      if (outline === null) await writeJsonAtomic(join(staged.dir, 'meta.json'), { ...staged.meta, outline: false })
      await writeJsonAtomic(join(staged.dir, 'kind-request.json'), file)
      const drawn = new Set<string>()
      for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
        const color = pixelAt(image, x, y)
        if (color) drawn.add(color)
      }
      const doc = pixelDocument(canvas.width, canvas.height, [...new Set([...version.document.palette, ...drawn])], await staged.blobs.put(encodePng(image), 'png'))
      const touch = new StageStore<PixelDocument>(staged, '04-touch')
      await touch.createDraft(doc, 'human')
      const pin = versionRef(staged, await touch.commitVersion('human'))
      const finish = new StageStore<PixelDocument>(staged, PROP_FINISH_STAGE)
      await finish.createDraft({ ...doc, finish: { kind: 'prop', anchor, collision: defaultPropCollision(plan.settings), light: null } }, 'human', { inputs: [pin], startedFrom: pin })
      await finish.commitVersion('human')
    })
    return { assetId: made.meta.assetId, stageId: PROP_FINISH_STAGE }
  })
}
