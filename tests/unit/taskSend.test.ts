import { randomUUID } from 'node:crypto'
import { access, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assetPaths, motionIdFor, openAsset, saveAssetGoal, saveAssetMeta, type AssetHandle } from '../../src/core/asset'
import { writeExportBundle } from '../../src/core/exportBundle'
import { initialFit } from '../../src/core/methods/pixel/mannequin'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { opaqueBox } from '../../src/shared/mannequinHandles'
import { writeJsonAtomic } from '../../src/core/fsx'
import { sha256 } from '../../src/core/hash'
import { importPicture } from '../../src/core/importPicture'
import { libraryPaths, openLibrary } from '../../src/core/library'
import { BASE_PICTURE } from '../../src/core/methods/pixel'
import type { PixelDocument, RigPartLayer } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { assetGameState, readExportPreview, sendToGame } from '../../src/core/sendToGame'
import { StageStore, type InputRef } from '../../src/core/stage'
import { listMotions, motionStageId, readMotion, settingsPath, type MotionSettings } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { setAssetFinish, versionRef } from '../../src/core/stages/state'
import { characterParts, STAND_MISSING, type ExpectedExportVersions } from '../../src/shared/exportPreview'
import { FINISH_OFF, FINISH_STEP_ON } from '../../src/shared/finish'
import { directionPartsStage, DIRECTIONS_STAGE, RIG_STAGES, withFlips, type Direction } from '../../src/shared/rig'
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
  const addMotion = async (name: string, variants: { dir?: Direction; of?: string; draft?: boolean; source?: InputRef; edit?: (doc: PixelDocument) => void | Promise<void> } = {}) => {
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
  it('A74: 손질 구간과 동작 판을 실제 묶음과 같은 컷 수로 알리고 이름이 겹치면 같은 이유를 보인다', async () => {
    const f = await fixture(doc => {
      for (const id of ['f2', 'f3', 'f4']) doc.frames.push({ id, durationMs: 150 })
      doc.tags = [{ name: '탐색', from: 'f1', to: 'f4', direction: 'forward', repeat: 0 }]
    })
    const summary = async () => (await assetGameState(f.lib, f.assetId, true)).bundle
    const cuts = [{ name: BASE_PICTURE, count: 1 }, { name: '탐색', count: 4 }]
    expect(await summary()).toEqual({ cuts })
    await f.addMotion('걷기')
    await f.addMotion('작업본', { draft: true })
    await f.addMotion('달리기-ne', { dir: 'ne', of: '달리기' })
    cuts.push({ name: '걷기', count: 2 })
    expect(await summary()).toEqual({ cuts })
    await sendToGame(f.lib, f.assetId, 1)
    const { motions } = JSON.parse(await readFile(join(f.dir, 'asset.json'), 'utf8'))
    expect(Object.keys(motions).sort()).toEqual(cuts.map(c => c.name).sort())
    for (const { name, count } of cuts) expect(motions[name].frameCount).toBe(count)

    await f.addMotion('탐색')
    const blocker = '같은 이름의 동작이 있습니다: 탐색'
    expect(await summary()).toEqual({ blocker })
    await expect(writeExportBundle(f.lib, f.assetId)).rejects.toThrow(blocker)
  })

  it('A74: 동작이 작업본뿐이면 기준그림만 남는다', async () => {
    const f = await fixture()
    await f.addMotion('점프', { draft: true })
    expect((await assetGameState(f.lib, f.assetId, true)).bundle).toEqual({ cuts: [{ name: BASE_PICTURE, count: 1 }] })
  })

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
    const listed = characterParts(preview)
    expect(listed.parts.map(part => part.text).join(' ')).toContain('걷기 1판')
    expect(listed.parts.map(part => part.text).join(' ')).not.toMatch(/작업본|빠진 원동작/)
    const beforeBundle = await bundleFiles(libraryPaths.export(baseline.root, f.assetId))
    await sendToGame(f.lib, f.assetId, preview.baseVersion!, { expectedVersions: preview.expectedVersions })
    expect(characterParts(await f.preview()).note).toBe('달라진 판 없음')
    await f.addMotion('달리기')
    const added = characterParts(await f.preview()).parts.filter(part => part.changed)
    expect(added.map(part => part.text)).toEqual([expect.stringContaining('달리기 1판')])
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

  it('says a missing side is played mirrored from the confirmed one, as the game does, and keeps it missing with neither side', async () => {
    const f = await fixture()
    const set = async (drawn: Direction[]) => {
      const doc = pixelDocument(6, 4, [DARK, RED], await f.cut(1))
      doc.directions = withFlips({ set: 'top-down', base: 's', drawn: Object.fromEntries(drawn.map((direction) => [direction, 'f1'])), flip: {} })
      await f.confirm(f.directions, doc)
    }
    const { stageId: left } = await f.addMotion('걷기-w', { dir: 'w', of: '걷기', draft: true })
    const { stageId: idle } = await f.addMotion('대기-w', { dir: 'w', of: '대기', draft: true })
    await f.addMotion('걷기')
    await f.addMotion('대기')
    await f.addMotion('대기-e', { dir: 'e', of: '대기' })
    const read = async () => {
      const preview = await f.preview()
      const { motions } = await listMotions({ root: f.lib.root, assetId: f.assetId })
      const of = (id: string) => [preview.rows.find((row) => row.id === id)?.exclusion?.kind, motions.find((m) => m.stageId === id)?.mirroredFrom]
      return { preview, walk: of(left), stand: of(idle) }
    }
    await set(['e', 'n', 'w'])
    expect(await read()).toMatchObject({ walk: ['unconfirmed', undefined], stand: ['mirrored', 'e'] })
    const right = await f.addMotion('걷기-e', { dir: 'e', of: '걷기' })
    // 대기 too: the game mirrors the right 대기 before it stands in the drawn left picture (game-workbench 2aba5645).
    const { preview, ...both } = await read()
    expect(both).toEqual({ walk: ['mirrored', 'e'], stand: ['mirrored', 'e'] })
    expect(preview.rows.find(({ id }) => id === left)?.exclusion?.reason).toBe('왼쪽은 오른쪽을 뒤집어 씀 · 확정 전 그림 있음')
    expect(preview.expectedVersions.stages).toHaveProperty(right.stageId)
    expect(preview.expectedVersions.stages).not.toHaveProperty(left)
    await set(['e', 'n'])
    expect(await read()).toMatchObject({ walk: ['mirrored', 'e'], stand: ['mirrored', 'e'] })
  })

  it('mirrors a quarter walk even with all four standing pictures drawn', async () => {
    const f = await fixture()
    const doc = pixelDocument(6, 4, [DARK, RED], await f.cut(1))
    doc.directions = withFlips({ set: 'quarter', base: 'se', drawn: { ne: 'f1', sw: 'f1', nw: 'f1' }, flip: {} })
    await f.confirm(f.directions, doc)
    await f.addMotion('대기')
    for (const dir of ['ne', 'sw', 'nw'] as const) await f.addMotion(`대기-${dir}`, { dir, of: '대기' })
    await f.addMotion('걷기')
    await f.addMotion('걷기-ne', { dir: 'ne', of: '걷기' })
    const { stageId } = await f.addMotion('걷기-nw', { dir: 'nw', of: '걷기', draft: true })
    const preview = await f.preview()
    const { motions } = await listMotions({ root: f.lib.root, assetId: f.assetId })
    expect(motions.find(m => m.stageId === stageId)?.mirroredFrom).toBe('ne')
    expect(preview.rows.find(row => row.id === stageId)?.exclusion?.kind).toBe('mirrored')
    await sendToGame(f.lib, f.assetId, preview.baseVersion!, { expectedVersions: preview.expectedVersions })
    const data = JSON.parse(await readFile(join(f.dir, 'asset.json'), 'utf8'))
    expect(data.directions.flip).toEqual({})
    expect(data.motions['걷기-ne']).toMatchObject({ dir: 'ne', of: '걷기' })
    expect(data.motions).not.toHaveProperty('걷기-nw')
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
  const replacePublishedSheet = async (f: Awaited<ReturnType<typeof fixture>>, file: string, sheet: ReturnType<typeof decodePng>, baked = false) => {
    const old = await manifest(f)
    const bytes = encodePng(sheet)
    await writeFile(join(f.dir, file), bytes)
    await writeJsonAtomic(join(f.dir, 'export.json'), { ...old, files: { ...old.files, [file]: sha256(bytes) }, ...(baked && { shadow: 'baked' }) })
  }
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

  it.each(['t', { base: 't', angles: { 'arm_l_up.spread': 80 } }] as const)(
    'T자로 시작한 캐릭터(%j)는 기준 방향 대기를 확정해야 보내고, 묶음 옮기기는 막지 않는다', async (initialPose) => {
      const f = await fixture()
      await setMeta(f, (meta) => { meta.initialPose = initialPose })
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
      // W132: a direction without its own 서 있기 is told, not held back.
      const bare = await fixture()
      await setMeta(bare, (meta) => { meta.initialPose = initialPose })
      await bare.drawDirections('ne')
      await bare.addMotion('대기')
      expect(await bare.preview()).toMatchObject({ blockers: [], standNote: expect.stringContaining('「서 있기」 그림이 없어 게임에서 팔을 벌리고 섭니다.') })
      await bare.addMotion('대기-ne', { dir: 'ne', of: '대기' })
      expect((await bare.preview()).standNote).toBeUndefined()
      expect((await bare.preview()).standNote).toBeUndefined()
      await setMeta(f, (meta) => { meta.initialPose = 'down' })
      expect((await f.preview()).standNote).toBeUndefined()
      const other = await fixture()
      expect((await other.preview()).blockers).toEqual([])

      // A 대기 already named on the 기준 그림 (an old motion) stands the character, as the 지도 reads it (standsInGame).
      const tagged = await fixture((doc) => { doc.tags = [{ name: 'idle', from: doc.frames[0].id, to: doc.frames[0].id, direction: 'forward', repeat: 0 }] })
      await setMeta(tagged, (meta) => { meta.initialPose = 't' })
      expect((await tagged.preview()).blockers).toEqual([])
    }
  )

  it.each(['top-down', 'side', 'quarter'] as const)('%s에서 옛 자동 그림자를 빼고 기준·방향 그림과 동작을 보낸다', async (camera) => {
    const addLegacy = async (doc: PixelDocument, asset: AssetHandle, empty = false) => {
      const shade = blankImage(6, 4)
      setPixel(shade, 5, 3, DARK)
      const image = await asset.blobs.put(encodePng(shade), 'png')
      doc.layers.unshift({ kind: 'fx', id: 'fx.그림자', name: 'fx.옛 그림자', visible: true,
        cels: empty ? {} : Object.fromEntries(doc.frames.map(({ id }) => [id, { image, x: 0, y: 0, z: 0 }])) })
    }
    const f = await fixture((doc, asset) => addLegacy(doc, asset))
    await writeJsonAtomic(join(f.asset.dir, 'character-request.json'), { defaults: { camera, view: camera === 'side' ? 'side' : 'top' } })
    if (camera === 'side') expect((await f.preview()).gameDirections).toEqual(['e'])
    const dir = camera === 'quarter' ? 'ne' : 'w'
    const side = pixelDocument(6, 4, [DARK, RED], await f.cut(1))
    side.directions = withFlips(camera === 'quarter'
      ? { set: 'quarter', base: 'se', drawn: { ne: 'f1' }, flip: {} }
      : { set: 'top-down', base: camera === 'side' ? 'e' : 's', drawn: { w: 'f1' }, flip: {} })
    await addLegacy(side, f.asset)
    await f.confirm(f.directions, side)
    const walks = []
    for (const name of ['걷기', '걷기-' + dir]) {
      walks.push(await f.addMotion(name, {
        ...(name !== '걷기' && { dir, of: '걷기' }), edit: async (doc) => {
          await addLegacy(doc, f.asset, name !== '걷기')
          const fx = blankImage(6, 4)
          setPixel(fx, 0, 0, RED)
          doc.layers.push({ kind: 'fx', id: 'ordinary-fx', name: 'fx.옛 그림자', visible: true,
            cels: { f1: { image: await f.asset.blobs.put(encodePng(fx), 'png'), x: 0, y: 0, z: 0 } } })
        }
      }))
    }
    const metaPath = assetPaths.meta(f.asset.dir)
    await writeJsonAtomic(metaPath, { ...JSON.parse(await readFile(metaPath, 'utf8')), sendShadow: true })
    const stages = [f.touch, f.directions, ...walks]
    const saved = await Promise.all(stages.map((stage) => stage.readVersion(1)))
    const preview = await f.preview()
    expect(preview.blockers).toEqual([])
    // A saved direction set takes precedence over the current camera in older assets.
    expect(preview.gameDirections).toEqual(camera === 'quarter' ? ['se', 'ne', 'sw', 'nw'] : ['e', 's', 'n', 'w'])
    for (const name of [BASE_PICTURE, BASE_PICTURE + '-' + dir, '걷기', '걷기-' + dir]) {
      const cut = fromUrl(preview.rows.find(row => row.name === name)!.comparison!.current!)
      expect(pixelAt(cut, 5, 3)).toBeNull()
    }
    expect(await send(f)).toMatchObject({ exportVersion: 1 })
    expect(await manifest(f)).not.toHaveProperty('shadow')
    expect(await Promise.all(stages.map((stage) => stage.readVersion(1)))).toEqual(saved)
    for (const [name, body] of [[BASE_PICTURE, DARK], [BASE_PICTURE + '-' + dir, RED]]) {
      const image = decodePng(await readFile(join(f.dir, name + '.png')))
      expect(image.width).toBe(6)
      expect(pixelAt(image, 1, 1)).toBe(body)
      expect(pixelAt(image, 5, 3)).toBeNull()
    }
    for (const name of ['걷기', '걷기-' + dir]) {
      const sheet = decodePng(await readFile(join(f.dir, name + '.png')))
      expect(sheet.width).toBe(12)
      expect(pixelAt(sheet, 1, 1)).toBe(RED)
      expect(pixelAt(sheet, 9, 1)).toBe(RED)
      expect(pixelAt(sheet, 0, 0)).toBe(RED)
      expect(pixelAt(sheet, 5, 3)).toBeNull()
      expect(pixelAt(sheet, 11, 3)).toBeNull()
    }
  })

  it('마지막 묶음에 구운 그림자가 있으면 같은 확정 판으로 한 번 더 보낸다', async () => {
    const f = await fixture()
    await f.addMotion('걷기')
    expect(await send(f)).toMatchObject({ exportVersion: 1 })
    const path = join(f.dir, '걷기.png')
    const sheet = decodePng(await readFile(path))
    setPixel(sheet, 5, 3, DARK)
    await replacePublishedSheet(f, '걷기.png', sheet, true)
    expect((await f.preview()).blockers).toEqual([])
    expect(await send(f)).toMatchObject({ exportVersion: 2 })
    expect(await manifest(f)).not.toHaveProperty('shadow')
    expect(pixelAt(decodePng(await readFile(path)), 5, 3)).toBeNull()
    await expect(send(f)).rejects.toThrow('이미 게임에 보냈습니다')
  })

  describe.each(['top-down', 'side', 'quarter'] as const)('%s의 옛 묶음 재전송', (camera) => {
    it.each([
      { id: 'fx.그림자', name: 'fx.이름 바꾼 자동 층', oldPixel: RED, newPixel: null },
      { id: 'ordinary-fx', name: 'fx.그림자', oldPixel: null, newPixel: RED }
    ])('굽기 표시가 없어도 $name 때문에 그림이 바뀌면 한 번 더 보낸다', async ({ id, name, oldPixel, newPixel }) => {
      const f = await fixture()
      await writeJsonAtomic(join(f.asset.dir, 'character-request.json'), { defaults: { camera, view: camera === 'side' ? 'side' : 'top' } })
      const motion = await f.addMotion('걷기', { edit: async (doc) => {
        const image = await f.cut(5, 3)
        doc.layers.push({ kind: 'fx', id, name, visible: true, cels: { f2: { image, x: 0, y: 0, z: 0 } } })
      } })
      expect(await send(f)).toMatchObject({ exportVersion: 1 })
      const path = join(f.dir, '걷기.png')
      const sheet = decodePng(await readFile(path))
      // The first cut is unchanged. The old renderer added or dropped this pixel in the second cut.
      expect(pixelAt(sheet, 11, 3)).toBe(newPixel)
      setPixel(sheet, 11, 3, oldPixel)
      await replacePublishedSheet(f, '걷기.png', sheet)
      expect(await manifest(f)).not.toHaveProperty('shadow')
      expect(pixelAt(decodePng(await readFile(path)), 11, 3)).toBe(oldPixel)
      const preview = await f.preview()
      expect(preview.baseDirection).toBe(camera === 'top-down' ? 's' : camera === 'side' ? 'e' : 'se')
      expect(preview.blockers).toEqual([])
      expect(preview.expectedVersions.stages[motion.stageId]).toBe(1)
      expect(await sendToGame(f.lib, f.assetId, 1, { expectedVersions: preview.expectedVersions })).toMatchObject({ exportVersion: 2 })
      expect(pixelAt(decodePng(await readFile(path)), 11, 3)).toBe(newPixel)
      expect((await f.preview()).blockers).toEqual([expect.stringContaining('이미 게임에 보냈습니다')])
      await expect(send(f)).rejects.toThrow('이미 게임에 보냈습니다')
    })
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

  describe('리그 없는 기준 그림의 발 줄 (W190)', () => {
    const made = async () => {
      const f = await fixture()
      f.asset.meta.mannequin = true
      await saveAssetMeta(f.asset)
      return f
    }
    const layout = async (f: Awaited<ReturnType<typeof fixture>>) => JSON.parse(await readFile(join(f.dir, 'asset.json'), 'utf8'))

    it('확정한 모형의 바닥 줄을, 모형을 확정하기 전에는 그림의 맨 아래 줄을 싣는다', async () => {
      const plain = await made()
      await send(plain)
      const lowest = opaqueBox(decodePng(await readFile(join(plain.dir, `${BASE_PICTURE}.png`))))!.bottom
      expect((await layout(plain)).motions[BASE_PICTURE].directionGroundY).toBe(lowest)

      const modelled = await made()
      await confirmModel(modelled, { x: 3, y: 2 })
      await send(modelled)
      expect((await layout(modelled)).motions[BASE_PICTURE].directionGroundY).toBe(1)
    })

    it('방향 목록에 발 줄이 있거나 모형 단계가 없는 캐릭터에는 더하지 않는다', async () => {
      const turned = await made()
      await turned.drawDirections('ne')
      await send(turned)
      expect((await layout(turned)).directions.groundY).toHaveProperty('se')
      expect((await layout(turned)).motions[BASE_PICTURE]).not.toHaveProperty('directionGroundY')

      const brought = await fixture()
      await send(brought)
      expect((await layout(brought)).motions[BASE_PICTURE]).not.toHaveProperty('directionGroundY')
    })

    it('발 줄 없이 보낸 묶음은 같은 판이면 그대로 둔다', async () => {
      const f = await made()
      await send(f)
      const path = join(f.dir, 'asset.json')
      const old = await layout(f)
      delete old.motions[BASE_PICTURE].directionGroundY
      await writeJsonAtomic(path, old)
      const bytes = await readFile(path)
      const json = await manifest(f)
      json.files['asset.json'] = sha256(bytes)
      await writeJsonAtomic(join(f.dir, 'export.json'), json)
      await expect(send(f)).rejects.toThrow('이미 게임에 보냈습니다')
      expect(await readFile(path)).toEqual(bytes)
    })
  })

  it('옛 모형만 있는 그림에 바닥 행을 더하지 않고 명시된 부위 바닥 행은 보존한다 (W99 k4)', async () => {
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
    await send(f)
    for (const name of [BASE_PICTURE, '걷기', '손그림']) expect((await layout())[name], name).not.toHaveProperty('directionGroundY')
    expect((await layout())['모형 동작'].directionGroundY).toBe(1)

    // A 기준 그림 with its rig's ground row keeps that one alone.
    const rigged = await fixture()
    await rigged.addRig(true)
    await confirmModel(rigged, { x: 3, y: 3 })
    await send(rigged)
    const base = JSON.parse(await readFile(join(rigged.dir, 'asset.json'), 'utf8')).motions[BASE_PICTURE]
    expect(base.partRig.groundY).toBe(1)
    expect(base).not.toHaveProperty('directionGroundY')
  })
})
