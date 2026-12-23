/**
 * M19d: the safety test of the 「시험 뒤」 checks (check-toggle-plan2.md, D). With AIXEL_CHECK_TRIAL=1 each check is turned off
 * on a copy asset that fails it; the asset is confirmed, sent, installed by game-workbench's 「aixel에서 가져오기」 into a
 * throwaway game, and the next stage runs on that version. Needs the test Python (AIXEL_TEST_PYTHON) and a game-workbench
 * checkout beside this one; the game-workbench import is loaded from there and never writes into it.
 */
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { libraryPaths, openLibrary, type Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import {
  acceptPixelStage, appendDesignCandidates, confirmStage, openStage, pickCandidate, prepareStageRun, runPixelStage, setAssetCheckSettings
} from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { createCharacter, setFinish } from '../../src/core/stages'
import { setAssetFinish, versionRef } from '../../src/core/stages/state'
import { renderFrame } from '../../src/core/methods/pixel/render'
import { pixelDocument } from '../../src/core/stages/pictures'
import type { KindSettings } from '../../src/shared/kinds'
import type { TileKindSettings, TilesetSettings } from '../../src/shared/tileKinds'
import type { AssetInputChoice } from '../../src/shared/assetInputs'
import type { RunStartRequest } from '../../src/shared/runs'
import type { StageTarget, StageView } from '../../src/shared/stages'
import { DARK, RED, tempDir, tempLibrary } from './helpers'
import { libraryBaseline } from '../fixtures/libraryBaseline'
import { confirmedMaterial } from '../fixtures/confirmedMaterial'
import { gwFile, requirePrereqs } from '../testPrereqs'

const pythonPath = process.env.AIXEL_TEST_PYTHON
const { gw } = requirePrereqs('gw', 'python')
const GW_IMPORT = gwFile(gw ?? '', 'app/src/main/assets/aixelImport.ts')
const GW_WEAPON = gwFile(gw ?? '', 'app/src/shared/weapon.ts')
const ready = !!pythonPath && !!gw
const script: RunStartRequest['worker'] = { type: 'app', job: 'script', name: '픽셀 변환' }
const trial = process.env.AIXEL_CHECK_TRIAL

afterEach(() => {
  if (trial === undefined) delete process.env.AIXEL_CHECK_TRIAL
  else process.env.AIXEL_CHECK_TRIAL = trial
})

interface GwImport {
  importAixelBundle(folder: string, game: string): { status: string; dir: string }
}

const hash = (view: StageView): string => {
  if (!view.draft) throw new Error('작업본이 없습니다')
  return view.draft.documentHash
}
const blocking = (view: StageView) => (view.checks?.checks ?? []).filter(({ ok, level }) => !ok && level === 'block').map(({ id }) => id)
const row = (view: StageView, id: string) => view.checks?.checks.find((check) => check.id === id)

function kindStages(lib: Library, asset: AssetHandle) {
  const assetTarget = { root: lib.root, assetId: asset.meta.assetId }
  const target = (stageId: string): StageTarget => ({ ...assetTarget, stageId })
  const run = async (stageId: string): Promise<StageView> => {
    const seen = (await openStage(target(stageId))).draft?.documentHash ?? null
    const prepared = await prepareStageRun({ target: target(stageId), worker: script, task: { kind: 'stage' }, seenDraftHash: seen }, { pythonPath })
    await acceptPixelStage(prepared, await runPixelStage(prepared, await tempDir()), `${stageId}-run`)
    return openStage(target(stageId))
  }
  const confirm = async (stageId: string): Promise<StageView> => confirmStage(target(stageId), hash(await openStage(target(stageId))))
  const recheck = async (stageId: string): Promise<StageView> => {
    const seen = hash(await openStage(target(stageId)))
    const prepared = await prepareStageRun({ target: target(stageId), worker: script, task: { kind: 'check', question: '다시 검사' }, seenDraftHash: seen }, { pythonPath })
    await runPixelStage(prepared, await tempDir())
    return openStage(target(stageId))
  }
  return { lib, asset, assetTarget, target, run, confirm, recheck }
}

/** A kind asset with its 01 design confirmed, and helpers that run and confirm the following stages. */
async function kindAsset(settings: KindSettings | TileKindSettings, design: Buffer, { lib: given }: { lib?: Library } = {}) {
  const lib = given ?? await tempLibrary()
  const { asset } = await createKindAsset({ root: lib.root, name: '시험 물건', request: '시험 물건', gameId: null, settings })
  const stages = kindStages(lib, asset)
  const designTarget = stages.target('01-design')
  const [candidate] = await appendDesignCandidates(designTarget, [{ bytes: design, runId: 'design-run', tool: 'codex' }])
  await confirmStage(designTarget, hash(await pickCandidate(designTarget, candidate.id)))
  return stages
}

/** Replaces the draft's body picture as a person editing it would (one pixel layer, one cut). */
async function editBody(asset: Awaited<ReturnType<typeof kindAsset>>['asset'], stageId: string, change: (image: Rgba) => Rgba, frame = 0): Promise<void> {
  await openStage({ root: asset.lib.root, assetId: asset.meta.assetId, stageId })
  const store = new StageStore<PixelDocument>(asset, stageId)
  const draft = await store.readDraft()
  const doc = structuredClone(draft.document)
  const layer = doc.layers.find((one) => one.kind === 'pixel')
  const id = doc.frames[frame]?.id
  if (layer?.kind !== 'pixel' || !id) throw new Error('그림 레이어와 그 컷이 있는 작업본이 아닙니다')
  const image = change(await renderFrame(draft.document, { blobs: asset.blobs }, id, ['pixel']))
  layer.cels[id] = { image: await asset.blobs.put(encodePng(image), 'png'), x: 0, y: 0, z: 0 }
  for (const other of doc.layers) if (other !== layer && other.kind === 'pixel') delete other.cels[id]
  await store.replaceDraft(doc, 'human', draft.origin!, draft)
}

/** Sends the confirmed version to the game and installs the bundle into a new throwaway game with game-workbench's import. */
async function sendAndInstall(lib: Library, assetId: string, version: number, into?: string) {
  const sent = await sendToGame(await openLibrary(lib.root), assetId, version, { resourceRoot: process.cwd(), pythonPath })
  const bundle = libraryPaths.export(lib.root, assetId)
  const game = into ?? join(await tempDir(), 'game')
  if (!into) {
    await mkdir(game)
    await writeFile(join(game, 'project.godot'), 'config_version=5\n')
  }
  const { importAixelBundle } = await import(/* @vite-ignore */ GW_IMPORT) as GwImport
  const installed = importAixelBundle(bundle, game)
  return { sent, bundle, game, installed }
}

function shifted(image: Rgba, dx: number, dy: number): Rgba {
  const out = blankImage(image.width, image.height)
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const i = (y * image.width + x) * 4
      if (!image.data[i + 3]) continue
      const tx = x + dx
      const ty = y + dy
      if (tx < 0 || ty < 0 || tx >= image.width || ty >= image.height) continue
      out.data.set(image.data.subarray(i, i + 4), (ty * image.width + tx) * 4)
    }
  }
  return out
}

/** A crate on the item's 32×32 cells, short enough corner to corner for a pose cell: a dark rim and a red face. */
function crate(): Buffer {
  const image = blankImage(32, 32)
  for (let y = 5; y < 27; y++) {
    for (let x = 6; x < 26; x++) {
      setPixel(image, x, y, x < 8 || y < 7 || x >= 24 || y >= 25 ? DARK : RED)
    }
  }
  return encodePng(image)
}

const item: KindSettings = { kind: 'item', item: { size: 32, held: false, madeFor: null } }

describe('「시험 뒤」 검사를 끈 채 확정하고 게임에 넣기', () => {
  it.skipIf(!ready)('padding: 가장자리에 닿은 아이템을 끈 채 확정하고, 보낼 때 외곽선을 켠 채 보내 가져온다', async () => {
    const a = await kindAsset(item, striped())
    await a.run('02-pixel')
    await a.confirm('02-pixel')
    await a.run('03-clean')
    await a.confirm('03-clean')
    // 「보낼 때 외곽선」을 켜면 외곽선은 보낼 때 그리므로, 외곽선 없이 그린 그림을 왼쪽 가장자리에 붙인다.
    await setAssetFinish(a.assetTarget, { outline: { neighbors: 4, color: 'auto' }, shade: false, antialias: false })
    await editBody(a.asset, '04-touch', (image) => {
      const bare = withoutOutline(image)
      return shifted(bare, -leftmost(bare), 0)
    })
    const touching = await openStage(a.target('04-touch'))
    expect(row(touching, 'padding')).toMatchObject({ ok: false, level: 'block' })
    // 시험 모드 없이 끌 수 있고, 끄면 그 줄이 빠져 확정되며 판에 남는다.
    await setAssetCheckSettings(a.assetTarget, ['padding'])
    const off = await openStage(a.target('04-touch'))
    expect(row(off, 'padding')).toBeUndefined()
    expect(off.confirmWhy).toBeNull()
    const touch = await a.confirm('04-touch')
    expect(touch.versions[0].checksOff?.map(({ key }) => key)).toEqual(['padding'])

    const finish = await a.run('05-item')
    expect(blocking(finish)).toEqual([])
    const confirmed = await a.confirm('05-item')
    const { installed, game } = await sendAndInstall(a.lib, a.asset.meta.assetId, confirmed.versions[0].version)
    expect(installed.status).toBe('installed')
    const icon = (await new StageStore<PixelDocument>(a.asset, '05-item').readVersion(confirmed.versions[0].version)).document
    await keepForShots('padding', join(game, installed.dir), {
      'before-outline.png': encodePng(await renderFrame(icon, { blobs: a.asset.blobs }, icon.frames[0].id, ['pixel']))
    })
    // 보낸 그림은 위·아래·오른쪽에 외곽선이 생기고, 가장자리에 붙은 왼쪽에는 그릴 칸이 없어 외곽선이 없다.
    const picture = decodePng(await readFile(join(game, installed.dir, await firstPng(join(game, installed.dir)))))
    const before = await renderFrame(icon, { blobs: a.asset.blobs }, icon.frames[0].id, ['pixel'])
    expect(leftmost(picture)).toBe(0)
    expect(opaqueCount(picture)).toBeGreaterThan(opaqueCount(before))
    const leftRed = Array.from({ length: before.height }, (_, y) => y).filter((y) => pixelAt(before, 0, y) === RED)
    expect(leftRed.length).toBeGreaterThan(0)
    expect(leftRed.map((y) => pixelAt(picture, 0, y))).toEqual(leftRed.map(() => RED))
  }, 60_000)

  // 아래 셋은 시험 결과 「끌 수 없음」이 된 키입니다. 이제 설정으로 끌 수 없으므로, 끈 채 확정한 것과 같은 판을 저장소에 바로
  // 확정해(confirmedAsIfOff) 어디서 막히는지를 그대로 다시 봅니다.
  it.skipIf(!ready)('seams(한 장 재질): 이음새가 어긋난 재질도 까닭 없이 확정하면 보내고 가져오며, 그 재질로 타일셋이 돈다', async () => {
    const a = await oldMaterialThroughFinish(1)
    await editBody(a.asset, '05-material', (image) => {
      for (let x = 0; x < image.width; x++) setPixel(image, x, 0, STONE[2])
      return image
    })
    const broken = await a.recheck('05-material')
    expect(row(broken, 'seams')).toMatchObject({ ok: false, level: 'block' })
    expect(broken.confirmReason?.checks).toEqual(['seams'])
    await expectNotOffable(a, 'seams')
    await expectInstalled(a, await confirmedAsIfOff(a, '05-material'))
    await tilesetOn(a)
  }, 120_000)

  describe.skipIf(!ready)('변형 세 장 재질', () => {
    const copyBaseline = libraryBaseline(async (lib) => {
      const { asset } = await materialThroughFinish(3, lib)
      return { assetId: asset.meta.assetId }
    })
    const copyMaterial = async () => {
      const { lib, ids } = await copyBaseline()
      return kindStages(lib, await openAsset(lib, ids.assetId))
    }

    it('tile-variants: 두 변형이 같은 재질(변형 3장)은 끈 채 확정해도 보낼 때 막힌다', async () => {
      // 바로 그린 새 재질에서는 이 줄이 알림이다(w180Material.test.ts). 막는 것은 옛 재질의 규칙이다.
      const a = await oldMaterialThroughFinish(3)
      const store = new StageStore<PixelDocument>(a.asset, '05-material')
      const draft = await store.readDraft()
      const doc = structuredClone(draft.document)
      const layer = doc.layers.find((one) => one.kind === 'pixel')
      if (layer?.kind !== 'pixel' || doc.frames.length !== 3) throw new Error('변형 세 컷이 아닙니다')
      layer.cels[doc.frames[1].id] = { ...layer.cels[doc.frames[0].id] }
      await store.replaceDraft(doc, 'human', draft.origin!, draft)
      const same = await a.recheck('05-material')
      expect(row(same, 'variants')).toMatchObject({ ok: false, level: 'block' })
      expect(same.confirmWhy).not.toBeNull()
      await expectNotOffable(a, 'tile-variants')
      const confirmed = await confirmedAsIfOff(a, '05-material')
      // 보내기에서 막힌다: 묶음을 만들 때 05 검사를 다시 돌려, 이음새 말고 막는 줄이 있으면 보내지 않는다(tileExport.ts).
      await expect(sendAndInstall(a.lib, a.asset.meta.assetId, confirmed.versions[0].version)).rejects.toThrow('마무리 검사를 통과하지 못했습니다. 변형이 거의 같습니다')
    }, 120_000)

    it('seams(견본 재질): 반복 이음새가 끊긴 변형을 끈 채 확정해도 보낼 때 막힌다', async () => {
      const a = await copyMaterial()
      await editBody(a.asset, '05-material', (image) => {
        for (let x = 0; x < image.width; x++) setPixel(image, x, 0, STONE[2])
        return image
      }, 1)
      const broken = await a.recheck('05-material')
      expect(blocking(broken)).toContain('selfSeams')
      const confirmed = await confirmedAsIfOff(a, '05-material')
      await expect(sendAndInstall(a.lib, a.asset.meta.assetId, confirmed.versions[0].version)).rejects.toThrow('마무리 검사를 통과하지 못했습니다')
    }, 120_000)
  })

  it.skipIf(!ready)('pose-length: 무기 길이·각도가 어긋난 자세를 끈 채 확정해 보내고, game-workbench가 자세 묶음을 읽는다', async () => {
    const lib = await tempLibrary()
    const { asset: hero } = await createCharacter(lib.root, { name: '기사', request: '칼 든 기사', gameId: null })
    const a = await kindAsset({ kind: 'item', item: { size: 32, held: true, madeFor: hero.meta.assetId } }, crate(), { lib })
    for (const stageId of ['02-pixel', '03-clean']) {
      await a.run(stageId)
      await a.confirm(stageId)
    }
    await openStage(a.target('04-touch'))
    await a.confirm('04-touch')
    const icon = await openStage(a.target('05-item'))
    const iconDoc = (await new StageStore<PixelDocument>(a.asset, '05-item').readDraft()).document
    const grip = firstOpaque(await renderFrame(iconDoc, { blobs: a.asset.blobs }, iconDoc.frames[0].id, ['pixel']))
    await setFinish(a.target('05-item'), { kind: 'item', grip }, hash(icon))
    expect(blocking(await a.recheck('05-item'))).toEqual([])
    await a.confirm('05-item')

    // 06 자세: AI가 그리는 단계라 네 자세를 손으로 넣는다. 아이콘보다 짧은 막대라 길이 줄이 모두 걸린다.
    const item = await new StageStore<PixelDocument>(a.asset, '05-item').latestVersion()
    if (!item) throw new Error('05 확정 판이 없습니다')
    const store = new StageStore<PixelDocument>(a.asset, '06-poses')
    await store.createDraft(await rodPoses(a.asset, item.document), 'human', { inputs: [versionRef(a.asset, item)], startedFrom: null })
    const short = await a.recheck('06-poses')
    expect(blocking(short)).toContain('raised.length')
    expect(blocking(short).every((id) => /\.(length|angle)$|^lengthSpread$/.test(id))).toBe(true)
    process.env.AIXEL_CHECK_TRIAL = '1'
    await setAssetCheckSettings(a.assetTarget, ['pose-length'])
    const off = await openStage(a.target('06-poses'))
    expect(blocking(off)).toEqual([])
    const confirmed = await a.confirm('06-poses')

    // 자세 묶음은 들 캐릭터가 게임에 먼저 있어야 들어간다: 기사를 손질 단계 그림으로 확정해 같은 게임 사본에 먼저 넣는다.
    const heroTouch = new StageStore<PixelDocument>(hero, '04-touch')
    await heroTouch.createDraft(pixelDocument(32, 32, [DARK, RED], await hero.blobs.put(knight(), 'png')), 'human', { inputs: [], startedFrom: null })
    const heroVersion = await heroTouch.commitVersion('human')
    const { game: withHero } = await sendAndInstall(a.lib, hero.meta.assetId, heroVersion.version)
    const { installed, game } = await sendAndInstall(a.lib, a.asset.meta.assetId, confirmed.versions[0].version, withHero)
    expect(installed.status).toBe('installed')
    const itemJson = JSON.parse(await readFile(join(game, installed.dir, 'item.json'), 'utf8')) as { size: number; poseSet: unknown }
    const { isWeaponPoseSet } = await import(/* @vite-ignore */ GW_WEAPON) as { isWeaponPoseSet(value: unknown, size: number): boolean }
    expect(isWeaponPoseSet(itemJson.poseSet, itemJson.size)).toBe(true)
  }, 120_000)

  it.skipIf(!ready)('alpha: 빈 칸이 있는 재질은 검사와 상관없이 변환 단계가 그림을 만들지 않는다', async () => {
    // 픽셀 그림의 알파는 그림 문서가 0과 255로 펴 그려서(renderFrame) 손질 단계의 반투명 줄은 걸릴 일이 없다.
    // 같은 키를 쓰는 재질·타일셋은 변환 도구가 투명 칸 규칙을 스스로 지켜, 검사를 꺼도 02가 실패한다.
    const a = await kindAsset(material(1), stoneDesign((gx, gy) => (gx % 7 === 3 && gy % 7 === 3 ? null : tiling(gx, gy))))
    await expectNotOffable(a, 'alpha')
    await expect(a.run('02-pixel')).rejects.toThrow('빈 칸 없이 그려 주세요')
  }, 60_000)
})

async function firstPng(dir: string): Promise<string> {
  const { readdir } = await import('node:fs/promises')
  const name = (await readdir(dir)).find((file) => file.endsWith('.png'))
  if (!name) throw new Error(`${dir}에 그림이 없습니다`)
  return name
}

function leftmost(image: Rgba): number {
  for (let x = 0; x < image.width; x++) {
    for (let y = 0; y < image.height; y++) if (image.data[(y * image.width + x) * 4 + 3]) return x
  }
  return image.width
}

const STONE = ['#253040', '#49586a', '#9aa5b8']

/** A stone design drawn on the final grid, its variants side by side; the variants share their outer two pixels. */
function stoneDesign(cell: (x: number, y: number) => string | null, variants = 1): Buffer {
  const image = blankImage(16 * variants, 16)
  for (let v = 0; v < variants; v++) for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const inside = x > 1 && x < 14 && y > 1 && y < 14
    const color = cell(inside ? x + v : x, y)
    if (color) setPixel(image, v * 16 + x, y, color)
  }
  return encodePng(image)
}
const tiling = (gx: number, gy: number) => STONE[(gx * 3 + gy * 5 + (gx * gy) % 3) % 3]
const material = (variants: number): TileKindSettings => ({ kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants } })


type Made = Awaited<ReturnType<typeof kindAsset>>

/** A material through 02–04 on a tiling stone design, with its 05 variant drafts made. */
async function materialThroughFinish(variants: number, lib?: Library): Promise<Made> {
  const a = await kindAsset(material(variants), stoneDesign(tiling, variants), { lib })
  for (const stageId of ['02-pixel', '03-clean']) {
    await a.run(stageId)
    await a.confirm(stageId)
  }
  await openStage(a.target('04-touch'))
  await a.confirm('04-touch')
  await a.run('05-material')
  return a
}

/** A material saved before direct drawing (no swatch), with its 04 confirmed and its 05 variant drafts made. */
async function oldMaterialThroughFinish(variants: number): Promise<Made> {
  const lib = await tempLibrary()
  const { asset: made } = await createKindAsset({ root: lib.root, name: '시험 물건', request: '시험 물건', gameId: null, settings: material(variants) })
  const file = join(made.dir, 'meta.json')
  const { nativeTiles: _nativeTiles, ...meta } = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
  await writeFile(file, JSON.stringify(meta))
  const a = kindStages(lib, await openAsset(lib, made.meta.assetId))
  const touch = new StageStore<PixelDocument>(a.asset, '04-touch')
  await touch.createDraft(pixelDocument(16, 16, STONE, await a.asset.blobs.put(stoneDesign(tiling), 'png')), 'human')
  await touch.commitVersion('human')
  await a.run('05-material')
  return a
}

async function expectInstalled(a: Made, confirmed: StageView) {
  const { installed } = await sendAndInstall(a.lib, a.asset.meta.assetId, confirmed.versions[0].version)
  expect(installed.status).toBe('installed')
}

/** The next stage of a material: a tileset whose upper face is this material, from design to its sent bundle. */
async function tilesetOn(m: Made) {
  const version = await new StageStore(m.asset, '05-material').latestVersion()
  if (!version) throw new Error('재질 확정 판이 없습니다')
  const { assetId } = m.asset.meta
  const mud = await confirmedMaterial(m.lib.root, '진흙', 'lower', 16, '#5a3622', '#3d2416')
  const settings: TilesetSettings = { tileSize: 16, view: 'top-down', layout: 16, upper: { source: 'asset', assetId }, lower: { source: 'asset', assetId: mud.assetId } }
  const input: AssetInputChoice = { slot: 'upper', assetId, version: { assetId, stageId: '05-material', version: version.version, hash: version.documentHash } }
  const { asset } = await createKindAsset({ root: m.lib.root, name: '시험 타일셋', request: '시험 타일셋', gameId: null, settings: { kind: 'tileset', tileset: settings }, assetInputs: [input, mud], nativeTiles: true })
  const t = kindStages(m.lib, asset)
  await t.confirm('01-design')
  for (const stageId of ['02-pixel', '03-clean']) {
    await t.run(stageId)
    await t.confirm(stageId)
  }
  await openStage(t.target('04-touch'))
  await t.confirm('04-touch')
  const finish = await t.run('05-tileset')
  expect(blocking(finish)).toEqual([])
  await expectInstalled(t, await t.confirm('05-tileset'))
}


function firstOpaque(image: Rgba): { x: number; y: number } {
  for (let y = image.height - 1; y >= 0; y--) {
    for (let x = 0; x < image.width; x++) if (image.data[(y * image.width + x) * 4 + 3]) return { x, y }
  }
  throw new Error('불투명한 칸이 없습니다')
}

/** Four 32×32 pose cuts, each a 6-cell rod from the middle at the pose's angle, with its grip and tip marked. */
async function rodPoses(asset: Made['asset'], base: PixelDocument): Promise<PixelDocument> {
  const angles = { held: -30, raised: 110, swing_a: 20, swing_b: -70 } as const
  const doc = structuredClone(base)
  const layer = doc.layers.find((one) => one.kind === 'pixel')
  if (layer?.kind !== 'pixel') throw new Error('그림 레이어가 없습니다')
  doc.layers = [layer]
  doc.frames = Object.keys(angles).map((pose, i) => ({ id: `p${i + 1}`, durationMs: 100 }))
  layer.cels = {}
  const poses = {} as Record<keyof typeof angles, { frameId: string; grip: { x: number; y: number }; tip: { x: number; y: number } }>
  for (const [i, [pose, angle]] of Object.entries(angles).entries()) {
    const image = blankImage(32, 32)
    const cells = Array.from({ length: 7 }, (_, step) => ({
      x: Math.round(16 + step * Math.cos((angle * Math.PI) / 180)), y: Math.round(16 - step * Math.sin((angle * Math.PI) / 180))
    }))
    for (const { x, y } of cells) setPixel(image, x, y, doc.palette[0])
    const frameId = `p${i + 1}`
    layer.cels[frameId] = { image: await asset.blobs.put(encodePng(image), 'png'), x: 0, y: 0, z: 0 }
    poses[pose as keyof typeof angles] = { frameId, grip: cells[0], tip: cells[cells.length - 1] }
  }
  doc.finish = { kind: 'poses', poses }
  return doc
}

/** A 32×32 standing figure for the holder character. */
function knight(): Buffer {
  const image = blankImage(32, 32)
  for (let y = 4; y < 31; y++) for (let x = 11; x < 21; x++) setPixel(image, x, y, x === 11 || x === 20 || y === 4 || y === 30 ? DARK : RED)
  return encodePng(image)
}

/** A key the test found unsafe can no longer be turned off, even in trial mode. */
async function expectNotOffable(a: Made, key: string) {
  process.env.AIXEL_CHECK_TRIAL = '1'
  expect((await setAssetCheckSettings(a.assetTarget, [key])).off).not.toContain(key)
}

/** The version a confirm with the check off would make: the draft as it is, committed past the stage's checks. */
async function confirmedAsIfOff(a: Made, stageId: string): Promise<StageView> {
  const store = new StageStore<PixelDocument>(a.asset, stageId)
  await store.commitVersion('human', undefined, undefined, undefined, undefined, undefined, undefined, [])
  return openStage(a.target(stageId))
}

/** With CHECK_TRIAL_SHOTS set, keeps what game-workbench installed, for the report's game captures. */
async function keepForShots(name: string, installed: string, extra: Record<string, Buffer> = {}): Promise<void> {
  const dir = process.env.CHECK_TRIAL_SHOTS
  if (!dir) return
  await cp(installed, join(dir, name), { recursive: true })
  for (const [file, bytes] of Object.entries(extra)) await writeFile(join(dir, name, file), bytes)
}

/** On the item's 32×32 cells, a red block with a dark band and no dark rim, so the send outline has cells to add around it. */
function striped(): Buffer {
  const image = blankImage(32, 32)
  for (let y = 8; y < 24; y++) for (let x = 8; x < 24; x++) setPixel(image, x, y, y >= 14 && y < 18 ? DARK : RED)
  return encodePng(image)
}

/** The picture without its outline: every darkest-colour (DARK) cell next to a transparent one becomes transparent. */
function withoutOutline(image: Rgba): Rgba {
  const out = blankImage(image.width, image.height)
  out.data.set(image.data)
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < image.width && y < image.height ? image.data[(y * image.width + x) * 4 + 3] : 0
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const i = (y * image.width + x) * 4
    const dark = image.data[i + 3] && image.data[i] === 0x14 && image.data[i + 1] === 0x12 && image.data[i + 2] === 0x1a
    if (dark && [at(x - 1, y), at(x + 1, y), at(x, y - 1), at(x, y + 1)].includes(0)) out.data.fill(0, i, i + 4)
  }
  return out
}

function opaqueCount(image: Rgba): number {
  let count = 0
  for (let i = 3; i < image.data.length; i += 4) if (image.data[i]) count++
  return count
}
