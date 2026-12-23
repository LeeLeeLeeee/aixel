/**
 * W96 문틀 벌: a box wall set and a leaf material make a door set; 02 draws the four sides by rule, 05 checks them on
 * the wall set's door room, and one send publishes a W95 door frame prop bundle per cell (docs/contracts/w96-box-door.md).
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

/** 리뷰 2, 6: a move the test makes fail (a full disk, a folder it may not move), the rest goes through. */
const blocked = vi.hoisted(() => ({ move: null as null | ((from: string, to: string) => boolean) }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  const rename = async (from: string, to: string) => {
    if (blocked.move?.(String(from), String(to))) throw Object.assign(new Error('옮길 수 없습니다'), { code: 'EACCES' })
    return real.rename(from, to)
  }
  return { ...real, rename, default: { ...real, rename } }
})
import type { AssetHandle } from '../../src/core/asset'
import { DOOR_BUNDLE_NAMESPACE, doorCellId, doorCellIds, doorCollision } from '../../src/core/kinds/doorExport'
import { writeJsonAtomic } from '../../src/core/fsx'
import { gameExportDir } from '../../src/core/gameExport'
import { libraryPaths, type Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { assetGameState, lastExport, sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { acceptPixelStage, chooseUpstream, confirmStage, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { prepareDesignRun, readDesignOutputs } from '../../src/core/stages/runs'
import type { RunStartRequest } from '../../src/shared/runs'
import type { StageCheck, StageTarget, StageView } from '../../src/shared/stages'
import {
  BOX_WALL_MATERIAL_SLOT, DOOR_LEAF_SLOT, DOOR_WALL_SLOT, tileKindSettingsProblem, type DoorState, type TileKindSettings
} from '../../src/shared/tileKinds'
import { tempDir, tempLibrary } from './helpers'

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

/** A box wall set through 05 over a floor, and a gold leaf material: what a door set is made from. */
async function wallAndLeaf() {
  const lib = await tempLibrary()
  const wallMaterial = await material(lib, '돌', [stone([170, 80, 70], 1), stone([80, 150, 90], 2)])
  const floor = await material(lib, '흙바닥', [stone([150, 120, 80], 4)])
  const settings: TileKindSettings = { kind: 'wall', wall: { view: 'top-down', shape: 'box', tileSize: T, actor: null,
    floor: floor.asset.meta.assetId, material: { source: 'asset', assetId: wallMaterial.asset.meta.assetId } } }
  const { asset: wall } = await createKindAsset({ root: lib.root, name: '돌벽', request: '돌벽', gameId: null, settings,
    assetInputs: [{ slot: BOX_WALL_MATERIAL_SLOT, assetId: wallMaterial.asset.meta.assetId, version: wallMaterial.ref }] })
  await stages(lib, wall).through('05-wall')
  const version = (await new StageStore<PixelDocument>(wall, '05-wall').latestVersion())!
  const wallRef = { assetId: wall.meta.assetId, stageId: '05-wall', version: version.version, hash: version.documentHash }
  const leaf = await material(lib, '금빛 나무', [stone([190, 160, 70], 5)])
  return { lib, wall, wallRef, leaf }
}

async function doorSet(states: DoorState[]) {
  const made = await wallAndLeaf()
  const settings: TileKindSettings = { kind: 'door', door: { view: 'top-down', tileSize: T, wall: made.wall.meta.assetId,
    leaf: made.leaf.asset.meta.assetId, states, exitSet: 'stone_gate' } }
  const { asset } = await createKindAsset({ root: made.lib.root, name: '돌문', request: '돌문', gameId: null, settings,
    assetInputs: [{ slot: DOOR_WALL_SLOT, assetId: made.wall.meta.assetId, version: made.wallRef },
      { slot: DOOR_LEAF_SLOT, assetId: made.leaf.asset.meta.assetId, version: made.leaf.ref }] })
  return { ...made, asset, settings, ...stages(made.lib, asset) }
}

it('W185 · 글로 그린 문짝은 01에서 벽과의 색 차이를 재고, 모자라면 한 번 고치게 한 뒤 까닭을 시안에 적는다', async () => {
  const { lib, wall, wallRef } = await wallAndLeaf()
  const { asset } = await createKindAsset({ root: lib.root, name: '글 문', request: '나무 문', gameId: null,
    settings: { kind: 'door', door: { view: 'top-down', tileSize: T, wall: wall.meta.assetId, leaf: '', leafWords: '나무', states: ['closed', 'open'], exitSet: 'word_gate' } },
    assetInputs: [{ slot: DOOR_WALL_SLOT, assetId: wall.meta.assetId, version: wallRef }] })
  const prepared = await prepareStageRun({
    target: { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' },
    worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: 'high' } },
    task: { kind: 'stage', design: { count: 1 } }, seenDraftHash: null
  }, { pythonPath })
  const folder = await tempDir()
  const job = await prepareDesignRun(prepared, folder)
  const [, up] = job.prompt.match(/Mean wall colors: up (#[0-9a-f]{6}), down #/)!
  expect(job.prompt).toContain('at least 0.06')
  const save = (color: [number, number, number]) => writeFile(join(folder, 'out', 'candidate-1.png'), encodePng(stone(color, 5)))

  await save([1, 3, 5].map((at) => parseInt(up.slice(at, at + 2), 16)) as [number, number, number])
  expect(await job.followUp!()).toMatch(/문짝 재질 1 · 닫힌 문짝과 벽·바닥의 색 차이 · up 0\.0\d\d, .*\(최소 0\.060\)/)
  const [short] = await readDesignOutputs(prepared, folder)
  expect(short.note).toMatch(/^색 차이가 모자라 마무리에서 막힙니다\. .*최소 0\.060/)

  await save([40, 60, 190])
  expect(await job.followUp!()).toBeNull()
  expect((await readDesignOutputs(prepared, folder))[0].note).toBeUndefined()
}, 60_000)

describe('W96 문틀 벌 설정과 칸 ID', () => {
  const door = { view: 'top-down' as const, tileSize: 16, wall: 'w', leaf: 'l', exitSet: 'root_gate' }
  it('닫힘과 열림은 꼭, 잠김은 고를 때만, 순서대로', () => {
    expect(tileKindSettingsProblem({ kind: 'door', door: { ...door, states: ['closed', 'open'] } })).toBeNull()
    expect(tileKindSettingsProblem({ kind: 'door', door: { ...door, states: ['closed', 'open', 'locked'] } })).toBeNull()
    expect(tileKindSettingsProblem({ kind: 'door', door: { ...door, states: ['closed'] } })).not.toBeNull()
    expect(tileKindSettingsProblem({ kind: 'door', door: { ...door, states: ['open', 'closed'] } })).not.toBeNull()
    expect(tileKindSettingsProblem({ kind: 'door', door: { ...door, states: ['closed', 'open'], wall: '' } })).not.toBeNull()
  })

  it('칸 ID는 고정 이름공간의 UUID v5이고, 같은 칸은 늘 같은 ID다', () => {
    expect(DOOR_BUNDLE_NAMESPACE).toBe('652e61a6-c5f4-4e86-a1fb-d171a5bf4350')
    const id = doorCellId('ABCDEF00-0000-4000-8000-000000000001', 'up', 'closed')
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(doorCellId('abcdef00-0000-4000-8000-000000000001', 'up', 'closed')).toBe(id)
    expect(new Set(doorCellIds('abcdef00-0000-4000-8000-000000000001')).size).toBe(12)
  })

  it('리뷰 1: 충돌 줄은 8–64px 모든 칸에서 정수라 gw가 받는다', () => {
    for (let size = 8; size <= 64; size++) {
      const box = doorCollision(size)
      expect(Object.values(box).every(Number.isInteger), `${size}px`).toBe(true)
      expect(box.height).toBeGreaterThanOrEqual(1)
      expect(box.y + box.height).toBe(size)
    }
    expect(doorCollision(12)).toEqual({ x: 0, y: 10, width: 12, height: 2 })
  })
})

describe.skipIf(!pythonPath)('W96 문틀 벌 흐름', () => {
  it('문짝 재질이 01 시안이 되고, 02가 네 방향을 그리고, 05를 지나 칸마다 소품 묶음으로 나간다', async () => {
    const d = await doorSet(['closed', 'open', 'locked'])
    const design = await openStage(d.target('01-design'))
    expect(design.design?.candidates).toMatchObject([{ tool: 'asset', note: '재질 「금빛 나무」 1판 · 변형 1장' }])
    await d.confirm('01-design')

    const pixel = await d.run('02-pixel')
    expect([pixel.document.width, pixel.document.height]).toEqual([3 * T, 4 * T])
    expect(pixel.document.paletteLater).toBe(true)
    for (const id of ['doorSeams', 'doorLight', 'doorStates']) expect(row(pixel.checks, id), id).toMatchObject({ ok: true, level: 'notice' })
    await d.confirm('02-pixel')
    await d.run('03-clean')
    await d.confirm('03-clean')
    await openStage(d.target('04-touch'))
    await d.confirm('04-touch')

    const finish = await d.run('05-door')
    expect(finish.document.finish).toEqual({ kind: 'door' })
    for (const id of ['fits', 'alpha', 'palette', 'doorSeams', 'doorLight', 'doorStates']) expect(row(finish.checks, id), id).toMatchObject({ ok: true, level: 'block' })
    expect(finish.kind?.review.map(({ label }) => label)).toEqual(['견본 방'])
    await d.confirm('05-door')

    expect(await sendToGame(d.lib, d.asset.meta.assetId, 1, { resourceRoot: process.cwd(), pythonPath })).toMatchObject({ exportVersion: 1 })
    const exports = (await readdir(join(d.lib.root, 'exports'))).filter((name) => !name.startsWith('.'))
    expect(exports).not.toContain(d.asset.meta.assetId)
    expect(await lastExport(d.lib, d.asset.meta.assetId)).toMatchObject({ exportVersion: 1 })
    for (const [side, label] of [['up', '위'], ['down', '아래'], ['side', '왼쪽'], ['side-right', '오른쪽']] as const) {
      for (const [state, word] of [['closed', '닫힘'], ['open', '열림'], ['locked', '잠김']] as const) {
        const dir = join(d.lib.root, 'exports', doorCellId(d.asset.meta.assetId, side, state))
        const manifest = JSON.parse(await readFile(join(dir, 'export.json'), 'utf8'))
        expect(manifest).toMatchObject({ version: 2, kind: 'prop', exportVersion: 1, name: `돌문 · ${label} ${word}`,
          assetId: doorCellId(d.asset.meta.assetId, side, state), doorSet: { assetId: d.asset.meta.assetId, side, state } })
        expect([...(manifest.doorSet.cells ?? [])].sort()).toEqual([...exports].sort())
        expect(Object.keys(manifest.files).sort()).toEqual(['asset.json', 'prop.json', 'prop.png'])
        expect(JSON.parse(await readFile(join(dir, 'prop.json'), 'utf8'))).toEqual({
          footprint: [1, 1], tileSize: T, anchor: [T / 2, T], collision: { x: 0, y: T - 2, width: T, height: 2 },
          exitFrame: true, exitSide: side, exitState: state, exitSet: 'stone_gate', exitLayer: 'floor'
        })
        const picture = decodePng(await readFile(join(dir, 'prop.png')))
        expect([picture.width, picture.height]).toEqual([T, T])
        expect(picture.data.every((value, i) => i % 4 !== 3 || value === 255)).toBe(true)
      }
    }
  }, 240_000)

  it('다른 게임에 문과 확정할 때 쓴 벽을 보내도 기존 문 묶음은 그대로다', async () => {
    const d = await doorSet(['closed', 'open'])
    await d.through('05-door')
    const gameId = 'next-map'
    await writeJsonAtomic(join(libraryPaths.profiles(d.lib.root), gameId + '.json'), {
      schemaVersion: 1, gameId, version: 1, view: 'top', camera: 'top-down', tileSize: { width: T, height: T },
      palette: null, style: null, referenceHeight: 44, characters: [], items: []
    })
    const assetId = d.asset.meta.assetId
    const cell = doorCellId(assetId, 'up', 'closed')
    const original = join(gameExportDir(d.lib.root, cell), 'export.json')
    const options = { resourceRoot: process.cwd(), pythonPath }
    await sendToGame(d.lib, assetId, 1, options)
    const before = await readFile(original)
    const target = { ...options, exportGameId: gameId }
    expect(await sendToGame(d.lib, assetId, 1, target)).toMatchObject({ exportVersion: 2 })
    for (const id of [cell, d.wall.meta.assetId]) {
      const sent = join(gameExportDir(d.lib.root, id, gameId), 'export.json')
      expect(JSON.parse(await readFile(sent, 'utf8'))).toMatchObject({ targetProfile: { gameId, version: 1 } })
    }
    expect(await readFile(original)).toEqual(before)
    expect(await assetGameState(d.lib, assetId)).toMatchObject({ sentTo: [gameId] })
  }, 240_000)

  it('보낼 때 잠김 칸은 이전 묶음과 새 셀 목록에서 빠진다', async () => {
    const d = await doorSet(['closed', 'open'])
    const locked = join(d.lib.root, 'exports', doorCellId(d.asset.meta.assetId, 'up', 'locked'))
    await mkdir(locked, { recursive: true })
    await writeFile(join(locked, 'export.json'), JSON.stringify({ exportVersion: 3 }))
    await d.through('05-door')
    // The next export version is above the one the removed cell had, so gw never sees a version go back.
    expect(await sendToGame(d.lib, d.asset.meta.assetId, 1, { resourceRoot: process.cwd(), pythonPath })).toMatchObject({ exportVersion: 4 })
    const exports = new Set(await readdir(join(d.lib.root, 'exports')))
    expect(exports.has(doorCellId(d.asset.meta.assetId, 'up', 'locked'))).toBe(false)
    const published = doorCellIds(d.asset.meta.assetId).filter((id) => exports.has(id)).sort()
    expect(published).toHaveLength(8)
    for (const id of published) {
      const manifest = JSON.parse(await readFile(join(d.lib.root, 'exports', id, 'export.json'), 'utf8'))
      expect([...(manifest.doorSet.cells ?? [])].sort()).toEqual(published)
    }
  }, 240_000)

  it('리뷰 2: 보내다 중간에 막히면 전에 보낸 칸이 그대로 남고 보냄 표식이 없어 다시 보낼 수 있다', async () => {
    const d = await doorSet(['closed', 'open', 'locked'])
    const ids = doorCellIds(d.asset.meta.assetId)
    for (const id of ids) {
      await mkdir(join(d.lib.root, 'exports', id), { recursive: true })
      await writeFile(join(d.lib.root, 'exports', id, 'export.json'), JSON.stringify({ exportVersion: 3 }))
    }
    await d.through('05-door')
    const middle = doorCellId(d.asset.meta.assetId, 'side', 'open')
    blocked.move = (from, to) => from.includes('.tmp-') && to.endsWith(middle)
    try {
      await expect(sendToGame(d.lib, d.asset.meta.assetId, 1, { resourceRoot: process.cwd(), pythonPath })).rejects.toThrow('옮길 수 없습니다')
    } finally {
      blocked.move = null
    }
    for (const id of ids) expect(JSON.parse(await readFile(join(d.lib.root, 'exports', id, 'export.json'), 'utf8'))).toEqual({ exportVersion: 3 })
    expect((await readdir(join(d.lib.root, 'exports'))).filter((name) => name.startsWith('.'))).toEqual([])
    expect(await readdir(join(d.asset.dir, 'stages', '05-door', 'exported')).catch(() => [])).toEqual([])
    expect(await sendToGame(d.lib, d.asset.meta.assetId, 1, { resourceRoot: process.cwd(), pythonPath })).toMatchObject({ exportVersion: 4 })
    for (const id of ids) expect(JSON.parse(await readFile(join(d.lib.root, 'exports', id, 'export.json'), 'utf8'))).toMatchObject({ exportVersion: 4 })
  }, 240_000)

  it('리뷰 6: 빠진 칸의 옛 묶음을 치우지 못하면 보내기가 실패하고 새 칸도 남지 않는다', async () => {
    const d = await doorSet(['closed', 'open'])
    const locked = join(d.lib.root, 'exports', doorCellId(d.asset.meta.assetId, 'up', 'locked'))
    await mkdir(locked, { recursive: true })
    await writeFile(join(locked, 'export.json'), JSON.stringify({ exportVersion: 3 }))
    await d.through('05-door')
    blocked.move = (from) => from === locked
    try {
      await expect(sendToGame(d.lib, d.asset.meta.assetId, 1, { resourceRoot: process.cwd(), pythonPath })).rejects.toThrow('옮길 수 없습니다')
    } finally {
      blocked.move = null
    }
    const left = new Set(await readdir(join(d.lib.root, 'exports')))
    expect(left.has(doorCellId(d.asset.meta.assetId, 'up', 'locked'))).toBe(true)
    expect(doorCellIds(d.asset.meta.assetId).filter((id) => left.has(id))).toHaveLength(1)
    expect(await readdir(join(d.asset.dir, 'stages', '05-door', 'exported')).catch(() => [])).toEqual([])
  }, 240_000)

  it('리뷰 3: 벽 세트 새 판으로 다시 시작하면 01이 새 벽을 고정하고 02가 새 벽으로 그린다', async () => {
    const d = await doorSet(['closed', 'open'])
    await d.through('05-door')
    const before = (await new StageStore<PixelDocument>(d.asset, '02-pixel').latestVersion())!.documentHash
    // The wall set's new 05: the same pieces at half their light.
    const wallStage = new StageStore<PixelDocument>(d.wall, '05-wall')
    const old = (await wallStage.latestVersion())!.document
    const layer = old.layers[0]
    if (layer.kind !== 'pixel') throw new Error('픽셀 레이어가 없습니다')
    const cel = layer.cels[old.frames[0].id]
    const picture = decodePng(await d.wall.blobs.get(cel.image))
    for (let i = 0; i < picture.data.length; i++) if (i % 4 !== 3) picture.data[i] = Math.round(picture.data[i] / 2)
    const darker = structuredClone(old)
    const darkLayer = darker.layers[0]
    if (darkLayer.kind !== 'pixel') throw new Error('픽셀 레이어가 없습니다')
    darkLayer.cels[old.frames[0].id] = { ...cel, image: await d.wall.blobs.put(encodePng(picture), 'png') }
    darker.palette = [...new Set(Array.from({ length: picture.width * picture.height }, (_, i) => pixelAt(picture, i % picture.width, Math.floor(i / picture.width))!))]
    const current = await wallStage.hasDraft() ? await wallStage.readDraft() : null
    await wallStage.replaceDraft(darker, 'human', current?.origin ?? { inputs: [], startedFrom: null }, current)
    await wallStage.commitVersion('human')

    const design = await openStage(d.target('01-design'))
    const change = design.upstream?.find((row) => row.latest.assetId === d.wall.meta.assetId)
    expect(change, JSON.stringify(design.upstream)).toBeTruthy()
    await chooseUpstream(d.target('01-design'), change!.key!, 'restart')
    await d.confirm('01-design')
    const pinned = (await new StageStore<PixelDocument>(d.asset, '01-design').latestVersion())!.inputs
    expect(pinned).toContainEqual(expect.objectContaining({ slot: DOOR_WALL_SLOT, version: 2 }))
    await d.run('02-pixel')
    await d.confirm('02-pixel')
    expect((await new StageStore<PixelDocument>(d.asset, '02-pixel').latestVersion())!.documentHash).not.toBe(before)
  }, 240_000)

  it('리뷰 4: 다른 문틀 벌이나 문틀 소품이 쓰는 벌 이름은 막는다', async () => {
    const d = await doorSet(['closed', 'open'])
    const door = (name: string) => createKindAsset({ root: d.lib.root, name, request: name, gameId: null, settings: d.settings,
      assetInputs: [{ slot: DOOR_WALL_SLOT, assetId: d.wall.meta.assetId, version: d.wallRef },
        { slot: DOOR_LEAF_SLOT, assetId: d.leaf.asset.meta.assetId, version: d.leaf.ref }] })
    await expect(door('돌문 둘')).rejects.toThrow('「stone_gate」은 「돌문」 문틀 벌이 이미 씁니다')
    const prop = (exitSet: string) => createKindAsset({ root: d.lib.root, name: `문틀 ${exitSet}`, request: '돌 문틀', gameId: null,
      settings: { kind: 'prop', prop: { footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 0, view: 'top-down',
        light: null, exitFrame: true, exitSide: 'up', exitState: 'closed', exitSet } } })
    await expect(prop('stone_gate')).rejects.toThrow('문틀 벌이 이미 씁니다')
    // Door frame props still share one name among themselves; a door set may not take it.
    await prop('wood_gate')
    await prop('wood_gate')
    await expect(createKindAsset({ root: d.lib.root, name: '나무문', request: '나무문', gameId: null,
      settings: { kind: 'door', door: { ...d.settings.door, exitSet: 'wood_gate' } } as TileKindSettings,
      assetInputs: [{ slot: DOOR_WALL_SLOT, assetId: d.wall.meta.assetId, version: d.wallRef },
        { slot: DOOR_LEAF_SLOT, assetId: d.leaf.asset.meta.assetId, version: d.leaf.ref }] })).rejects.toThrow('문틀 소품이 이미 씁니다')
  }, 240_000)
})
