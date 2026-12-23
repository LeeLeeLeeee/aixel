import { describe, expect, it } from 'vitest'
import { writeFile } from 'node:fs/promises'
import { assetPaths, openAsset, type AssetHandle } from '../../src/core/asset'
import { createCharacter, prepareDesignRun, prepareStageRun } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import type { RunStartRequest } from '../../src/shared/runs'
import type { TileKindSettings } from '../../src/shared/tileKinds'
import { tempDir, tempLibrary } from './helpers'

const worker = (tool: 'codex' | 'agy'): RunStartRequest['worker'] => ({ type: 'cli', choice: { tool, account: null, model: null, effort: null } })

async function designPrompt(asset: AssetHandle, tool: 'codex' | 'agy') {
  const target = { root: asset.lib.root, assetId: asset.meta.assetId, stageId: '01-design' }
  const prepared = await prepareStageRun({ target, worker: worker(tool), task: { kind: 'stage', design: { count: 2 } }, seenDraftHash: null }, { agyDraw: tool === 'agy' })
  return (await prepareDesignRun(prepared, await tempDir())).prompt
}

const KINDS: [string, TileKindSettings][] = [
  ['타일셋', { kind: 'tileset', tileset: { tileSize: 16, view: 'top-down', layout: 16, upper: { source: 'words', description: '풀밭' }, lower: { source: 'words', description: '호수' } } }],
  ['옛 재질', { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } }],
  ['벽 세트', { kind: 'wall', wall: { tileSize: 16, view: 'quarter', height: 2, layout: 6, actor: null } }]
]

describe('M44: 타일 종류의 디자인 지시는 지침의 바탕을 따르고 만든 시안을 모두 남긴다', () => {
  it.each(KINDS)('%s의 Codex 지시에 「투명 배경」 확인과 통과한 것만 저장이 없다', async (_name, settings) => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({ root: lib.root, name: '시험', request: '시험', gameId: null, settings })
    let opened = asset
    if (asset.meta.nativeTiles) {
      const { nativeTiles: _direct, ...legacy } = asset.meta
      await writeFile(assetPaths.meta(asset.dir), JSON.stringify(legacy))
      opened = await openAsset(lib, asset.meta.assetId)
    }
    const prompt = await designPrompt(opened, 'codex')
    expect(prompt).not.toContain('투명 배경')
    expect(prompt).not.toContain('통과한 PNG')
    expect(prompt).toContain('만든 PNG를 모두')
    expect(prompt).toContain('다시 그리지 말고')
  })

  it('타일셋의 agy 지시는 투명 PNG를 요구하지 않는다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({ root: lib.root, name: '시험', request: '시험', gameId: null, settings: KINDS[0][1] })
    const prompt = await designPrompt(asset, 'agy')
    expect(prompt).not.toContain('배경이 투명한 PNG')
    expect(prompt).toContain('지침의 바탕대로')
  })

  it('캐릭터는 지금처럼 투명 배경을 확인하고 통과한 시안만 남긴다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '기사', request: '기사', gameId: null })
    const prompt = await designPrompt(asset, 'codex')
    expect(prompt).toContain('투명 배경')
    expect(prompt).toContain('통과한 PNG')
    expect(await designPrompt(asset, 'agy')).toContain('배경이 투명한 PNG')
  })

  it('타일셋 지침은 여백을 한 가지 색으로 칠하게 하고, 다르게 그린 후보도 저장하게 한다', async () => {
    const lib = await tempLibrary()
    // Only a tileset whose lower side may be clear is still drawn as one island (W107).
    const { asset } = await createKindAsset({ root: lib.root, name: '시험', request: '시험', gameId: null, settings: { kind: 'tileset', tileset: {
      tileSize: 16, view: 'side', layout: 16, upper: { source: 'words', description: '풀밭' }, lower: { source: 'words', description: '하늘' } } } })
    const prompt = await designPrompt(asset, 'codex')
    expect(prompt).not.toContain('여백은 투명하게 두거나')
    expect(prompt).toContain('두 재질 모두 불투명하게 채웁니다')
    expect(prompt).toContain('모든 후보를 저장합니다')
    // Exceptions stay: a transparent sky for a side view, the quarter view's outside of the diamond.
    expect(prompt).toContain('투명한 하늘')
    expect(prompt).toContain('마름모 밖(견본 귀퉁이 포함)은 투명합니다')
  })
})
