import { describe, expect, it } from 'vitest'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { acceptPixelStage, appendDesignCandidates, confirmStage, listStages, openStage, pickCandidate, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import type { RunStartRequest } from '../../src/shared/runs'
import { PIXEL_CHARACTER_BASE, type StageTarget } from '../../src/shared/stages'
import { tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

// W58 걷기: an image_gen 재질 시안 has no crisp pixel cells, so 02's grid search fails; the 그림 칸 크기 picked in 02
// shrinks it to that size instead, and the material goes on to its 16×16 tile.

const [DESIGN, PIXEL] = PIXEL_CHARACTER_BASE
const pythonPath = process.env.AIXEL_TEST_PYTHON
const script: RunStartRequest['worker'] = { type: 'app', job: 'script', name: '픽셀 변환' }

/** A smooth, slightly noisy swatch like image_gen's: random 40×40 colours blended up to `size` px, no flat cells. */
function smoothSwatch(size = 600): Buffer {
  let seed = 7
  const random = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647
  const small = Array.from({ length: 41 * 41 }, () => [60 + random() * 80, 60 + random() * 60, 40 + random() * 60])
  const image = blankImage(size, size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x / size) * 40, v = (y / size) * 40
      const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j
      const at = (a: number, b: number, c: number): number => small[b * 41 + a][c]
      const rgb = [0, 1, 2].map((c) => at(i, j, c) * (1 - fu) * (1 - fv) + at(i + 1, j, c) * fu * (1 - fv) + at(i, j + 1, c) * (1 - fu) * fv + at(i + 1, j + 1, c) * fu * fv + random() * 16 - 8)
      setPixel(image, x, y, `#${rgb.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('')}`)
    }
  }
  return encodePng(image)
}

describe.skipIf(!pythonPath)('W58 재질 픽셀 단계의 그림 칸 크기', () => {
  it('fails the grid search and says to pick the size, then makes the tile from the picked size', async () => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({
      root: lib.root, name: '이끼 낀 돌벽돌', request: '돌벽돌', gameId: null,
      settings: { kind: 'material', material: { tileSize: 16, view: 'side', repeat: 'both', variants: 1 } }
    })
    const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
    expect((await listStages(target(PIXEL))).graph.materialSwatch).toBe(32)
    const [candidate] = await appendDesignCandidates(target(DESIGN), [{ bytes: smoothSwatch(), runId: 'design-run', tool: 'codex' }])
    await confirmStage(target(DESIGN), (await pickCandidate(target(DESIGN), candidate.id)).draft!.documentHash)

    const auto = await prepareStageRun({ target: target(PIXEL), worker: script, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
    await expect(runPixelStage(auto, await tempDir())).rejects.toThrow('그림 칸 크기')

    const picked = await prepareStageRun({ target: target(PIXEL), worker: script, task: { kind: 'stage', logicalSize: { width: 64, height: 64 } }, seenDraftHash: null }, { pythonPath })
    const result = await runPixelStage(picked, await tempDir())
    expect([result.document.width, result.document.height]).toEqual([16, 16])
    expect(result.checks.filter(({ ok, level }) => !ok && level === 'block')).toEqual([])
    expect(result.document.tileMortar?.f1).toBeInstanceOf(Array)
    await acceptPixelStage(picked, result, 'pixel-1')
    expect((await openStage(target(PIXEL))).draft).toBeTruthy()
    expect((await new StageStore(asset, PIXEL).readDraft()).document).toMatchObject({ tileMortar: result.document.tileMortar })
  }, 60_000)
})
