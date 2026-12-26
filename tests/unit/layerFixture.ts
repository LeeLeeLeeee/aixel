import { randomUUID } from 'node:crypto'
import { expect } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import type { Cel, Layer, PixelDocument } from '../../src/core/methods/pixel/document'
import { BODY_KINDS, PREVIEW_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { pixelDocument } from '../../src/core/stages/pictures'
import { EditorSession } from '../../src/main/editorService'
import type { EditorAction } from '../../src/shared/editor'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

/** A motion draft of small painted layers, opened in the editor (W230, W231). */
export const GREEN = '#8ea26a'
const FRAMES = ['f1', 'f2', 'f3']
export type Paint = [x: number, y: number, color: string][]

export async function setup(layers: { id: string; kind?: 'pixel' | 'fx'; visible?: boolean; locked?: true; cels: Record<string, Paint | { paint: Paint; cel: Partial<Cel> }> }[]) {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '시험', palette: [DARK, RED, GREEN] })
  const asset = await openAsset(lib, assetId)
  const made = await Promise.all(layers.map(async ({ id, kind = 'pixel', visible = true, locked, cels }): Promise<Layer> => ({
    id, name: kind === 'fx' ? `fx.${id}` : id, kind, visible, ...(locked && { locked }),
    cels: Object.fromEntries(await Promise.all(Object.entries(cels).map(async ([frame, value]) => {
      const { paint, cel } = Array.isArray(value) ? { paint: value, cel: {} } : value
      const image = blankImage(6, 6)
      for (const [x, y, color] of paint) setPixel(image, x, y, color)
      return [frame, { image: await asset.blobs.put(encodePng(image), 'png'), x: 0, y: 0, z: 0, ...cel }] as const
    })))
  })))
  const doc: PixelDocument = { ...pixelDocument(6, 6, [DARK, RED, GREEN]), frames: FRAMES.map((id) => ({ id, durationMs: 100 })), layers: made }
  const stage = new StageStore<PixelDocument>(asset, `motion-${randomUUID()}`)
  await stage.createDraft(doc, 'human')
  const session = await EditorSession.open(lib.root, assetId, stage.stageId)
  return { asset, stage, session, doc: await session.document() }
}
export type Fixture = Awaited<ReturnType<typeof setup>>

export const pictures = async ({ asset }: Fixture, doc: PixelDocument): Promise<string[]> => (await Promise.all(doc.frames.flatMap(({ id }) =>
  [PREVIEW_KINDS, BODY_KINDS].map((kinds) => renderFrame(doc, asset, id, kinds))))).map(({ data }) => Buffer.from(data).toString('base64'))

/** Does it, undoes it and does it again: one step each way, back to exactly the same document. */
export async function step(fixture: Fixture, action: EditorAction): Promise<PixelDocument> {
  const { session } = fixture
  const before = await session.document()
  const { history } = await session.view()
  await session.act(action)
  const after = await session.document()
  expect((await session.view()).history).toHaveLength(history.length + 1)
  await session.undo()
  expect(await session.document()).toEqual(before)
  await session.redo()
  expect(await session.document()).toEqual(after)
  return after
}
