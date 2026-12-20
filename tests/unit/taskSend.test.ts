import { randomUUID } from 'node:crypto'
import { access, cp, mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assetPaths, motionIdFor, openAsset, saveAssetGoal, saveAssetMeta, type AssetHandle } from '../../src/core/asset'
import { writeExportBundle } from '../../src/core/exportBundle'
import { SHADOW } from '../../src/core/stages/motionLayers'
import { initialFit } from '../../src/core/methods/pixel/mannequin'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { writeJsonAtomic } from '../../src/core/fsx'
import { sha256 } from '../../src/core/hash'
import { importPicture } from '../../src/core/importPicture'
import { libraryPaths, openLibrary } from '../../src/core/library'
import { BASE_PICTURE } from '../../src/core/methods/pixel'
import type { PixelDocument, RigPartLayer } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { readExportPreview, sendToGame } from '../../src/core/sendToGame'
import { StageStore, type InputRef } from '../../src/core/stage'
import { motionStageId, readMotion, settingsPath, type MotionSettings } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { setAssetFinish, setSendShadow, versionRef } from '../../src/core/stages/state'
import { SHADOW_MISSING, STAND_MISSING, type ExpectedExportVersions } from '../../src/shared/exportPreview'
import { FINISH_OFF, FINISH_STEP_ON } from '../../src/shared/finish'
import { directionPartsStage, DIRECTIONS_STAGE, RIG_STAGES, withFlips } from '../../src/shared/rig'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

async function fixture(baseEdit?: (doc: PixelDocument, asset: AssetHandle) => void | Promise<void>) {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '생쥐', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  if (baseEdit) {
    const draft = await touch.readDraft()
    const doc = structuredClone(draft.document)
    await baseEdit(doc, asset)
    await touch.replaceDraft(doc, 'human', draft.origin ?? { inputs: [], startedFrom: null }, draft)
  }
  const base = await touch.commitVersion('human')
  const input = versionRef(asset, base)
  const cut = async (x: number, y = 1) => {
    const image = blankImage(6, 4)
    setPixel(image, x, y, RED)
    return asset.blobs.put(encodePng(image), 'png')
  }
  const confirm = async (stage: StageStore<PixelDocument>, document: PixelDocument, inputs: InputRef[] = [input]) => {
    await stage.replaceDraft(document, 'human', { inputs, startedFrom: null }, await stage.hasDraft() ? await stage.readDraft() : null)
    return stage.commitVersion('human')
  }
  const directions = new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE)
  const drawDirections = async (direction: 'ne' | 'nw', x = 1, source = input) => {
    const doc = pixelDocument(6, 4, [DARK, RED], await cut(x))
    doc.directions = withFlips({ set: 'quarter', base: 'se', drawn: { [direction]: 'f1' }, flip: {} })
    return confirm(directions, doc, [source])
  }
  const addMotion = async (name: string, variants: { dir?: 'ne'; of?: string; draft?: boolean; source?: InputRef; edit?: (doc: PixelDocument) => void | Promise<void> } = {}) => {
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
    const { dir, of, draft, source = input } = variants
    await variants.edit?.(doc)
    const settings: MotionSettings = {
      request: { name, description: '', frameCount: 2, loop: true }, source, plan: { kind: variants.source ? 'rig' : 'draw', rows: [] }, dir, of
    }
    await stage.createDraft(doc, 'human', { inputs: [source], startedFrom: null })
    await writeJsonAtomic(settingsPath(stage), settings)
    if (!draft) await stage.commitVersion('human')
    return stage
  }
  const preview = () => readExportPreview(lib, assetId)
  const dir = libraryPaths.export(lib.root, assetId)
  const addRig = async (lowWeapon = false) => {
    const current = await openAsset(lib, assetId)
    current.meta.partRig = 'biped'
    current.meta.partRigAdded = true
    await saveAssetMeta(current)
    const joints = await confirm(new StageStore<PixelDocument>(current, RIG_STAGES[0]), base.document)
    const parts = pixelDocument(6, 4, [DARK, RED], await cut(2))
    const rig: RigPartLayer = {
      id: 'rig', kind: 'rig-part', name: '부위', visible: true,
      parts: [{ id: 'torso', name: '몸통', parent: null, pivot: { x: 0, y: 0 }, anchor: { x: 0, y: 0 } }],
      shapes: [{ id: 'torso.base', name: '몸통', partId: 'torso', image: await cut(2) }],
      frames: { f1: [{ partId: 'torso', shapeId: 'torso.base', x: 0, y: 0, z: 0, swap: {} }] }
    }
    if (lowWeapon) {
      rig.skeleton = { body: 'biped', groundY: 1, height: 2, bones: [], ik: {}, tips: {}, rest: null }
      rig.parts.push({ ...rig.parts[0], id: 'weapon', name: '검' })
      rig.shapes.push({ id: 'weapon.base', name: '검', partId: 'weapon', image: await cut(3, 2) })
      rig.frames.f1.push({ ...rig.frames.f1[0], partId: 'weapon', shapeId: 'weapon.base', z: 1 })
    }
    parts.layers = [rig]
    return versionRef(current, await confirm(new StageStore<PixelDocument>(current, RIG_STAGES[1]), parts, [versionRef(current, joints)]))
  }
  return { lib, assetId, asset, base, touch, directions, drawDirections, addMotion, addRig, confirm, preview, dir, cut }
}

const fromUrl = (url: string) => decodePng(Buffer.from(url.split(',')[1], 'base64'))

async function bundleFiles(dir: string): Promise<Record<string, Buffer>> {
  return Object.fromEntries(await Promise.all((await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((file) => file.isFile()).map(async (file) => {
      const path = join(file.parentPath, file.name)
      return [path.slice(dir.length + 1).normalize('NFC'), await readFile(path)] as const
    })))
}

describe('게임에 보낼 판 미리 보기', () => {
  it('reads exactly the directions and confirmed motions sent, including the first cut, without writing', async () => {
    const f = await fixture()
    await f.drawDirections('ne')
    const walk = await f.addMotion('걷기')
    const diagonal = await f.addMotion('걷기-ne', { dir: 'ne', of: '걷기' })
    await f.addMotion('빠진 원동작-ne', { dir: 'ne', of: '빠진 원동작' })
    await f.addMotion('작업본', { draft: true })
    const asset = await openAsset(f.lib, f.assetId)
    motionIdFor(asset.meta, BASE_PICTURE)
    await saveAssetMeta(asset)
    const before = await readFile(assetPaths.meta(f.asset.dir))
    const preview = await f.preview()
    expect(preview.expectedVersions.stages).toEqual({ [DIRECTIONS_STAGE]: 1, [walk.stageId]: 1, [diagonal.stageId]: 1 })
    expect(preview.rows.find(({ id }) => id === walk.stageId)?.comparison?.status).toBe('new')
    expect(preview.rows.map(({ exclusion }) => exclusion).filter(Boolean)).toHaveLength(2)
    expect(await readFile(assetPaths.meta(f.asset.dir))).toEqual(before)
    await expect(access(f.dir)).rejects.toThrow()

    const baselineRoot = await tempDir()
    await cp(f.lib.root, baselineRoot, { recursive: true })
    const baseline = await openLibrary(baselineRoot)
    await sendToGame(baseline, f.assetId, preview.baseVersion!)
    const beforeBundle = await bundleFiles(libraryPaths.export(baseline.root, f.assetId))
    await sendToGame(f.lib, f.assetId, preview.baseVersion!, { expectedVersions: preview.expectedVersions })
    const afterBundle = await bundleFiles(f.dir)
    const manifest = JSON.parse(afterBundle['export.json'].toString())
    const baselineManifest = JSON.parse(beforeBundle['export.json'].toString())
    expect({ ...manifest, exportedAt: baselineManifest.exportedAt }).toEqual(baselineManifest)
    delete beforeBundle['export.json']
    delete afterBundle['export.json']
    expect(afterBundle).toEqual(beforeBundle)
    const rows = preview.rows.filter(({ kind, exclusion }) => kind !== 'direction' && !exclusion)
    expect(rows.map(({ name }) => name).sort()).toEqual(Object.keys(manifest.motions).sort())
    for (const [file, hash] of Object.entries(manifest.files)) expect(sha256(await readFile(join(f.dir, file)))).toBe(hash)
    const cut = fromUrl(preview.rows.find(({ id }) => id === walk.stageId)!.comparison!.current!)
    const actual = decodePng(await readFile(join(f.dir, '걷기.png')))
    expect(cut.width).toBe(6)
    for (let y = 0; y < cut.height; y++) for (let x = 0; x < cut.width; x++) expect(pixelAt(cut, x, y)).toBe(pixelAt(actual, x, y))
  })

  it('refuses a different base stage with the same confirmed version number', async () => {
    const f = await fixture()
    const first = await f.preview()
    expect(first).toMatchObject({ baseStageId: '04-touch', baseVersion: 1 })
    await f.addRig()
    expect(await f.preview()).toMatchObject({ baseStageId: RIG_STAGES[1], baseVersion: 1 })
    await expect(sendToGame(f.lib, f.assetId, 1, { expectedVersions: first.expectedVersions })).rejects.toThrow('보내려던 사이')
    await expect(access(f.dir)).rejects.toThrow()
  })

  it('sends the confirmed direction foot rows and can resend an older bundle without them', async () => {
    const f = await fixture()
    const confirmed = await f.drawDirections('ne')
    const draftImage = blankImage(6, 4)
    setPixel(draftImage, 1, 3, RED)
    const draft = pixelDocument(6, 4, [DARK, RED], await f.asset.blobs.put(encodePng(draftImage), 'png'))
    draft.directions = confirmed.document.directions
    await f.directions.replaceDraft(draft, 'human', { inputs: [versionRef(f.asset, f.base)], startedFrom: null }, await f.directions.readDraft())
    await setAssetFinish({ root: f.lib.root, assetId: f.assetId }, { ...FINISH_OFF, outline: FINISH_STEP_ON.outline })

    const send = async () => {
      const preview = await f.preview()
      return sendToGame(f.lib, f.assetId, 1, { expectedVersions: preview.expectedVersions })
    }
    const metadataPath = join(f.dir, 'asset.json')
    const manifestPath = join(f.dir, 'export.json')
    const expected = { groundY: { se: 2, ne: 1 }, flip: { sw: 'se', nw: 'ne' } }
    await expect(send()).resolves.toMatchObject({ exportVersion: 1 })
    const metadata = JSON.parse(await readFile(metadataPath, 'utf8'))
    expect(metadata.directions).toMatchObject(expected)
    expect(pixelAt(decodePng(await readFile(join(f.dir, '기준그림-ne.png'))), 1, 2)).not.toBeNull()
    await expect(access(join(f.dir, '기준그림-nw.png'))).rejects.toThrow()
    await expect(send()).rejects.toThrow('이미 게임에 보냈습니다')

    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    delete metadata.directions.groundY
    await writeJsonAtomic(metadataPath, metadata)
    manifest.files['asset.json'] = sha256(await readFile(metadataPath))
    await writeJsonAtomic(manifestPath, manifest)
    await expect(send()).resolves.toMatchObject({ exportVersion: 2 })
    expect(JSON.parse(await readFile(metadataPath, 'utf8')).directions).toMatchObject(expected)
  })

  it('sends the confirmed rig foot row even when the weapon reaches below it', async () => {
    const f = await fixture()
    const source = await f.addRig(true)
    await f.drawDirections('ne', 1, source)
    const preview = await f.preview()
    const send = () => sendToGame(f.lib, f.assetId, 1, { expectedVersions: preview.expectedVersions })
    await expect(send()).resolves.toMatchObject({ exportVersion: 1 })
    const picture = decodePng(await readFile(join(f.dir, '기준그림.png')))
    expect(pixelAt(picture, 2, 1)).toBe(RED)
    expect(pixelAt(picture, 3, 2)).toBe(RED)
    const metadataPath = join(f.dir, 'asset.json')
    const manifestPath = join(f.dir, 'export.json')
    const metadata = JSON.parse(await readFile(metadataPath, 'utf8'))
    expect(metadata.directions.groundY).toEqual({ se: 1, ne: 1 })

    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    metadata.directions.groundY.se = 2
    await writeJsonAtomic(metadataPath, metadata)
    manifest.files['asset.json'] = sha256(await readFile(metadataPath))
    await writeJsonAtomic(manifestPath, manifest)
    await expect(send()).resolves.toMatchObject({ exportVersion: 2 })
    expect(JSON.parse(await readFile(metadataPath, 'utf8')).directions.groundY.se).toBe(1)
  })

  it('refuses changed finish and repeat settings without a new confirmed version', async () => {
    const f = await fixture()
    const walk = await f.addMotion('걷기')
    const first = await f.preview()
    await setAssetFinish({ root: f.lib.root, assetId: f.assetId }, { ...FINISH_OFF, outline: FINISH_STEP_ON.outline })
    const second = await f.preview()
    await expect(sendToGame(f.lib, f.assetId, 1, { expectedVersions: first.expectedVersions })).rejects.toThrow('보내려던 사이')
    await sendToGame(f.lib, f.assetId, 1, { expectedVersions: second.expectedVersions })
    const settings = await readMotion(walk)
    await writeJsonAtomic(settingsPath(walk), { ...settings, request: { ...settings.request, loop: false } })
    await expect(sendToGame(f.lib, f.assetId, 1, { expectedVersions: second.expectedVersions })).rejects.toThrow('보내려던 사이')
    const third = await f.preview()
    expect(third.blockers).toEqual([])
    await sendToGame(f.lib, f.assetId, 1, { expectedVersions: third.expectedVersions })
    expect(JSON.parse(await readFile(join(f.dir, 'asset.json'), 'utf8')).motions.걷기.loop).toBe(false)
  })

  it('refuses a new directional parts version that changes the warning without changing the exported versions', async () => {
    const f = await fixture()
    const directions = await f.drawDirections('ne')
    const parts = new StageStore<PixelDocument>(f.asset, directionPartsStage('ne'))
    const input = versionRef(f.asset, directions)
    const firstParts = await f.confirm(parts, directions.document, [input])
    await f.addMotion('걷기')
    const diagonal = await f.addMotion('걷기-ne', { dir: 'ne', of: '걷기', source: versionRef(f.asset, firstParts) })
    const first = await f.preview()
    expect(first.olderSourceMotions).toEqual([])
    await f.confirm(parts, directions.document, [input])
    const second = await f.preview()
    expect(second.rows.find(({ id }) => id === diagonal.stageId)).toMatchObject({
      version: 1, olderSource: true, source: { stageId: parts.stageId, version: 1 }, latestSource: { stageId: parts.stageId, version: 2 }
    })
    await expect(sendToGame(f.lib, f.assetId, 1, { expectedVersions: first.expectedVersions })).rejects.toThrow('보내려던 사이')
    await expect(sendToGame(f.lib, f.assetId, 1, { expectedVersions: second.expectedVersions })).resolves.toMatchObject({ olderSourceMotions: ['걷기-ne'] })
  })

  it('shows the old input of the representative parts version on the base and its motions', async () => {
    const f = await fixture()
    const source = await f.addRig()
    const walk = await f.addMotion('걷기', { source })
    const first = await f.preview()
    expect(first.olderSourceMotions).toEqual([])
    await f.confirm(f.touch, f.base.document, [])
    const second = await f.preview()
    const stale = { olderSource: true, source: { stageId: '04-touch', version: 1 }, latestSource: { stageId: '04-touch', version: 2 } }
    expect(second.rows.find(({ id }) => id === 'base')).toMatchObject(stale)
    expect(second.rows.find(({ id }) => id === walk.stageId)).toMatchObject(stale)
    expect(second.olderSourceMotions).toEqual(['걷기'])
    await expect(sendToGame(f.lib, f.assetId, 1, { expectedVersions: first.expectedVersions })).rejects.toThrow('보내려던 사이')
  })

  it('refuses changed, added and removed motion and direction versions even when the base is unchanged', async () => {
    const f = await fixture()
    await f.drawDirections('ne')
    const walk = await f.addMotion('걷기')
    const diagonal = await f.addMotion('걷기-ne', { dir: 'ne', of: '걷기' })
    const send = (versions: ExpectedExportVersions) => sendToGame(f.lib, f.assetId, 1, { expectedVersions: versions })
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
    expect(sixth.expectedVersions.stages).not.toHaveProperty(diagonal.stageId)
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
    await f.drawDirections('ne')
    const walk = await f.addMotion('걷기')
    await sendToGame(f.lib, f.assetId, 1, { expectedVersions: (await f.preview()).expectedVersions })
    const oldBundle = await bundleFiles(f.dir)
    await walk.commitVersion('human')
    const expectedVersions = (await f.preview()).expectedVersions
    const stop = () => { throw new Error('앱이 꺼짐') }
    await expect(writeExportBundle(f.lib, f.assetId, { expectedVersions, beforePublish: stop })).rejects.toThrow('앱이 꺼짐')
    expect(await bundleFiles(f.dir)).toEqual(oldBundle)
    expect((await f.preview()).lastExport?.exportVersion).toBe(1)
    await expect(writeExportBundle(f.lib, f.assetId, { expectedVersions, afterPublish: stop })).rejects.toThrow('앱이 꺼짐')
    const published = await f.preview()
    expect(published.lastExport?.exportVersion).toBe(2)
    expect(published.history[0].stages).toEqual([
      { stageId: '04-touch', version: 1 }, { stageId: DIRECTIONS_STAGE, version: 1 }, { stageId: walk.stageId, version: 2 }
    ])
    expect(published.blockers.join(' ')).toContain('이미 게임에 보냈습니다')
    expect(await readdir(join(walk.dir, 'exported'))).toEqual(['v1.json'])
    await expect(sendToGame(f.lib, f.assetId, 1, { expectedVersions })).rejects.toThrow('이미 게임에 보냈습니다')
    expect(await readdir(join(walk.dir, 'exported'))).toEqual(['v1.json', 'v2.json'])
  })

  it('reports a published bundle with incomplete records when finishing its marks also fails', async () => {
    const f = await fixture()
    const walk = await f.addMotion('걷기')
    const expectedVersions = (await f.preview()).expectedVersions
    const mark = join(walk.dir, 'exported', 'v1.json')
    await expect(writeExportBundle(f.lib, f.assetId, {
      expectedVersions, afterPublish: () => mkdir(mark, { recursive: true }).then(() => undefined)
    })).rejects.toThrow('묶음은 보관함에 있지만 보낸 판 기록을 정리하지 못했습니다.')
    expect(JSON.parse(await readFile(join(f.dir, 'export.json'), 'utf8'))).toMatchObject({ exportVersion: 1 })
    await rm(mark, { recursive: true })
    await expect(sendToGame(f.lib, f.assetId, 1, { expectedVersions })).rejects.toThrow('이미 게임에 보냈습니다')
    expect(JSON.parse(await readFile(mark, 'utf8'))).toMatchObject({ exportVersion: 1 })
  })
})

describe('B13 묶음에 더하는 것', () => {
  const send = async (f: Awaited<ReturnType<typeof fixture>>) => {
    const preview = await f.preview()
    return sendToGame(f.lib, f.assetId, preview.baseVersion!, { expectedVersions: preview.expectedVersions })
  }
  const manifest = async (f: Awaited<ReturnType<typeof fixture>>) => JSON.parse(await readFile(join(f.dir, 'export.json'), 'utf8'))
  const setMeta = async (f: Awaited<ReturnType<typeof fixture>>, change: (meta: Awaited<ReturnType<typeof openAsset>>['meta']) => void) => {
    const asset = await openAsset(f.lib, f.assetId)
    change(asset.meta)
    await saveAssetMeta(asset)
  }
  // A 모형 (default body) on the 6×4 canvas, its floor point at `ground`; the game camera is the side one (base e).
  const confirmModel = async (f: Awaited<ReturnType<typeof fixture>>, ground: { x: number; y: number }, template = 'humanoid') => {
    const model = pixelDocument(6, 4, [DARK, RED], await f.cut(1))
    const fit = { ...initialFit({ template, templateVersion: 1 } as Parameters<typeof initialFit>[0], { azimuth: 90, elevation: 0 }, blankImage(6, 4)), scale: 4, ground }
    model.layers.push({ kind: 'rig-part', id: 'model', name: '모형', visible: true, parts: [], shapes: [], frames: {}, mannequin: fit })
    return f.confirm(new StageStore<PixelDocument>(f.asset, MANNEQUIN_STAGE), model)
  }

  it('적힌 목표를, 없으면 지도처럼 읽은 목표를 싣고 목표만 바꾸면 같은 묶음이다', async () => {
    const f = await fixture()
    await send(f)
    expect((await manifest(f)).goal).toBe('stand')
    await saveAssetGoal(f.asset.dir, 'move')
    await expect(send(f)).rejects.toThrow('이미 게임에 보냈습니다')

    const moving = await fixture()
    await moving.addMotion('걷기')
    await moving.addMotion('대기')
    await send(moving)
    expect((await manifest(moving)).goal).toBe('move')

    const standing = await fixture()
    await standing.addMotion('대기')
    await saveAssetGoal(standing.asset.dir, 'move')
    await send(standing)
    expect((await manifest(standing)).goal).toBe('move')
  })

  it('T자로 시작한 캐릭터는 기준 방향 대기 이름 동작을 확정해야 보내고, 묶음 옮기기는 막지 않는다', async () => {
    const f = await fixture()
    await setMeta(f, (meta) => { meta.initialPose = 't' })
    expect((await f.preview()).blockers).toEqual([STAND_MISSING])
    await expect(sendToGame(f.lib, f.assetId, 1)).rejects.toThrow(STAND_MISSING)
    await f.drawDirections('ne')
    await f.addMotion('서 있기-ne', { dir: 'ne', of: '서 있기' })
    await f.addMotion(' Stand ', { draft: true })
    expect((await f.preview()).blockers).toContain(STAND_MISSING)
    const migrated = await writeExportBundle(f.lib, f.assetId, { migration: { dir: join(await tempDir(), 'bundle'), exportVersion: 1 } })
    expect(migrated.exportJson.exportVersion).toBe(1)

    await f.addMotion('IDLE')
    expect((await f.preview()).blockers).toEqual([])
    await setMeta(f, (meta) => { meta.initialPose = 'down' })
    const other = await fixture()
    expect((await other.preview()).blockers).toEqual([])

    // A 대기 already named on the 기준 그림 (an old motion) stands the character, as the 지도 reads it (standsInGame).
    const tagged = await fixture((doc) => { doc.tags = [{ name: 'idle', from: doc.frames[0].id, to: doc.frames[0].id, direction: 'forward', repeat: 0 }] })
    await setMeta(tagged, (meta) => { meta.initialPose = 't' })
    expect((await tagged.preview()).blockers).toEqual([])
  })

  it('바닥 그림자를 켜면 모든 동작 시트와 기준 그림에 마무리 뒤 밑에 굽고, 하나라도 없으면 막는다', async () => {
    const shadowImage = async (asset: AssetHandle, width: number, height: number) => {
      const image = blankImage(width, height)
      setPixel(image, width - 1, height - 1, DARK)
      setPixel(image, 1, 1, DARK)
      return asset.blobs.put(encodePng(image), 'png')
    }
    const shade = async (doc: PixelDocument, asset: AssetHandle, frameIds = doc.frames.map(({ id }) => id)) => {
      const image = await shadowImage(asset, doc.width, doc.height)
      doc.layers.unshift({ id: 'shadow', kind: 'fx', name: SHADOW, visible: true,
        cels: Object.fromEntries(frameIds.map((id) => [id, { image, x: 0, y: 0, z: 0 }])) })
    }
    const f = await fixture(shade)
    await setAssetFinish({ root: f.lib.root, assetId: f.assetId }, { ...FINISH_OFF, outline: FINISH_STEP_ON.outline })
    await f.addMotion('걷기', { edit: (doc) => shade(doc, f.asset) })
    const idle = await f.addMotion('대기', { edit: (doc) => shade(doc, f.asset, ['f1']) })
    await f.drawDirections('ne')
    const png = async (name: string) => decodePng(await readFile(join(f.dir, `${name}.png`)))

    // Off: no picture carries the shadow, whatever the editor shows.
    await send(f)
    expect((await manifest(f)).shadow).toBeUndefined()
    expect(pixelAt(await png('걷기'), 5, 3)).toBeNull()

    const before = await f.preview()
    await setSendShadow({ root: f.lib.root, assetId: f.assetId }, true)
    // The asset has no 모형, so a picture without its own layer gets none made; 대기's layer misses a cut.
    const missing = `${SHADOW_MISSING}기준그림-ne(모형이 없어 바닥 위치를 모름), 대기(그림자 층에 빈 컷 f2)`
    expect((await f.preview()).blockers).toEqual([missing])
    await expect(sendToGame(f.lib, f.assetId, before.baseVersion!, { expectedVersions: before.expectedVersions })).rejects.toThrow('보내려던 사이')
    await expect(send(f)).rejects.toThrow(missing)

    const sides = structuredClone((await f.directions.latestVersion())!.document)
    await shade(sides, f.asset)
    await f.confirm(f.directions, sides)
    const whole = structuredClone((await idle.latestVersion())!.document)
    whole.layers = whole.layers.filter((layer) => layer.kind !== 'fx')
    await shade(whole, f.asset)
    await f.confirm(idle, whole)
    expect((await f.preview()).blockers).toEqual([])
    await expect(send(f)).resolves.toMatchObject({ exportVersion: 2 })
    expect((await manifest(f)).shadow).toBe('baked')
    for (const name of ['기준그림', '기준그림-ne', '걷기', '대기']) {
      const picture = await png(name)
      const frames = picture.width / 6
      for (let i = 0; i < frames; i++) {
        // The shadow is under the body and the outline does not ring it.
        expect(pixelAt(picture, i * 6 + 5, 3), `${name} ${i}`).toBe(DARK)
        // 기준그림 has a body pixel next to that corner (the sample's red dot), outlined in any case.
        if (name !== '기준그림') expect(pixelAt(picture, i * 6 + 4, 3), `${name} ${i}`).toBeNull()
      }
    }
    expect(pixelAt(await png('걷기'), 1, 1)).toBe(RED)
    expect(pixelAt(await png('걷기'), 0, 1)).not.toBeNull()

    await setSendShadow({ root: f.lib.root, assetId: f.assetId }, false)
    await expect(send(f)).resolves.toMatchObject({ exportVersion: 3 })
    expect((await manifest(f)).shadow).toBeUndefined()
    expect(pixelAt(await png('기준그림'), 5, 3)).toBeNull()
  })

  it('그림자 층이 없는 그림은 보낼 때 모형으로 같은 그림자를 만들어 굽고 저장하지 않으며, 만들 수 없으면 그 까닭을 그림별로 막는다', async () => {
    const f = await fixture()
    await f.drawDirections('ne')
    await f.addMotion('걷기')
    const wide = await f.addMotion('큰 그림')
    const big = structuredClone((await wide.latestVersion())!.document)
    big.width = 8
    await f.confirm(wide, big)
    await setSendShadow({ root: f.lib.root, assetId: f.assetId }, true)
    const noModel = `${SHADOW_MISSING}기준그림(모형이 없어 바닥 위치를 모름), 기준그림-ne(모형이 없어 바닥 위치를 모름), 걷기(모형이 없어 바닥 위치를 모름), 큰 그림(모형이 없어 바닥 위치를 모름)`
    expect((await f.preview()).blockers).toEqual([noModel])

    // The 모형's floor point at (3, 3) of the 6×4 canvas: the made shadow covers (2..3, 2..3). With the floor point far
    // below the canvas, the made shadow is empty.
    await confirmModel(f, { x: 3, y: 40 })
    expect((await f.preview()).blockers[0]).toContain('기준그림(모형 바닥 점이 그림판 밖)')
    await confirmModel(f, { x: 3, y: 3 })
    expect((await f.preview()).blockers).toEqual([`${SHADOW_MISSING}큰 그림(그림판 크기가 기준 그림과 달라 바닥 위치를 모름)`])
    await setMeta(f, (meta) => { meta.motions = Object.fromEntries(Object.entries(meta.motions).filter(([name]) => name !== '큰 그림')) })

    const blobs = async () => (await readdir(join(f.asset.dir, 'blobs'))).length
    const before = await blobs()
    await send(f)
    expect(await blobs()).toBe(before)
    expect((await manifest(f)).shadow).toBe('baked')
    for (const name of ['기준그림', '기준그림-ne', '걷기']) {
      const picture = decodePng(await readFile(join(f.dir, `${name}.png`)))
      // 기준그림-ne's feet stand on its row 1 (its lowest pixel, the game's foot row), so its shadow lies on rows 1..2.
      const [on, off] = name === '기준그림-ne' ? [2, 3] : [3, 0]
      for (let i = 0; i < picture.width / 6; i++) expect(pixelAt(picture, i * 6 + 3, on), `${name} ${i}`).toBe(DARK)
      expect(pixelAt(picture, 3, off), name).toBeNull()
      expect(pixelAt(picture, 5, 0), name).toBeNull()
    }
    expect(JSON.parse(await readFile(join(f.dir, 'asset.json'), 'utf8')).directions.groundY.ne).toBe(1)

    // The 모형 the shadow was made from is part of what was sent: the same again is refused, a new 모형 판 is new.
    await expect(send(f)).rejects.toThrow('이미 게임에 보냈습니다')
    const seen = await f.preview()
    expect(seen.expectedVersions.stages[MANNEQUIN_STAGE]).toBe(2)
    await confirmModel(f, { x: 3, y: 3 })
    await expect(sendToGame(f.lib, f.assetId, seen.baseVersion!, { expectedVersions: seen.expectedVersions })).rejects.toThrow('보내려던 사이')
    await expect(send(f)).resolves.toMatchObject({ exportVersion: 2 })
    await expect(send(f)).rejects.toThrow('이미 게임에 보냈습니다')
  })

  it.each([['side', 'humanoid'], ['side', 'quadruped'], ['top-down', 'humanoid'], ['top-down', 'quadruped'], ['quarter', 'humanoid'], ['quarter', 'quadruped']] as const)(
    '%s 카메라 %s 모형: 모든 그림과 방향 그림, 방향 동작에 그림자를 굽고 방향 그림은 그 바닥 행에 둔다', async (camera, template) => {
      const f = await fixture()
      await writeJsonAtomic(join(f.asset.dir, 'character-request.json'), { request: '생쥐', defaults: { view: camera === 'side' ? 'side' : 'top', camera }, profile: null, references: [] })
      await f.drawDirections('ne')
      await f.addMotion('걷기')
      await f.addMotion('걷기-ne', { dir: 'ne', of: '걷기' })
      // The floor point 1.5 rows above the bottom edge, so even the long top-down four-legged shadow fits (shrunk).
      await confirmModel(f, { x: 3, y: 2.5 }, template)
      await setSendShadow({ root: f.lib.root, assetId: f.assetId }, true)
      expect((await f.preview()).blockers).toEqual([])
      await send(f)
      expect((await manifest(f)).shadow).toBe('baked')
      for (const name of ['기준그림', '기준그림-ne', '걷기', '걷기-ne']) {
        const picture = decodePng(await readFile(join(f.dir, `${name}.png`)))
        // The made shadow is centred on the floor point (y 2.5); 기준그림-ne's feet stand on its row 1 (y 2).
        for (let i = 0; i < picture.width / 6; i++) expect(pixelAt(picture, i * 6 + 3, 2), `${name} ${i}`).toBe(DARK)
      }
    })

  it('그림자 층은 컷마다 그려 보고, 만든 그림자는 방향마다 그림판에 들어가는지 보아 못 들어가면 그림별로 막는다', async () => {
    const f = await fixture()
    await writeJsonAtomic(join(f.asset.dir, 'character-request.json'), { request: '생쥐', defaults: { view: 'top', camera: 'top-down' }, profile: null, references: [] })
    await f.drawDirections('ne')
    // 걷기's own layer: f1 is transparent, f2 lies off the canvas.
    await f.addMotion('걷기', { edit: async (doc) => {
      const clear = await f.asset.blobs.put(encodePng(blankImage(6, 4)), 'png')
      const dot = blankImage(6, 4)
      setPixel(dot, 5, 3, DARK)
      const away = await f.asset.blobs.put(encodePng(dot), 'png')
      doc.layers.unshift({ id: 'shadow', kind: 'fx', name: SHADOW, visible: false,
        cels: { f1: { image: clear, x: 0, y: 0, z: 0 }, f2: { image: away, x: 20, y: 0, z: 0 } } })
    } })
    await f.addMotion('걷기-ne', { dir: 'ne', of: '걷기' })
    // A four-legged 모형 seen from above, 1.2 cells from the left edge: facing s (the base) its shadow is one cell wide
    // and fits; turned to ne it is 2.6 cells wide and would have to shrink below half.
    await confirmModel(f, { x: 1.2, y: 2 }, 'quadruped')
    await setSendShadow({ root: f.lib.root, assetId: f.assetId }, true)
    const unfit = '그림판 왼쪽 끝까지 1.2칸이라 그림자가 들어가지 않음'
    expect((await f.preview()).blockers).toEqual([`${SHADOW_MISSING}기준그림-ne(${unfit}), 걷기(그림자 층에 빈 컷 f1, f2), 걷기-ne(${unfit})`])
    await expect(send(f)).rejects.toThrow(SHADOW_MISSING)
  })

  it('모형으로 그린 동작은 숨긴 부위 층의 바닥 행을, 없으면 그 방향 부위 판의 바닥 행을 싣는다', async () => {
    const f = await fixture()
    const source = await f.addRig(true)
    await f.drawDirections('ne', 1, source)
    const parts = await new StageStore<PixelDocument>(f.asset, RIG_STAGES[1]).latestVersion()
    const sideParts = structuredClone(parts!.document)
    const rig = sideParts.layers.find((layer): layer is RigPartLayer => layer.kind === 'rig-part')!
    rig.skeleton = { ...rig.skeleton!, groundY: 3 }
    await f.confirm(new StageStore<PixelDocument>(f.asset, directionPartsStage('ne')), sideParts)
    const hidden = (groundY?: number) => (doc: PixelDocument) => {
      doc.layers.push({ id: 'model-rig', kind: 'rig-part', name: '부위', visible: false, parts: [], shapes: [], frames: {},
        ...(groundY !== undefined && { skeleton: { body: 'biped', groundY, height: 2, bones: [], ik: {}, tips: {}, rest: null } }) })
    }
    await f.addMotion('걷기', { edit: hidden() })
    await f.addMotion('걷기-ne', { dir: 'ne', of: '걷기', edit: hidden() })
    await f.addMotion('뛰기', { edit: hidden(2) })
    await f.addMotion('손그림')
    await send(f)
    const motions = JSON.parse(await readFile(join(f.dir, 'asset.json'), 'utf8')).motions
    expect(motions.걷기.directionGroundY).toBe(1)
    expect(motions['걷기-ne'].directionGroundY).toBe(3)
    expect(motions.뛰기.directionGroundY).toBe(2)
    expect(motions.손그림).not.toHaveProperty('directionGroundY')
    expect(motions.걷기).not.toHaveProperty('partRig')
  })

  it('그림자를 구운 묶음은 바닥 행이 없는 그림에 그림자를 놓은 행을 싣고, 끈 묶음은 전과 같다 (W99 k4)', async () => {
    // The 기준 그림 document carries an old motion (걷기) on its second cut.
    const f = await fixture((doc) => {
      doc.frames.push({ id: 'f2', durationMs: 100 })
      for (const layer of doc.layers) if (layer.kind === 'pixel' && layer.cels.f1) layer.cels.f2 = layer.cels.f1
      doc.tags = [{ name: BASE_PICTURE, from: 'f1', to: 'f1', direction: 'forward', repeat: 0 }, { name: '걷기', from: 'f2', to: 'f2', direction: 'forward', repeat: 0 }]
    })
    await f.addMotion('손그림')
    await f.addMotion('모형 동작', { edit: (doc) => {
      doc.layers.push({ id: 'model-rig', kind: 'rig-part', name: '부위', visible: false, parts: [], shapes: [], frames: {},
        skeleton: { body: 'biped', groundY: 1, height: 2, bones: [], ik: {}, tips: {}, rest: null } })
    } })
    await confirmModel(f, { x: 3, y: 3 })
    const layout = async () => JSON.parse(await readFile(join(f.dir, 'asset.json'), 'utf8')).motions
    const hashes = async () => Object.fromEntries(Object.entries(await bundleFiles(f.dir)).filter(([path]) => path !== 'export.json').map(([path, bytes]) => [path, sha256(bytes)]))
    const pictures = [BASE_PICTURE, '걷기', '손그림']

    await send(f)
    const off = await hashes()
    for (const name of pictures) expect((await layout())[name], name).not.toHaveProperty('directionGroundY')
    expect((await layout())['모형 동작'].directionGroundY).toBe(1)

    // The 모형's floor point (3, 3) lies on the bottom edge of row 2: the made shadow is centred there.
    await setSendShadow({ root: f.lib.root, assetId: f.assetId }, true)
    await send(f)
    for (const name of pictures) expect((await layout())[name].directionGroundY, name).toBe(2)
    expect((await layout())['모형 동작'].directionGroundY).toBe(1)

    await setSendShadow({ root: f.lib.root, assetId: f.assetId }, false)
    await send(f)
    expect(await hashes()).toEqual(off)

    // A 기준 그림 with its rig's ground row keeps that one alone.
    const rigged = await fixture()
    await rigged.addRig(true)
    await confirmModel(rigged, { x: 3, y: 3 })
    await setSendShadow({ root: rigged.lib.root, assetId: rigged.assetId }, true)
    await send(rigged)
    const base = JSON.parse(await readFile(join(rigged.dir, 'asset.json'), 'utf8')).motions[BASE_PICTURE]
    expect(base.partRig.groundY).toBe(1)
    expect(base).not.toHaveProperty('directionGroundY')
  })
})
