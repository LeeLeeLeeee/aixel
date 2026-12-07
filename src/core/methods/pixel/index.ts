import type { AssetMeta } from '../../asset'
import { hashJson } from '../../hash'
import type { DrawingMethod, MethodContext, MethodExport } from '../../method'
import { encodePng } from '../../png'
import { applyCellsChange } from './cells'
import { checkPixelDocument } from './checks'
import { parsePixelDocument, type PixelDocument } from './document'
import { BODY_KINDS, PREVIEW_KINDS, renderFrame } from './render'

export const PIXEL_EXPORT_STAGE = '04-touch'
export const BASE_PICTURE = '기준그림'.normalize('NFC')

export const pixelMethod: DrawingMethod<PixelDocument> = {
  id: 'pixel',
  label: '픽셀',
  exportStage: PIXEL_EXPORT_STAGE,
  parseDocument: parsePixelDocument,
  legacyDocumentHash({ tags, ...doc }) {
    if (tags.length === 0) return hashJson({ ...doc, schemaVersion: 1 })
    return undefined
  },
  applyChange: applyCellsChange,

  async commitBlockers(doc, ctx) {
    return (await checkPixelDocument(doc, ctx)).filter((f) => f.blocking).map((f) => `${f.label} (${f.x},${f.y}) ${f.frameId}`)
  },

  async renderPreview(doc, ctx, opts) {
    const frameId = opts?.frame ?? doc.frames[0].id
    return encodePng(await renderFrame(doc, ctx, frameId, PREVIEW_KINDS))
  },

  placeMarks(_doc, marks, view) {
    return marks.map((m) => ({ left: m.x * view.scale, top: m.y * view.scale, width: m.width * view.scale, height: m.height * view.scale, label: m.label }))
  },

  async exportFiles(doc: PixelDocument, ctx: MethodContext, meta: AssetMeta): Promise<MethodExport> {
    if (meta.kind !== 'character') throw new Error(`지금은 캐릭터 기준 그림만 내보냅니다(이 에셋: ${meta.kind})`)
    const base = await renderFrame(doc, ctx, doc.frames[0].id, BODY_KINDS)
    if (!base.data.some((v, i) => i % 4 === 3 && v !== 0)) throw new Error('기준 그림이 비어 있습니다')
    const assetJson: Record<string, unknown> = {
      version: 1,
      kind: 'character',
      motions: { [BASE_PICTURE]: { frameWidth: doc.width, frameHeight: doc.height, frameCount: 1 } }
    }
    if (doc.palette.length >= 2 && doc.palette.length <= 256) assetJson.palette = { file: null, colors: doc.palette }
    const rigParts = doc.layers.flatMap((l) => (l.kind === 'rig-part' ? l.parts : []))
    return {
      files: [{ path: `${BASE_PICTURE}.png`, bytes: encodePng(base) }],
      assetJson,
      motions: [BASE_PICTURE],
      rig: { body: null, weaponPart: rigParts.some((p) => /weapon|무기/i.test(p.name)), hasPartRig: rigParts.length > 0 }
    }
  }
}
