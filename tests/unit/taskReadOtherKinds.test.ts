import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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
