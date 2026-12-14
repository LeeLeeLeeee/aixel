import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { appendDesignCandidates, confirmStage, pickCandidate } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { registerBuiltinMethods } from '../../src/core/methods'
import { paintDocumentFromPng } from '../../src/core/methods/paint/tiles'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { createKindAsset } from '../../src/core/stages/kinds'
import type { PaintDocument } from '../../src/shared/paint'

// W74 B: the screen reads tasks for every asset it opens; another kind has no tasks and must read as empty.
let temp = ''
afterEach(async () => { if (temp) await rm(temp, { recursive: true, force: true }) })

describe('일 읽기: 캐릭터가 아닌 에셋', () => {
  it('그림 방식 소품의 크기 맞춤 작업본이 있어도 빈 일로 읽는다', async () => {
    registerBuiltinMethods()
    temp = await mkdtemp(join(tmpdir(), 'aixel-taskread-kind-'))
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const { asset } = await createKindAsset({
      root: lib.root, name: '등불', request: '등불', gameId: null, method: 'paint', settings: { kind: 'prop', prop: {
        footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 0, view: 'side', shadow: false, light: null, exitFrame: false
      } }
    })
    const sample = blankImage(16, 16)
    for (let y = 3; y < 14; y++) for (let x = 0; x < 8; x++) setPixel(sample, x, y, '#dc8d40')
    const doc = await paintDocumentFromPng(encodePng(sample), asset.blobs, '등불')
    await new StageStore<PaintDocument>(asset, '01-design').createDraft(doc, 'human')
    const view = await readCharacterTasks({ root: lib.root, assetId: asset.meta.assetId })
    expect(view.tasks).toEqual([])
  })
})

// W74 fix1: a character made from one picture (`aixel import`) starts at 손질 with no design and no pixel source. The
// 픽셀 손질 task is built from that source, so such a character keeps the stage screens for now (과도기).
describe('일 읽기: 그림 한 장으로 만든 캐릭터', () => {
  it('디자인과 픽셀 원본 없이 손질부터 있는 캐릭터는 빈 일로 읽는다', async () => {
    registerBuiltinMethods()
    temp = await mkdtemp(join(tmpdir(), 'aixel-taskread-import-'))
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const picture = blankImage(8, 8)
    setPixel(picture, 3, 3, '#14121a')
    const png = join(temp, '기준그림.png')
    await writeFile(png, encodePng(picture))
    const { assetId } = await importPicture(lib, png, { name: '까마귀 병사' })
    const target = { root: lib.root, assetId }
    expect((await readCharacterTasks(target)).tasks).toEqual([])
    await new StageStore(await openAsset(lib, assetId), '04-touch').commitVersion('human')
    expect((await readCharacterTasks(target)).tasks).toEqual([])
  })

  // fix1 리뷰 2: a design confirmed on the stage screen gives no pixel source yet; the 픽셀 손질 task would stay locked.
  it('단계 화면에서 디자인을 확정해도 픽셀 원본이 생길 때까지 빈 일로 읽는다', async () => {
    registerBuiltinMethods()
    temp = await mkdtemp(join(tmpdir(), 'aixel-taskread-import-design-'))
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const picture = blankImage(8, 8)
    setPixel(picture, 3, 3, '#14121a')
    const png = join(temp, '기준그림.png')
    await writeFile(png, encodePng(picture))
    const { assetId } = await importPicture(lib, png, { name: '산호 게' })
    const target = { root: lib.root, assetId }
    const design = { ...target, stageId: '01-design' }
    const [candidate] = await appendDesignCandidates(design, [{ bytes: encodePng(picture) }])
    await confirmStage(design, (await pickCandidate(design, candidate.id)).draft!.documentHash)
    const pixel = new StageStore<PixelDocument>(await openAsset(lib, assetId), '02-pixel')
    expect(await pixel.hasDraft()).toBe(false)
    expect((await readCharacterTasks(target)).tasks).toEqual([])
    // The 픽셀 stage's run makes the 픽셀 원본 from the design; from then on the tasks are back and 픽셀 손질 is open.
    const designRef = versionRef(pixel.asset, (await new StageStore<PixelDocument>(pixel.asset, '01-design').latestVersion())!)
    const source = pixelDocument(8, 8, ['#14121a'], await pixel.asset.blobs.put(encodePng(picture), 'png'))
    await pixel.createDraft(source, 'tool:stage', { inputs: [designRef], startedFrom: designRef })
    const tasks = (await readCharacterTasks(target)).tasks
    expect(tasks.map(({ id }) => id)).toEqual(['design', 'pixel'])
    expect(tasks[1].lockedWhy).toBeNull()
  })

  // fix2: archive_hero in the real library came from one picture and later got a 모형 and a 부위 리그. Its 자세 확인
  // works from the 손질 판 alone, so it keeps the task screen even with no 픽셀 원본.
  it('모형과 부위 리그가 있으면 픽셀 원본이 없어도 자세 확인 일까지 읽는다', async () => {
    registerBuiltinMethods()
    temp = await mkdtemp(join(tmpdir(), 'aixel-taskread-import-pose-'))
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const picture = blankImage(8, 8)
    setPixel(picture, 3, 3, '#14121a')
    const png = join(temp, '기준그림.png')
    await writeFile(png, encodePng(picture))
    const { assetId } = await importPicture(lib, png, { name: '기록 영웅' })
    const asset = await openAsset(lib, assetId)
    asset.meta = { ...asset.meta, mannequin: true, partRig: 'biped' }
    await saveAssetMeta(asset)
    await new StageStore(asset, '04-touch').commitVersion('human')
    // fix5 리뷰 4: a confirmed design does not make it a 「디자인 N판으로 픽셀 원본 만들기」 character; it stays 그림 한 장.
    const design = new StageStore<PixelDocument>(asset, '01-design')
    await design.createDraft((await new StageStore<PixelDocument>(asset, '04-touch').readVersion(1)).document, 'human')
    await design.commitVersion('human')
    const tasks = (await readCharacterTasks({ root: lib.root, assetId })).tasks
    expect(tasks.map(({ id }) => id)).toEqual(['design', 'pixel', 'pose'])
    // fix3: the 픽셀 손질 task says why it is locked; the screen shows the 손질 picture beside it.
    expect(tasks[1].lockedWhy).toBe('그림 한 장으로 만든 캐릭터라 픽셀 원본이 없습니다.')
    expect(tasks[1].fromDesign).toBeNull()
  })
})
