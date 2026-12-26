import type { AssetMeta } from '../../asset'
import { hashJson } from '../../hash'
import type { DrawingMethod, MethodContext, MethodExport } from '../../method'
import { blankImage, encodePng, paste, type Rgba } from '../../png'
import { finishImage } from './finishImage'
import { applyCellsChange } from './cells'
import { checkPixelDocument } from './checks'
import { lockedLayerWhy } from './layerChanges'
import { hasSchema3Fields, parsePixelDocument, type Frame, type PixelDocument } from './document'
import { BODY_KINDS, PREVIEW_KINDS, renderFrame } from './render'

export const PIXEL_EXPORT_STAGE = '04-touch'
export const BASE_PICTURE = '기준그림'.normalize('NFC')

export const pixelMethod: DrawingMethod<PixelDocument> = {
  id: 'pixel',
  label: '픽셀',
  exportStage: PIXEL_EXPORT_STAGE,
  parseDocument: parsePixelDocument,
  legacyDocumentHashes(doc) {
    // Schema 3 only added optional rig fields, so a document without them hashes as it was saved under schema 2.
    if (hasSchema3Fields(doc)) return []
    const { tags, ...rest } = doc
    const hashes = [hashJson({ ...doc, schemaVersion: 2 })]
    if (tags.length === 0) hashes.push(hashJson({ ...rest, schemaVersion: 1 }))
    return hashes
  },
  applyChange: applyCellsChange,
  editWhy: lockedLayerWhy,

  async commitBlockers(doc, ctx) {
    return (await checkPixelDocument(doc, ctx, undefined, { stray: false })).filter((f) => f.blocking).map((f) => `${f.label} (${f.x},${f.y}) ${f.frameId}`)
  },

  async renderPreview(doc, ctx, opts) {
    const frameId = opts?.frame ?? doc.frames[0].id
    return encodePng(await renderFrame(doc, ctx, frameId, PREVIEW_KINDS))
  },

  async output(doc, ctx) {
    const png = encodePng(await renderFrame(doc, ctx, doc.frames[0].id, BODY_KINDS))
    const { hash } = await ctx.blobs.put(png, 'png')
    return { shape: 'picture', picture: { hash, ext: 'png' }, width: doc.width, height: doc.height, palette: [...doc.palette] }
  },

  placeMarks(_doc, marks, view) {
    return marks.map((m) => ({ left: m.x * view.scale, top: m.y * view.scale, width: m.width * view.scale, height: m.height * view.scale, label: m.label }))
  },

  async exportFiles(doc: PixelDocument, ctx: MethodContext, meta: AssetMeta): Promise<MethodExport> {
    if (meta.kind !== 'character') throw new Error(`지금은 캐릭터만 내보냅니다(이 에셋: ${meta.kind})`)
    const motions = motionFrames(doc)
    const baseFrame = motions.find((m) => m.name === BASE_PICTURE)?.frames[0] ?? doc.frames[0]
    // M14b: what goes to the game is finished (meta.json `finish`); the document stays as drawn.
    const finished = (image: Rgba, frame?: { width: number; height: number }) => finishImage(image, doc.palette, meta.finish, frame) as Rgba
    const base = finished(await renderFrame(doc, ctx, baseFrame.id, BODY_KINDS))
    if (!base.data.some((v, i) => i % 4 === 3 && v !== 0)) throw new Error('기준 그림이 비어 있습니다')
    const fields = (name: string): Record<string, unknown> => meta.motionFields?.[name] ?? {}
    const layout: Record<string, unknown> = { [BASE_PICTURE]: { frameWidth: doc.width, frameHeight: doc.height, frameCount: 1, ...fields(BASE_PICTURE) } }
    const files = [{ path: `${BASE_PICTURE}.png`, bytes: encodePng(base) }]
    for (const motion of motions) {
      if (motion.name === BASE_PICTURE) continue
      const sheet = blankImage(doc.width * motion.frames.length, doc.height)
      for (const [i, frame] of motion.frames.entries()) paste(sheet, await renderFrame(doc, ctx, frame.id, PREVIEW_KINDS), i * doc.width, 0)
      files.push({ path: `${motion.name}.png`, bytes: encodePng(finished(sheet, doc)) })
      const durations = motion.frames.map((f) => f.durationMs)
      const omitted = meta.omittedLayout?.[motion.name]
      layout[motion.name] = {
        frameWidth: doc.width,
        frameHeight: doc.height,
        frameCount: motion.frames.length,
        ...(omitted?.durations && omitted.durations.join() === durations.join() ? {} : { durations }),
        ...(omitted?.loop === motion.loop ? {} : { loop: motion.loop }),
        ...fields(motion.name)
      }
    }
    for (const [path, ref] of Object.entries(meta.carriedFiles ?? {})) files.push({ path, bytes: await ctx.blobs.get(ref) })
    const assetJson: Record<string, unknown> = { ...meta.assetFields, version: 1, kind: 'character', motions: layout }
    if (doc.palette.length >= 2 && doc.palette.length <= 256) assetJson.palette = { file: null, colors: doc.palette }
    const rigParts = doc.layers.flatMap((l) => (l.kind === 'rig-part' ? l.parts : []))
    return {
      files,
      assetJson,
      motions: Object.keys(layout),
      rig: { body: null, weaponPart: rigParts.some((p) => /weapon|무기/i.test(p.name)), hasPartRig: rigParts.length > 0 }
    }
  }
}

/**
 * The motions a document carries: one per frame tag, named after the tag (`기준그림` is the base picture). A
 * document without tags is one base picture. The game plays a motion forward; `loop` is a tag that repeats forever.
 */
export function motionFrames(doc: PixelDocument): { name: string; frames: Frame[]; loop: boolean }[] {
  if (doc.tags.length === 0) return [{ name: BASE_PICTURE, frames: [doc.frames[0]], loop: false }]
  const names = new Set<string>()
  return doc.tags.map((tag) => {
    const name = tag.name.normalize('NFC')
    if (names.has(name)) throw new Error(`같은 이름의 동작 태그가 둘 있습니다: ${name}`)
    names.add(name)
    if (tag.direction !== 'forward') throw new Error(`게임 동작은 앞으로만 재생합니다. 태그 ${name}의 재생 방향을 forward로 바꿔 주세요`)
    if (/[/\\]|^\.|\.\./.test(name)) throw new Error(`파일 이름으로 쓸 수 없는 동작 이름입니다: ${name}`)
    const start = doc.frames.findIndex((f) => f.id === tag.from)
    const end = doc.frames.findIndex((f) => f.id === tag.to)
    return { name, frames: doc.frames.slice(start, end + 1), loop: tag.repeat === 0 }
  })
}
