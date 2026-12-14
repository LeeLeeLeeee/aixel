import { randomUUID } from 'node:crypto'
import { access, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assetPaths, openAsset, saveAssetMeta } from '../../src/core/asset'
import { writeExportBundle } from '../../src/core/exportBundle'
import { writeJsonAtomic } from '../../src/core/fsx'
import { sha256 } from '../../src/core/hash'
import { importPicture } from '../../src/core/importPicture'
import { libraryPaths } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { readExportPreview, sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { motionStageId, settingsPath, type MotionSettings } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { DIRECTIONS_STAGE, withFlips } from '../../src/shared/rig'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

async function fixture() {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '생쥐', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  const base = await touch.commitVersion('human')
  const input = versionRef(asset, base)
  const cut = async (x: number) => {
    const image = blankImage(6, 4)
    setPixel(image, x, 1, RED)
    return asset.blobs.put(encodePng(image), 'png')
  }
  const confirm = async (stage: StageStore<PixelDocument>, document: PixelDocument) => {
    await stage.replaceDraft(document, 'human', { inputs: [input], startedFrom: null }, await stage.hasDraft() ? await stage.readDraft() : null)
    return stage.commitVersion('human')
  }
  const directions = new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE)
  const drawDirections = async (direction: 'ne' | 'nw', x = 1) => {
    const doc = pixelDocument(6, 4, [DARK, RED], await cut(x))
    doc.directions = withFlips({ set: 'quarter', base: 'se', drawn: { [direction]: 'f1' }, flip: {} })
    return confirm(directions, doc)
  }
  const addMotion = async (name: string, variants: { dir?: 'ne'; of?: string; draft?: boolean } = {}) => {
    const current = await openAsset(lib, assetId)
    const id = randomUUID()
    current.meta.motions[name] = id
    await saveAssetMeta(current)
    const stage = new StageStore<PixelDocument>(current, motionStageId(id))
    const doc = pixelDocument(6, 4, [DARK, RED], await cut(1))
    doc.frames.push({ id: 'f2', durationMs: 90 })
    const layer = doc.layers[0]
    if (layer.kind !== 'pixel') throw new Error('픽셀 레이어가 필요합니다')
    layer.cels.f2 = { ...layer.cels.f1, image: await cut(3) }
    const { dir, of, draft } = variants
    const settings: MotionSettings = {
      request: { name, description: '', frameCount: 2, loop: true }, source: input, plan: { kind: 'draw', rows: [] }, dir, of
    }
    await stage.createDraft(doc, 'human', { inputs: [input], startedFrom: null })
    await writeJsonAtomic(settingsPath(stage), settings)
    if (!draft) await stage.commitVersion('human')
    return stage
  }
  const preview = () => readExportPreview(lib, assetId)
  const dir = libraryPaths.export(lib.root, assetId)
  return { lib, assetId, asset, touch, directions, drawDirections, addMotion, confirm, preview, dir }
}

const fromUrl = (url: string) => decodePng(Buffer.from(url.split(',')[1], 'base64'))

describe('게임에 보낼 판 미리 보기', () => {
  it('reads exactly the directions and confirmed motions sent, including the first cut, without writing', async () => {
    const f = await fixture()
    await f.drawDirections('ne')
    const walk = await f.addMotion('걷기')
    const diagonal = await f.addMotion('걷기-ne', { dir: 'ne', of: '걷기' })
    await f.addMotion('빠진 원동작-ne', { dir: 'ne', of: '빠진 원동작' })
    await f.addMotion('작업본', { draft: true })
    const before = await readFile(assetPaths.meta(f.asset.dir))
    const preview = await f.preview()
    expect(preview.expectedVersions).toEqual({ [DIRECTIONS_STAGE]: 1, [walk.stageId]: 1, [diagonal.stageId]: 1 })
    expect(preview.rows.find(({ id }) => id === walk.stageId)?.comparison?.status).toBe('new')
    expect(preview.rows.map(({ exclusion }) => exclusion).filter(Boolean)).toHaveLength(2)
    expect(await readFile(assetPaths.meta(f.asset.dir))).toEqual(before)
    await expect(access(f.dir)).rejects.toThrow()
    await sendToGame(f.lib, f.assetId, preview.baseVersion!, { expectedVersions: preview.expectedVersions })
    const manifest = JSON.parse(await readFile(join(f.dir, 'export.json'), 'utf8'))
    const rows = preview.rows.filter(({ kind, exclusion }) => kind !== 'direction' && !exclusion)
    expect(rows.map(({ name }) => name).sort()).toEqual(Object.keys(manifest.motions).sort())
    for (const [file, hash] of Object.entries(manifest.files)) expect(sha256(await readFile(join(f.dir, file)))).toBe(hash)
    const cut = fromUrl(preview.rows.find(({ id }) => id === walk.stageId)!.comparison!.current!)
    const actual = decodePng(await readFile(join(f.dir, '걷기.png')))
    expect(cut.width).toBe(6)
    for (let y = 0; y < cut.height; y++) for (let x = 0; x < cut.width; x++) expect(pixelAt(cut, x, y)).toBe(pixelAt(actual, x, y))
  })

  it('refuses changed, added and removed motion and direction versions even when the base is unchanged', async () => {
    const f = await fixture()
    await f.drawDirections('ne')
    const walk = await f.addMotion('걷기')
    const diagonal = await f.addMotion('걷기-ne', { dir: 'ne', of: '걷기' })
    const send = (versions: Record<string, number>) => sendToGame(f.lib, f.assetId, 1, { expectedVersions: versions })
    const first = (await f.preview()).expectedVersions
    await walk.commitVersion('human')
    await expect(send(first)).rejects.toThrow(/보내려던 사이.*화면을 보고 다시 보내 주세요/)
    const second = (await f.preview()).expectedVersions
    const jump = await f.addMotion('뛰기')
    await expect(send(second)).rejects.toThrow('보내려던 사이')
    const third = (await f.preview()).expectedVersions
    await f.drawDirections('ne', 2)
    await expect(send(third)).rejects.toThrow('보내려던 사이')
    const fourth = (await f.preview()).expectedVersions
    await rm(settingsPath(jump))
    await expect(send(fourth)).rejects.toThrow('보내려던 사이')
    const fifth = (await f.preview()).expectedVersions
    await f.drawDirections('nw')
    const sixth = await f.preview()
    expect(sixth.expectedVersions).not.toHaveProperty(diagonal.stageId)
    expect(sixth.rows.find(({ id }) => id === diagonal.stageId)?.exclusion).toMatchObject({ kind: 'missing-direction' })
    await expect(send(fifth)).rejects.toThrow('보내려던 사이')
    await expect(send(sixth.expectedVersions)).resolves.toMatchObject({ exportVersion: 1 })
  })

  it('reports remaining history, real first-cut differences and missing marks separately from new rows', async () => {
    const f = await fixture()
    const walk = await f.addMotion('걷기')
    const first = await f.preview()
    await sendToGame(f.lib, f.assetId, 1, { expectedVersions: first.expectedVersions })
    const previous = await walk.readVersion(1)
    const doc = structuredClone(previous.document)
    const layer = doc.layers[0]
    if (layer.kind !== 'pixel') throw new Error('픽셀 레이어가 필요합니다')
    layer.cels.f1.x = 1
    layer.cels.f2.x = -1
    await f.confirm(walk, doc)
    const next = await f.preview()
    expect(next.rows.find(({ id }) => id === walk.stageId)?.comparison).toMatchObject({ status: 'ready', previousVersion: 1, changedCells: 2, movedPoints: null })
    await sendToGame(f.lib, f.assetId, 1, { expectedVersions: next.expectedVersions })
    const after = await f.preview()
    expect(after.history.map(({ exportVersion, at, stages }) => [exportVersion, Boolean(at), stages.map(({ stageId }) => stageId)])).toEqual([
      [2, true, ['04-touch', walk.stageId]], [1, false, [walk.stageId]]
    ])
    expect(after.historyNote).toContain('덮어')
    await rm(join(walk.dir, 'exported', 'v2.json'))
    const added = await f.addMotion('뛰기')
    const missing = await f.preview()
    expect(missing.rows.find(({ id }) => id === walk.stageId)?.comparison?.status).toBe('record-missing')
    expect(missing.rows.find(({ id }) => id === added.stageId)?.comparison?.status).toBe('new')
  })

  it('compares a finished direction including its flip and counts moved points in the motion’s first cut', async () => {
    const f = await fixture()
    await f.drawDirections('ne')
    const walk = await f.addMotion('걷기', { draft: true })
    const draft = await walk.readDraft()
    const doc = structuredClone(draft.document)
    const layer = doc.layers[0]
    if (layer.kind !== 'pixel') throw new Error('픽셀 레이어가 필요합니다')
    const pivot = { x: 1, y: 1 }
    doc.layers = [{
      id: 'rig', kind: 'rig-part', name: '부위', visible: true,
      parts: [{ id: 'torso', name: '몸통', parent: null, pivot, anchor: pivot }],
      shapes: [{ id: 'torso.base', name: '몸통', partId: 'torso', image: layer.cels.f1.image, pivot }],
      frames: {
        f1: [{ partId: 'torso', shapeId: 'torso.base', x: 0, y: 0, z: 0, swap: {} }],
        f2: [{ partId: 'torso', shapeId: 'torso.base', x: 1, y: 0, z: 0, swap: {} }]
      }
    }]
    await f.confirm(walk, doc)
    const first = await f.preview()
    await sendToGame(f.lib, f.assetId, 1, { expectedVersions: first.expectedVersions })
    await f.drawDirections('ne', 2)
    const rig = doc.layers[0]
    if (rig.kind !== 'rig-part') throw new Error('부위 레이어가 필요합니다')
    rig.frames.f1[0].x = 1
    rig.frames.f2[0].x = 2
    await f.confirm(walk, doc)
    const next = await f.preview()
    const compar = next.rows.find(({ id }) => id === 'direction:ne')?.comparison
    const flipped = next.rows.find(({ id }) => id === 'direction:nw')?.comparison
    expect(compar).toMatchObject({ status: 'ready', changedCells: 2, movedPoints: null })
    expect(flipped).toMatchObject({ status: 'ready', changedCells: 2 })
    expect(fromUrl(flipped!.previous!).data).not.toEqual(fromUrl(compar!.previous!).data)
    expect(next.rows.find(({ id }) => id === walk.stageId)?.comparison).toMatchObject({ status: 'ready', changedCells: 2, movedPoints: 1 })
  })

  it('shows old motion sources separately from duplicate names and stale directions', async () => {
    const f = await fixture()
    await f.drawDirections('ne')
    const walk = await f.addMotion('Walk')
    await f.addMotion('walk')
    const draft = await f.touch.readDraft()
    const doc = structuredClone(draft.document)
    const layer = doc.layers.find((item) => item.kind === 'pixel')
    if (!layer) throw new Error('픽셀 레이어가 필요합니다')
    layer.cels[doc.frames[0].id].x = 1
    await f.confirm(f.touch, doc)
    const next = await f.preview()
    expect(next.blockers).toEqual([expect.stringContaining('방향 단계를'), '같은 이름의 동작이 있습니다: walk'])
    expect(next.olderSourceMotions).toEqual(['Walk', 'walk'])
    expect(next.rows.find(({ id }) => id === walk.stageId)).toMatchObject({
      source: { stageId: '04-touch', version: 1 }, latestSource: { stageId: '04-touch', version: 2 }, olderSource: true
    })
    await expect(sendToGame(f.lib, f.assetId, 2, { expectedVersions: next.expectedVersions })).rejects.toThrow(next.blockers[0])
  })

  it('keeps the old bundle on failure and sees the published pending stage marks before retrying', async () => {
    const f = await fixture()
    const walk = await f.addMotion('걷기')
    await sendToGame(f.lib, f.assetId, 1, { expectedVersions: (await f.preview()).expectedVersions })
    await walk.commitVersion('human')
    const expectedVersions = (await f.preview()).expectedVersions
    const stop = () => { throw new Error('앱이 꺼짐') }
    await expect(writeExportBundle(f.lib, f.assetId, { expectedVersions, beforePublish: stop })).rejects.toThrow('앱이 꺼짐')
    expect((await f.preview()).lastExport?.exportVersion).toBe(1)
    await expect(writeExportBundle(f.lib, f.assetId, { expectedVersions, afterPublish: stop })).rejects.toThrow('앱이 꺼짐')
    const published = await f.preview()
    expect(published.lastExport?.exportVersion).toBe(2)
    expect(published.history[0].stages).toEqual([{ stageId: '04-touch', version: 1 }, { stageId: walk.stageId, version: 2 }])
    expect(published.blockers.join(' ')).toContain('이미 게임에 보냈습니다')
    expect(await readdir(join(walk.dir, 'exported'))).toEqual(['v1.json'])
    await expect(sendToGame(f.lib, f.assetId, 1, { expectedVersions })).rejects.toThrow('이미 게임에 보냈습니다')
    expect(await readdir(join(walk.dir, 'exported'))).toEqual(['v1.json', 'v2.json'])
  })
})
