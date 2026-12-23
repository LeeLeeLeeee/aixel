import { describe, expect, it } from 'vitest'
import type { AssetHandle } from '../../src/core/asset'
import { createCharacter, prepareDesignRun, prepareStageRun } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import type { RunStartRequest } from '../../src/shared/runs'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')
import { tempDir, tempLibrary } from './helpers'

const worker = (tool: 'codex' | 'agy'): RunStartRequest['worker'] => ({ type: 'cli', choice: { tool, account: null, model: null, effort: null } })

async function designPrompt(asset: AssetHandle, tool: 'codex' | 'agy') {
  const target = { root: asset.lib.root, assetId: asset.meta.assetId, stageId: '01-design' }
  const prepared = await prepareStageRun({ target, worker: worker(tool), task: { kind: 'stage', design: { count: 2 } }, seenDraftHash: null }, { agyDraw: tool === 'agy', pythonPath: process.env.AIXEL_TEST_PYTHON })
  return (await prepareDesignRun(prepared, await tempDir())).prompt
}

describe('M44: 재질과 캐릭터의 시안 요청', () => {
  it('재질은 완성 칸에 바로 그리고 칸을 모두 채우게 한다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({ root: lib.root, name: '돌', request: '돌', gameId: null,
      settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 3 } } })
    const prompt = await designPrompt(asset, 'codex')
    expect(prompt).toContain('draw.py')
    expect(prompt).toContain('no image generation, resizing')
    expect(prompt).toContain('48×16 strip of 3 opaque 16×16 game tiles')
    expect(prompt).not.toContain('투명 배경')
  })

  it('캐릭터는 지금처럼 투명 배경을 확인하고 통과한 시안만 남긴다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '기사', request: '기사', gameId: null })
    const prompt = await designPrompt(asset, 'codex')
    expect(prompt).toContain('투명 배경')
    expect(prompt).toContain('통과한 PNG')
    expect(await designPrompt(asset, 'agy')).toContain('배경이 투명한 PNG')
  })
})
