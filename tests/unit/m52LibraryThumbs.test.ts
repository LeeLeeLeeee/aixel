// M52-6 (설명서 찍으며 6): 라이브러리 줄 그림이 레이어 이펙트에서 비고, 값 이펙트에서 점 하나로 보이던 것.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createEffectValues } from '../../src/core/methods/effectValues'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { decodePng } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { exportStageOf } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { summarizeAssets } from '../../src/core/summary'
import { colors, layeredEffect, magicCircle } from '../fixtures/layeredEffects'

const painted = (png: Buffer | null) => {
  if (!png) return { width: 0, cells: 0 }
  const { width, data } = decodePng(png)
  let cells = 0
  for (let i = 3; i < data.length; i += 4) if (data[i]) cells++
  return { width, cells }
}

test('레이어 이펙트는 레이어를 합친 그림, 값 이펙트는 칠한 곳만 잘라 줄 그림으로 쓴다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-m52-thumbs-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    // 새 에셋으로 만든 레이어 이펙트처럼 픽셀 층은 비어 있고, 그림은 레이어 문서에만 있음.
    const layeredId = await layeredEffect(lib, '불꽃 마법진', magicCircle)
    const asset = await openAsset(lib, layeredId)
    const stage = new StageStore<PixelDocument>(asset, await exportStageOf(asset))
    const latest = (await stage.latestVersion())!
    const draft = await stage.readDraft()
    await stage.replaceDraft({ ...pixelDocument(80, 40, colors), layered: latest.document.layered }, 'human', { inputs: [], startedFrom: null }, draft)
    await stage.commitVersion('human')
    const sparks = await createEffectValues(lib, { name: '불티', startShape: 'sparks' })
    const rows = await summarizeAssets(lib)
    const layered = painted(rows.find((row) => row.assetId === layeredId)!.previewPng)
    expect(layered.cells).toBeGreaterThan(100)
    const values = painted(rows.find((row) => row.assetId === sparks.meta.assetId)!.previewPng)
    expect(values.cells).toBeGreaterThan(0)
    expect(values.width).toBeLessThan(48)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
