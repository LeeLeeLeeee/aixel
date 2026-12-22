import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AssetInputChoice, PictureSetFile, PictureSetPick } from '../../src/shared/assetInputs'
import { PROP_FINISH_STAGE } from '../../src/shared/kinds'
import type { RunStartRequest } from '../../src/shared/runs'
import type { InputVersionRef, StageTarget } from '../../src/shared/stages'
import type { AssetHandle } from '../../src/core/asset'
import { swatchLayerBlob } from '../../src/core/kinds/tileRun'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { sendToGame } from '../../src/core/sendToGame'
import { importPictureSet } from '../../src/core/methods/pictureSet/import'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import {
  acceptPixelStage, appendDesignCandidates, chooseUpstream, confirmStage, createCharacter, openStage,
  pickCandidate, prepareDesignRun, prepareStageRun, runPixelStage
} from '../../src/core/stages'
import { createKindAsset, readKindRequest } from '../../src/core/stages/kinds'
import { createMotion, listMotions } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { tilesetReferencePng } from '../../src/core/kinds/tileReferences'
import type { TilesetSettings } from '../../src/shared/tileKinds'
import { DARK, RED, tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const script: RunStartRequest['worker'] = { type: 'app', job: 'script', name: '픽셀 변환' }
const codex: RunStartRequest['worker'] = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }
const target = (asset: AssetHandle, stageId = '01-design'): StageTarget => ({ root: asset.lib.root, assetId: asset.meta.assetId, stageId })
const prepare = (target: StageTarget, worker: RunStartRequest['worker'] = script) => prepareStageRun({ target, worker, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
const times = [100, 120, 80]

function figure(color: string, edgeAlpha = 64) {
  const image = blankImage(80, 96)
  for (let i = 3; i < image.data.length; i += 4) image.data[i] = edgeAlpha
  for (let y = 10; y < 85; y++) {
    for (let x = 25; x < 55; x++) setPixel(image, x, y, x === 25 || y === 84 || x === 54 ? DARK : color)
  }
  return encodePng(image)
}

async function setFolder(durations = times) {
  const folder = await tempDir()
  const files = ['red.png', 'dark.png', 'blue.png']
  for (const [index, color] of [RED, DARK, '#214473'].entries()) await writeFile(join(folder, files[index]), figure(color))
  const set: PictureSetFile = {
    schemaVersion: 1, view: 'quarter', baseDirection: 'se', anchor: null, loop: true,
    directions: (['se', 'ne', 'sw', 'nw'] as const).map((id) => ({
      id, frames: durations.map((durationMs, index) => ({ file: files[index], durationMs }))
    }))
  }
  await writeFile(join(folder, 'set.json'), JSON.stringify(set))
  return folder
}

async function pin(asset: AssetHandle, stageId: string, slot: string, pick?: PictureSetPick): Promise<AssetInputChoice> {
  const result = await new StageStore(asset, stageId).latestVersion()
  if (!result) throw new Error('고를 확정 판이 없습니다')
  const { assetId } = asset.meta
  return { slot, assetId, version: { assetId, stageId, version: result.version, hash: result.documentHash }, pick }
}

async function confirm(asset: AssetHandle, stageId: string) {
  const where = target(asset, stageId)
  const { draft } = await openStage(where)
  if (!draft) throw new Error('작업본이 없습니다')
  return confirmStage(where, draft.documentHash)
}

const sePick = (frame = 0): PictureSetPick => ({
  design: { direction: 'se', frame },
  directions: [{ id: 'se', frames: times.map((durationMs, frame) => ({ frame, durationMs })) }], loop: true
})

async function makeSetConsumer(pick = sePick(), partRig?: 'biped') {
  const lib = await tempLibrary()
  const source = await importPictureSet(lib, await setFolder(), { kind: 'character', name: '기사 렌더' })
  expect(source.meta.viewpoint).toBe('quarter')
  await confirm(source, '01-import')
  const input = await pin(source, '01-import', 'design', pick)
  const { asset } = await createCharacter(lib.root, { name: '기사', request: '망토 기사', gameId: null, assetInputs: [input], partRig })
  return { lib, source, asset }
}

async function chooseCandidate(asset: AssetHandle, id: string) {
  await pickCandidate(target(asset), id)
  return confirm(asset, '01-design')
}

async function publishMaterial(asset: AssetHandle, color: string) {
  const stage = new StageStore(asset, '05-material')
  const image = blankImage(16, 16)
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(image, x, y, color)
  const document = pixelDocument(16, 16, [color], await asset.blobs.put(encodePng(image), 'png'))
  await stage.replaceDraft(document, 'human', { inputs: [], startedFrom: null }, await stage.hasDraft() ? await stage.readDraft() : null)
  return stage.commitVersion('human')
}

async function makeTerrain(pair: 'words' | 'different' = 'words') {
  const lib = await tempLibrary()
  const material = (name: string) => createKindAsset({
    root: lib.root, name, request: name, gameId: null,
    settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } }
  }).then(({ asset }) => asset)
  const upper = await material('위 돌바닥')
  const lower = pair === 'different' ? await material('아래 돌바닥') : upper
  await publishMaterial(upper, RED)
  if (lower !== upper) await publishMaterial(lower, DARK)
  const settings: TilesetSettings = {
    tileSize: 16, view: 'top-down', layout: 16, upper: { source: 'asset', assetId: upper.meta.assetId },
    lower: pair === 'words' ? { source: 'words', description: '진흙' } : { source: 'asset', assetId: lower.meta.assetId }
  }
  const pins = [await pin(upper, '05-material', 'upper')]
  if (pair !== 'words') pins.push(await pin(lower, '05-material', 'lower'))
  const { asset } = await createKindAsset({
    root: lib.root, name: '돌섬', request: '돌섬', gameId: null, settings: { kind: 'tileset', tileset: settings }, assetInputs: pins
  })
  return { asset, upper, lower, settings }
}

async function drawTerrain(asset: AssetHandle, settings: TilesetSettings) {
  const prepared = await prepare(target(asset), codex)
  const dir = await tempDir()
  await prepareDesignRun(prepared, dir)
  const runFiles = JSON.parse(await readFile(join(dir, 'design.json'), 'utf8'))
  expect(runFiles.references.map(({ name }: { name: string }) => name)).toEqual(
    settings.lower.source === 'words' ? ['옆에 놓일 재질(그리지 않고 색과 밀도만 맞춥니다)'] : ['섬 본보기', '위 재질 첫 타일', '아래 재질 첫 타일'])
  const [candidate] = await appendDesignCandidates(target(asset), [{ bytes: tilesetReferencePng(settings, 1), inputs: prepared.inputs, tool: 'codex' }])
  return candidate
}

async function convertTerrain(asset: AssetHandle, expectedColor: string, oldColor: string) {
  const prepared = await prepare(target(asset, '02-pixel'))
  const dir = await tempDir()
  const result = await runPixelStage(prepared, dir)
  const scriptInput = JSON.parse(await readFile(join(dir, 'input.json'), 'utf8'))
  expect(scriptInput).toMatchObject({ requiredColors: [expectedColor], kindSpec: { kind: 'tileset', tileset: { tileSize: 16, layout: 16 } } })
  expect(result.document.palette).toContain(expectedColor)
  expect(result.document.palette).not.toContain(oldColor)
}

describe('M6b 에셋 입력 연결 (약속 3-5절)', () => {
  it('그림 세트 폴더에 set.json이 없으면 폴더 구성과 PNG 한 장 가져오기를 알려 준다', async () => {
    const lib = await tempLibrary()
    const folder = await tempDir()
    await expect(importPictureSet(lib, folder, { kind: 'character' })).rejects.toThrow(
      '고른 폴더에 set.json이 없습니다. 그림 세트 폴더는 set.json과 컷 PNG를 담아야 합니다. PNG 한 장이면 「PNG 한 장 고르기」를 쓰세요.'
    )
  })

  it('확정한 닫힌 문의 마무리 그림으로 열린 문 시안을 만들고 고른 판을 기록한다', async () => {
    const lib = await tempLibrary()
    const makeProp = (name: string, assetInputs: AssetInputChoice[] = [], propPalette?: InputVersionRef) => createKindAsset({
      root: lib.root, name, request: name, gameId: null, assetInputs, propPalette,
      settings: { kind: 'prop', prop: { footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 0, view: 'side', light: null, exitFrame: false } }
    }).then(({ asset }) => asset)
    const closed = await makeProp('닫힌 문')
    const finish = new StageStore<PixelDocument>(closed, PROP_FINISH_STAGE)
    const picture = async (color: string) => {
      const image = blankImage(16, 16)
      setPixel(image, 7, 7, color)
      return pixelDocument(16, 16, [color], await closed.blobs.put(encodePng(image), 'png'))
    }
    await finish.createDraft(await picture(DARK), 'human')
    await finish.commitVersion('human')
    const input = await pin(closed, PROP_FINISH_STAGE, 'design', {
      design: { direction: 'single', frame: 0 },
      directions: [{ id: 'single', frames: [{ frame: 0, durationMs: 100 }] }],
      loop: false
    })
    await finish.replaceDraft(await picture(RED), 'human', { inputs: [], startedFrom: null }, await finish.readDraft())
    await finish.commitVersion('human')

    const open = await makeProp('열린 문', [input], input.version)
    expect((await readKindRequest(open))?.defaults.palette).toEqual([DARK])
    const view = await openStage(target(open))
    const [candidate] = view.design!.candidates
    expect(candidate.note).toBe('소품 「닫힌 문」 1판')
    const png = await open.blobs.get({ hash: candidate.blob, ext: 'png' })
    expect(pixelAt(decodePng(png), 7, 7)).toEqual(DARK)
    await chooseUpstream(target(open), view.upstream[0].key!, 'keep')
    await chooseCandidate(open, candidate.id)
    expect((await new StageStore(open, '01-design').latestVersion())!.inputs).toMatchObject([input.version])

    const other = await makeProp('문 옆의 상자', [], input.version)
    expect((await readKindRequest(other))?.defaults.palette).toEqual([DARK])
    expect((await openStage(target(other))).design!.candidates).toEqual([])
  })

  it.skipIf(!pythonPath)('1. 알파 0이 없는 PNG를 그대로 시안으로 넣고 02에서 알파를 나눈다', async () => {
    const lib = await tempLibrary()
    const file = join(await tempDir(), 'render.png')
    const bytes = figure(RED)
    await writeFile(file, bytes)
    const source = await importPictureSet(lib, file, { kind: 'character' })
    await confirm(source, '01-import')
    const pick: PictureSetPick = { design: { direction: 'single', frame: 0 }, directions: [{ id: 'single', frames: [{ frame: 0, durationMs: 100 }] }], loop: false }
    const { asset } = await createCharacter(lib.root, { name: '정령', request: '빨간 정령', gameId: null, assetInputs: [await pin(source, '01-import', 'design', pick)] })
    const [candidate] = (await openStage(target(asset))).design!.candidates
    expect(candidate.tool).toBe('asset')
    expect(await asset.blobs.get({ hash: candidate.blob, ext: 'png' })).toEqual(bytes)
    await chooseCandidate(asset, candidate.id)
    const prepared = await prepare(target(asset, '02-pixel'))
    const result = await runPixelStage(prepared, await tempDir())
    expect(result.checks.filter(({ ok, level }) => !ok && level === 'block')).toEqual([])
    await acceptPixelStage(prepared, result, 'pixel-test')
    await confirm(asset, '02-pixel')
  })

  it('2. 네 방향의 세 컷을 선택한 01 입력과 동작 계획에 복사한다', async () => {
    const { asset } = await makeSetConsumer()
    const view = await openStage(target(asset))
    expect(view.assetInputs).toMatchObject([{ slot: 'design', pick: sePick(), used: { version: 1 } }])
    await chooseCandidate(asset, view.design!.candidates[0].id)
    const version = (await new StageStore(asset, '01-design').latestVersion())!
    expect(version.inputs).toMatchObject([{ slot: 'design', pick: sePick() }])
    const touch = new StageStore(asset, '04-touch')
    const source = { assetId: asset.meta.assetId, stageId: '01-design', version: 1, hash: version.documentHash }
    await touch.createDraft(pixelDocument(80, 96, [DARK, RED], await asset.blobs.put(figure(RED, 0), 'png')), 'human', { inputs: [source], startedFrom: source })
    await touch.commitVersion('human')
    expect((await listMotions(target(asset))).designInput).toMatchObject(sePick())
    const motion = await createMotion(target(asset), { name: '걷기', description: '천천히 걷기', frameCount: 3, loop: true, pictureSetDirection: 'se' })
    expect(motion.plan.rows.map(({ durationMs }) => durationMs)).toEqual(times)
  })

  it('3. 원본의 새 판을 알리고 그대로 쓰면 이전 판을 보존한다', async () => {
    const { lib, source, asset } = await makeSetConsumer()
    const first = await openStage(target(asset))
    await chooseCandidate(asset, first.design!.candidates[0].id)
    await importPictureSet(lib, await setFolder([90, 90, 90]), { kind: 'character', assetId: source.meta.assetId })
    await confirm(source, '01-import')
    const changed = await openStage(target(asset))
    expect(changed).toMatchObject({ state: 'upstream-changed', upstream: [{ asset: { slot: 'design' }, used: { version: 1 }, latest: { version: 2 } }] })
    const kept = await chooseUpstream(target(asset), changed.upstream[0].key!, 'keep')
    expect(kept.upstream).toEqual([])
    expect((await openStage(target(asset))).assetInputs).toMatchObject([{ slot: 'design', used: { version: 1 }, pick: sePick() }])
  })

  it.skipIf(!pythonPath)('4. 재질 새 판에서 그린 시안의 02는 새 색을 읽는다', async () => {
    const { asset, upper, settings } = await makeTerrain()
    await publishMaterial(upper, DARK)
    const view = await openStage(target(asset))
    expect(view.upstream).toMatchObject([{ asset: { slot: 'upper' }, latest: { version: 2 } }])
    await chooseUpstream(target(asset), view.upstream[0].key!, 'restart')
    const candidate = await drawTerrain(asset, settings)
    await chooseCandidate(asset, candidate.id)
    await convertTerrain(asset, DARK, RED)
  })

  it.skipIf(!pythonPath)('5. 새 시안을 받아도 옛 시안을 고르면 01 판과 02 팔레트는 예전 입력을 쓴다', async () => {
    const { asset, upper, settings } = await makeTerrain()
    const first = await drawTerrain(asset, settings)
    await publishMaterial(upper, DARK)
    const view = await openStage(target(asset))
    await chooseUpstream(target(asset), view.upstream[0].key!, 'restart')
    const second = await drawTerrain(asset, settings)
    expect([first.assetInputs![0].version, second.assetInputs![0].version]).toEqual([1, 2])
    await chooseCandidate(asset, first.id)
    expect((await new StageStore(asset, '01-design').latestVersion())!.inputs).toMatchObject([{ slot: 'upper', version: 1 }])
    await convertTerrain(asset, RED, DARK)
  })

  // M54: one material on both sides is refused (tilesetSettingsProblem), so the 'same' pair is gone.
  it('6. 재질 자리별로 비교하고 독립적으로 그대로 쓴다', async () => {
    const { asset, upper, settings } = await makeTerrain('different')
    const candidate = await drawTerrain(asset, settings)
    await chooseCandidate(asset, candidate.id)
    await publishMaterial(upper, '#36426a')
    const view = await openStage(target(asset))
    expect(view.upstream.map(({ asset }) => asset?.slot)).toEqual(['upper'])
    const kept = await chooseUpstream(target(asset), view.upstream[0].key!, 'keep')
    expect(kept.upstream.map(({ asset }) => asset?.slot)).toEqual([])
    expect((await prepare(target(asset), codex)).inputs).toMatchObject([
      { slot: 'upper', version: 1 }, { slot: 'lower', version: 1 }
    ])
  })

  it('7. 첫 진입은 고른 예전 컷을 쓰고, 새 판에 컷이 없으면 다시 고른다', async () => {
    const choice: PictureSetPick = { ...sePick(2), design: { direction: 'ne', frame: 2 } }
    const { lib, source, asset } = await makeSetConsumer(choice)
    await importPictureSet(lib, await setFolder([110]), { kind: 'character', assetId: source.meta.assetId })
    await confirm(source, '01-import')
    const view = await openStage(target(asset))
    expect(view.upstream).toMatchObject([{ used: { version: 1 }, latest: { version: 2 } }])
    expect(view.assetInputs).toMatchObject([{ pick: choice, used: { version: 1 } }])
    const [candidate] = view.design!.candidates
    expect(candidate.note).toContain('1판 · ne · 3번째 컷')
    expect(await asset.blobs.get({ hash: candidate.blob, ext: 'png' })).toEqual(figure('#214473'))
    const key = view.upstream[0].key!
    await expect(chooseUpstream(target(asset), key, 'restart')).rejects.toThrow('3번째 컷이 없습니다')
    const pick: PictureSetPick = { ...sePick(), directions: [{ id: 'se', frames: [{ frame: 0, durationMs: 100 }] }] }
    const next = await chooseUpstream(target(asset), key, 'restart', pick)
    expect(next.design!.candidates[1].note).toContain('2판 · se · 1번째 컷')
    expect(next.design!.candidates[1].assetInputs![0].version).toBe(2)
  })

  it('8. 만들고 화면을 닫아도 디스크에 고정한 입력으로 첫 시안이 한 번 생긴다', async () => {
    const { asset } = await makeSetConsumer()
    const request = JSON.parse(JSON.stringify(target(asset))) as StageTarget
    expect((await new StageStore(asset, '01-design').listVersions())).toEqual([])
    expect((await openStage(request)).design!.candidates.map(({ tool }) => tool)).toEqual(['asset'])
    expect((await openStage(request)).design!.candidates).toHaveLength(1)
  })

  it.each([true, false])('디자인 입력의 시작 그림과 마네킹 선택(%s)에 맞는 자세를 함께 보냅니다', async (mannequinReference) => {
    const { asset } = await makeSetConsumer(sePick(), 'biped')
    const prepared = await prepareStageRun({
      target: target(asset), worker: codex, seenDraftHash: null,
      task: { kind: 'stage', design: { count: 1, mannequinReference } }
    })
    const { prompt, images } = await prepareDesignRun(prepared, await tempDir())
    expect(prompt).toContain('디자인 입력 시작 그림')
    expect(images[0]).toMatch(/-design-input\.png$/)
    if (mannequinReference) {
      expect(images[1]).toMatch(/-mannequin\.png$/)
      expect(prompt).toContain('마네킹을 자세 기준으로 삼습니다')
    } else {
      expect(images).toHaveLength(1)
      expect(prompt).toContain('다리를 앞뒤로 조금 벌려')
    }
  })
})

it.skipIf(!pythonPath)('carries the material swatch through 04 and sends the finished 05 document using the selected Python', async () => {
  const lib = await tempLibrary()
  const { asset } = await createKindAsset({
    root: lib.root, name: '돌바닥', request: '돌바닥', gameId: null,
    settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } }
  })
  const image = blankImage(96, 96)
  const colors = ['#253040', '#49586a', '#9aa5b8']
  for (let y = 0; y < 96; y++) for (let x = 0; x < 96; x++) {
    const gx = Math.floor(x / 3)
    const gy = Math.floor(y / 3)
    setPixel(image, x, y, colors[(gx * 3 + gy * 5 + (gx * gy) % 3) % 3])
  }
  const [candidate] = await appendDesignCandidates(target(asset), [{ bytes: encodePng(image), tool: 'codex' }])
  await chooseCandidate(asset, candidate.id)
  const run = async (stageId: string) => {
    const prepared = await prepare(target(asset, stageId))
    const result = await runPixelStage(prepared, await tempDir())
    await acceptPixelStage(prepared, result, stageId)
    return result
  }
  const pixel = await run('02-pixel')
  const swatch = swatchLayerBlob(pixel.document)
  expect(swatch).toBeTruthy()
  await confirm(asset, '02-pixel')
  const clean = await run('03-clean')
  expect(swatchLayerBlob(clean.document)).toEqual(swatch)
  await confirm(asset, '03-clean')
  const touchView = await openStage(target(asset, '04-touch'))
  const touch = await new StageStore<PixelDocument>(asset, '04-touch').readDraft()
  expect(swatchLayerBlob(touch.document)).toEqual(swatch)
  const repair = await prepareStageRun({ target: target(asset, '04-touch'), worker: codex,
    task: { kind: 'redo', redo: { kind: 'painted', reason: '이음새를 잇기', cells: [{ x: 0, y: 0 }] } },
    seenDraftHash: touchView.draft!.documentHash }, { pythonPath })
  expect(repair.prompt).toContain('반복 면에 새 외곽선이나 방향 명암을 추가하지 않습니다.')
  expect(repair.prompt).not.toContain('밝은 면과 그림자 면을 두세 단계로')
  await confirm(asset, '04-touch')
  const finish = await run('05-material')
  expect(finish.document.finish).toMatchObject({ kind: 'material' })
  await confirm(asset, '05-material')

  expect(await sendToGame(lib, asset.meta.assetId, 1, { resourceRoot: process.cwd(), pythonPath })).toMatchObject({ exportVersion: 1 })
  const bundle = join(lib.root, 'exports', asset.meta.assetId)
  const manifest = JSON.parse(await readFile(join(bundle, 'export.json'), 'utf8'))
  expect(Object.keys(manifest.files).sort()).toEqual(['asset.json', 'material.json', 'tiles.png'])
})

// M19e: with 2 variants the swatch route cuts one tile from the swatch (the first is the 04 picture), so the finish
// value holds one swatch position. Taking that run into the draft used to fail with 「견본에서 가져온 컷을 확인해 주세요.」.
it.skipIf(!pythonPath)('takes a 2-variant material cut from the swatch into the 05 draft and sends it', async () => {
  const lib = await tempLibrary()
  const { asset } = await createKindAsset({
    root: lib.root, name: '돌바닥 둘', request: '돌바닥', gameId: null,
    settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 2 } }
  })
  const image = blankImage(96, 96)
  const colors = ['#253040', '#49586a', '#9aa5b8']
  for (let y = 0; y < 96; y++) for (let x = 0; x < 96; x++) {
    const gx = Math.floor(x / 3)
    const gy = Math.floor(y / 3)
    setPixel(image, x, y, colors[(gx * 3 + gy * 5 + (gx * gy) % 3) % 3])
  }
  const [candidate] = await appendDesignCandidates(target(asset), [{ bytes: encodePng(image), tool: 'codex' }])
  await chooseCandidate(asset, candidate.id)
  for (const stageId of ['02-pixel', '03-clean', '04-touch', '05-material']) {
    if (stageId === '04-touch') await openStage(target(asset, stageId))
    else {
      const prepared = await prepare(target(asset, stageId))
      await acceptPixelStage(prepared, await runPixelStage(prepared, await tempDir()), stageId)
    }
    if (stageId !== '05-material') await confirm(asset, stageId)
  }
  const draft = await new StageStore<PixelDocument>(asset, '05-material').readDraft()
  expect(draft.document.frames).toHaveLength(2)
  expect(draft.document.finish).toMatchObject({ kind: 'material', route: 'swatch', swatch: [{ cut: draft.document.frames[1].id }] })
  await confirm(asset, '05-material')
  expect(await sendToGame(lib, asset.meta.assetId, 1, { resourceRoot: process.cwd(), pythonPath })).toMatchObject({ exportVersion: 1 })
})
