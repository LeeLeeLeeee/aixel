import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createEffectValues } from '../../src/core/methods/effectValues'
import { effectPreviewPng } from '../../src/core/methods/effectValues/preview'
import { createPalette, paletteUsage, readPalette } from '../../src/core/palette'
import { StageStore, documentHash } from '../../src/core/stage'
import { summarizeAssets } from '../../src/core/summary'
import { EFFECT_VALUES_STAGE } from '../../src/shared/effects/editor'
import { START_SHAPES, TEMPLATES, newEffectLayer } from '../../src/shared/effects/params'
import type { EffectFile } from '../../src/shared/effects/types'
import { parseEffect } from '../../src/shared/effects/validate'

const workbenchV2 = {
  version: 2, id: 'effect-hit', name: '냉기 타격', description: '충격파와 파편', seed: 413,
  layers: [{
    id: 'impact', style: 'ring', trigger: 'inherit', delayMs: 0, follow: 'world', order: -1, offsetX: 0, offsetY: 0, scale: 1,
    params: { color: '#88ddff', lifeMs: 300, startRadius: 2, endRadius: 16, thickness: 2, squash: 75 },
    colorRamp: [{ t: 0, color: '#aaffff' }, { t: 1, color: { palette: 'game', index: 0 } }],
    curves: { opacity: [{ t: 0, value: 1 }, { t: 0.5, value: 0.6 }, { t: 1, value: 0 }] }
  }, {
    id: 'chips', style: 'sparks', trigger: 'inherit', delayMs: 40, follow: 'anchor', order: 0, offsetX: 3, offsetY: -1.5, scale: 0.75,
    params: { colorSource: 'fixed', colors: ['#88ddff', '#ffffff'], lifeMs: 360, count: 8, speed: 65, gravity: 120, spreadDeg: 120, size: 2, shape: 'square' }
  }]
}

test('game-workbench 판 2 형식의 두 층을 읽고 같은 값으로 쓴다', () => {
  const parsed = parseEffect(JSON.parse(JSON.stringify(workbenchV2)))
  expect(parsed).toEqual({ ok: true, value: workbenchV2 })
  if (!parsed.ok) throw new Error(parsed.problems.join('\n'))
  expect(JSON.parse(JSON.stringify(parsed.value))).toEqual(workbenchV2)
})

test('값의 허용 범위를 검사하고 시작 모양에는 고정 색 반짝임을 제공한다', () => {
  const bad = structuredClone(workbenchV2)
  bad.layers[0].params.endRadius = 65
  expect(parseEffect(bad)).toMatchObject({ ok: false, problems: expect.arrayContaining([expect.stringContaining('endRadius')]) })
  expect(START_SHAPES).toHaveLength(7)
  expect(START_SHAPES).not.toContain('trail')
  expect(TEMPLATES.sparks.params.colorSource).toBe('fixed')
})

test('같은 시드로 그린 반짝임 한 프레임의 PNG가 game-workbench와 같다', async () => {
  // Reference: game-workbench app/src/shared/effectPixels.ts paintMaterial, 96 ms, seed 413, 96×96.
  const reference = await readFile(new URL('./fixtures/m33a-workbench-sparks.png', import.meta.url))
  const doc: EffectFile = {
    version: 2, id: 'effect-sparks', name: '반짝임', description: '', seed: 413,
    layers: [newEffectLayer('sparks', TEMPLATES.sparks)]
  }
  expect(effectPreviewPng(doc, {}, 96)).toEqual(reference)
})

test('판을 저장한 뒤에도 값 편집을 되돌리고 다시 할 수 있다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-values-'))
  try {
    const parsed = parseEffect(workbenchV2)
    if (!parsed.ok) throw new Error(parsed.problems.join('\n'))
    const lib = await createLibrary(join(temp, 'lib'), '값 이펙트')
    const palette = await createPalette(lib, '서리', ['#112233', '#ffffff'])
    const snapshot = await readPalette(lib, palette.paletteId)
    const asset = await createEffectValues(lib, { name: workbenchV2.name, document: parsed.value, palette: snapshot })
    const stage = new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE)
    const { document: before } = await stage.readDraft()
    const after = { ...before, layers: before.layers.map((layer) => ({ ...layer, offsetX: layer.offsetX + 4 })) }
    const edit = { type: 'effect-values', before, after }
    const change = await stage.applyEdit({
      author: 'human', reason: '층 위치 바꾸기', baseHash: documentHash(before),
      changes: [edit]
    })
    const saved = await stage.commitVersion('human')
    expect(saved).toMatchObject({ version: 1, document: after })
    expect((await stage.undo())?.id).toBe(change?.id)
    expect((await stage.readDraft()).document).toEqual(before)
    expect((await stage.readVersion(1)).document).toEqual(after)
    expect((await stage.redo())?.id).toBe(change?.id)
    expect((await stage.readDraft()).document).toEqual(after)
    const [summary] = await summarizeAssets(lib)
    expect(summary).toMatchObject({ stageLabel: '값 맞추기', stateText: 'v1 확정' })
    expect(summary.previewPng).toBeInstanceOf(Buffer)
    const usage = await paletteUsage(lib, palette.paletteId)
    expect(usage.colorAssetCounts).toMatchObject({ '#112233': 1, '#ffffff': 1 })
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
