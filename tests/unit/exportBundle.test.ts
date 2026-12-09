import { access, readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { takeUnderlay } from '../../src/core/underlay'
import { writeExportBundle } from '../../src/core/exportBundle'
import { sha256 } from '../../src/core/hash'
import { importPicture } from '../../src/core/importPicture'
import { libraryPaths } from '../../src/core/library'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { assetGameState, exportedAs, sendToGame } from '../../src/core/sendToGame'
import { documentHash, StageStore } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { summarizeAssets } from '../../src/core/summary'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { propCanvas } from '../../src/shared/kinds'

async function confirmedAsset() {
  const lib = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(lib, png, { name: '생쥐', palette: [DARK, RED] })
  return { lib, assetId, png }
}

describe('export bundle', () => {
  it('refuses to export before a person confirms a version', async () => {
    const { lib, assetId } = await confirmedAsset()
    await expect(writeExportBundle(lib, assetId)).rejects.toThrow('확정한 판이 없어')
  })

  it('writes export.json, asset.json and 기준그림.png with matching hashes', async () => {
    const { lib, assetId, png } = await confirmedAsset()
    await new StageStore(await openAsset(lib, assetId), '04-touch').commitVersion('human')
    const { dir, exportJson } = await writeExportBundle(lib, assetId)
    expect(dir).toBe(libraryPaths.export(lib.root, assetId))
    expect((await readdir(dir)).sort()).toEqual(['asset.json', 'export.json', '기준그림.png'].sort())

    const onDisk = JSON.parse(await readFile(join(dir, 'export.json'), 'utf8')) as typeof exportJson
    expect(onDisk).toEqual(exportJson)
    expect(onDisk).toMatchObject({ version: 2, libraryId: lib.info.libraryId, assetId, exportVersion: 1, kind: 'character', name: '생쥐', profile: null })
    expect(new Date(onDisk.exportedAt).toISOString()).toBe(onDisk.exportedAt)
    expect(onDisk.rig).toEqual({ body: null, weaponPart: false, hasPartRig: false })
    expect(Object.keys(onDisk.motions)).toEqual(['기준그림'])
    expect(onDisk.motions['기준그림'].motionId).toMatch(/^[0-9a-f-]{36}$/)
    for (const [path, hash] of Object.entries(onDisk.files)) expect(sha256(await readFile(join(dir, path)))).toBe(hash)
    expect(Object.keys(onDisk.files).sort()).toEqual(['asset.json', '기준그림.png'])

    const assetJson = JSON.parse(await readFile(join(dir, 'asset.json'), 'utf8')) as Record<string, unknown>
    expect(assetJson).toEqual({
      version: 1,
      kind: 'character',
      motions: { 기준그림: { frameWidth: 6, frameHeight: 4, frameCount: 1 } },
      palette: { file: null, colors: [DARK, RED] }
    })
    // The exported picture has the same pixels as the imported one.
    const source = decodePng(await readFile(png))
    const out = decodePng(await readFile(join(dir, '기준그림.png')))
    expect(out.width).toBe(6)
    for (let y = 0; y < 4; y++) for (let x = 0; x < 6; x++) expect(pixelAt(out, x, y)).toBe(pixelAt(source, x, y))
  })

  it('does not include a visible underlay in the confirmed image or the game bundle', async () => {
    const { lib, assetId, png } = await confirmedAsset()
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    const draft = await stage.readDraft()
    const reference = blankImage(6, 4)
    setPixel(reference, 0, 0, '#ffffff')
    await takeUnderlay({ stage, ctx: { blobs: stage.asset.blobs }, png: encodePng(reference), draftHash: documentHash(draft.document), source: '시험', runId: 'r1' })
    await stage.commitVersion('human')
    const { dir, exportJson } = await writeExportBundle(lib, assetId)
    const original = decodePng(await readFile(png))
    const exported = decodePng(await readFile(join(dir, '기준그림.png')))
    expect(exported).toEqual(original)
    expect(Object.keys(exportJson.files).sort()).toEqual(['asset.json', '기준그림.png'])
  })

  it('raises the export version and keeps the motionId; a stop before publishing leaves the old bundle', async () => {
    const { lib, assetId } = await confirmedAsset()
    await new StageStore(await openAsset(lib, assetId), '04-touch').commitVersion('human')
    const first = await writeExportBundle(lib, assetId)
    await expect(
      writeExportBundle(lib, assetId, {
        beforePublish: () => {
          throw new Error('앱이 꺼짐')
        }
      })
    ).rejects.toThrow('앱이 꺼짐')
    const still = JSON.parse(await readFile(join(first.dir, 'export.json'), 'utf8')) as { exportVersion: number }
    expect(still.exportVersion).toBe(1)
    expect((await readdir(libraryPaths.exports(lib.root))).filter((n) => n.startsWith('.'))).toEqual([])

    const second = await writeExportBundle(lib, assetId)
    expect(second.exportJson.exportVersion).toBe(2)
    expect(second.exportJson.motions['기준그림'].motionId).toBe(first.exportJson.motions['기준그림'].motionId)
  })
})

describe('게임에 보내기 (M3)', () => {
  it('sends the confirmed version the person saw once, refuses a stale or repeated send, and says which bundle it became', async () => {
    const { lib, assetId } = await confirmedAsset()
    await expect(sendToGame(lib, assetId, 1)).rejects.toThrow('확정한 판이 없어 게임에 보낼 수 없습니다')
    const stage = new StageStore(await openAsset(lib, assetId), '04-touch')
    await stage.commitVersion('human')
    expect(await assetGameState(lib, assetId)).toEqual({ profile: null, exported: null })

    expect(await sendToGame(lib, assetId, 1)).toEqual({ version: 1, exportVersion: 1 })
    await expect(sendToGame(lib, assetId, 1)).rejects.toThrow('v1은 이미 게임에 보냈습니다 (1번째 보냄).')
    expect(await exportedAs(stage, 1)).toBe(1)
    expect((await assetGameState(lib, assetId)).exported?.exportVersion).toBe(1)

    // A newer version confirmed after the screen was drawn is not sent in place of the one the person saw.
    await stage.commitVersion('human')
    await expect(sendToGame(lib, assetId, 1)).rejects.toThrow('보내려던 사이 v2가 확정됐습니다')
    expect(await sendToGame(lib, assetId, 2)).toEqual({ version: 2, exportVersion: 2 })
    const rows = await summarizeAssets(lib)
    expect(rows[0]).toMatchObject({ exportText: '2번째 보냄', exportVersion: 2, profileText: null, profileChanged: false })
  })

  it('writes the version it was given even when a newer one is confirmed, and two writers never share an export version', async () => {
    const { lib, assetId } = await confirmedAsset()
    const stage = new StageStore(await openAsset(lib, assetId), '04-touch')
    await stage.commitVersion('human')
    await stage.commitVersion('human')
    await writeExportBundle(lib, assetId, undefined, 1)
    expect(await exportedAs(stage, 1)).toBe(1)
    expect(await exportedAs(stage, 2)).toBeNull()

    const both = await Promise.all([writeExportBundle(lib, assetId), writeExportBundle(lib, assetId)])
    expect(both.map(({ exportJson }) => exportJson.exportVersion).sort()).toEqual([2, 3])
  })

  it('counts a bundle published just before the app stopped as sent, and writes the missing mark on the next send', async () => {
    const { lib, assetId } = await confirmedAsset()
    const stage = new StageStore(await openAsset(lib, assetId), '04-touch')
    await stage.commitVersion('human')
    const stop = { afterPublish: () => { throw new Error('앱이 꺼짐') } }
    await expect(writeExportBundle(lib, assetId, stop, 1)).rejects.toThrow('앱이 꺼짐')
    await expect(access(join(stage.dir, 'exported', 'v1.json'))).rejects.toThrow()
    expect(await exportedAs(stage, 1)).toBe(1)
    await expect(sendToGame(lib, assetId, 1)).rejects.toThrow('v1은 이미 게임에 보냈습니다 (1번째 보냄).')

    await stage.commitVersion('human')
    expect(await sendToGame(lib, assetId, 2)).toEqual({ version: 2, exportVersion: 2 })
    expect(JSON.parse(await readFile(join(stage.dir, 'exported', 'v1.json'), 'utf8'))).toMatchObject({ exportVersion: 1 })
    expect((await readdir(join(stage.dir, 'exported'))).sort()).toEqual(['v1.json', 'v2.json'])
  })

  it('drops the pending note of a bundle that was never published', async () => {
    const { lib, assetId } = await confirmedAsset()
    const stage = new StageStore(await openAsset(lib, assetId), '04-touch')
    await stage.commitVersion('human')
    const stop = { beforePublish: () => { throw new Error('앱이 꺼짐') } }
    await expect(writeExportBundle(lib, assetId, stop)).rejects.toThrow('앱이 꺼짐')
    expect(await exportedAs(stage, 1)).toBeNull()
    expect(await sendToGame(lib, assetId, 1)).toEqual({ version: 1, exportVersion: 1 })
  })
})

// M19e: the bundle spec's production palette has 2–256 colours, and game-workbench refuses one with fewer
// (「asset.json의 제작 팔레트를 확인하세요.」). The spec lets props, items not held and one-cut effects go without one,
// so those send a one-colour picture without it. Other kinds keep sending it (left for later, rare).
const GW_IMPORT = resolve(process.cwd(), '../game-workbench/app/src/main/assets/aixelImport.ts')

describe('한 색 그림 보내기 (M19e)', () => {
  it('leaves the production palette out of asset.json, and game-workbench installs the bundle', async () => {
    const lib = await tempLibrary()
    const settings = { kind: 'prop', prop: {
      footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 0, view: 'side',
      shadow: false, light: { color: 'warm', range: 'small' }, exitFrame: false
    } } as const
    const { asset } = await createKindAsset({ root: lib.root, name: '빨간 상자', request: '상자', gameId: null, settings })
    const { width, height } = propCanvas(settings.prop)
    const image = blankImage(width, height)
    for (let y = height - 8; y < height; y++) for (let x = 4; x < 12; x++) setPixel(image, x, y, RED)
    const doc: PixelDocument = {
      ...pixelDocument(width, height, [RED], await asset.blobs.put(encodePng(image), 'png')),
      finish: { kind: 'prop', anchor: { x: 8, y: height }, collision: { x: 4, y: height - 2, width: 8, height: 2 }, light: null }
    }
    const stage = new StageStore<PixelDocument>(asset, '05-prop')
    await stage.createDraft(doc, 'human', { inputs: [], startedFrom: null })
    await stage.commitVersion('human')
    expect(await sendToGame(lib, asset.meta.assetId, 1)).toMatchObject({ exportVersion: 1 })
    const bundle = join(lib.root, 'exports', asset.meta.assetId)
    expect(JSON.parse(await readFile(join(bundle, 'asset.json'), 'utf8'))).toEqual({ version: 1, kind: 'prop' })

    if (!existsSync(GW_IMPORT)) return
    const { importAixelBundle } = await import(/* @vite-ignore */ GW_IMPORT) as {
      importAixelBundle: (dir: string, game: string) => Promise<{ status: string }>
    }
    const game = await mkdtemp(join(tmpdir(), 'aixel-m19e-game-'))
    await writeFile(join(game, 'project.godot'), '[application]\nconfig/name="m19e"\n')
    try {
      expect((await importAixelBundle(bundle, game)).status).toBe('installed')
    } finally {
      await rm(game, { recursive: true, force: true })
    }
  })

  it('keeps the palette of a held item, which the spec does not let go without one', async () => {
    const lib = await tempLibrary()
    const settings = { kind: 'item', item: { size: 16, held: true, madeFor: null } } as const
    const { asset } = await createKindAsset({ root: lib.root, name: '빨간 막대', request: '막대', gameId: null, settings })
    const image = blankImage(16, 16)
    for (let y = 2; y < 14; y++) setPixel(image, 8, y, RED)
    const doc: PixelDocument = {
      ...pixelDocument(16, 16, [RED], await asset.blobs.put(encodePng(image), 'png')),
      finish: { kind: 'item', grip: { x: 8, y: 12 } }
    }
    const stage = new StageStore<PixelDocument>(asset, '05-item')
    await stage.createDraft(doc, 'human', { inputs: [], startedFrom: null })
    await stage.commitVersion('human')
    await sendToGame(lib, asset.meta.assetId, 1)
    const json = JSON.parse(await readFile(join(lib.root, 'exports', asset.meta.assetId, 'asset.json'), 'utf8'))
    expect(json.palette).toEqual({ file: null, colors: [RED] })
  })
})
