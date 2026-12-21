import { describe, expect, it } from 'vitest'
import type { RunStartRequest } from '../../src/shared/runs'
import type { StageTarget } from '../../src/shared/stages'
import type { AssetHandle } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, appendDesignCandidates, createCharacter, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { previewTileTransform, transformTile } from '../../src/core/stages/tileEdits'
import { tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const script: RunStartRequest['worker'] = { type: 'app', job: 'script', name: '픽셀 변환' }
const codex: RunStartRequest['worker'] = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }
const target = (asset: AssetHandle, stageId: string): StageTarget => ({ root: asset.lib.root, assetId: asset.meta.assetId, stageId })
const COLORS = ['#253040', '#49586a', '#9aa5b8']

function opaque(width: number, height: number, paint: (x: number, y: number) => string) {
  const image = blankImage(width, height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) setPixel(image, x, y, paint(x, y))
  return encodePng(image)
}

/** Puts a confirmed 04 version straight into the store, as 04 손질 would leave it. */
async function confirmTouch(asset: AssetHandle, document: PixelDocument) {
  const stage = new StageStore<PixelDocument>(asset, '04-touch')
  await stage.replaceDraft(document, 'human', { inputs: [], startedFrom: null }, await stage.hasDraft() ? await stage.readDraft() : null)
  return stage.commitVersion('human')
}

describe('M6b 고침: 01 시안 PNG 조건', () => {
  it('벽 세트는 지시서대로 불투명한 #FA00FA 바탕 시안을 받고, 캐릭터는 여전히 투명 배경을 요구한다', async () => {
    const lib = await tempLibrary()
    const { asset: wall } = await createKindAsset({
      root: lib.root, name: '석벽', request: '회색 석벽', gameId: null,
      settings: { kind: 'wall', wall: { tileSize: 16, view: 'quarter', height: 2, layout: 6, actor: null } }
    })
    const magenta = opaque(128, 128, (x, y) => x > 40 && x < 80 && y > 30 && y < 90 ? '#808080' : '#fa00fa')
    const [candidate] = await appendDesignCandidates(target(wall, '01-design'), [{ bytes: magenta, tool: 'claude' }])
    expect([candidate.width, candidate.height]).toEqual([128, 128])

    const { asset: character } = await createCharacter(lib.root, { name: '기사', request: '기사', gameId: null })
    await expect(appendDesignCandidates(target(character, '01-design'), [{ bytes: magenta, tool: 'claude' }])).rejects.toThrow('배경이 투명해야')
  })
})

describe.skipIf(!pythonPath)('M6b 고침: 재질 05 다시 요청은 모든 변형을 고친다', () => {
  it('칠한 칸을 모든 변형에 적용하고, 이유만 적거나 변형 하나를 고르면 거절한다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({
      root: lib.root, name: '돌바닥', request: '돌바닥', gameId: null,
      settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 3 } }
    })
    const stone = opaque(16, 16, (x, y) => COLORS[(x * 3 + y * 5 + (x * y) % 3) % 3])
    await confirmTouch(asset, pixelDocument(16, 16, COLORS, await asset.blobs.put(stone, 'png')))
    const where = target(asset, '05-material')
    const first = await prepareStageRun({ target: where, worker: script, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
    const result = await runPixelStage(first, await tempDir())
    await acceptPixelStage(first, result, '05-material')
    const draft = await new StageStore<PixelDocument>(asset, '05-material').readDraft()
    expect(draft.document.frames).toHaveLength(3)
    const seenDraftHash = documentHash(draft.document)

    const reason = { kind: 'redo' as const, redo: { kind: 'reason' as const, reason: '세 변형의 안쪽 무늬를 고쳐 주세요' } }
    await expect(prepareStageRun({ target: where, worker: codex, task: reason, seenDraftHash }, { pythonPath }))
      .rejects.toThrow('AI에게 맡길 칸을 먼저 칠해 주세요.')

    const painted = { kind: 'redo' as const, redo: { kind: 'painted' as const, reason: '안쪽 무늬', cells: [{ x: 5, y: 5 }, { x: 6, y: 5 }] } }
    const redo = await prepareStageRun({ target: where, worker: codex, task: painted, seenDraftHash }, { pythonPath })
    expect(redo.editableCuts).toBeUndefined()
    expect(redo.scope).toEqual({ cells: true, finish: null, durations: false, painted: painted.redo.cells })

    await expect(prepareStageRun({ target: where, worker: codex, task: { ...painted, tileCut: draft.document.frames[1].id }, seenDraftHash }, { pythonPath }))
      .rejects.toThrow('모든 변형을 함께 고칩니다')
  })
})

describe('M6b 고침: 타일셋 돌리기와 뒤집기는 시트의 경계 타일만', () => {
  it('47장의 아래 바탕은 돌리기와 미리보기 모두 거절한다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({
      root: lib.root, name: '돌섬', request: '돌섬', gameId: null,
      settings: { kind: 'tileset', tileset: { tileSize: 16, view: 'top-down', layout: 47, upper: { source: 'words', description: '돌' }, lower: { source: 'words', description: '물' } } }
    })
    const tile = await asset.blobs.put(opaque(16, 16, (x) => COLORS[x % 2]), 'png')
    const ids = Array.from({ length: 48 }, (_, i) => `t${i}`)
    const document: PixelDocument = {
      ...pixelDocument(16, 16, COLORS),
      frames: ids.map((id) => ({ id, durationMs: 100 })),
      layers: [{ id: 'body', name: '기준 그림', visible: true, kind: 'pixel', cels: Object.fromEntries(ids.map((id) => [id, { image: tile, x: 0, y: 0, z: 0 }])) }],
      finish: { kind: 'tileset', tiles: ids.slice(0, 47), lower: ids[47], variants: { upper: [], lower: [] }, weights: null, harmonized: null }
    }
    const stage = new StageStore<PixelDocument>(asset, '05-tileset')
    await stage.replaceDraft(document, 'human', { inputs: [], startedFrom: null }, null)
    const hash = documentHash(document)
    const where = target(asset, '05-tileset')
    const lower = { cut: ids[47], rotate: 0 as const, flipX: true, flipY: false }
    await expect(transformTile(where, lower, hash)).rejects.toThrow('아래 바탕과 변형은 돌리거나 뒤집지 않습니다')
    await expect(previewTileTransform(where, lower, hash, { resourceRoot: process.cwd(), pythonPath })).rejects.toThrow('아래 바탕과 변형은 돌리거나 뒤집지 않습니다')
    await transformTile(where, { ...lower, cut: ids[3] }, hash)
    const after = await stage.readDraft()
    expect(after.history.done).toHaveLength(1)
  })
})
