/**
 * W96 쿼터뷰 문틀 벌: a quarter box wall set and a leaf material make a door set; 02 draws every screen side high and
 * the front sides low, 05 checks them on the wall set's turnable rooms, and one send publishes a prop bundle per frame
 * with `exitWallHeight` (docs/contracts/w96-box-door.md 「쿼터뷰」).
 */
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { doorCellId, doorCellIds, publishDoorSet, quarterDoorPlacement } from '../../src/core/kinds/doorExport'
import type { Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { acceptPixelStage, confirmStage, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import type { RunStartRequest } from '../../src/shared/runs'
import type { StageCheck, StageTarget, StageView } from '../../src/shared/stages'
import {
  BOX_WALL_MATERIAL_SLOT, DOOR_LEAF_SLOT, DOOR_WALL_SLOT, QUARTER_DOOR_FRAMES, doorCanvas, tileKindSettingsProblem, type DoorState, type TileKindSettings
} from '../../src/shared/tileKinds'
import { finishBeforeTempCleanup, tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const script: RunStartRequest['worker'] = { type: 'app', job: 'script', name: '픽셀 변환' }
const T = 16
const hash = (view: StageView): string => {
  if (!view.draft) throw new Error(`${view.def.id}: 작업본이 없습니다`)
  return view.draft.documentHash
}
const row = (checks: readonly StageCheck[] | undefined, id: string) => checks?.find((check) => check.id === id)

function stone(base: [number, number, number], seed: number): Rgba {
  const image = blankImage(T, T)
  for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
    const mortar = y % 8 === 0 || (x + (Math.floor(y / 8) % 2) * 4) % 8 === 0
    const step = mortar ? -48 : ((x * 7 + y * 13 + seed * 5) % 3) * 12 - 12
    setPixel(image, x, y, `#${base.map((value) => Math.max(0, Math.min(255, value + step)).toString(16).padStart(2, '0')).join('')}`)
  }
  return image
}

async function material(lib: Library, name: string, tiles: Rgba[]) {
  const { asset } = await createKindAsset({ root: lib.root, name, request: name, gameId: null,
    settings: { kind: 'material', material: { tileSize: T, view: 'top-down', repeat: 'both', variants: tiles.length as 1 | 2 | 3 | 4 } } })
  const stage = new StageStore<PixelDocument>(asset, '05-material')
  const palette = [...new Set(tiles.flatMap((tile) => Array.from({ length: T * T }, (_, i) => pixelAt(tile, i % T, Math.floor(i / T))!)))]
  const document = pixelDocument(T, T, palette, await asset.blobs.put(encodePng(tiles[0]), 'png'))
  const layer = document.layers[0]
  if (layer.kind !== 'pixel') throw new Error('몸 레이어가 없습니다')
  document.frames = []
  for (const [index, tile] of tiles.entries()) {
    const id = `f${index + 1}`
    document.frames.push({ id, durationMs: 100 })
    layer.cels[id] = { image: await asset.blobs.put(encodePng(tile), 'png'), x: 0, y: 0, z: 0 }
  }
  document.finish = { kind: 'material', route: 'drafts', swatch: null }
  await stage.replaceDraft(document, 'human', { inputs: [], startedFrom: null }, null)
  const version = await stage.commitVersion('human')
  return { asset, ref: { assetId: asset.meta.assetId, stageId: '05-material', version: version.version, hash: version.documentHash } }
}

function stages(lib: Library, asset: AssetHandle) {
  const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  const run = async (stageId: string) => {
    const prepared = await prepareStageRun({ target: target(stageId), worker: script, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
    const result = await runPixelStage(prepared, await tempDir())
    if (result.methodScript) throw new Error('픽셀 결과가 아닙니다')
    await acceptPixelStage(prepared, result, stageId)
    return result
  }
  const confirm = async (stageId: string) => confirmStage(target(stageId), hash(await openStage(target(stageId))))
  const through = async (last: string) => {
    for (const stageId of ['01-design', '02-pixel', '03-clean', '04-touch']) {
      if (stageId === '02-pixel' || stageId === '03-clean') await run(stageId)
      else await openStage(target(stageId))
      await confirm(stageId)
    }
    const finish = await run(last)
    await confirm(last)
    return finish
  }
  return { target, run, confirm, through }
}

/** A quarter box wall set (two variants) through 05, and a gold leaf material. */
async function quarterDoorSet(states: DoorState[] = ['closed', 'open', 'locked']) {
  const lib = await tempLibrary()
  const wallMaterial = await material(lib, '돌', [stone([170, 80, 70], 1), stone([80, 150, 90], 2)])
  const wallSettings: TileKindSettings = { kind: 'wall', wall: { view: 'quarter', shape: 'box', tileSize: T, variants: 2, actor: null,
    floor: null, material: { source: 'asset', assetId: wallMaterial.asset.meta.assetId } } }
  const { asset: wall } = await createKindAsset({ root: lib.root, name: '돌벽', request: '돌벽', gameId: null, settings: wallSettings,
    assetInputs: [{ slot: BOX_WALL_MATERIAL_SLOT, assetId: wallMaterial.asset.meta.assetId, version: wallMaterial.ref }] })
  await stages(lib, wall).through('05-wall')
  const version = (await new StageStore<PixelDocument>(wall, '05-wall').latestVersion())!
  const wallRef = { assetId: wall.meta.assetId, stageId: '05-wall', version: version.version, hash: version.documentHash }
  const leaf = await material(lib, '금빛 나무', [stone([190, 160, 70], 5)])
  const settings: TileKindSettings = { kind: 'door', door: { view: 'quarter', tileSize: T, wall: wall.meta.assetId,
    leaf: leaf.asset.meta.assetId, states, exitSet: 'stone_gate' } }
  const { asset } = await createKindAsset({ root: lib.root, name: '돌문', request: '돌문', gameId: null, settings,
    assetInputs: [{ slot: DOOR_WALL_SLOT, assetId: wall.meta.assetId, version: wallRef },
      { slot: DOOR_LEAF_SLOT, assetId: leaf.asset.meta.assetId, version: leaf.ref }] })
  return { lib, asset, wall, settings, ...stages(lib, asset) }
}

describe('W96 쿼터뷰 문틀 벌 설정과 칸', () => {
  const door = { view: 'quarter' as const, tileSize: 16, wall: 'w', leaf: 'l', exitSet: 'root_gate', states: ['closed' as const, 'open' as const] }
  it('쿼터뷰 문틀 벌은 짝수 칸이고, 한 칸은 벽 조각처럼 T×2T, 줄은 높은 네 방향 다음 낮은 아래·오른쪽', () => {
    expect(tileKindSettingsProblem({ kind: 'door', door })).toBeNull()
    expect(tileKindSettingsProblem({ kind: 'door', door: { ...door, tileSize: 15 } })).not.toBeNull()
    expect(doorCanvas(door)).toEqual({ width: 32, height: 6 * 32 })
    expect(QUARTER_DOOR_FRAMES.map(({ side, height }) => `${side}:${height}`)).toEqual(
      ['up:high', 'down:high', 'side:high', 'side-right:high', 'down:low', 'side-right:low'])
  })

  it('높은 칸은 탑다운과 같은 이름, 낮은 칸은 :low를 더한 다른 ID이고, 지울 칸 목록에 모두 든다', () => {
    const id = 'abcdef00-0000-4000-8000-000000000001'
    expect(doorCellId(id, 'down', 'open', 'high')).toBe(doorCellId(id, 'down', 'open'))
    expect(doorCellId(id, 'down', 'open', 'low')).not.toBe(doorCellId(id, 'down', 'open'))
    expect(new Set(doorCellIds(id, 'quarter')).size).toBe(18)
    expect(doorCellIds(id, 'quarter')).toContain(doorCellId(id, 'side-right', 'locked', 'low'))
    expect(doorCellIds(id)).toHaveLength(12)
  })

  it('기준점은 벽 조각과 같은 바닥 마름모 중심이고 충돌 상자는 그 마름모', () => {
    expect(quarterDoorPlacement(32)).toEqual({ anchor: [16, 56], collision: { x: 0, y: 48, width: 32, height: 16 } })
    expect(quarterDoorPlacement(10)).toEqual({ anchor: [5, 18], collision: { x: 0, y: 15, width: 10, height: 5 } })
    for (let size = 8; size <= 64; size += 2) {
      const { anchor, collision } = quarterDoorPlacement(size)
      expect([...anchor, ...Object.values(collision)].every(Number.isInteger), `${size}px`).toBe(true)
      expect(collision.y + collision.height).toBeLessThanOrEqual(2 * size)
    }
  })
})

describe.skipIf(!pythonPath)('W96 쿼터뷰 문틀 벌 흐름', () => {
  it('벽 손질에 벽 면 규칙을 쓰고 문틀 픽셀 검사에 재질·타일셋 규칙을 쓰지 않는다', { timeout: 15_000 }, finishBeforeTempCleanup(async () => {
    const d = await quarterDoorSet()
    const worker: RunStartRequest['worker'] = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }
    const touch = stages(d.lib, d.wall).target('04-touch')
    const repair = await prepareStageRun({ target: touch, worker,
      task: { kind: 'redo', redo: { kind: 'painted', reason: '이음새를 잇기', cells: [{ x: 0, y: 0 }] } },
      seenDraftHash: hash(await openStage(touch)) }, { pythonPath })
    expect.soft(repair.prompt).toContain('같은 방향을 향한 면의 밝기를 맞춥니다.')
    expect.soft(repair.prompt).not.toContain('몸의 바깥선은 한 칸으로 닫고')

    await openStage(d.target('01-design'))
    await d.confirm('01-design')
    await d.run('02-pixel')
    const check = await prepareStageRun({ target: d.target('02-pixel'), worker,
      task: { kind: 'check', question: '문틀을 확인해 주세요.' }, seenDraftHash: null }, { pythonPath })
    expect(check.prompt).toContain('문틀 픽셀 검사')
    expect(check.prompt).toContain('문틀을 확인해 주세요.')
    expect(check.prompt).not.toContain('재질·타일셋 픽셀 검사')
  }))

  it('쿼터뷰 벽 세트로 그리고 05를 지나 높이마다 소품 묶음으로 나간다', async () => {
    const d = await quarterDoorSet()
    await openStage(d.target('01-design'))
    await d.confirm('01-design')
    const pixel = await d.run('02-pixel')
    expect([pixel.document.width, pixel.document.height]).toEqual([3 * T, 6 * 2 * T])
    for (const id of ['alpha', 'doorPassage', 'doorLight', 'doorLeaf', 'doorLines', 'doorStates']) expect(row(pixel.checks, id), id).toMatchObject({ ok: true })
    await d.confirm('02-pixel')
    await d.run('03-clean')
    await d.confirm('03-clean')
    await openStage(d.target('04-touch'))
    await d.confirm('04-touch')
    const finish = await d.run('05-door')
    for (const id of ['fits', 'alpha', 'palette', 'doorPassage', 'doorLight', 'doorLeaf', 'doorLines', 'doorStates']) {
      expect(row(finish.checks, id), id).toMatchObject({ ok: true, level: 'block' })
    }
    expect(finish.kind?.review.map(({ label }) => label)).toEqual(['견본 방'])
    await d.confirm('05-door')

    expect(await sendToGame(d.lib, d.asset.meta.assetId, 1, { resourceRoot: process.cwd(), pythonPath })).toMatchObject({ exportVersion: 1 })
    const published = (await readdir(join(d.lib.root, 'exports'))).filter((name) => !name.startsWith('.')).sort()
    expect(published).toHaveLength(18)
    for (const { side, height } of QUARTER_DOOR_FRAMES) {
      for (const state of ['closed', 'open', 'locked'] as const) {
        const dir = join(d.lib.root, 'exports', doorCellId(d.asset.meta.assetId, side, state, height))
        const manifest = JSON.parse(await readFile(join(dir, 'export.json'), 'utf8'))
        expect(manifest).toMatchObject({ kind: 'prop', exportVersion: 1, doorSet: { side, state, height } })
        expect([...(manifest.doorSet.cells ?? [])].sort()).toEqual(published)
        expect(manifest.name.includes('낮게')).toBe(height === 'low')
        expect(JSON.parse(await readFile(join(dir, 'prop.json'), 'utf8'))).toEqual({
          footprint: [1, 1], tileSize: T, ...quarterDoorPlacement(T),
          exitFrame: true, exitSide: side, exitState: state, exitSet: 'stone_gate', exitWallHeight: height
        })
        const picture = decodePng(await readFile(join(dir, 'prop.png')))
        expect([picture.width, picture.height]).toEqual([T, 2 * T])
        // Transparent above and around the frame, as a wall piece is.
        expect(picture.data.some((value, i) => i % 4 === 3 && value === 0)).toBe(true)
      }
    }

    // Review 4: a send whose sent mark cannot be written puts every cell back (none of the new ones stays out, the low
    // locked cells too), and the asset's export version with them.
    const asset = await openAsset(d.lib, d.asset.meta.assetId)
    const stage = new StageStore<PixelDocument>(asset, '05-door')
    const version = (await stage.readVersion(1))!
    const mark = join(stage.dir, 'exported', 'v1.json')
    const proof = join(d.lib.root, 'exports', '.door-sets', d.asset.meta.assetId + '.json')
    const originalMark = await readFile(mark)
    const savedProof = await readFile(proof)
    expect(JSON.parse(savedProof.toString('utf8'))).toMatchObject({
      version: 1, libraryId: d.lib.info.libraryId, assetId: d.asset.meta.assetId, exportVersion: 1
    })
    expect(JSON.parse(savedProof.toString('utf8')).cells.sort()).toEqual(published)

    // When the last step fails, both the previously sent stage and all cell directories roll back.
    await rename(proof, proof + '.saved')
    await mkdir(join(proof, 'blocked'), { recursive: true })
    const doorSettings = d.settings as Extract<TileKindSettings, { kind: 'door' }>
    await expect(publishDoorSet(d.lib, asset, stage, version, doorSettings)).rejects.toThrow()
    expect(await readFile(mark)).toEqual(originalMark)
    for (const id of published) {
      expect(JSON.parse(await readFile(join(d.lib.root, 'exports', id, 'export.json'), 'utf8')).exportVersion, id).toBe(1)
    }
    await rm(proof, { recursive: true })
    await rename(proof + '.saved', proof)

    await rm(mark, { force: true })
    await mkdir(join(mark, 'blocked'), { recursive: true })
    await expect(publishDoorSet(d.lib, asset, stage, version, d.settings as Extract<TileKindSettings, { kind: 'door' }>)).rejects.toThrow()
    const names = await readdir(join(d.lib.root, 'exports'))
    expect(names.filter((name) => name.startsWith('.'))).toEqual(['.door-sets'])
    expect(names.filter((name) => !name.startsWith('.'))).toHaveLength(18)
    for (const id of doorCellIds(d.asset.meta.assetId, 'quarter')) {
      expect(JSON.parse(await readFile(join(d.lib.root, 'exports', id, 'export.json'), 'utf8')).exportVersion, id).toBe(1)
    }
    expect(asset.meta.lastExportVersion).toBe(1)
    expect((await openAsset(d.lib, d.asset.meta.assetId)).meta.lastExportVersion).toBe(1)
  }, 300_000)
  it('잠김을 빼면 높은 칸과 낮은 칸 모두 새 셀 목록에서 빠진다', async () => {
    const d = await quarterDoorSet(['closed', 'open'])
    const lockedIds = QUARTER_DOOR_FRAMES.map(({ side, height }) => doorCellId(d.asset.meta.assetId, side, 'locked', height))
    const exportsDir = join(d.lib.root, 'exports')
    for (const id of lockedIds) {
      const dir = join(exportsDir, id)
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'export.json'), JSON.stringify({ exportVersion: 1 }))
    }
    await d.through('05-door')
    expect(await sendToGame(d.lib, d.asset.meta.assetId, 1, { resourceRoot: process.cwd(), pythonPath })).toMatchObject({ exportVersion: 2 })
    const published = (await readdir(exportsDir)).filter((name) => !name.startsWith('.')).sort()
    expect(published).toHaveLength(12)
    for (const id of lockedIds) expect(published).not.toContain(id)
    for (const id of published) {
      const manifest = JSON.parse(await readFile(join(exportsDir, id, 'export.json'), 'utf8'))
      expect([...(manifest.doorSet.cells ?? [])].sort()).toEqual(published)
    }
  }, 300_000)
})
