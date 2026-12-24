import { encodeGif } from '../../../shared/gif'
import type { GifScale, MotionGifPreview, MotionGifSource } from '../../../shared/motionGif'
import { isMotionStage } from '../../../shared/motions'
import { openAsset } from '../../asset'
import { writeFileAtomic } from '../../fsx'
import { openLibrary } from '../../library'
import { encodePng } from '../../png'
import { documentHash, StageStore } from '../../stage'
import { cutKinds, drawnLayer } from '../../stages/drawnCuts'
import { readMotion } from '../../stages/motions'
import { pngUrl } from '../../stages/pictures'
import type { PixelDocument } from './document'
import { BODY_KINDS, PREVIEW_KINDS, renderFrame } from './render'

const CHANGED = '그사이 동작이 바뀌었습니다. GIF로 저장할 구간을 다시 골라 주세요.'

async function readGifSource(source: MotionGifSource) {
  const { root, assetId, stageId = '04-touch' } = source.target
  const motion = isMotionStage(stageId)
  const asset = await openAsset(await openLibrary(root), assetId)
  if (asset.meta.kind !== 'character' || (!motion && (stageId !== '04-touch' || !source.tag))) {
    throw new Error('캐릭터의 동작 시간줄에서 GIF로 저장할 수 있습니다.')
  }
  const stage = new StageStore<PixelDocument>(asset, stageId)
  const stored = source.version !== undefined ? await stage.readVersion(source.version)
    : await stage.hasDraft() ? await stage.readDraft() : await stage.latestVersion()
  if (!stored || documentHash(stored.document) !== source.hash) throw new Error(CHANGED)
  const doc = stored.document
  const tag = source.tag && doc.tags.find(({ name }) => name === source.tag)
  if (source.tag && !tag) throw new Error('이 판에 고른 동작 구간이 없습니다.')
  const first = tag ? doc.frames.findIndex(({ id }) => id === tag.from) : 0
  const last = tag ? doc.frames.findIndex(({ id }) => id === tag.to) : doc.frames.length - 1
  const frames = doc.frames.slice(first, last + 1).map(({ id, durationMs }, index) => ({
    id, number: first + index + 1, ms: durationMs
  }))
  const settings = motion ? await readMotion(stage) : null
  const picture = source.version === undefined ? settings : { picture: drawnLayer(doc) ? 'drawn' as const : undefined }
  const kinds = source.polish ? BODY_KINDS : picture ? cutKinds(picture) : PREVIEW_KINDS
  const render = (id: string) => renderFrame(doc, asset, id, kinds, true)
  return { width: doc.width, height: doc.height, frames, render, kinds,
    name: [asset.meta.name, source.tag ?? settings?.request.name].filter(Boolean).join(' - ') }
}

export async function previewMotionGif(source: MotionGifSource): Promise<MotionGifPreview> {
  const { width, height, frames, render } = await readGifSource(source)
  return { width, height, frames: await Promise.all(frames.map(async (frame) => ({
    ...frame, picture: pngUrl(encodePng(await render(frame.id)))
  }))) }
}

export async function prepareMotionGif(source: MotionGifSource, frameIds: string[], scale: GifScale) {
  if (scale !== 1 && scale !== 2 && scale !== 4) throw new Error('GIF 크기는 1배, 2배, 4배 중에서 골라 주세요.')
  const { width, height, frames, render, kinds, name } = await readGifSource(source)
  const first = frames.findIndex(({ id }) => id === frameIds[0])
  const selected = frames.slice(first, first + frameIds.length)
  if (first < 0 || selected.length !== frameIds.length || selected.some(({ id }, i) => id !== frameIds[i])) {
    throw new Error('GIF로 저장할 이어진 컷을 골라 주세요.')
  }
  const result = encodeGif({ width, height }, await Promise.all(selected.map(async ({ id, ms }) => ({
    rgba: (await render(id)).data, ms
  }))), scale)
  if (!result.ok) {
    const why = result.reason === 'colors' ? `색표가 ${result.colors}칸으로 256칸을 넘습니다.`
      : result.reason === 'alpha' ? '반투명 픽셀이 있습니다.' : '길이가 20ms보다 짧습니다.'
    throw new Error(`${selected[result.frame].number}번 컷 · ${why}`)
  }
  const filename = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || '동작'
  return {
    filename: `${filename}-${scale}배.gif`,
    async write(path: string) {
      const fresh = await readGifSource(source)
      if (fresh.kinds.join() !== kinds.join()) throw new Error(CHANGED)
      await writeFileAtomic(path, result.bytes)
    }
  }
}
