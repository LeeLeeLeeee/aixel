import { describe, expect, it } from 'vitest'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { openStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { applyLayerPaint, openLayerPaint } from '../../src/core/stages/layerPaint'
import { EditorSession } from '../../src/main/editorService'
import { bakeCuts, effectLayerLife, lastsLife } from '../../src/shared/layered/sample'
import { effectLayeredFromTemplate, EFFECT_TEMPLATE_CANVAS } from '../../src/shared/layered/templates'
import type { LoopLayer } from '../../src/shared/layered/types'
import type { StageTarget } from '../../src/shared/stages'
import { tempLibrary } from './helpers'

// M38 aixel 리뷰(review-m38-aixel.md) 막힘 2와 3의 재현. 막힘 1(「직접 고치기」)은 e2e m38EffectLayers가 봅니다.
describe('M38 aixel 리뷰 고침', () => {
  it('2: 게임을 고르지 않은 이펙트에서 「색 추가」로 더한 색으로 칠한 그림도 레이어에 들어가고, 그 색이 에셋 팔레트에 붙습니다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({
      root: lib.root, name: '마법진', request: '마법진', gameId: null,
      settings: { kind: 'effect', effect: { frameWidth: 80, frameHeight: 40, frameCount: 1, durationMs: 1000, loop: true } },
      layered: { template: 'magic-circle' }
    })
    const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
    const stage = await openStage(target('04-layers'))
    const { stageId } = await openLayerPaint(target('04-layers'), stage.draft!.documentHash, 'rune', 'cuts')
    const session = await EditorSession.open(lib.root, asset.meta.assetId, stageId)
    await session.act({ type: 'addColor', color: '#123456' })
    await session.act({ type: 'cells', layerId: 'paint', frameId: 'cut-1', cells: [{ x: 1, y: 1, before: null, after: '#123456' }] })
    session.close()

    const { stage: put } = await applyLayerPaint(target(stageId))
    const rune = put.kindPanel!.layered!.doc.layers.find(({ id }) => id === 'rune')!
    expect(rune.body.kind === 'frames' && rune.body.cuts.length).toBe(1)
    const draft = await new StageStore<PixelDocument>(asset, '04-layers').readDraft()
    expect(draft.document.palette.map((color) => color.toLowerCase())).toContain('#123456')
  })

  it('3: 50ms 3컷 1.5배를 정한 시간 100ms로 틀면 무대 수명도 보낸 정수 컷(33ms × 3 = 99ms)으로 두 바퀴 198ms입니다', () => {
    const doc = effectLayeredFromTemplate('magic-circle', EFFECT_TEMPLATE_CANVAS['magic-circle'].canvas)
    const rune = doc.layers.find(({ id }) => id === 'rune')!
    if (rune.body.kind !== 'frames' || !rune.play) throw new Error('원 문양은 프레임 레이어여야 합니다')
    const image = { hash: 'a'.repeat(64), ext: 'png' as const }
    const layer: LoopLayer = {
      ...rune, speed: 1.5, phaseMs: 0,
      body: { ...rune.body, cuts: [0, 1, 2].map(() => ({ image, durationMs: 50 })) },
      play: { ...rune.play, lasts: { ms: 100 } }
    }
    const sent = bakeCuts(layer).durations
    expect(sent).toEqual([33, 33, 33])
    // game-workbench materialLife: max(1, ceil(100 ÷ 99)) × 99.
    expect(effectLayerLife(layer, 1000)).toBe(198)
    expect(effectLayerLife(layer, 1000)).toBe(lastsLife({ ms: 100 }, 99, 0))
  })
})
