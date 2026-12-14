import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { paintDocumentFromPng } from '../../src/core/methods/paint/tiles'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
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
})
